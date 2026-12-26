import { performance } from 'node:perf_hooks';

/** Milliseconds on a clock that isn't changed when the system time is set. */
export const monotonicNow = () => performance.now();

/**
 * Limit a function to the first of a series of calls less than a second apart.
 * The scheduler makes up for every missed run when the system time is set
 * forward, and can start running everything twice when it is set back.
 */
export function firstOfBurst(callback: () => void) {
  let last = -Infinity;
  return () => {
    const previous = last;
    last = monotonicNow();
    if (last - previous >= 1_000) callback();
  };
}

/** Call a function when the system time has been set, for example by NTP. */
export function onSystemTimeSet(callback: () => void) {
  const offset = () => Date.now() - monotonicNow();
  let last = offset();
  setInterval(() => {
    const now = offset();
    const jumped = Math.abs(now - last) > 30_000;
    last = now;
    if (jumped) callback();
  }, 60_000).unref();
}
