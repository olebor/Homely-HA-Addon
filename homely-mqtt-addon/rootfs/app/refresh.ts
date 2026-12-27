import { createDevices } from './entities/devices';
import { createEntitiesMqtt } from './entities/create-entities-mqtt';
import { alarmStateFromPoll } from './entities/alarm-panel';
import { discover, lockStatesWithoutValue } from './entities/discover';
import { gateway } from './entities/gateway';
import { getAndCreateEntities } from './entities/entities';
import {
  publishEntityChanges,
  publishOnline,
} from './entities/publish-entity-changes';
import { Device, Home } from './models/home';
import { checkHome } from './utils/api-changes';

const isText = (value: unknown) => typeof value === 'string' && value !== '';

/**
 * Publish everything in a response from the home endpoint.
 * @param homeData
 * @param requestedAt `monotonicNow()` when the request was sent
 * @param requestedLocationId the location that was asked for
 */
export async function updateAndCreateEntities(
  homeData: Home,
  requestedAt: number,
  requestedLocationId: string
) {
  checkHome(homeData);
  const locationId = isText(homeData?.locationId)
    ? homeData.locationId
    : requestedLocationId;
  // The topics and unique id of the panel are made from the serial number, so
  // without it we would create a second panel
  if (!isText(homeData?.gatewayserial)) {
    alarmStateFromPoll(
      locationId,
      undefined,
      homeData?.alarmState,
      requestedAt
    );
    throw new Error('Homely response has no gatewayserial');
  }

  // The alarm state goes first, so that nothing below can delay or stop it
  const { device: alarmDevice, feature: gatewayFeature } = gateway({
    ...homeData,
    locationId,
  });
  alarmStateFromPoll(
    locationId,
    gatewayFeature,
    homeData.alarmState,
    requestedAt
  );

  await createDevices([alarmDevice]);
  const devices = await createDevices(
    (Array.isArray(homeData.devices) ? homeData.devices : [])
      .filter((d) => isText(d?.id))
      .map((d) => ({ ...d, homeId: locationId }))
  );

  const discoveredDevices = discover({ ...homeData, devices });
  for (const dev of discoveredDevices) {
    // If Homely drops or renames the field, keep what we have
    if (typeof dev.online === 'boolean') {
      publishOnline(dev.device_id, dev.availability_topic, dev.online);
    }
  }
  await getAndCreateEntities(discoveredDevices, gatewayFeature);
  await createEntitiesMqtt();
  publishEntityChanges(
    [
      ...discoveredDevices,
      ...lockStatesWithoutValue(devices, discoveredDevices),
    ],
    devices,
    requestedAt
  );
}
