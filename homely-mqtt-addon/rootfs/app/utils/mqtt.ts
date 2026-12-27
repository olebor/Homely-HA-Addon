import {
  connect,
  DoneCallback,
  IClientOptions,
  IClientPublishOptions,
  MqttClient,
} from 'mqtt';
import { monotonicNow } from './clock';
import { errorSummary, logger } from './logger';
import dotenv from 'dotenv';
import config from 'config';
import { Config } from '../models/config';

dotenv.config({ quiet: true });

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
  // The broker can refuse a login for a while, for example when it starts
  // before Home Assistant does. The client would stop trying after that.
  reconnectOnConnackError: true,
  will: {
    topic: BRIDGE_STATUS.topic,
    payload: Buffer.from(BRIDGE_STATUS.payload_not_available),
    qos: 1,
    retain: true,
  },
};

let mqttClient: MqttClient;

if (enabled) {
  try {
    mqttClient = connect(url!, mqttOptions);
  } catch {
    // The error can contain the url, and that can have a password in it
    logger.fatal('MQTT_HOST or MQTT_PORT is not valid');
    process.exit(1);
  }
} else {
  // A mock instance of mqttClient for testing without sending any messages
  mqttClient = {
    connected: true,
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
    removeAllListeners: () => mqttClient,
    end: (_force: boolean, _opts: object, callback?: DoneCallback) =>
      callback?.(),
  } as unknown as MqttClient;
}

let ready = false;

const publishStatus = (payload: string) => {
  if (!mqttClient.connected) return;
  mqttClient.publish(BRIDGE_STATUS.topic, payload, { qos: 1, retain: true });
};

/**
 * Announce that the bridge is running. Called whenever a fresh alarm state has
 * been published: before that, the retained one is from earlier.
 */
export const bridgeReady = () => {
  ready = mqttClient.connected;
  publishStatus(BRIDGE_STATUS.payload_available);
};

/** Announce that the bridge is stopping, and disconnect. */
export const stopMqtt = () =>
  new Promise<void>((resolve) => {
    mqttClient.removeAllListeners('close');
    publishStatus(BRIDGE_STATUS.payload_not_available);
    mqttClient.end(false, {}, () => resolve());
  });

// The client retries every second, so each problem is logged once an hour at most
const PROBLEM_INTERVAL_MS = 60 * 60 * 1000;
const loggedAt = new Map<string, number>();
let announceConnection = true;
const problem = (message: string) => {
  const last = loggedAt.get(message) ?? -Infinity;
  if (monotonicNow() - last < PROBLEM_INTERVAL_MS) return;
  loggedAt.set(message, monotonicNow());
  announceConnection = true;
  logger.warn(`[MQTT] ${message}`);
};
mqttClient.on('error', (err) => problem(errorSummary(err)));
mqttClient.on('close', () => {
  ready = false;
  // Forget unconfirmed messages. They would be sent again after reconnecting,
  // and by then a triggered alarm, for example, can be over.
  Object.keys(mqttClient.outgoing ?? {}).forEach((id) =>
    mqttClient.removeOutgoingMessage(Number(id))
  );
  problem('Not connected to the broker; retrying');
});
mqttClient.on('connect', () => {
  if (announceConnection) logger.info('[MQTT] Connected to the broker');
  announceConnection = false;
  // The last will may not have been sent, for example after a power cut
  if (!ready) publishStatus(BRIDGE_STATUS.payload_not_available);
});

export { mqttClient };
