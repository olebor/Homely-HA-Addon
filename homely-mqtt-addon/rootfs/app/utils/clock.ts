import { performance } from 'node:perf_hooks';

/** Milliseconds on a clock that isn't changed when the system time is set. */
export const monotonicNow = () => performance.now();
