import dotenv from 'dotenv';
import config from 'config';
import { checkLocations } from './utils/api-changes';
import { errorSummary, logger } from './utils/logger';
import { home, listenToSocket, locations } from './homely/api';
import { HomelyLocation } from './models/home';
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
import { firstOfBurst, monotonicNow, onSystemTimeSet } from './utils/clock';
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

type Poll = () => Promise<boolean>;
const polls: Poll[] = [];

/**
 * Create a function that fetches and publishes everything for a location, and
 * returns whether that worked. If it is called while already running, it runs
 * once more afterwards, because the running one may have missed something.
 */
function createPoll(locationId: string): Poll {
  let running = false;
  let again = false;
  return async () => {
    again = true;
    if (running) return true;
    running = true;
    let ok = false;
    while (again) {
      again = false;
      const requestedAt = monotonicNow();
      try {
        const homeData = await home(locationId);
        await updateAndCreateEntities(homeData, requestedAt, locationId);
        ok = true;
      } catch (err) {
        ok = false;
        logger.error(`Poll failed: ${errorSummary(err)}`);
        alarmPollFailed(locationId);
      }
    }
    running = false;
    return ok;
  };
}

async function runLocation(locationId: string) {
  const poll = createPoll(locationId);
  polls.push(poll);
  await retryWithBackoff(
    async () => {
      if (!(await poll())) throw new Error('First poll failed');
    },
    { ...STARTUP_RETRY, label: 'startup-home' }
  );
  const schedule = config.get<string | undefined>('polling.schedule');
  const cron = schedule ?? '*/30 * * * *';
  const job = scheduleJob(
    cron,
    firstOfBurst(() => void poll())
  );
  // Otherwise nothing is polled until the clock is back where it was
  onSystemTimeSet(() => {
    job.reschedule(cron);
    void poll();
  });
  // Changes made while the websocket was down are not sent again
  await listenToSocket(locationId, () => void poll());
}

// Nothing is published while the broker is away, and it may have lost what it
// had. So start over: old alarm states aren't valid until the poll is done, and
// all entities are announced again.
mqttClient.on('connect', async () => {
  alarmPanelsOffline();
  if (polls.length === 0) return;
  try {
    await HomelyFeature.update({ published: false }, { where: {} });
  } catch (err) {
    logger.error(`Could not reset entities: ${errorSummary(err)}`);
  }
  polls.forEach((poll) => void poll());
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
