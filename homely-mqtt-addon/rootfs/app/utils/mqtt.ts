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

/**
 * Take the login out of a url. The client would split it at the first colon,
 * also a `%3A`, but a user name can contain one, such as `vhost:user`. So split
 * at the last one, and prefer one that isn't encoded.
 * Throws an error if the encoding isn't valid.
 */
export const splitLogin = (fullUrl: string) => {
  // As the client does, for example when one was pasted along
  const url = fullUrl.replace(/[\t\r\n]/g, '');
  // The same part of the url as the client uses: a slash or ? ends it
  const [, scheme, login] = url.match(/^([^:/?#]+:\/\/)([^/\\?#]+)@/) ?? [];
  if (!login) return { url };
  const lastColon = /^(.+):(.+)$/;
  const decoded = decodeURIComponent(login);
  const [, username, password] =
    login.match(lastColon)?.map(decodeURIComponent) ??
    decoded.match(lastColon) ??
    [];
  return {
    url: scheme + url.slice(scheme.length + login.length + 1),
    // Without a password, the one from the options is used
    login: password ? { username, password } : { username: decoded },
  };
};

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
let hideErrors = false;

if (enabled) {
  try {
    const broker = splitLogin(url!);
    // With a / ? or # in the login, a part of it is taken for the host name,
    // and errors mention that
    hideErrors = broker.url.includes('@');
    mqttClient = connect(broker.url, { ...mqttOptions, ...broker.login });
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
mqttClient.on('error', (err) => {
  const { code } = err as { code?: unknown };
  // A number means that the broker answered, and that never mentions the host
  if (!hideErrors || typeof code === 'number') {
    return problem(errorSummary(err));
  }
  const reason = typeof code === 'string' ? `: ${code}` : '';
  problem(
    `Could not connect${reason}. If MQTT_HOST has a login, put it in MQTT_USER and MQTT_PASSWORD instead`
  );
});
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
