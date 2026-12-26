import { connect, IClientOptions, MqttClient } from 'mqtt';
import { errorSummary, logger } from './logger';
import dotenv from 'dotenv';
import config from 'config';
import { Config } from '../models/config';
import { DoneCallback } from 'mqtt/src/lib/shared';
import { IClientPublishOptions } from 'mqtt/src/lib/client';

dotenv.config();

const mqttConfig = config.get<Config['mqtt']>('mqtt');

/** Accepts a plain host name, or a full url such as mqtts://host:8883 */
export const brokerUrl = (host: string | undefined, port?: string) =>
  !host || host.includes('://') ? host : `mqtt://${host}:${port || '1883'}`;

const url = brokerUrl(
  process.env.MQTT_HOST || mqttConfig.host,
  process.env.MQTT_PORT
);

const enabled = mqttConfig.enabled ?? true;

if (enabled && !url) {
  logger.fatal('MQTT_HOST is not defined');
  process.exit(1);
}

/**
 * Tells whether the bridge is running. Has the format of an entry in Home
 * Assistant's `availability` list.
 */
export const BRIDGE_STATUS = {
  topic: 'homely/notice',
  payload_available: 'Homely is online',
  payload_not_available: 'Homely is offline',
};

const mqttOptions: IClientOptions = {
  username: process.env.MQTT_USER ?? mqttConfig.user,
  password: process.env.MQTT_PASSWORD,
  log: (args) => logger.debug(args),
  will: {
    topic: BRIDGE_STATUS.topic,
    payload: Buffer.from(BRIDGE_STATUS.payload_not_available),
    qos: 1,
    retain: true,
  },
};

let mqttClient: MqttClient;

if (enabled) {
  mqttClient = connect(url!, mqttOptions);
} else {
  // A mock instance of mqttClient for testing without sending any messages
  mqttClient = {
    publish: (
      topic: string,
      message: string | Buffer,
      opts?: IClientPublishOptions,
      callback?: DoneCallback
    ) => {
      let msg: object | string;
      try {
        msg = JSON.parse(message.toString());
      } catch {
        msg = message?.toString() ?? '';
      }
      logger.info({
        topic,
        message: msg,
        opts,
        callback,
      });
    },
    on: () => mqttClient,
    end: (_force: boolean, _opts: object, callback?: DoneCallback) =>
      callback?.(),
  } as unknown as MqttClient;
}

let ready = false;
let stopping = false;

const publishStatus = (payload: string) =>
  mqttClient.publish(BRIDGE_STATUS.topic, payload, { qos: 1, retain: true });

/**
 * Announce that the bridge is running. Called whenever a fresh alarm state has
 * been published: before that, the retained one is from an earlier run.
 */
export const bridgeReady = () => {
  ready = true;
  publishStatus(BRIDGE_STATUS.payload_available);
};

/** Announce that the bridge is stopping, and disconnect. */
export const stopMqtt = () =>
  new Promise<void>((resolve) => {
    stopping = true;
    publishStatus(BRIDGE_STATUS.payload_not_available);
    mqttClient.end(false, {}, () => resolve());
  });

// Log problems when they change, not on every reconnect attempt
let lastProblem: string | undefined;
const problem = (message: string) => {
  if (message !== lastProblem) logger.warn(`[MQTT] ${message}`);
  lastProblem = message;
};
mqttClient.on('error', (err) => problem(errorSummary(err)));
mqttClient.on('close', () => {
  if (!lastProblem && !stopping)
    problem('Not connected to the broker; retrying');
});
mqttClient.on('connect', () => {
  lastProblem = undefined;
  logger.info('[MQTT] Connected to the broker');
  if (ready) publishStatus(BRIDGE_STATUS.payload_available);
});

export { mqttClient };
