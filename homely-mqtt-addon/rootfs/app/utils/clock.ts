import { performance } from 'node:perf_hooks';

/** Milliseconds on a clock that isn't changed when the system time is set. */
export const monotonicNow = () => performance.now();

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
