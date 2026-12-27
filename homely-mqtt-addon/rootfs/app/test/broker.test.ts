import assert from 'node:assert/strict';
import net, { AddressInfo } from 'node:net';
import { afterAll, beforeAll, test, vi } from 'vitest';

// The real MQTT client, against a broker that only knows what is needed here
const CONNECT = 1;
const PUBLISH = 3;
const ACCEPTED = 0;
const NOT_AUTHORIZED = 5;

let answer: number[];
let confirm = true;
let connections: Array<{ socket: net.Socket; received: string }>;
const broker = net.createServer((socket) => {
  const connection = { socket, received: '' };
  connections.push(connection);
  socket.on('error', () => undefined);
  socket.on('data', (data) => {
    connection.received += data.toString('latin1');
    // All messages here are so short that their length is a single byte
    for (let at = 0; at < data.length; at += 2 + data[at + 1]) {
      const type = data[at] >> 4;
      if (type === CONNECT) {
        const code = answer.shift() ?? ACCEPTED;
        socket.write(Buffer.from([0x20, 2, 0, code]));
        if (code !== ACCEPTED) socket.end(); // like Mosquitto
      } else if (type === PUBLISH && confirm) {
        const id = at + 4 + data.readUInt16BE(at + 2);
        socket.write(Buffer.from([0x40, 2, data[id], data[id + 1]]));
      }
    }
  });
});

let mqtt: typeof import('../utils/mqtt');
let publish: typeof import('../entities/publish-entity-changes').publish;

beforeAll(async () => {
  await new Promise<void>((done) => broker.listen(0, '127.0.0.1', done));
  process.env.MQTT_HOST = '127.0.0.1';
  process.env.MQTT_PORT = String((broker.address() as AddressInfo).port);
  const config = JSON.parse(process.env.NODE_CONFIG!);
  process.env.NODE_CONFIG = JSON.stringify({
    ...config,
    mqtt: { enabled: true },
  });
  answer = [NOT_AUTHORIZED, NOT_AUTHORIZED];
  connections = [];
  // Not at the top, because they connect and read the configuration at once
  mqtt = await import('../utils/mqtt');
  ({ publish } = await import('../entities/publish-entity-changes'));
});
afterAll(() => {
  mqtt.mqttClient.end(true);
  broker.close();
});

const connected = (count: number) =>
  vi.waitFor(
    () => {
      assert.equal(connections.length, count);
      assert.equal(mqtt.mqttClient.connected, true);
    },
    { timeout: 5_000 }
  );

test('tries again after the broker refused the login', async () => {
  await connected(3);
});

test('does not send unconfirmed messages again after an outage', async () => {
  await connected(3);
  confirm = false;
  publish('made-up/topic', 'before');
  await vi.waitFor(() => assert.match(connections[2].received, /before/));
  connections[2].socket.destroy();
  await vi.waitFor(() => assert.equal(mqtt.mqttClient.connected, false));
  publish('made-up/topic', 'during');
  confirm = true;

  await connected(4);
  publish('made-up/topic', 'after');
  await vi.waitFor(() => assert.match(connections[3].received, /after/));
  assert.doesNotMatch(connections[3].received, /before|during/);
});

/** Start the client again with other options, and return the login it sends. */
async function login(host: string, user = '', password = '') {
  mqtt.mqttClient.end(true);
  vi.resetModules();
  process.env.MQTT_HOST = host.replace('PORT', process.env.MQTT_PORT!);
  process.env.MQTT_USER = user;
  process.env.MQTT_PASSWORD = password;
  const count = connections.length;
  mqtt = await import('../utils/mqtt');
  await vi.waitFor(() => assert.ok(connections[count]?.received));
  const data = Buffer.from(connections[count].received, 'latin1');
  // Two bytes with the length before each field. The first is the client id.
  const fields: string[] = [];
  for (let at = 12; at < 2 + data[1]; ) {
    const end = at + 2 + data.readUInt16BE(at);
    fields.push(data.toString('utf8', at + 2, end));
    at = end;
  }
  // Then the topic and text of the last will
  return fields.slice(3);
}

