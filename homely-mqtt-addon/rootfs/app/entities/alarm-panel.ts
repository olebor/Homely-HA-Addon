import { toHomeAssistantAlarmState } from '../models/alarm-state';
import { reportApiChange, safeName } from '../utils/api-changes';
import { logger } from '../utils/logger';
import { bridgeReady } from '../utils/mqtt';
import { isOutdated, markLive, publish } from './publish-entity-changes';

type Panel = { state_topic: string; availability_topic: string };

/** Home Assistant's MQTT alarm panel shows this payload as "unknown". */
const STATE_UNKNOWN = 'None';
/** After this many failed polls in a row the last alarm state is not trusted. */
const MAX_FAILED_POLLS = 3;

const panels = new Map<string, Panel>();
const failedPolls = new Map<string, number>();
const lastLogged = new Map<string, string>();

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
  failedPolls.set(locationId, 0);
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
  if (isOutdated(panel.state_topic, requestedAt)) {
    logger.debug('Skipping polled alarm state; the websocket has a newer one');
    failedPolls.set(locationId, 0);
    return;
  }
  publishAlarmState(locationId, panel, raw);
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
  if (typeof eventLocationId === 'string' && panels.has(eventLocationId)) {
    locationId = eventLocationId;
  } else {
    reportApiChange('Websocket alarm event has no known location');
  }
  const panel = panels.get(locationId);
  if (!panel) return;
  markLive(panel.state_topic);
  publishAlarmState(locationId, panel, raw);
}

/** Mark every panel unavailable, until its next alarm state. */
export function alarmPanelsOffline() {
  panels.forEach((panel) => publish(panel.availability_topic, 'offline'));
}

/** Count a failed poll, and stop showing the old alarm state after a few. */
export function alarmPollFailed(locationId: string) {
  const failed = (failedPolls.get(locationId) ?? 0) + 1;
  failedPolls.set(locationId, failed);
  const panel = panels.get(locationId);
  if (panel && failed >= MAX_FAILED_POLLS) {
    if (failed === MAX_FAILED_POLLS) {
      logger.warn(
        `${failed} polls in a row have failed; the alarm panel is shown as unavailable until Homely answers again`
      );
    }
    publish(panel.availability_topic, 'offline');
  }
}
