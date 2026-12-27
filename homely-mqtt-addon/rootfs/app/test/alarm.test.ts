import assert from 'node:assert/strict';
import { afterEach, beforeEach, test, vi } from 'vitest';
import {
  addAlarmLocation,
  addAlarmPanel,
  alarmPanelsOffline,
  alarmSocketAlive,
  alarmSocketConnected,
  alarmSocketDisconnected,
  alarmStateFromPoll,
  alarmStateFromSocket,
  restoreAlarmPanels,
} from '../entities/alarm-panel';
import { addPoller } from '../homely/poller';
import { toHomeAssistantAlarmState } from '../models/alarm-state';
import { monotonicNow } from '../utils/clock';
import { resetApiChanges } from '../utils/api-changes';
import { mqttClient } from '../utils/mqtt';
import { mockClock, recordLog, recordMqtt } from './helpers';

const MINUTE = 60_000;

const panel = {
  state_topic: 'panel/state',
  availability_topic: 'panel/online',
};
const poll = (raw: unknown, requestedAt = monotonicNow() + 1) =>
  alarmStateFromPoll('loc', panel, raw, requestedAt);

let mqtt: ReturnType<typeof recordMqtt>;
let log: ReturnType<typeof recordLog>;
let clock: ReturnType<typeof mockClock>;
beforeEach(() => {
  resetApiChanges();
  mqtt = recordMqtt();
  log = recordLog();
  clock = mockClock();
});
afterEach(async () => {
  // Let the countdowns end, because they don't survive a reset of the timers
  alarmSocketDisconnected('loc');
  await clock.advance(120 * MINUTE, MINUTE);
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const shown = () => [mqtt.last('panel/state'), mqtt.last('panel/online')];

test('maps every known alarm state', () => {
  const expected = {
    DISARMED: 'disarmed',
    ARMED_AWAY: 'armed_away',
    ARMED_NIGHT: 'armed_night',
    ARMED_PARTLY: 'armed_home',
    ARMED_STAY: 'armed_home',
    BREACHED: 'triggered',
    ALARM_PENDING: 'pending',
    ARM_PENDING: 'arming',
    ARM_STAY_PENDING: 'arming',
    ARM_NIGHT_PENDING: 'arming',
    ARM_AWAY_PENDING: 'arming',
    ALARM_STAY_PENDING: 'arming',
    ARMED_NIGHT_PENDING: 'arming',
    ARMED_AWAY_PENDING: 'arming',
  };
  for (const [raw, state] of Object.entries(expected)) {
    assert.equal(toHomeAssistantAlarmState(raw), state);
  }
});

test('does not map anything else', () => {
  for (const raw of [
    'NEW',
    'disarmed',
    '',
    'constructor',
    null,
    undefined,
    1,
    {},
  ]) {
    assert.equal(toHomeAssistantAlarmState(raw), undefined);
  }
});

for (const [source, send] of [
  ['poll', poll],
  ['websocket', (raw: unknown) => alarmStateFromSocket('loc', 'loc', raw)],
] as const) {
  test(`an unknown state from the ${source} replaces an old disarmed`, () => {
    poll('DISARMED');
    assert.deepEqual(shown(), ['disarmed', 'online']);
    for (const raw of ['ARMED_SOMEHOW', undefined, null, { toString: 1 }]) {
      send(raw);
      assert.deepEqual(shown(), ['None', 'offline']);
    }
    send('ARMED_AWAY');
    assert.deepEqual(shown(), ['armed_away', 'online']);
  });
}

test('a panel that has not been polled in this run is unavailable', () => {
  addAlarmPanel('other', {
    state_topic: 'b/state',
    availability_topic: 'b/online',
  });
  poll('DISARMED');
  assert.equal(mqtt.last('b/online'), 'offline');
});

test('logs an object once', () => {
  for (let i = 0; i < 5; i++) poll({ mode: 'x' });
  assert.equal(log.lines.length, 2);
});

test('logs the raw value of an unknown state once', () => {
  for (let i = 0; i < 5; i++) poll('ARMED_SOMEHOW');
  assert.equal(log.changes().length, 1);
  assert.match(log.changes()[0], /^warn .*ARMED_SOMEHOW/);
});

test('a poll does not overwrite a newer websocket state', () => {
  poll('DISARMED');
  const requestedAt = monotonicNow() - 10;
  alarmStateFromSocket('loc', 'loc', 'ARMED_AWAY');
  poll('DISARMED', requestedAt);
  assert.deepEqual(shown(), ['armed_away', 'online']);
  poll('DISARMED');
  assert.deepEqual(shown(), ['disarmed', 'online']);
});

test('setting the system time back does not hide new states', () => {
  alarmStateFromSocket('loc', 'loc', 'ARMED_AWAY');
  vi.spyOn(Date, 'now').mockImplementation(() => 0);
  poll('DISARMED');
  assert.deepEqual(shown(), ['disarmed', 'online']);
});

test('the panel of a replaced gateway becomes unavailable', () => {
  poll('DISARMED');
  const replacement = {
    state_topic: 'new/state',
    availability_topic: 'new/online',
  };
  alarmStateFromPoll('loc', replacement, 'ARMED_AWAY', monotonicNow() + 1);
  assert.equal(mqtt.last('panel/online'), 'offline');
  assert.equal(mqtt.last('new/online'), 'online');
  poll('DISARMED');
});

test('an event from before the panel is known beats an older poll', () => {
  const requestedAt = monotonicNow() - 10;
  const late = { state_topic: 'late/state', availability_topic: 'late/online' };
  addAlarmLocation('late');
  alarmStateFromSocket('late', 'late', 'ARMED_AWAY');
  alarmStateFromPoll('late', late, 'DISARMED', requestedAt);
  assert.equal(mqtt.last('late/state'), 'armed_away');
});

test('an event for another location without a panel is not used here', () => {
  poll('ARMED_AWAY');
  addAlarmLocation('cabin');
  alarmStateFromSocket('cabin', 'loc', 'DISARMED');
  assert.deepEqual(shown(), ['armed_away', 'online']);
});

test('a surprising alarm state is checked with another poll', async () => {
  let polls = 0;
  addPoller('loc', async () => void polls++);
  alarmSocketConnected('loc');
  poll('DISARMED');
  poll('DISARMED');
  await clock.advance(2 * MINUTE);
  assert.equal(polls, 0);
  poll('ARMED_AWAY'); // no event told about this
  await clock.advance(2 * MINUTE);
  assert.equal(polls, 1);
  alarmStateFromSocket('loc', 'loc', undefined);
  await clock.advance(2 * MINUTE);
  assert.equal(polls, 2);
});

test('without a websocket the panel becomes unavailable 15 minutes after a poll', async () => {
  poll('DISARMED');
  await clock.advance(14 * MINUTE);
  assert.deepEqual(shown(), ['disarmed', 'online']);
  await clock.advance(1 * MINUTE);
  assert.equal(mqtt.last('panel/online'), 'offline');
  poll('DISARMED');
  assert.deepEqual(shown(), ['disarmed', 'online']);
});

test('the panel stays available without polls while the websocket sends events', async () => {
  alarmSocketConnected('loc');
  poll('DISARMED');
  for (let i = 0; i < 23; i++) {
    await clock.advance(60 * MINUTE, MINUTE);
    alarmSocketAlive('loc');
  }
  assert.deepEqual(shown(), ['disarmed', 'online']);
  // But not forever, in case an alarm event was lost
  await clock.advance(60 * MINUTE, MINUTE);
  assert.equal(mqtt.last('panel/online'), 'offline');
});

test('the panel becomes unavailable when a connected websocket is silent', async () => {
  alarmSocketConnected('loc');
  poll('DISARMED');
  await clock.advance(119 * MINUTE, MINUTE);
  assert.equal(mqtt.last('panel/online'), 'online');
  await clock.advance(1 * MINUTE);
  assert.equal(mqtt.last('panel/online'), 'offline');
  // Changes could have been missed, so this doesn't tell the alarm state
  alarmSocketAlive('loc');
  assert.equal(mqtt.last('panel/online'), 'offline');
});

test('reconnecting does not confirm the alarm state', async () => {
  alarmSocketConnected('loc');
  poll('DISARMED');
  await clock.advance(60 * MINUTE, MINUTE);
  for (let i = 0; i < 3; i++) {
    alarmSocketDisconnected('loc');
    await clock.advance(4 * MINUTE);
    alarmSocketConnected('loc');
    alarmSocketAlive('loc');
    await clock.advance(1 * MINUTE);
  }
  assert.equal(mqtt.last('panel/online'), 'offline');
});

test('a poll from before the websocket connected gives only 15 minutes', async () => {
  const requestedAt = monotonicNow() - 1;
  alarmSocketConnected('loc');
  poll('DISARMED', requestedAt);
  await clock.advance(15 * MINUTE);
  assert.equal(mqtt.last('panel/online'), 'offline');
});

test('after a broker outage only a live alarm state is shown at once', () => {
  alarmSocketConnected('loc');
  poll('DISARMED');
  const { connected } = mqttClient;
  mqttClient.connected = false;
  alarmStateFromSocket('loc', 'loc', 'ARMED_AWAY');
  mqttClient.connected = connected;
  assert.deepEqual(shown(), ['disarmed', 'online']);
  restoreAlarmPanels();
  assert.deepEqual(shown(), ['armed_away', 'online']);
  alarmSocketDisconnected('loc');
  restoreAlarmPanels();
  assert.equal(mqtt.last('panel/online'), 'offline');
});

test('an expired alarm state does not come back when the broker reconnects', async () => {
  addAlarmPanel('loc', panel);
  alarmSocketConnected('loc');
  alarmStateFromSocket('loc', 'loc', 'DISARMED');
  assert.deepEqual(shown(), ['disarmed', 'online']);
  await clock.advance(121 * MINUTE, MINUTE);
  assert.equal(mqtt.last('panel/online'), 'offline');
  const before = mqtt.published.length;
  restoreAlarmPanels();
  assert.deepEqual(
    mqtt.published.slice(before).filter((p) => p.topic.startsWith('panel/')),
    [{ topic: 'panel/online', payload: 'offline' }]
  );
});

test('the panel is unavailable after the bridge has stopped', () => {
  poll('DISARMED');
  alarmPanelsOffline();
  assert.equal(mqtt.last('panel/online'), 'offline');
});
