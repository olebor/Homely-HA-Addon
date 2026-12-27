import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { IncomingMessage } from 'node:http';
import https from 'node:https';
import { AddressInfo, Socket } from 'node:net';
import { join } from 'node:path';
import WebSocket from 'ws';

// Made for these tests, and not used or trusted anywhere else
const tlsFile = (name: string) =>
  readFileSync(join(__dirname, 'tls', name), 'utf8');
export const TLS_CERT = tlsFile('cert.pem');

type Request = {
  method?: string;
  path: string;
  authorization?: string;
  contentType?: string;
  body?: { [name: string]: unknown };
  /** The same number for requests on the same connection. */
  connection: number;
};
type Reply =
  | { status?: number; body?: unknown }
  /** Break the connection, never answer, or never finish the answer. */
  | 'hang up'
  | 'stall'
  | 'stall body';
type Handler = (request: Request) => Reply;

export const LOGIN = '/homely/oauth/token';
export const REFRESH = '/homely/oauth/refresh-token';

/** One websocket connection from the app. */
class FakeSocket {
  constructor(
    readonly query: URLSearchParams,
    private readonly ws: WebSocket
  ) {}

  /** Send a message with a name, like Homely does with `event`. */
  send(name: string, data: unknown) {
    this.raw(`42${JSON.stringify([name, data])}`);
  }
  raw(data: string | Buffer) {
    this.ws.send(data);
  }
  /** Break the websocket protocol itself, below socket.io. */
  invalidFrame() {
    this.socket.write(Buffer.from([0xff, 0x00]));
  }
  drop() {
    this.ws.terminate();
  }
  /** Keep the connection open, but stop answering. */
  goSilent() {
    this.socket.pause();
  }
  private get socket() {
    return (this.ws as unknown as { _socket: Socket })._socket;
  }
}

/**
 * Homely's REST API and websocket on this machine, with made-up answers. It
 * knows nothing about the libraries the app uses to talk to it.
 */
class FakeHomely {
  requests: Request[] = [];
  sockets: FakeSocket[] = [];
  /**
   * `refuse` answers the request with an error, `reject` does so in socket.io,
   * and `stall` never completes the handshake.
   */
  websocket: 'accept' | 'refuse' | 'reject' | 'stall' = 'accept';
  /** Called for each attempt to open a websocket, also a refused one. */
  onAttempt: () => void = () => undefined;

  private handlers = new Map<string, Handler>();
  private tokens = 0;
  private connections = new Map<Socket, number>();
  private readonly wss = new WebSocket.Server({ noServer: true });
  private readonly server = https.createServer(
    { key: tlsFile('key.pem'), cert: TLS_CERT },
    async (req, res) => {
      const { socket } = req;
      if (!this.connections.has(socket)) {
        this.connections.set(socket, this.connections.size + 1);
      }
      let text = '';
      for await (const chunk of req) text += chunk;
      const request: Request = {
        method: req.method,
        path: String(req.url),
        authorization: req.headers.authorization,
        contentType: req.headers['content-type'],
        body: text ? JSON.parse(text) : undefined,
        connection: this.connections.get(socket)!,
      };
      this.requests.push(request);
      const reply = this.answer(request);
      if (reply === 'stall') return;
      if (reply === 'hang up') return void socket.destroy();
      if (reply === 'stall body') {
        res.writeHead(200, { 'Content-Length': 100 });
        return void res.write('{');
      }
      const { status = 200, body = {} } = reply;
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(typeof body === 'string' ? body : JSON.stringify(body));
    }
  );

  /** Start on a free port. Returns the host and port. */
  async listen(): Promise<string> {
    this.server.on('upgrade', (req, socket, head) =>
      this.upgrade(req, socket as Socket, head)
    );
    await new Promise<void>((resolve) =>
      this.server.listen(0, '127.0.0.1', resolve)
    );
    this.server.unref();
    return `127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }

  /** Forget everything, and answer like Homely normally does again. */
  reset() {
    this.requests = [];
    this.sockets.forEach((socket) => socket.drop());
    this.sockets = [];
    this.handlers.clear();
    this.websocket = 'accept';
    this.onAttempt = () => undefined;
  }

  /** Decide the answers for a path. One at a time, and the last one repeats. */
  reply(path: string, ...replies: Array<Reply | Handler>) {
    this.handlers.set(path, (request) => {
      const next = replies.length > 1 ? replies.shift()! : replies[0];
      return typeof next === 'function' ? next(request) : next;
    });
  }

  /** The paths that were requested, in order. */
  paths = () => this.requests.map((r) => r.path);

  /** A new token, with a number that says how many there have been. */
  token = (change: object = {}) => {
    const n = ++this.tokens;
    return {
      access_token: `made-up-access-${n}`,
      refresh_token: `made-up-refresh-${n}`,
      expires_in: 3600,
      ...change,
    };
  };

  private answer(request: Request): Reply {
    const handler = this.handlers.get(request.path);
    if (handler) return handler(request);
    return [LOGIN, REFRESH].includes(request.path)
      ? { body: this.token() }
      : { status: 404 };
  }

  private upgrade(req: IncomingMessage, socket: Socket, head: Buffer) {
    this.onAttempt();
    if (this.websocket === 'refuse') {
      socket.end(
        'HTTP/1.1 503 Service Unavailable\r\nContent-Length: 0\r\n\r\n'
      );
      return;
    }
    this.wss.handleUpgrade(req, socket, head, (ws) => {
      if (this.websocket === 'stall') return;
      const query = new URL(String(req.url), 'https://host').searchParams;
      const connection = new FakeSocket(query, ws);
      // Socket.io clients before version 3 use protocol 3, and newer ones 4. In
      // 3 the client sends the pings, and in 4 it has to ask to be connected.
      const old = query.get('EIO') === '3';
      ws.on('message', (data: WebSocket.Data) => {
        const text = String(data);
        if (old && text === '2') ws.send('3');
        if (!old && text === '40') {
          if (this.websocket === 'reject') {
            return ws.send('44{"message":"rejected"}');
          }
          ws.send(`40{"sid":"${randomUUID()}"}`);
          this.sockets.push(connection);
        }
      });
      ws.on('error', () => undefined);
      const open = { sid: randomUUID(), upgrades: [], maxPayload: 1e6 };
      ws.send(
        `0${JSON.stringify({
          ...open,
          pingInterval: 25_000,
          pingTimeout: 5_000,
        })}`
      );
      if (old && this.websocket === 'reject') {
        ws.send('44"rejected"');
      } else if (old) {
        ws.send('40');
        this.sockets.push(connection);
      }
    });
  }
}

export const homely = new FakeHomely();
