import { HomelyFeature } from '../db';
import {
  alarmSocketAlive,
  alarmStateFromSocket,
} from '../entities/alarm-panel';
import {
  isDeviceOffline,
  markLive,
  publishState,
} from '../entities/publish-entity-changes';
import { sensors } from '../sensors';
import {
  checkFields,
  checkState,
  reportApiChange,
  safeName,
} from '../utils/api-changes';
import { logger } from '../utils/logger';
import { requestPollForEvent } from './poller';

/** Homely can be slow to notice that a device is back. */
const ONLINE_REPEAT_MS = 10 * 60_000;

/**
 * Handle one event from the Homely websocket.
 * The payload is untyped on purpose: Homely can change it at any time.
 * @param event
 * @param socketLocationId the location the websocket was opened for
 */
export async function handleEvent(event: any, socketLocationId: string) {
  const data = event?.data;
  logger.debug(`Got ${safeName(event?.type)} event from homely ws-api`);
  switch (event?.type) {
    case 'device-state-changed': {
      checkFields('websocket device event', data, {
        deviceId: 'string',
        changes: 'array',
      });
      if (typeof data?.deviceId !== 'string' || !Array.isArray(data.changes)) {
        return;
      }
      alarmSocketAlive(socketLocationId);
      // Only a poll tells whether a device is online
      if (isDeviceOffline(data.deviceId)) {
        requestPollForEvent(
          socketLocationId,
          `${data.deviceId} online`,
          ONLINE_REPEAT_MS
        );
      }
      for (const change of data.changes) {
        await handleChange(data.deviceId, change, socketLocationId);
      }
      return;
    }
    case 'alarm-state-changed':
      checkFields('websocket alarm event', data, {
        locationId: 'string',
        state: 'string',
      });
      alarmStateFromSocket(data?.locationId, socketLocationId, data?.state);
      return;
    default:
      // It could be a new name for an alarm event
      requestPollForEvent(socketLocationId, 'unknown event');
      reportApiChange(
        `Unknown websocket event type "${safeName(event?.type)}"; it is ignored`
      );
  }
}

async function handleChange(
  deviceId: string,
  change: any,
  socketLocationId: string
) {
  checkFields('websocket state change', change, {
    feature: 'string',
    stateName: 'string',
  });
  if (
    typeof change?.feature !== 'string' ||
    typeof change.stateName !== 'string'
  ) {
    return;
  }
  const { feature: featureName, stateName, value } = change;
  checkState(featureName, stateName, value);

  const path = `${featureName}.states.${stateName}.value`;
  const feature = await HomelyFeature.findOne({
    where: { device_id: deviceId, path },
  });
  if (!feature) {
    // Unknown states are reported above. A known one gets its entity from a
    // poll, for example when a device has just been added.
    if (value != null && sensors.some((s) => s.path === path)) {
      requestPollForEvent(socketLocationId, `${deviceId} ${path}`);
    }
    logger.debug(
      `[WS] No entity for ${safeName(featureName)}.${safeName(stateName)}`
    );
    return;
  }
  // Anything else, such as the text of a lock event, could be private
  const loggable = typeof value === 'boolean' || feature.format === 'number';
  logger.info(
    `[WS] Updating state for ${feature.name}` +
      (loggable && typeof value !== 'object' && typeof value !== 'string'
        ? ` to ${value}`
        : '')
  );
  markLive(feature.state_topic);
  publishState(feature, value);
}
