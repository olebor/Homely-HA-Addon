import { createDevices } from './entities/devices';
import { createEntitiesMqtt } from './entities/create-entities-mqtt';
import { alarmStateFromPoll } from './entities/alarm-panel';
import { discover } from './entities/discover';
import { gateway } from './entities/gateway';
import { getAndCreateEntities } from './entities/entities';
import {
  publish,
  publishEntityChanges,
} from './entities/publish-entity-changes';
import { Device, Home } from './models/home';
import { checkHome } from './utils/api-changes';

const isText = (value: unknown) => typeof value === 'string' && value !== '';

/**
 * Publish everything in a response from the home endpoint.
 * @param homeData
 * @param requestedAt when the request was sent
 */
export async function updateAndCreateEntities(
  homeData: Home,
  requestedAt: number
) {
  checkHome(homeData);
  // Topics and unique ids are made from these, so without them we would create
  // a second alarm panel
  if (!isText(homeData?.locationId) || !isText(homeData.gatewayserial)) {
    throw new Error('Homely response has no locationId or gatewayserial');
  }

  // The alarm state goes first, so that nothing below can delay or stop it
  const { device: alarmDevice, feature: gatewayFeature } = gateway(homeData);
  alarmStateFromPoll(
    homeData.locationId,
    gatewayFeature,
    homeData.alarmState,
    requestedAt
  );

  const devices: Array<Device> = (
    Array.isArray(homeData.devices) ? homeData.devices : []
  )
    .filter((d) => isText(d?.id))
    .map((d) => ({ ...d, homeId: homeData.locationId }));
  await createDevices([alarmDevice, ...devices]);

  const discoveredDevices = discover({ ...homeData, devices });
  for (const dev of discoveredDevices) {
    // If Homely drops or renames the field, keep what we have
    if (typeof dev.online === 'boolean') {
      publish(dev.availability_topic, dev.online ? 'online' : 'offline');
    }
  }
  await getAndCreateEntities(discoveredDevices, gatewayFeature);
  await createEntitiesMqtt();
  publishEntityChanges(discoveredDevices, devices, requestedAt);
}
