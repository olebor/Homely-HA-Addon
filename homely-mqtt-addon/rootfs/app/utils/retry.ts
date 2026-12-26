import { errorSummary, logger } from './logger';

/**
 * Homely rejected the login. This can be temporary, but trying a wrong password
 * often could lock the account, so retries use the longest delay.
 */
export class LoginError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'LoginError';
  }
}

export interface RetryOptions {
  label: string;
  initialDelayMs?: number;
  maxDelayMs?: number;
  factor?: number;
}

export const sleep = (ms: number) =>
  new Promise((resolve) => setTimeout(resolve, ms));

/** Vary a delay by up to 20% either way. */
export const withJitter = (ms: number) =>
  Math.round(ms * (0.8 + Math.random() * 0.4));

/** Call a function until it succeeds. */
export async function retryWithBackoff<T>(
  fn: () => Promise<T>,
  opts: RetryOptions
): Promise<T> {
  const initialDelayMs = opts.initialDelayMs ?? 2_000;
  const maxDelayMs = opts.maxDelayMs ?? 300_000;
  const factor = opts.factor ?? 2;

  let attempt = 0;
  let delay = initialDelayMs;

  while (true) {
    attempt++;
    try {
      return await fn();
    } catch (err) {
      const waitMs =
        err instanceof LoginError
          ? maxDelayMs
          : Math.min(withJitter(delay), maxDelayMs);
      logger.warn(
        { error: errorSummary(err), label: opts.label, attempt, waitMs },
        'retry attempt failed'
      );
      await sleep(waitMs);
      delay = Math.min(delay * factor, maxDelayMs);
    }
  }
}

/** Tuning for websocket connect / reconnect loops. */
export const WS_RETRY = {
  initialDelayMs: 2_000,
  maxDelayMs: 300_000,
  /** A connection that lasted this long resets the delay. */
  stableAfterMs: 60_000,
} as const;

/** Tuning for startup HTTP calls to the Homely cloud. */
export const STARTUP_RETRY = {
  initialDelayMs: 5_000,
  maxDelayMs: 300_000,
} as const;
