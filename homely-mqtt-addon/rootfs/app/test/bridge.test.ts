import assert from 'node:assert/strict';
import { afterEach, beforeAll, beforeEach, test, vi } from 'vitest';
import { init } from '../db/init';
import { handleEvent } from '../homely/handle-event';
import { addPoller } from '../homely/poller';
import { updateAndCreateEntities } from '../refresh';
import { sensors } from '../sensors';
import { resetApiChanges } from '../utils/api-changes';
import { monotonicNow } from '../utils/clock';
import { brokerUrl, mqttClient } from '../utils/mqtt';
import { alarmSocketConnected } from '../entities/alarm-panel';
import { exampleHome, mockClock, recordLog, recordMqtt } from './helpers';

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
      entity('binary_sensor', 'lock', 'door'),
      entity('binary_sensor', 'lock', 'broken'),
      entity('binary_sensor', 'lock', 'auto_lock'),
      entity('sensor', 'lock', 'auto_relock_time'),
      entity('sensor', 'lock', 'sound_volume'),
      entity('sensor', 'lock', 'error_code'),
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
  ['lock', 'report', 'Broken', true, 'broken', 'ON'],
  ['lock', 'report', 'autolock', true, 'auto_lock', 'ON'],
  ['lock', 'report', 'errorcode', 'closed', 'error_code', 'closed'],
  ['lock', 'lock', 'autorelocktime', 1, 'auto_relock_time', '1'],
  ['lock', 'lock', 'soundvolume', 0, 'sound_volume', '0'],
] as const) {
  test(`websocket ${feature}.${state} reaches its entity`, async () => {
    await change(device, feature, state, value);
    assert.equal(mqtt.last(`homely/loc-1-${device}/${topic}/state`), payload);
    assert.doesNotMatch(log.lines.join(), /closed/);
  });
}

/** What Home Assistant makes of the last state: on, off or unknown. */
const shown = (name: string, id: string) => {
  const config = JSON.parse(
    mqtt.last(`homeassistant/binary_sensor/${id}-lock/${name}/config`)!
  );
  const payload = mqtt.last(config.state_topic);
  if (payload === (config.payload_on ?? 'ON')) return 'on';
  if (payload === (config.payload_off ?? 'OFF')) return 'off';
  assert.equal(payload, 'None');
  return 'unknown';
};

test('a lock and its door never look safer than they are', async () => {
  const home = exampleHome('DISARMED', 'loc-7');
  const { lock, report } = home.devices[4].features;
  for (const locked of [true, false]) {
    for (const closed of [true, false]) {
      lock.states.state.value = locked;
      report.states.doorclosed.value = closed;
      report.states.Broken.value = closed;
      await poll(home);
      // On is unlocked, open and problem
      assert.equal(shown('lock', 'loc-7'), locked ? 'off' : 'on');
      assert.equal(shown('door', 'loc-7'), closed ? 'off' : 'on');
      assert.equal(shown('broken', 'loc-7'), closed ? 'on' : 'off');
    }
  }
});

/** With a value if it keeps the last state. */
const lockStates: Array<[string, string?]> = [
  ['lock', 'ON'],
  ['door'],
  ['broken'],
  ['auto_lock'],
  ['auto_relock_time'],
  ['sound_volume'],
  ['error_code'],
];
const unusable = [null, undefined, 'true', 'ON', 'OFF', 1, 0, {}, []];
test('a lock state without a usable value becomes unknown', async () => {
  const home = exampleHome('DISARMED', 'loc-8');
  const { states } = home.devices[4].features.report;
  const event = (value: unknown) =>
    handleEvent(
      {
        type: 'device-state-changed',
        data: {
          deviceId: 'loc-8-lock',
          changes: [{ feature: 'report', stateName: 'doorclosed', value }],
        },
      },
      'loc-8'
    );
  for (const value of unusable) {
    states.doorclosed = { value: true };
    await poll(home);
    assert.equal(shown('door', 'loc-8'), 'off');
    states.doorclosed = { value };
    await poll(home);
    assert.equal(shown('door', 'loc-8'), 'unknown', `poll ${value}`);
    await event(true);
    assert.equal(shown('door', 'loc-8'), 'off');
    await event(value);
    assert.equal(shown('door', 'loc-8'), 'unknown', `event ${value}`);
  }
  // Gone altogether
  for (const remove of [
    () => (states.doorclosed = {}),
    () => delete states.doorclosed,
    () => delete home.devices[4].features.report,
    () => delete home.devices[4].features,
  ]) {
    await event(true);
    assert.equal(shown('door', 'loc-8'), 'off');
    remove();
    await poll(home);
    assert.equal(shown('door', 'loc-8'), 'unknown', String(remove));
  }
  for (const [name, value] of lockStates) {
    const last = mqtt.last(`homely/loc-8-lock/${name}/state`);
    assert.equal(last, value ?? 'None', name);
  }
});

test('older sensors keep their last state without a value', async () => {
  await change('lock', 'lock', 'state', null);
  await change('contact', 'alarm', 'alarm', null);
  assert.deepEqual(mqtt.published, []);
});

