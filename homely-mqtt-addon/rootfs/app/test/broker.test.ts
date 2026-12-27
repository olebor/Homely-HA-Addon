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
