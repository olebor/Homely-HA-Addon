import assert from 'node:assert/strict';
import { mock, test } from 'node:test';
import { monotonicNow } from '../utils/clock';
import { retryWithBackoff } from '../utils/retry';
import { mockClock, recordLog } from './helpers';

test('waits still vary when they have reached the maximum', async () => {
  recordLog();
  const clock = mockClock();
  const randoms = [0.6, 0.7, 0.8, 0.9];
  mock.method(Math, 'random', () => randoms.shift() ?? 0.5);
  const calls: number[] = [];
  const done = retryWithBackoff(
    async () => {
      calls.push(monotonicNow());
      if (calls.length < 5) throw new Error('status 503');
    },
    { label: 'test', initialDelayMs: 100_000, maxDelayMs: 100_000 }
  );
  await clock.advance(600_000);
  await done;
  const waits = calls.slice(1).map((at, i) => at - calls[i]);
  assert.equal(new Set(waits).size, 4, waits.join(' '));
  mock.timers.reset();
  mock.restoreAll();
});