test('lock entities have the right class, category and polarity', async () => {
  await poll(exampleHome('DISARMED', 'loc-10'));
  const describe = (type: string, name: string) => {
    const c = JSON.parse(
      mqtt.last(`homeassistant/${type}/loc-10-lock/${name}/config`)!
    );
    // Only what is set. A unit or state class would be a guess.
    return [
      c.device_class,
      c.entity_category,
      c.payload_on && `on=${c.payload_on} off=${c.payload_off}`,
      c.unit_of_measurement,
      c.state_class,
    ].filter(Boolean);
  };
  const inverted = 'on=OFF off=ON';
  assert.deepEqual(describe('binary_sensor', 'lock'), ['lock', inverted]);
  assert.deepEqual(describe('binary_sensor', 'door'), ['door', inverted]);
  assert.deepEqual(describe('binary_sensor', 'broken'), ['problem']);
  assert.deepEqual(describe('binary_sensor', 'auto_lock'), ['diagnostic']);
  for (const name of ['auto_relock_time', 'sound_volume', 'error_code']) {
    assert.deepEqual(describe('sensor', name), ['diagnostic']);
  }
});

test('a poll without a value does not overwrite a newer live one', async () => {
  const home = exampleHome('DISARMED', 'loc-1');
  await poll(home);
  const requestedAt = monotonicNow();
  await change('lock', 'report', 'doorclosed', false);
  delete home.devices[4].features.report;
  await updateAndCreateEntities(home, requestedAt, 'loc-1');
  assert.equal(mqtt.last('homely/loc-1-lock/door/state'), 'OFF'); // open
});

test('lock states without a value are unknown from the first poll', async () => {
  // As after a restart: the broker can still have a "closed" from before it
  for (const [id, report] of [
    ['loc-9', { doorclosed: { value: null }, Broken: {} }],
    ['loc-11', undefined],
  ] as const) {
    const home = exampleHome('DISARMED', id);
    const { features } = home.devices[4];
    features.lock.states = { state: { value: true }, soundvolume: {} };
    if (report) features.report.states = report;
    else delete features.report;
    await poll(home);
    for (const [name, value] of lockStates) {
      const last = mqtt.last(`homely/${id}-lock/${name}/state`);
      assert.equal(last, value ?? 'None', name);
      const created = mqtt.published.some((p) =>
        p.topic.endsWith(`/${id}-lock/${name}/config`)
      );
      assert.equal(created, name === 'lock', name);
    }
    // Also without the lock feature
    mqtt.clear();
    const other = exampleHome('DISARMED', `${id}-b`);
    delete other.devices[4].features.lock;
    delete other.devices[4].features.report.states.doorclosed;
    await poll(other);
    assert.equal(mqtt.last(`homely/${id}-b-lock/door/state`), 'None');
    const others = mqtt.published.filter((p) => p.payload === 'None');
    assert.ok(others.every((p) => p.topic.includes('-lock/')));
  }
});

test('sensors do not share ids, topics or names', () => {
  // The known exception: contact or motion, smoke and flood share a suffix
  const others = sensors.filter((s) => s.deviceSuffix !== 'alarm');
  assert.equal(others.length, sensors.length - 3);
  const all = others.map((s) => ('name' in s ? s.name : ''));
  const unique = (values: string[]) =>
    assert.equal(new Set(values).size, values.length, values.join());
  unique(
    [...all, 'contact', 'motion', 'fire', 'flood'].map((n) => n.toLowerCase())
  );
  unique([...others.map((s, i) => s.deviceSuffix ?? all[i]), 'alarm']);
  unique(sensors.map((s) => s.path));
});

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
  const states = ['event', 'errorcode', 'added', 'deleted', 'unknowncard'];
  for (const value of [['secret'], { a: 'secret' }, 'secret', 4711]) {
    for (const state of states) await change('lock', 'report', state, value);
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

test('an event asks for a poll when only a poll can show it', async () => {
  const home = exampleHome();
  home.devices[0].online = false;
  await poll(home);
  const poller = addPoller('loc-1', async () => undefined);
  const request = vi
    .spyOn(poller, 'requestForEvent')
    .mockImplementation(() => undefined);
  await change('motion', 'alarm', 'alarm', true);
  await change('new', 'alarm', 'unknown', true);
  await change('new', 'alarm', 'alarm', null);
  assert.equal(request.mock.calls.length, 0);

  await change('new', 'alarm', 'alarm', true); // no entity yet
  await change('contact', 'alarm', 'alarm', true); // offline in the last poll
  assert.equal(request.mock.calls.length, 2);

  await poll(exampleHome());
  await change('contact', 'alarm', 'alarm', false);
  assert.equal(request.mock.calls.length, 2);
});

test('an event of an unknown type asks for a poll, and is no sign of life', async () => {
  const clock = mockClock();
  alarmSocketConnected('loc-1');
  await poll(exampleHome());
  const poller = addPoller('loc-1', async () => undefined);
  const request = vi
    .spyOn(poller, 'requestForEvent')
    .mockImplementation(() => undefined);
  for (let i = 0; i < 5; i++) {
    await handleEvent({ type: 'alarm-state-updated', data: {} }, 'loc-1');
    await clock.advance(30 * 60_000, 60_000);
  }
  assert.ok(request.mock.calls.length > 0);
  assert.equal(mqtt.last('homeassistant/gw-loc-1/availability'), 'offline');
  vi.useRealTimers();
});

test('device events are a sign of life for the alarm panel', async () => {
  const clock = mockClock();
  alarmSocketConnected('loc-1');
  await poll(exampleHome());
  for (let i = 0; i < 5; i++) {
    await clock.advance(60 * 60_000, 60_000);
    await change('contact', 'alarm', 'alarm', true);
  }
  assert.equal(mqtt.last('homeassistant/gw-loc-1/availability'), 'online');
  vi.useRealTimers();
});
