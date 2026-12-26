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
const lastRaw = new Map<string, unknown>();

/**
 * Publish an alarm state. A state the bridge doesn't know makes the panel
 * unavailable, and clears the retained state, so that an old "disarmed" can
 * never look current.
 */
function publishAlarmState(locationId: string, panel: Panel, raw: unknown) {
  const state = toHomeAssistantAlarmState(raw);
  if (!lastRaw.has(locationId) || lastRaw.get(locationId) !== raw) {
    lastRaw.set(locationId, raw);
    logger.info(
      `Alarm state from Homely: ${safeName(raw)} -> ${state ?? 'unavailable'}`
    );
  }
  if (state) {
    publish(panel.state_topic, state);
    publish(panel.availability_topic, 'online');
  } else {
    reportApiChange(
      `alarm:${raw}`,
      `Unknown alarm state "${safeName(raw)}"; the alarm panel is shown as unavailable until a known state arrives`
    );
    publish(panel.availability_topic, 'offline');
    publish(panel.state_topic, STATE_UNKNOWN);
  }
  failedPolls.set(locationId, 0);
  bridgeReady();
}

/** Alarm state from a poll whose request was sent at `requestedAt`. */
export function alarmStateFromPoll(
  locationId: string,
  panel: Panel,
  raw: unknown,
  requestedAt: number
) {
  panels.set(locationId, panel);
  if (isOutdated(panel.state_topic, requestedAt)) {
    logger.debug('Skipping polled alarm state; the websocket has a newer one');
    failedPolls.set(locationId, 0);
    return;
  }
  publishAlarmState(locationId, panel, raw);
}

/** Alarm state from the websocket. */
export function alarmStateFromSocket(locationId: string, raw: unknown) {
  const panel = panels.get(locationId);
  if (!panel) {
    logger.warn('[WS] Alarm state received for a location without a gateway');
    return;
  }
  markLive(panel.state_topic);
  publishAlarmState(locationId, panel, raw);
}

/** Mark every panel unavailable, for when the bridge is stopping. */
export function alarmPanelsOffline() {
  panels.forEach((panel) => publish(panel.availability_topic, 'offline'));
}

/** Count a failed poll, and stop showing the old alarm state after a few. */
export function alarmPollFailed(locationId: string) {
  const failed = (failedPolls.get(locationId) ?? 0) + 1;
  failedPolls.set(locationId, failed);
  const panel = panels.get(locationId);
  if (panel && failed === MAX_FAILED_POLLS) {
    logger.warn(
      `${failed} polls in a row have failed; the alarm panel is shown as unavailable until Homely answers again`
    );
    publish(panel.availability_topic, 'offline');
  }
}
