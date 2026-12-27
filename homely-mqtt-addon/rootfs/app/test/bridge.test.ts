import assert from 'node:assert/strict';
import { afterEach, beforeAll, beforeEach, test, vi } from 'vitest';
import { init } from '../db/init';
import { handleEvent } from '../homely/handle-event';
import { updateAndCreateEntities } from '../refresh';
import { resetApiChanges } from '../utils/api-changes';
import { monotonicNow } from '../utils/clock';
import { brokerUrl, mqttClient } from '../utils/mqtt';
import { exampleHome, recordLog, recordMqtt } from './helpers';

let mqtt: ReturnType<typeof recordMqtt>;
let log: ReturnType<typeof recordLog>;
// Publishing the discovery messages takes some seconds in a few tests
vi.setConfig({ testTimeout: 30_000 });
beforeEach(() => {
  resetApiChanges();
  mqtt = recordMqtt();
  log = recordLog();
});
afterEach(() => vi.restoreAllMocks());

const poll = (home: any) =>
  updateAndCreateEntities(home, monotonicNow() + 1, 'loc-1');
// The tests below change this location, in any order
beforeAll(async () => {
  recordMqtt();
  await init();
  await poll(exampleHome());
  vi.restoreAllMocks();
});
const change = (
  device: string,
  feature: string,
  stateName: string,
  value: any
) =>
  handleEvent(
    {
      type: 'device-state-changed',
      data: {
        deviceId: `loc-1-${device}`,
        changes: [{ feature, stateName, value }],
      },
    },
    'loc-1'
  );

test('announces entities with unchanged topics and ids', async () => {
  await init(); // empties the database, so that everything is new
  await poll(exampleHome());
  const configs = mqtt.published
    .filter((p) => p.topic.endsWith('/config'))
    .map((p) => {
      const c = JSON.parse(p.payload);
      return [p.topic, c.unique_id, c.device.ids[0], c.state_topic].join(' ');
    })
    .sort();
  const entity = (type: string, dev: string, name: string) =>
    `homeassistant/${type}/loc-1-${dev}/${name}/config loc-1-${dev}_${name} loc-1-${dev} homely/loc-1-${dev}/${name}/state`;
  const common = (dev: string) => [
    entity('binary_sensor', dev, 'battery_low'),
    entity('sensor', dev, 'battery_voltage'),
    entity('sensor', dev, 'networklink_address'),
    entity('sensor', dev, 'networklink_strength'),
  ];
  assert.deepEqual(
    configs,
    [
      'homeassistant/alarm_control_panel/gw-loc-1/config 8ff4f66671699770d5f366715aba0ce4 loc-1 homeassistant/gw-loc-1/armed/state',
      ...['contact', 'motion', 'smoke', 'flood', 'lock'].flatMap(common),
      entity('binary_sensor', 'contact', 'contact'),
      entity('binary_sensor', 'contact', 'tamper'),
      entity('binary_sensor', 'motion', 'motion'),
      entity('binary_sensor', 'smoke', 'fire'),
      entity('binary_sensor', 'flood', 'Flood'),
      entity('binary_sensor', 'lock', 'lock'),
      entity('sensor', 'lock', 'lock_event'),
    ].sort()
  );
  assert.equal(mqtt.last('homely/loc-1-lock/lock/state'), 'ON');
  assert.equal(mqtt.last('homely/loc-1-contact/online'), 'online');
  assert.deepEqual(log.changes(), []);
});

test('the alarm panel is status only and follows the bridge status', async () => {
  await poll(exampleHome('DISARMED', 'loc-2'));
  const config = JSON.parse(
    mqtt.last('homeassistant/alarm_control_panel/gw-loc-2/config')!
  );
  assert.deepEqual(config.supported_features, []);
  assert.equal(config.availability_topic, undefined);
  assert.equal(config.availability_mode, 'all');
  assert.deepEqual(config.availability, [
    { topic: 'homeassistant/gw-loc-2/availability' },
    {
      topic: 'homely/notice',
      payload_available: 'Homely is online',
      payload_not_available: 'Homely is offline',
    },
  ]);
  assert.equal(mqtt.last('homely/notice'), 'Homely is online');
});

for (const [device, feature, state, value, topic, payload] of [
  ['smoke', 'alarm', 'fire', true, 'fire', 'ON'],
  ['flood', 'alarm', 'flood', true, 'Flood', 'ON'],
  ['motion', 'alarm', 'alarm', true, 'motion', 'ON'],
  ['contact', 'battery', 'voltage', 2.5, 'battery_voltage', '2.5'],
  ['contact', 'battery', 'low', true, 'battery_low', 'ON'],
  ['lock', 'lock', 'state', false, 'lock', 'OFF'],
  ['lock', 'report', 'event', 'closed', 'lock_event', 'closed'],
] as const) {
  test(`websocket ${feature}.${state} reaches its entity`, async () => {
    await change(device, feature, state, value);
    assert.equal(mqtt.last(`homely/loc-1-${device}/${topic}/state`), payload);
    assert.doesNotMatch(log.lines.join(), /closed/);
  });
}

