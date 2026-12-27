import dotenv from 'dotenv';
import { checkLocations } from './utils/api-changes';
import { errorSummary, logger } from './utils/logger';
import { home, listenToSocket, locations } from './homely/api';
import { addPoller, allPollers, POLLING } from './homely/poller';
import { HomelyLocation } from './models/home';
import { init } from './db/init';
import {
  addAlarmLocation,
  addAlarmPanel,
  alarmPanelsOffline,
  alarmSocketConnected,
  alarmSocketDisconnected,
  restoreAlarmPanels,
} from './entities/alarm-panel';
import { panelTopics } from './entities/gateway';
import { HomelyFeature } from './db';
import { mqttClient, stopMqtt } from './utils/mqtt';
import { monotonicNow } from './utils/clock';
import { retryWithBackoff, STARTUP_RETRY } from './utils/retry';
import { updateAndCreateEntities } from './refresh';

dotenv.config({ quiet: true });

logger.info('Starting service');

for (const name of ['HOMELY_USER', 'HOMELY_PASSWORD']) {
  if (!process.env[name]) {
    logger.fatal(`${name} is not defined`);
    process.exit(1);
  }
}

async function runLocation(locationId: string) {
  const poller = addPoller(locationId, async () => {
    const requestedAt = monotonicNow();
    const homeData = await home(locationId);
    await updateAndCreateEntities(homeData, requestedAt, locationId);
  });
  poller.request(POLLING.startupMs);
  // Doesn't wait for a poll: the alarm state also works when polling doesn't
  await listenToSocket(
    locationId,
    () => {
      alarmSocketConnected(locationId);
      poller.socketConnected();
    },
    () => {
      alarmSocketDisconnected(locationId);
      poller.socketDisconnected();
    }
  );
}

// Nothing is published while the broker is away, and it may have lost what it
// had. So publish the alarm states we are sure of, and let a poll announce all
// entities again.
mqttClient.on('connect', async () => {
  restoreAlarmPanels();
  if (allPollers().length === 0) return;
  try {
    await HomelyFeature.update({ published: false }, { where: {} });
  } catch (err) {
    logger.error(`Could not reset entities: ${errorSummary(err)}`);
  }
  allPollers().forEach((poller) => poller.request(0));
});

let stopping = false;
const stop = () => {
  if (stopping) return;
  stopping = true;
  logger.info('Stopping service');
  setTimeout(() => process.exit(0), 3_000);
  alarmPanelsOffline();
  void stopMqtt().then(() => process.exit(0));
};
process.on('SIGTERM', stop);
process.on('SIGINT', stop);

async function main() {
  await init();

  const homes = await retryWithBackoff(
    async () => {
      const found: unknown = await locations();
      checkLocations(found);
      const all: Array<HomelyLocation | null> = Array.isArray(found)
        ? found
        : [];
      // Old alarm states are not valid until the first poll of each location
      for (const location of all) {
        const serial: unknown = location?.gatewayserial;
        if (typeof serial === 'string' && serial) {
          addAlarmPanel(String(location?.locationId), panelTopics(serial));
        }
      }
      const usable = all.filter(
        (l): l is HomelyLocation => typeof l?.locationId === 'string'
      );
      if (usable.length === 0) {
        throw new Error('Homely returned no usable locations for this user');
      }
      return usable;
    },
    { ...STARTUP_RETRY, label: 'startup-locations' }
  );
  logger.info(`Loaded ${homes.length} homes`);

  // Separately, so that a problem with one location doesn't affect the others
  homes.forEach(({ locationId }) => addAlarmLocation(locationId));
  for (const { locationId } of homes) {
    runLocation(locationId).catch((err) =>
      logger.error(`A location stopped working: ${errorSummary(err)}`)
    );
  }
}

main().catch((err) => {
  logger.fatal(`Could not start: ${errorSummary(err)}`);
  // Give the logger, which runs in a worker thread, time to write this
  setTimeout(() => process.exit(1), 500);
});
