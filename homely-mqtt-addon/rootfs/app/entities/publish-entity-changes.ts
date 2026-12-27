import { logger } from '../utils/logger';
import { getValueByPath } from '../utils/get-value-by-path';
import { monotonicNow } from '../utils/clock';
import { mqttClient } from '../utils/mqtt';
import { InferCreationAttributes } from 'sequelize';
import { HomelyFeature } from '../db';
import { Device } from '../models/home';

/** When each state topic was last updated from the websocket. */
const liveUpdates = new Map<string, number>();

/** Remember that a topic was just updated from the websocket. */
export const markLive = (stateTopic: string) => {
  liveUpdates.set(stateTopic, monotonicNow());
};

/** True if the websocket has updated the topic since the poll was requested. */
export const isOutdated = (stateTopic: string, requestedAt: number) =>
  (liveUpdates.get(stateTopic) ?? -Infinity) >= requestedAt;

/** Devices that were offline in the last poll. */
const offlineDevices = new Set<string>();

export const isDeviceOffline = (deviceId: string) =>
  offlineDevices.has(deviceId);

export const publishOnline = (
  deviceId: string,
  availabilityTopic: string,
  online: boolean
) => {
  if (online) offlineDevices.delete(deviceId);
  else offlineDevices.add(deviceId);
  publish(availabilityTopic, online ? 'online' : 'offline');
};

/**
 * Publishes the state of all discovered devices to MQTT
 * @param discoveredDevices
 * @param devices
 * @param requestedAt `monotonicNow()` when the poll was sent
 */
export const publishEntityChanges = (
  discoveredDevices: Array<InferCreationAttributes<HomelyFeature>>,
  devices: Array<Device>,
  requestedAt: number
) => {
  for (const feature of discoveredDevices) {
    if (isOutdated(feature.state_topic, requestedAt)) continue;
    const device = devices.find((d) => d.id === feature.device_id);
    const value = getValueByPath(device?.features, feature.path);
    logger.debug(`Publishing state for ${feature.name}`);
    publishState(feature, value);
  }
  logger.info(`Poll done: published ${discoveredDevices.length} sensor states`);
};

/** Home Assistant shows a sensor with this payload as "unknown". */
const STATE_UNKNOWN = 'None';

const isPlain = (value: unknown) =>
  ['string', 'number', 'boolean'].includes(typeof value);

/** Publish the state of an entity. */
export const publishState = (
  feature: InferCreationAttributes<HomelyFeature>,
  value: unknown
) => {
  const usable =
    feature.format === 'boolean' ? typeof value === 'boolean' : isPlain(value);
  publish(
    feature.state_topic,
    feature.unknown_without_value && !usable ? STATE_UNKNOWN : value
  );
};

/**
 * Publishes a value to MQTT. Converts boolean values to ON/OFF to work out of the box with Home Assistant.
 * Anything that isn't a plain value is ignored; the API-change check reports it.
 * So is everything while the broker is away: the client would queue it, and send
 * old states, such as a triggered alarm, much later. Reconnecting starts a poll.
 * @param stateTopic
 * @param value
 */
export const publish = (stateTopic: string, value: unknown) => {
  if (!mqttClient.connected) return;
  if (!isPlain(value)) return;
  if (typeof value === 'boolean') {
    value = value ? 'ON' : 'OFF';
  }
  mqttClient.publish(stateTopic, String(value), {
    qos: 1,
    retain: true,
  });
};
