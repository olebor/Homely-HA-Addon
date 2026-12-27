import { monotonicNow } from '../utils/clock';
import { errorSummary, logger } from '../utils/logger';
import { withJitter, withRetryJitter } from '../utils/retry';

const MINUTE = 60_000;

/**
 * Homely limits how often the home endpoint can be called, and wants status to
 * come from the websocket. Jitter keeps installations from calling in step.
 */
export const POLLING = {
  /** While the websocket is connected, a poll only finds what it doesn't send. */
  connectedMs: 60 * MINUTE,
  disconnectedMs: 5 * MINUTE,
  /** Wait after a failed poll, doubled for each one in a row. */
  retryMs: 2 * MINUTE,
  maxRetryMs: 30 * MINUTE,
  /** Shortest time between two polls, however many are requested. */
  minGapMs: MINUTE,
  /** The same after a failed poll, so that reconnecting doesn't undo the wait. */
  minGapAfterFailureMs: 5 * MINUTE,
  /** Between the locations of an account. */
  locationGapMs: 2_000,
  /** The websocket normally connects, and requests the first poll, before this. */
  startupMs: 10_000,
  /** Gives Homely time to start sending events, so that none fall between. */
  afterConnectMs: 3_000,
  /**
   * Reconnecting adds up to this much. When Homely restarts, every installation
   * loses its websocket, and gets it back, at about the same time.
   */
  reconnectSpreadMs: MINUTE,
  /** Lets Homely finish adding a new device. */
  afterEventMs: 30_000,
  /** Checks that an alarm state was the last one, and not followed by a lost one. */
  confirmAlarmMs: MINUTE,
} as const;

/** How often the same key can request a poll. */
const EVENT_REPEAT_MS = 60 * MINUTE;

export class Poller {
  private timer?: NodeJS.Timeout;
  private dueAt = Infinity;
  private startedAt = -Infinity;
  private notBefore = -Infinity;
  private gapMs: number = POLLING.minGapMs;
  private running = false;
  private failures = 0;
  private connected = false;
  private hasConnected = false;
  private readonly eventRequests = new Map<string, number>();

  /** @param poll fetches and publishes everything; rejects if that failed */
  constructor(
    private readonly poll: () => Promise<void>,
    private readonly offsetMs = 0
  ) {}

  /** The earliest time for a requested poll. */
  private earliest() {
    return Math.max(this.startedAt + this.gapMs, this.notBefore);
  }

  /** Poll after a delay, unless a poll is already due before that. */
  request(delayMs: number) {
    const dueAt = Math.max(
      monotonicNow() + delayMs + this.offsetMs,
      this.earliest()
    );
    if (dueAt >= this.dueAt) return;
    this.dueAt = dueAt;
    if (!this.running) this.arm();
  }

  /** Request a poll because of an event, but not often for the same key. */
  requestForEvent(key: string, repeatMs = EVENT_REPEAT_MS) {
    const now = monotonicNow();
    this.eventRequests.forEach((until, old) => {
      if (until <= now) this.eventRequests.delete(old);
    });
    // A running poll may have been answered before this event
    if (this.eventRequests.has(key) && !this.running) return;
    this.eventRequests.set(key, now + repeatMs);
    this.request(POLLING.afterEventMs);
  }

  socketConnected() {
    this.connected = true;
    this.notBefore = monotonicNow() + POLLING.afterConnectMs;
    if (this.dueAt < this.notBefore) this.dueAt = Infinity;
    // Changes made while the websocket was down are not sent again
    const spreadMs = this.hasConnected
      ? Math.random() * POLLING.reconnectSpreadMs
      : 0;
    this.hasConnected = true;
    this.request(POLLING.afterConnectMs + spreadMs);
  }

  socketDisconnected() {
    this.connected = false;
    this.request(withJitter(POLLING.disconnectedMs));
  }

  private arm() {
    clearTimeout(this.timer);
    this.timer = setTimeout(
      () => void this.run(),
      Math.max(0, this.dueAt - monotonicNow())
    );
  }

  private async run() {
    this.running = true;
    this.dueAt = Infinity;
    this.startedAt = monotonicNow();
    let delayMs: number;
    try {
      await this.poll();
      this.failures = 0;
      this.gapMs = POLLING.minGapMs;
      delayMs = withJitter(
        this.connected ? POLLING.connectedMs : POLLING.disconnectedMs
      );
    } catch (err) {
      delayMs = withRetryJitter(
        Math.min(POLLING.retryMs * 2 ** this.failures, POLLING.maxRetryMs)
      );
      this.failures++;
      this.gapMs = withRetryJitter(POLLING.minGapAfterFailureMs);
      logger.error(
        `Poll failed: ${errorSummary(err)}. Trying again within ${Math.ceil(
          delayMs / MINUTE
        )} min`
      );
    }
    this.running = false;
    // Something may have requested an earlier poll while this one was running
    this.dueAt = Math.min(
      Math.max(this.dueAt, this.earliest(), monotonicNow()),
      monotonicNow() + delayMs
    );
    this.arm();
  }
}

const pollers = new Map<string, Poller>();

export function addPoller(locationId: string, poll: () => Promise<void>) {
  const poller = new Poller(poll, pollers.size * POLLING.locationGapMs);
  pollers.set(locationId, poller);
  return poller;
}

export const allPollers = () => [...pollers.values()];

export const requestPoll = (locationId: string, delayMs: number) =>
  pollers.get(locationId)?.request(delayMs);

/** Request a poll of a location because an event shows that something is new. */
export const requestPollForEvent = (
  locationId: string,
  key: string,
  repeatMs?: number
) => pollers.get(locationId)?.requestForEvent(key, repeatMs);