for (const [host, expected] of [
  ['mqtt://uu:pw@127.0.0.1:PORT', ['uu', 'pw']],
  ['uu:pw@127.0.0.1', ['uu', 'pw']],
  ['mqtt://vhost%3Auu:pw@127.0.0.1:PORT', ['vhost:uu', 'pw']],
  ['mqtt://vhost:uu:pw@127.0.0.1:PORT', ['vhost:uu', 'pw']],
  ['mqtt://uu%3Apw@127.0.0.1:PORT', ['uu', 'pw']],
  ['mqtt://uu%40x:p%40w%2F%25@127.0.0.1:PORT', ['uu@x', 'p@w/%']],
  ['mqtt://uu@x:p@w@127.0.0.1:PORT', ['uu@x', 'p@w']],
  ['mqtt://uu:p%3Aw@127.0.0.1:PORT', ['uu', 'p:w']],
  ['mqtt://vhost%3Auu:p%3Aw@127.0.0.1:PORT', ['vhost:uu', 'p:w']],
  ['\tuu:p\nw\t@127.0.0.1', ['uu', 'pw']],
  ['mqtt://uu@127.0.0.1:PORT', ['uu', 'option-password']],
  ['mqtt://127.0.0.1:PORT', ['option-user', 'option-password']],
  ['127.0.0.1', ['option-user', 'option-password']],
] as const) {
  test(`logs in to ${host}`, async () => {
    assert.deepEqual(
      await login(host, 'option-user', 'option-password'),
      expected
    );
  });
}

test('a login in the url also works with empty options', async () => {
  assert.deepEqual(await login('mqtt://vhost%3Auu:pw@127.0.0.1:PORT'), [
    'vhost:uu',
    'pw',
  ]);
  assert.deepEqual(await login('mqtt://uu@127.0.0.1:PORT'), ['uu', '']);
});

/** Start with this host, and return everything logged, at any level. */
async function logOf(host: string) {
  mqtt.mqttClient.end(true);
  vi.resetModules();
  process.env.MQTT_HOST = host;
  const { logger } = await import('../utils/logger');
  const lines: string[] = [];
  for (const level of [
    'trace',
    'debug',
    'info',
    'warn',
    'error',
    'fatal',
  ] as const) {
    vi.spyOn(logger, level).mockImplementation((...args: unknown[]) => {
      lines.push(`${level} ${args.join(' ')}`);
    });
  }
  return lines;
}

for (const host of ['mqtt://uu:secret%@broker', '://uu:secret@broker']) {
  test(`stops without logging the login in ${host}`, async () => {
    const log = await logOf(host);
    const exit = vi.spyOn(process, 'exit').mockImplementation(() => {
      throw new Error('stopped');
    });
    await assert.rejects(import('../utils/mqtt'), /stopped/);
    assert.deepEqual(exit.mock.calls, [[1]]);
    assert.deepEqual(log, ['fatal MQTT_HOST or MQTT_PORT is not valid']);
    vi.restoreAllMocks();
  });
}

for (const host of [
  'mqtt://uu:pw@secret#x@broker',
  'mqtt://secret/pw@broker',
]) {
  test(`does not log a login taken for the host in ${host}`, async () => {
    const log = await logOf(host);
    mqtt = await import('../utils/mqtt');
    // What a failed lookup gives, without waiting for a real one
    const error = new Error('getaddrinfo ENOTFOUND secret');
    mqtt.mqttClient.emit(
      'error',
      Object.assign(error, { code: 'ENOTFOUND', hostname: 'secret' })
    );
    mqtt.mqttClient.end(true);
    assert.match(log.join('\n'), /warn .*Could not connect: ENOTFOUND\. /);
    assert.doesNotMatch(log.join('\n'), /secret/);
    vi.restoreAllMocks();
  });
}

test('logs why the broker refused a url with an @ after the host', async () => {
  answer = [NOT_AUTHORIZED];
  const log = await logOf(`mqtt://127.0.0.1:${process.env.MQTT_PORT}/x@y`);
  mqtt = await import('../utils/mqtt');
  await vi.waitFor(() =>
    assert.match(log.join('\n'), /warn .*Connection refused: Not authorized/)
  );
  mqtt.mqttClient.emit('error', new Error('something about secret'));
  mqtt.mqttClient.end(true);
  assert.match(log.join('\n'), /warn .*Could not connect\. /);
  assert.doesNotMatch(log.join('\n'), /secret/);
  vi.restoreAllMocks();
});

test('logs why it could not connect when the login is not in the way', async () => {
  const log = await logOf('mqtt://uu:secret@broker');
  mqtt = await import('../utils/mqtt');
  mqtt.mqttClient.emit('error', new Error('getaddrinfo ENOTFOUND broker'));
  mqtt.mqttClient.end(true);
  assert.deepEqual(
    log.filter((line) => line.startsWith('warn')),
    ['warn [MQTT] getaddrinfo ENOTFOUND broker']
  );
  vi.restoreAllMocks();
});
