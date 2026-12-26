import dotenv from 'dotenv';
import config from 'config';
import { errorSummary, logger } from './utils/logger';
import { home, listenToSocket, locations } from './homely/api';
import { init } from './db/init';
import {
  addAlarmPanel,
  alarmPanelsOffline,
  alarmPollFailed,
} from './entities/alarm-panel';
import { panelTopics } from './entities/gateway';
import { scheduleJob } from 'node-schedule';
import { HomelyFeature } from './db';
import { mqttClient, stopMqtt } from './utils/mqtt';
import { retryWithBackoff, STARTUP_RETRY } from './utils/retry';
import { updateAndCreateEntities } from './refresh';

dotenv.config();

logger.info('Starting service');

for (const name of ['HOMELY_USER', 'HOMELY_PASSWORD']) {
  if (!process.env[name]) {
    logger.fatal(`${name} is not defined`);
    process.exit(1);
  }
}

/** Shortest time between extra polls after a websocket reconnect. */
const CATCH_UP_INTERVAL_MS = 60_000;

/** Fetch and publish everything for a location. */
async function refresh(locationId: string) {
  const requestedAt = Date.now();
  await updateAndCreateEntities(
    await home(locationId),
    requestedAt,
    locationId
  );
}

async function runLocation(locationId: string) {
  await retryWithBackoff(() => refresh(locationId), {
    ...STARTUP_RETRY,
    label: 'startup-home',
    isRetryable: () => true,
  });

  let polling = false;
  const poll = async () => {
    if (polling) return;
    polling = true;
    try {
      await refresh(locationId);
    } catch (err) {
      logger.error(
        `Poll failed; will retry on next schedule: ${errorSummary(err)}`
      );
      alarmPollFailed(locationId);
    } finally {
      polling = false;
    }
  };
  const schedule = config.get<string | undefined>('polling.schedule');
  scheduleJob(schedule ?? '*/30 * * * *', poll);

  // Changes made while the websocket was down are not sent again, so poll
  // whenever it connects
  let lastCatchUp = -Infinity;
  await listenToSocket(locationId, () => {
    if (Date.now() - lastCatchUp < CATCH_UP_INTERVAL_MS) return;
    lastCatchUp = Date.now();
    void poll();
  });
}

// Announce the discovery payloads again after a broker restart, in case it lost
// its retained messages. They are sent with the next poll.
let connectedBefore = false;
mqttClient.on('connect', () => {
  if (connectedBefore) {
    HomelyFeature.update({ published: false }, { where: {} }).catch((err) =>
      logger.error(`Could not reset entities: ${errorSummary(err)}`)
    );
  }
  connectedBefore = true;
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
      const found = await locations();
      if (!Array.isArray(found) || found.length === 0) {
        throw new Error('Homely returned no locations for this user');
      }
      return found;
    },
    { ...STARTUP_RETRY, label: 'startup-locations' }
  );
  logger.info(`Loaded ${homes.length} homes`);

  for (const { locationId, gatewayserial } of homes) {
    if (gatewayserial) addAlarmPanel(locationId, panelTopics(gatewayserial));
  }
  // Separately, so that a problem with one location doesn't affect the others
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
