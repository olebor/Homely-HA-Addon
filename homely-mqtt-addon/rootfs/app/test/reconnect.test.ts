import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { afterAll, afterEach, beforeAll, beforeEach, test, vi } from 'vitest';
import { HomelyFeature } from '../db';
import { init } from '../db/init';
import { listenToSocket } from '../homely/api';
import { authenticator } from '../homely/auth';
import { updateAndCreateEntities } from '../refresh';
import { resetApiChanges } from '../utils/api-changes';
import { homely, LOGIN } from './fake-homely';
import { exampleHome, recordLog, recordMqtt, until } from './helpers';

const LOCATION = '00000000-aaaa-bbbb-cccc-000000000000';
const ALARM = `homeassistant/gw-${LOCATION}/armed/state`;
const CONTACT = `homely/${LOCATION}-contact/contact/state`;

// Fake for the whole file, so that a loop from an earlier test never wakes up
beforeAll(async () => {
  await init();
  const home = exampleHome('DISARMED', LOCATION);
  home.devices = home.devices.slice(0, 1);
  await updateAndCreateEntities(home, performance.now(), LOCATION);
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
});
afterAll(() => vi.useRealTimers());

let mqtt: ReturnType<typeof recordMqtt>;
let log: ReturnType<typeof recordLog>;
let monotonic = 1;
let connected = 0;
let disconnected = 0;
let wakes = 0;
beforeEach(() => {
  resetApiChanges();
  homely.reset();
  mqtt = recordMqtt();
  log = recordLog();
  connected = 0;
  disconnected = 0;
  wakes = 0;
  vi.spyOn(performance, 'now').mockImplementation(() => monotonic);
  vi.spyOn(Math, 'random').mockImplementation(() => 0.5); // no jitter
});
afterEach(async () => {
  // End the loop, also when a test failed halfway
  homely.websocket = 'refuse';
  try {
    await until(() => {
      homely.sockets.forEach((socket) => socket.drop());
      return isAsleep();
    }, 'the end of the loop');
  } finally {
    vi.clearAllTimers();
    vi.restoreAllMocks();
  }
});

const listen = () =>
  void listenToSocket(
    LOCATION,
    () => connected++,
    () => disconnected++
  );

/** Wait for a connection, counted from the start of the test. */
const connection = async (n: number) => {
  await until(() => connected >= n, `connection ${n}`);
  assert.equal(connected, n);
  return homely.sockets[homely.sockets.length - 1];
};

/** Wait until the loop is waiting to connect again. */
const isAsleep = () =>
  log.lines.filter((l) => /Reconnecting in/.test(l)).length > wakes;
const asleep = () => until(isAsleep, 'the wait before reconnecting');

/** End that wait. Returns how long it was, in seconds. */
const wake = async () => {
  await asleep();
  wakes++;
  const before = Date.now();
  vi.advanceTimersToNextTimer();
  return (Date.now() - before) / 1000;
};

const alarm = (state: string) => ({
  type: 'alarm-state-changed',
  data: { locationId: LOCATION, state },
});
const contact = (...values: unknown[]) => ({
  type: 'device-state-changed',
  data: {
    deviceId: `${LOCATION}-contact`,
    changes: values.map((value) => ({
      feature: 'alarm',
      stateName: 'alarm',
      value,
    })),
  },
});
const published = (topic: string) =>
  mqtt.published.filter((p) => p.topic === topic).map((p) => p.payload);

test('connects with the location and the token', async () => {
  authenticator.invalidate(await authenticator.getToken());
  homely.reply(LOGIN, { body: homely.token({ access_token: 'my-token' }) });
  listen();
  const { query } = await connection(1);
  assert.equal(query.get('locationId'), LOCATION);
  assert.equal(query.get('token'), 'Bearer my-token');
});

test('tells when the websocket connects and disconnects', async () => {
  listen();
  const socket = await connection(1);
  assert.equal(disconnected, 0);
  socket.drop();
  await until(() => disconnected, 'the disconnect');
  assert.deepEqual([connected, disconnected], [1, 1]);
});

test('handles events in the order they arrive', async () => {
  // The first one takes longer than the rest
  const findOne = HomelyFeature.findOne.bind(HomelyFeature);
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  const find = vi
    .spyOn(HomelyFeature, 'findOne')
    .mockImplementationOnce(async (options) => {
      await held;
      return findOne(options);
    });
  listen();
  const socket = await connection(1);
  socket.send('event', contact(true, false));
  socket.send('event', contact(true));
  socket.send('event', alarm('ARMED_AWAY'));
  socket.send('event', contact(false));
  // Reported at once, so everything before it has arrived too
  socket.send('marker', {});
  await until(() => /"marker"/.test(log.lines.join()), 'the messages');
  assert.equal(find.mock.calls.length, 1);
  assert.equal(mqtt.published.length, 0);

  release();
  await until(() => published(CONTACT).length === 4, 'all events');
  assert.deepEqual(
    mqtt.published
      .filter((p) => [CONTACT, ALARM].includes(p.topic))
      .map((p) => p.payload),
    ['ON', 'OFF', 'ON', 'armed_away', 'OFF']
  );
});

