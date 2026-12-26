import { HomelyFeature } from '../db';
import { BRIDGE_STATUS, mqttClient } from '../utils/mqtt';
import { errorSummary, logger } from '../utils/logger';
import config from 'config';
import { Config } from '../models/config';

const prefix = config.get<Config['mqtt']>('mqtt').entityPrefix;

/**
 * Build the Home Assistant discovery payload for an entity.
 */
export const discoveryPayload = (d: HomelyFeature) => {
  const homelyDevice = d.device!.toJSON();
  const device = {
    ids: [homelyDevice.id],
    name: homelyDevice.name,
    sw_version: 1,
    model: homelyDevice.modelName,
    manufacturer: 'Homely',
    hw_version: 1,
    suggested_area: homelyDevice.location,
  };
  const {
    unique_id,
    name,
    device_class,
    unit_of_measurement,
    state_class,
    command_topic,
    config_topic,
    availability_topic,
    state_topic,
    entity_category,
    type,
  } = d.toJSON();
  const mqttPayload: Record<string, unknown> = {
    device,
    unique_id,
    name: `${prefix ? `${prefix} ` : ''}${name}`,
    device_class,
    unit_of_measurement,
    state_class,
    command_topic,
    config_topic,
    availability_topic,
    state_topic,
    entity_category,
  };
  // HA's binary_sensor `lock` device_class uses ON=unlocked, OFF=locked —
  // inverted from our publish() which maps boolean true->'ON'. Remap here so
  // Homely `locked=true` (published as 'ON') registers as HA "off" = locked.
  if (device_class === 'lock') {
    mqttPayload.payload_on = 'OFF';
    mqttPayload.payload_off = 'ON';
  }
  if (type === 'alarm_control_panel') {
    // Status only: without this Home Assistant shows arm buttons that do nothing.
    // It still requires a command_topic.
    mqttPayload.supported_features = [];
    // Also unavailable while the bridge itself is stopped or has crashed, so
    // that the last alarm state doesn't look current.
    delete mqttPayload.availability_topic;
    mqttPayload.availability = [{ topic: availability_topic }, BRIDGE_STATUS];
    mqttPayload.availability_mode = 'all';
  }
  return mqttPayload;
};

/**
 * Publishes all entities where published is false to mqtt, and marks them as published.
 */
export const createEntitiesMqtt = async () => {
  const newFeatures = await HomelyFeature.findAll({
    where: { published: false },
    include: {
      all: true,
    },
  });
  for await (const { value: d, done } of staggerEntities(newFeatures)) {
    if (done || !mqttClient.connected) break;
    const mqttPayload = discoveryPayload(d);
    logger.debug(`Creating home assistant entity:
      
      ${JSON.stringify(mqttPayload, null, 2)}`);
    mqttClient.publish(
      d.config_topic,
      JSON.stringify(mqttPayload),
      {
        qos: 1,
        retain: true,
      },
      async (err) => {
        if (err) {
          logger.error(`Could not publish ${d.name}: ${errorSummary(err)}`);
          return;
        }
        d.setDataValue('published', true);
        try {
          await d.save();
          logger.debug(`Marked ${d.name} as published`);
        } catch {
          logger.error(`Failed to mark ${d.name} as published`);
        }
      }
    );
  }
};

type ReturnStagger<T> =
  | {
      value: T;
      done: false;
    }
  | {
      value: null;
      done: true;
    };

async function* staggerEntities<T>(
  entities: Array<T>
): AsyncIterable<ReturnStagger<T>> {
  for (const entity of entities) {
    yield { value: entity, done: false };
    await new Promise<void>((r) => setTimeout(() => r(), 50));
  }
  yield {
    value: null,
    done: true,
  };
}
