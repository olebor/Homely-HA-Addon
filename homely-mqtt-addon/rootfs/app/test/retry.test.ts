import assert from 'node:assert/strict';
import { afterEach, beforeEach, test, vi } from 'vitest';
import { monotonicNow } from '../utils/clock';
import { retryWithBackoff, withJitter } from '../utils/retry';
import { mockClock, recordLog } from './helpers';

let log: ReturnType<typeof recordLog>;
beforeEach(() => {
  vi.useFakeTimers();
  log = recordLog();
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

/** Fail a number of times. Returns the result, and the waits in between. */
async function retry(
  failures: number,
  options: { initialDelayMs?: number; maxDelayMs?: number; factor?: number }
) {
  const calls: number[] = [];
  const result = retryWithBackoff(
    async () => {
      calls.push(Date.now());
      if (calls.length <= failures) throw new Error(`failure ${calls.length}`);
      return 'done';
    },
    { ...options, label: 'test' }
  );
  await vi.runAllTimersAsync();
  return {
    result: await result,
    waits: calls.slice(1).map((time, i) => time - calls[i]),
  };
}

test('returns at once when it works', async () => {
  const { result, waits } = await retry(0, {});
  assert.equal(result, 'done');
  assert.deepEqual(waits, []);
  assert.deepEqual(log.lines, []);
});

test('waits longer each time, up to a limit', async () => {
  vi.spyOn(Math, 'random').mockImplementation(() => 0.5);
  const { result, waits } = await retry(5, {
    initialDelayMs: 100,
    maxDelayMs: 1_000,
    factor: 3,
  });
  assert.equal(result, 'done');
  assert.deepEqual(waits, [100, 300, 900, 1_000, 1_000]);
  assert.equal(log.lines.length, 5);
});

test('has a delay without options', async () => {
  vi.spyOn(Math, 'random').mockImplementation(() => 0.5);
  const { waits } = await retry(9, {});
  assert.deepEqual(
    waits,
    [2, 4, 8, 16, 32, 64, 128, 256, 300].map((s) => s * 1000)
  );
});

test('varies the delay by up to half, also at the limit', async () => {
  const random = vi.spyOn(Math, 'random');
  const options = { initialDelayMs: 1_000, maxDelayMs: 2_000 };
  random.mockImplementation(() => 0);
  assert.equal(withJitter(1_000), 800);
  assert.deepEqual((await retry(3, options)).waits, [500, 1_000, 1_000]);
  random.mockImplementation(() => 1 - Number.EPSILON);
  assert.equal(withJitter(1_000), 1_200);
  assert.deepEqual((await retry(3, options)).waits, [1_500, 3_000, 3_000]);
});

test('waits still vary when they have reached the maximum', async () => {
  const clock = mockClock();
  const randoms = [0.6, 0.7, 0.8, 0.9];
  vi.spyOn(Math, 'random').mockImplementation(() => randoms.shift() ?? 0.5);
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
});

test('logs why it failed, without a token', async () => {
  const fn = vi
    .fn<() => Promise<string>>()
    .mockRejectedValueOnce(new Error('Bearer secret was refused'))
    .mockResolvedValue('done');
  const result = retryWithBackoff(fn, { label: 'startup' });
  await vi.runAllTimersAsync();
  await result;
  assert.equal(log.lines.length, 1);
  assert.match(log.lines[0], /^warn .*Bearer <hidden> was refused.*startup/);
});