test('a broken device does not stop the alarm state or other devices', async () => {
  const home = exampleHome('ARMED_NIGHT');
  home.devices[0].features.battery.states = null;
  delete home.devices[1].features;
  delete home.devices[1].modelName;
  home.devices[2].location = { floor: 'secret' };
  home.devices.push(null);
  await poll(home);
  assert.equal(mqtt.last('homeassistant/gw-loc-1/armed/state'), 'armed_night');
  assert.equal(mqtt.last('homely/loc-1-lock/battery_voltage/state'), '2.9');
  assert.match(log.changes().join(), /"location" in device has type object/);
  assert.doesNotMatch(log.lines.join(), /secret/);
});

test('a response without a serial number does not create a second panel', async () => {
  const home = exampleHome();
  delete home.gatewayserial;
  home.locationId = 'loc-new';
  await assert.rejects(poll(home));
  assert.deepEqual(mqtt.published, []);
});

test('a response without ids still updates the alarm panel we know', async () => {
  const home = exampleHome('ARMED_AWAY');
  delete home.gatewayserial;
  delete home.locationId;
  await assert.rejects(poll(home));
  assert.equal(mqtt.last('homeassistant/gw-loc-1/armed/state'), 'armed_away');
});

test('an alarm event with an unexpected location is still used', async () => {
  for (const [i, locationId] of [1, '', 'other', {}, undefined].entries()) {
    const state = i % 2 ? 'DISARMED' : 'ARMED_AWAY';
    await handleEvent(
      { type: 'alarm-state-changed', data: { locationId, state } },
      'loc-1'
    );
    assert.equal(
      mqtt.last('homeassistant/gw-loc-1/armed/state'),
      state.toLowerCase()
    );
  }
  assert.equal(log.lines.filter((l) => /no known location/.test(l)).length, 1);
});

test('does not log private values of a changed type', async () => {
  for (const value of [['secret'], { a: 'secret' }, 'secret', 4711]) {
    await change('lock', 'report', 'event', value);
  }
  assert.doesNotMatch(log.lines.join(), /secret|4711/);
});

test('unexpected websocket events are reported without their content', async () => {
  const secret = { userName: 'secret', code: 'secret' };
  const events = [
    null,
    { type: 'new-event', data: secret },
    { type: 'device-state-changed' },
    { type: 'device-state-changed', data: { ...secret, deviceId: 'x' } },
    { type: 'device-state-changed', data: { deviceId: 'x', changes: [null] } },
    { type: 'alarm-state-changed', data: { ...secret, state: 'NEW_STATE' } },
  ];
  for (const event of [...events, ...events]) await handleEvent(event, 'loc-1');
  const found = log.changes();
  assert.equal(new Set(found).size, found.length);
  assert.match(found.join('\n'), /event type "new-event"/);
  assert.match(found.join('\n'), /alarm state "NEW_STATE"/);
  assert.doesNotMatch(log.lines.join('\n'), /secret/);
  assert.equal(mqtt.last('homeassistant/gw-loc-1/armed/state'), 'None');
});

test('nothing is queued while the broker is away', async () => {
  mqttClient.connected = false;
  try {
    await poll(exampleHome('BREACHED', 'loc-3'));
    assert.deepEqual(mqtt.published, []);
  } finally {
    mqttClient.connected = true;
  }
  await poll(exampleHome('DISARMED', 'loc-3'));
  assert.equal(mqtt.last('homeassistant/gw-loc-3/armed/state'), 'disarmed');
  assert.ok(mqtt.last('homeassistant/alarm_control_panel/gw-loc-3/config'));
});

test('several locations can be stored at the same time', async () => {
  await Promise.all(
    ['loc-4', 'loc-5', 'loc-6'].map((id) => poll(exampleHome('DISARMED', id)))
  );
  assert.deepEqual(
    log.lines.filter((l) => /^(warn|error)/.test(l)),
    []
  );
});

test('accepts a broker host name or url', () => {
  assert.equal(
    brokerUrl('core-mosquitto', '1883'),
    'mqtt://core-mosquitto:1883'
  );
  assert.equal(brokerUrl('mqtts://broker:8883', '1883'), 'mqtts://broker:8883');
});