test('an event that fails does not stop the next one', async () => {
  vi.spyOn(HomelyFeature, 'findOne').mockRejectedValueOnce(
    new Error('database problem')
  );
  listen();
  const socket = await connection(1);
  socket.send('event', contact(true));
  socket.send('event', null);
  socket.send('event', alarm('ARMED_NIGHT'));
  await until(() => published(ALARM).length, 'the alarm event');
  assert.match(log.lines.join('\n'), /error .*handle event: database problem/);
  assert.equal(connected, 1);
});

test('reports a message with an unknown name, without its content', async () => {
  listen();
  const socket = await connection(1);
  socket.send('other', { userName: 'secret' });
  socket.send('event', alarm('ARMED_AWAY'));
  await until(() => published(ALARM).length, 'the alarm event');
  assert.equal(log.changes().length, 1);
  assert.match(log.changes()[0], /Unknown websocket message "other"/);
  assert.doesNotMatch(log.lines.join('\n'), /secret/);
});

for (const [name, message] of [
  ['an unreadable message', '45secret'],
  ['an unexpected binary message', Buffer.from([4, 1, 2, 3])],
] as const) {
  test(`reconnects after ${name}`, async () => {
    listen();
    (await connection(1)).raw(message);
    await wake();
    (await connection(2)).send('event', alarm('ARMED_AWAY'));
    await until(() => published(ALARM).length, 'the alarm event');
    assert.deepEqual(published(ALARM), ['armed_away']);
    assert.doesNotMatch(log.lines.join('\n'), /secret|made-up|00000000/);
  });
}

test('a broken connection is logged without the token', async () => {
  listen();
  (await connection(1)).invalidFrame();
  await wake();
  await connection(2);
  assert.match(log.lines.join('\n'), /warn .*Disconnected from Homely: /);
  assert.doesNotMatch(log.lines.join('\n'), /made-up|00000000/);
});

test('varies the wait', async () => {
  vi.spyOn(Math, 'random').mockImplementation(() => 0);
  homely.websocket = 'refuse';
  listen();
  assert.equal(await wake(), 1);
});

test('waits longer after each failed attempt, up to five minutes', async () => {
  homely.websocket = 'refuse';
  listen();
  const waits: number[] = [];
  for (let i = 0; i < 10; i++) waits.push(await wake());
  assert.deepEqual(waits, [2, 4, 8, 16, 32, 64, 128, 256, 300, 300]);
  assert.equal(connected, 0);
  assert.match(log.lines.join('\n'), /warn .*Could not connect: /);
  assert.doesNotMatch(log.lines.join('\n'), /made-up|00000000/);
});

test('a failed login is tried again in the same way', async () => {
  authenticator.invalidate(await authenticator.getToken());
  homely.reply(LOGIN, { status: 500 }, { body: homely.token() });
  listen();
  assert.equal(await wake(), 2);
  await connection(1);
});

test('only a connection that lasted a minute resets the wait', async () => {
  listen();
  const waits: number[] = [];
  for (const lasted of [0, 1_000, 59_999, 60_000, 0]) {
    const socket = await connection(waits.length + 1);
    monotonic += lasted;
    socket.drop();
    waits.push(await wake());
  }
  assert.deepEqual(waits, [2, 4, 8, 2, 4]);
  await connection(6);
});

test('does not wait for the timeout when the connection is rejected', async () => {
  homely.websocket = 'reject';
  listen();
  await asleep();
  assert.match(log.lines[0], /Could not connect: .*rejected/);
  homely.websocket = 'accept';
  await wake();
  await connection(1);
});

test('gives up when connecting takes more than 20 seconds', async () => {
  homely.websocket = 'stall';
  let attempts = 0;
  homely.onAttempt = () => attempts++;
  listen();
  await until(() => attempts, 'the attempt');
  vi.advanceTimersByTime(19_999);
  assert.deepEqual(log.lines, []);
  vi.advanceTimersByTime(1);
  await asleep();
  assert.match(log.lines[0], /Could not connect/);
  homely.websocket = 'accept';
  await wake();
  await connection(1);
});

test('reconnects when Homely stops answering', async () => {
  listen();
  (await connection(1)).goSilent();
  // Homely asks for a ping every 25 s, and an answer within 5 s
  vi.advanceTimersByTime(25_000);
  vi.advanceTimersByTime(5_000);
  await wake();
  await connection(2);
});
