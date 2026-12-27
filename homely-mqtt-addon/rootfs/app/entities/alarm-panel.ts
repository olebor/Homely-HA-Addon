import { POLLING, requestPoll } from '../homely/poller';
import { toHomeAssistantAlarmState } from '../models/alarm-state';
import { reportApiChange, safeName } from '../utils/api-changes';
import { monotonicNow } from '../utils/clock';
import { logger } from '../utils/logger';
import { bridgeReady } from '../utils/mqtt';
import { publish } from './publish-entity-changes';

type Panel = { state_topic: string; availability_topic: string };

/** Home Assistant's MQTT alarm panel shows this payload as "unknown". */
const STATE_UNKNOWN = 'None';
const MINUTE = 60_000;
/** How long to trust the alarm state when changes to it could be missed. */
const UNCONFIRMED_MS = 15 * MINUTE;
/**
 * How long to trust it while the websocket is connected but silent, and no poll
 * succeeds. Any event shows that Homely still sends them.
 */
const SILENT_MS = 120 * MINUTE;
/** How long other events can keep up the trust, in case an alarm event is lost. */
const MAX_TRUST_MS = 24 * 60 * MINUTE;

type Trust = {
  /** When the websocket connected, or undefined while it is down. */
  connectedAt?: number;
  /** The alarm state has been received since the websocket connected. */
  live: boolean;
  /** The last alarm state from Homely. */
  raw?: unknown;
  /** When the last websocket event with an alarm state arrived. */
  eventAt: number;
  /** When a poll or an event last told the alarm state. */
  confirmedAt: number;
  timer?: NodeJS.Timeout;
};

const panels = new Map<string, Panel>();
const trusts = new Map<string, Trust>();
const lastLogged = new Map<string, string>();

function trustOf(locationId: string) {
  const trust = trusts.get(locationId) ?? {
    live: false,
    eventAt: -Infinity,
    confirmedAt: -Infinity,
  };
  trusts.set(locationId, trust);
  return trust;
}

/** (Re)start the time after which the panel becomes unavailable. */
function startCountdown(locationId: string) {
  const trust = trustOf(locationId);
  clearTimeout(trust.timer);
  const maxMs = trust.confirmedAt + MAX_TRUST_MS - monotonicNow();
  trust.timer = setTimeout(
    () => {
      trust.live = false;
      trust.timer = undefined;
      const panel = panels.get(locationId);
      if (!panel) return;
      logger.warn(
        'The alarm state could not be confirmed; the alarm panel is shown as unavailable until Homely sends it again'
      );
      publish(panel.availability_topic, 'offline');
    },
    Math.min(trust.live ? SILENT_MS : UNCONFIRMED_MS, maxMs)
  ).unref();
}

/**
 * The alarm state is known.
 * @param locationId
 * @param knownAt `monotonicNow()` when it was certainly the current one
 */
function confirmAlarmState(locationId: string, knownAt: number) {
  const trust = trustOf(locationId);
  if (trust.connectedAt !== undefined && knownAt >= trust.connectedAt) {
    trust.live = true;
  }
  trust.confirmedAt = monotonicNow();
  startCountdown(locationId);
}

/** Register a location, so that its events are not taken for another's. */
export const addAlarmLocation = (locationId: string) =>
  void trustOf(locationId);

/** The websocket of a location connected. Changes may have been missed. */
export function alarmSocketConnected(locationId: string) {
  const trust = trustOf(locationId);
  trust.connectedAt = monotonicNow();
  trust.live = false;
}

export function alarmSocketDisconnected(locationId: string) {
  const trust = trustOf(locationId);
  const wasLive = trust.live;
  trust.connectedAt = undefined;
  trust.live = false;
  // Otherwise the countdown is already running
  if (wasLive) startCountdown(locationId);
}

/** Any event arrived, so Homely would also have sent a new alarm state. */
export function alarmSocketAlive(locationId: string) {
  if (trusts.get(locationId)?.live) startCountdown(locationId);
}

