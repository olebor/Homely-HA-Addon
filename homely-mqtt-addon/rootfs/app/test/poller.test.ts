import assert from 'node:assert/strict';
import { afterEach, beforeEach, test, vi } from 'vitest';
import { addPoller, Poller } from '../homely/poller';
import { monotonicNow } from '../utils/clock';
import { mockClock, recordLog } from './helpers';

const MINUTE = 60_000;

let clock: ReturnType<typeof mockClock>;
/** Minutes from the start of the test to each poll. */
let polls: number[];
let fail: boolean;
let poller: Poller;
beforeEach(() => {
  recordLog();
  vi.spyOn(Math, 'random').mockImplementation(() => 0.5); // no jitter
  clock = mockClock();
  const start = monotonicNow();
  polls = [];
  fail = false;
  poller = new Poller(async () => {
    polls.push(Math.round((monotonicNow() - start) / MINUTE));
    if (fail) throw new Error('status 429');
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

test('polls every hour with the websocket, every 5 minutes without', async () => {
  poller.socketConnected();
  await clock.advance(125 * MINUTE);
  assert.deepEqual(polls, [0, 60, 120]);
  poller.socketDisconnected();
  await clock.advance(11 * MINUTE);
  assert.deepEqual(polls.slice(3), [130, 135]);
});

test('waits longer after each failed poll, and recovers', async () => {
  fail = true;
  poller.socketConnected();
  await clock.advance(95 * MINUTE);
  assert.deepEqual(polls, [0, 2, 6, 14, 30, 60, 90]);
  fail = false;
  await clock.advance(90 * MINUTE);
  assert.deepEqual(polls.slice(7), [120, 180]);
  fail = true;
  await clock.advance(63 * MINUTE);
  assert.deepEqual(polls.slice(9), [240, 242, 246]);
});

test('installations that lose Homely together do not poll together', async () => {
  const seconds: number[] = [];
  const start = monotonicNow();
  const pollers = Array.from({ length: 60 }, (_, i) => {
    let first = true;
    return new Poller(async () => {
      if (!first) seconds.push(Math.round((monotonicNow() - start) / 1000));
      first = false;
      if (i % 2) throw new Error('status 503');
    });
  });
  let calls = 0;
  vi.spyOn(Math, 'random').mockImplementation(() => (calls++ % 60) / 60);
  pollers.forEach((p) => p.socketConnected());
  await clock.advance(70_000);
  pollers.forEach((p) => p.socketDisconnected());
  pollers.forEach((p) => p.socketConnected());
  await clock.advance(8 * MINUTE);
  const perSecond = new Map<number, number>();
  seconds.forEach((s) => perSecond.set(s, (perSecond.get(s) ?? 0) + 1));
  assert.ok(seconds.length >= 60);
  assert.ok(Math.max(...perSecond.values()) <= 4, [...perSecond].join(' '));
});

test('connecting postpones a poll that would come too early', async () => {
  const start = monotonicNow();
  const seconds: number[] = [];
  poller = new Poller(
    async () => void seconds.push(Math.round((monotonicNow() - start) / 1000))
  );
  poller.request(10_000);
  await clock.advance(9_000);
  poller.socketConnected();
  poller.request(0);
  await clock.advance(30_000);
  assert.deepEqual(seconds, [12]);
});

test('many requests give one poll a minute at most', async () => {
  for (let i = 0; i < 36; i++) {
    poller.socketConnected();
    poller.request(0);
    await clock.advance(5_000);
  }
  assert.deepEqual(polls, [0, 1, 2]);
});

test('a request during a poll gives another poll', async () => {
  let finish = () => undefined as void;
  let count = 0;
  poller = new Poller(() => {
    count++;
    return new Promise((resolve) => (finish = resolve));
  });
  poller.request(0);
  await clock.advance(1_000);
  poller.socketConnected();
  await clock.advance(2 * MINUTE);
  assert.equal(count, 1);
  finish();
  await clock.advance(2_000);
  assert.equal(count, 2);
});

test('the same event requests a poll once an hour', async () => {
  poller.socketConnected();
  await clock.advance(5 * MINUTE);
  for (let i = 0; i < 50; i++) {
    poller.requestForEvent('device');
    await clock.advance(MINUTE);
  }
  assert.equal(polls.length, 2);
  poller.requestForEvent('another');
  await clock.advance(MINUTE);
  assert.equal(polls.length, 3);
});

test('reconnecting does not undo the wait after failed polls', async () => {
  fail = true;
  for (let i = 0; i < 60; i++) {
    poller.socketDisconnected();
    poller.socketConnected();
    poller.request(0);
    await clock.advance(MINUTE);
  }
  assert.ok(polls.length <= 13, polls.join(' '));
});

test('a later request does not postpone an earlier one', async () => {
  poller.request(10_000);
  poller.request(10 * MINUTE);
  await clock.advance(MINUTE);
  assert.equal(polls.length, 1);
});

test('an event during a poll always gives another poll', async () => {
  let finish = () => undefined as void;
  let count = 0;
  poller = new Poller(() => {
    count++;
    return new Promise((resolve) => (finish = resolve));
  });
  poller.requestForEvent('door');
  await clock.advance(31_000);
  assert.equal(count, 1);
  poller.requestForEvent('door');
  finish();
  await clock.advance(2 * MINUTE);
  assert.equal(count, 2);
});

test('the locations of an account are not polled at the same moment', async () => {
  const at: number[] = [];
  const both = ['a', 'b'].map((id) =>
    addPoller(id, async () => void at.push(monotonicNow()))
  );
  both.forEach((p) => p.request(0));
  await clock.advance(10_000);
  assert.ok(at[1] - at[0] >= 1_000);
});
