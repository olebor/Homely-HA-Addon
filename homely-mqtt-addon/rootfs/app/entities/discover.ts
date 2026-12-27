import { Device, Home } from '../models/home';
import { sensors } from '../sensors';
import lock from '../sensors/lock';
import { getValueByPath } from '../utils/get-value-by-path';
import { logger } from '../utils/logger';
import { HomelyFeature } from '../db';
import { SensorWithName } from '../sensors/model';
import { InferCreationAttributes } from 'sequelize';
import config from 'config';
import { Config } from '../models/config';

const configTopic =
  config.get<Config['mqtt']>('mqtt').topicPrefixes?.config ?? 'homeassistant';
const stateTopic =
  config.get<Config['mqtt']>('mqtt').topicPrefixes?.state ?? 'homely';

// Capitalizes the first letter of a string to make device-names more human-readable
export const capitalize = (s: string) =>
  s ? s.charAt(0).toUpperCase() + s.slice(1) : 'NOT_AVAILABLE';

type Entity = InferCreationAttributes<HomelyFeature> & { online: boolean };

const toEntity = (device: Device, s: SensorWithName<unknown>): Entity => {
  const device_class =
    s.deviceClass ?? (s.getDeviceClass ? s.getDeviceClass(device) : undefined);
  const topicBase = `${stateTopic}/${device.id}`;
  return {
    id: `${device.id}_${s.name}`,
    device_id: device.id,
    device_id_suffix: `${device.id}_${s.deviceSuffix ?? s.name}`,
    path: s.path,
    format: s.format,
    unit: s.unit,
    type: s.type,
    device_class,
    online: device.online,
    icon: s.icon,
    state_class: s.stateClass,
    entity_category: s.entityCategory,
    inverted: s.inverted,
    unknown_without_value: s.unknownWithoutValue,
    name: capitalize(s.name).replace(/_/g, ' '),
    config_topic: `${configTopic}/${s.type}/${device.id}/${s.name}/config`,
    availability_topic: `${topicBase}/online`,
    state_topic: `${topicBase}/${s.name}/state`,
  } as Entity;
};

/**
 * Iterates over all devices in a home and looks for matching sensors as defined in {@link sensors}
 * @returns an array of {@link HomelyFeature} that is used to create entities in Home Assistant
 * @param home
 */
export const discover = (home: Home): Array<Entity> =>
  home.devices.flatMap((device) =>
    discoverDevice(device).map((s) => toEntity(device, s))
  );

const lockSensors = lock.filter(
  (s) => s.unknownWithoutValue
) as unknown as Array<SensorWithName<unknown>>;
/** Devices with a `lock` or `report` feature. Only locks are known to have them. */
const locks = new Set<string>();

/**
 * The lock states that have no value in this poll. Their state topics can still
 * have an old one, also from before a restart, when no entity is known yet.
 */
export const lockStatesWithoutValue = (
  devices: Array<Device>,
  discovered: Array<Entity>
): Array<Entity> => {
  const hasValue = new Set(discovered.map((d) => d.id));
  return devices.flatMap((device) => {
    if (device.features?.lock || device.features?.report) locks.add(device.id);
    if (!locks.has(device.id)) return [];
    return lockSensors
      .map((s) => toEntity(device, s))
      .filter((entity) => !hasValue.has(entity.id));
  });
};

/**
 * Iterates over all sensors and looks for a match in the device features
 * @returns an array of {@link SensorWithName} that is used to create entities in Home Assistant
 * @param device
 */
export const discoverDevice = (device: Device) => {
  const { features } = device;
  return sensors
    .map((s) => {
      // The name decides the unique id, so don't guess it without a model
      if (!('name' in s) && typeof device.modelName !== 'string') return null;
      const hasValue = getValueByPath(features, s.path) ?? null;
      if (hasValue !== null) {
        logger.debug(`Matched ${device.id} on ${device.name} with ${s.path}`);
        let name: string;
        if ('name' in s) {
          name = s.name;
        } else {
          name = s.getName(device);
        }
        return {
          ...s,
          name,
        } as unknown as SensorWithName<unknown>;
      }
      return null;
    })
    .filter((n) => n !== null) as Array<SensorWithName<unknown>>;
};
