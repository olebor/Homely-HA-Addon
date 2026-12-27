import fetch from 'node-fetch';
import { Home, HomelyLocation } from '../models/home';
import io from 'socket.io-client';
import { authenticator } from './auth';
import { handleEvent } from './handle-event';
import { agent, HTTP_TIMEOUT_MS, readJson } from './http';
import { requestPollForEvent } from './poller';
import { reportApiChange, safeName } from '../utils/api-changes';
import { monotonicNow } from '../utils/clock';
import { errorSummary, logger } from '../utils/logger';
import { sleep, WS_RETRY, withRetryJitter } from '../utils/retry';
import config from 'config';
import { Config } from '../models/config';

const host = config.get<Config['homely']['host']>('homely.host');
const uri = `https://${host}/homely`;
const wsUri = `wss://${host}`;

const CONNECT_TIMEOUT_MS = 20_000;

/** Authenticated GET. A rejected token is replaced once before giving up. */
async function get<T>(path: string, label: string): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    const token = await authenticator.getToken();
    const res = await fetch(`${uri}${path}`, {
      headers: { Authorization: `Bearer ${token.access_token}` },
      timeout: HTTP_TIMEOUT_MS,
      agent,
    });
    if ([401, 403].includes(res.status) && attempt === 1) {
      authenticator.invalidate(token);
      continue;
    }
    if (res.status >= 400) {
      // The body can contain user and location ids, so it is left out
      throw new Error(
        `Homely ${label} request failed with status ${res.status}`
      );
    }
    return await readJson<T>(res, label);
  }
}

/**
 * Get all locations for the authenticated user.
 */
export const locations = () =>
  get<Array<HomelyLocation>>('/locations', 'locations');

/**
 * Get all details for a location, including devices & sensor states.
 * @param locationId
 */
export const home = (locationId: string) =>
  get<Home>(`/home/${locationId}`, 'home');

/**
 * Guard against messages the socket.io client itself can't handle. It throws on
 * some of them where nothing can catch it, which would stop the process.
 * Also reports messages sent under another name than `event`.
 */
function guardMessages(socket: SocketIOClient.Socket, locationId: string) {
  const { engine } = socket.io as unknown as {
    engine: {
      onPacket: (packet: unknown) => void;
      onError: (err: Error) => void;
    };
  };
  const onPacket = engine.onPacket;
  engine.onPacket = function (packet) {
    try {
      onPacket.call(this, packet);
    } catch {
      this.onError(new Error('message that could not be read'));
    }
  };

  const internal = socket as unknown as {
    onevent: (packet: { data?: unknown[] }) => void;
  };
  const onevent = internal.onevent;
  internal.onevent = function (packet) {
    const name = packet.data?.[0];
    if (name !== 'event') {
      requestPollForEvent(locationId, 'unknown message');
      reportApiChange(
        `Unknown websocket message "${safeName(name)}"; it is ignored`
      );
      return;
    }
    onevent.call(this, packet);
  };
}

/**
 * Opens a single websocket connection. Resolves once it is connected, with a
 * promise that settles when that connection is lost. Rejects if it can't connect.
 */
async function connectOnce(
  locationId: string
): Promise<{ closed: Promise<string> }> {
  const token = await authenticator.getToken();
  const socket = io(
    `${wsUri}?locationId=${locationId}&token=Bearer ${token.access_token}`,
    {
      forceNew: true,
      reconnection: false,
      transports: ['websocket'],
      autoConnect: true,
      // Use `ws`, not the WebSocket built into newer Node, which can leave a
      // connection open forever when Homely stops answering
      forceNode: true,
      timeout: CONNECT_TIMEOUT_MS,
      transportOptions: {
        polling: {
          extraHeaders: {
            Authorization: `Bearer ${token.access_token}`,
          },
        },
      },
    } as SocketIOClient.ConnectOpts
  );
  guardMessages(socket, locationId);

  // One at a time, so that quick on/off changes are published in order
  let queue = Promise.resolve();
  socket.on('event', (data: unknown) => {
    queue = queue
      .then(() => handleEvent(data, locationId))
      .catch((err) =>
        logger.error(`[WS] Could not handle event: ${errorSummary(err)}`)
      );
  });

  return new Promise((resolve, reject) => {
    let connected = false;
    let onClosed: (reason: string) => void;
    const closed = new Promise<string>((r) => (onClosed = r));

    const fail = (reason: string) => {
      if (connected) return;
      clearTimeout(timer);
      socket.removeAllListeners();
      socket.close();
      reject(new Error(reason));
    };
    const timer = setTimeout(
      () => fail(`timeout after ${CONNECT_TIMEOUT_MS}ms`),
      CONNECT_TIMEOUT_MS
    );
    socket.on('connect', () => {
      connected = true;
      clearTimeout(timer);
      resolve({ closed });
    });
    socket.on('connect_error', (err: unknown) => fail(errorSummary(err)));
    // The error object holds the websocket and its url, which has the token in
    // it. Only the message is safe to log.
    socket.on('error', (err: unknown) => {
      if (connected) logger.error(`[WS] Error: ${errorSummary(err)}`);
      fail(errorSummary(err));
    });
    socket.on('disconnect', (reason: string) => {
      fail(`closed while connecting (${reason})`);
      if (connected) {
        socket.removeAllListeners();
        socket.close();
        onClosed(reason);
      }
    });
  });
}

/**
 * Listen to websocket events from homely, updating the state of devices.
 * Reconnects forever. The wait between attempts grows until a connection has
 * been stable for a while, also when Homely accepts and then drops us.
 * @param locationId
 * @param onConnected called each time a connection is made
 * @param onDisconnected called each time a connection is lost
 */
export async function listenToSocket(
  locationId: string,
  onConnected: () => void,
  onDisconnected: () => void
): Promise<never> {
  let delay: number = WS_RETRY.initialDelayMs;
  while (true) {
    try {
      const { closed } = await connectOnce(locationId);
      const connectedAt = monotonicNow();
      logger.info('[WS] Connected to Homely');
      onConnected();
      const reason = await closed;
      onDisconnected();
      logger.warn(`[WS] Disconnected from Homely: ${reason}`);
      if (monotonicNow() - connectedAt >= WS_RETRY.stableAfterMs) {
        delay = WS_RETRY.initialDelayMs;
      }
    } catch (err) {
      logger.warn(`[WS] Could not connect: ${errorSummary(err)}`);
    }
    const waitMs = withRetryJitter(delay);
    logger.info(`[WS] Reconnecting in ${Math.round(waitMs / 1000)} s`);
    await sleep(waitMs);
    delay = Math.min(delay * 2, WS_RETRY.maxDelayMs);
  }
}