/**
 * Publish an alarm state. A state the bridge doesn't know makes the panel
 * unavailable, and clears the retained state, so that an old "disarmed" can
 * never look current.
 */
function publishAlarmState(locationId: string, panel: Panel, raw: unknown) {
  const state = toHomeAssistantAlarmState(raw);
  if (state) {
    publish(panel.state_topic, state);
    publish(panel.availability_topic, 'online');
  } else {
    publish(panel.availability_topic, 'offline');
    publish(panel.state_topic, STATE_UNKNOWN);
  }
  trustOf(locationId).raw = raw;
  bridgeReady();

  const name = safeName(raw);
  if (lastLogged.get(locationId) !== name) {
    lastLogged.set(locationId, name);
    logger.info(
      `Alarm state from Homely: ${name} -> ${state ?? 'unavailable'}`
    );
  }
  if (!state) {
    reportApiChange(
      `Unknown alarm state "${name}"; the alarm panel is shown as unavailable until a known state arrives`
    );
  }
}

/**
 * Register the panel of a location that hasn't been polled yet. It is marked
 * unavailable, because its retained state is from an earlier run.
 */
export function addAlarmPanel(locationId: string, panel: Panel) {
  addAlarmLocation(locationId);
  panels.set(locationId, panel);
  publish(panel.availability_topic, 'offline');
}

/**
 * Alarm state from a poll.
 * @param locationId
 * @param panel undefined to use the one already known for the location, if any
 * @param raw
 * @param requestedAt `monotonicNow()` when the request was sent
 */
export function alarmStateFromPoll(
  locationId: string,
  panel: Panel | undefined,
  raw: unknown,
  requestedAt: number
) {
  panel ??= panels.get(locationId);
  if (!panel) return;
  const previous = panels.get(locationId);
  if (previous && previous.state_topic !== panel.state_topic) {
    // The gateway has been replaced, so nothing will update the old panel
    publish(previous.availability_topic, 'offline');
  }
  panels.set(locationId, panel);
  const trust = trustOf(locationId);
  if (trust.eventAt >= requestedAt) {
    logger.debug('Skipping polled alarm state; the websocket has a newer one');
    // The panel can be new, and not have it yet
    publishAlarmState(locationId, panel, trust.raw);
    return;
  }
  if (
    trust.live &&
    toHomeAssistantAlarmState(raw) !== toHomeAssistantAlarmState(trust.raw)
  ) {
    // Either an event was lost, or this response is behind
    requestPoll(locationId, POLLING.confirmAlarmMs);
  }
  publishAlarmState(locationId, panel, raw);
  confirmAlarmState(locationId, requestedAt);
}

/**
 * Alarm state from the websocket.
 * @param eventLocationId the location named in the event
 * @param socketLocationId the location the websocket was opened for, used if
 * the event doesn't name one we know
 * @param raw
 */
export function alarmStateFromSocket(
  eventLocationId: unknown,
  socketLocationId: string,
  raw: unknown
) {
  let locationId = socketLocationId;
  if (typeof eventLocationId === 'string' && trusts.has(eventLocationId)) {
    locationId = eventLocationId;
  } else {
    reportApiChange('Websocket alarm event has no known location');
  }
  const trust = trustOf(locationId);
  trust.eventAt = monotonicNow();
  trust.raw = raw;
  const panel = panels.get(locationId);
  if (panel) publishAlarmState(locationId, panel, raw);
  confirmAlarmState(locationId, trust.eventAt);
  requestPoll(locationId, POLLING.confirmAlarmMs);
}

/** Mark every panel unavailable, until its next alarm state. */
export function alarmPanelsOffline() {
  panels.forEach((panel) => publish(panel.availability_topic, 'offline'));
}

/**
 * Publish the alarm states again after the broker has been away. Those that
 * could have changed without us knowing are unavailable until the next poll.
 */
export function restoreAlarmPanels() {
  panels.forEach((panel, locationId) => {
    const trust = trusts.get(locationId);
    if (trust?.live) publishAlarmState(locationId, panel, trust.raw);
    else publish(panel.availability_topic, 'offline');
  });
}
