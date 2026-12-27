import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { afterEach, beforeEach, mock, test } from 'node:test';
import {
  checkHome,
  checkLocations,
  checkState,
  reportApiChange,
  resetApiChanges,
  safeName,
} from '../utils/api-changes';
import { firstOfBurst, onSystemTimeSet } from '../utils/clock';
import { errorSummary } from '../utils/logger';
import { exampleHome, recordLog } from './helpers';

let log: ReturnType<typeof recordLog>;
beforeEach(() => {
  resetApiChanges();
  log = recordLog();
});
afterEach(() => mock.restoreAll());

/** The findings after changing something in a normal response. */
const findings = (change: (home: any) => void) => {
  const home = exampleHome();
  change(home);
  checkHome(home);
  checkHome(home);
  return log.changes();
};

test('a normal response gives no findings', () => {
  assert.deepEqual(
    findings(() => undefined),
    []
  );
});

test('null values and an empty location are normal', () => {
  const found = findings((h) => {
    h.devices[0].features.battery.states.voltage.value = null;
    h.devices = h.devices.slice(0, 1);
  });
  assert.deepEqual(found, []);
  assert.deepEqual(
    findings((h) => (h.devices = [])),
    []
  );
});

test('states that are often empty give no findings until they lose a value', () => {
  const home = exampleHome();
  const { tamper } = home.devices[0].features.alarm.states;
  const { added } = home.devices[4].features.report.states;
  home.devices[0].features.alarm.states.tamper = {};
  home.devices[4].features.report.states.added = {};
  checkHome(home);
  home.devices[0].features.alarm.states.tamper = tamper;
  home.devices[4].features.report.states.added = added;
  checkHome(home);
  assert.deepEqual(log.changes(), []);
  for (const state of ['added', 'deleted', 'unknowncard']) {
    checkState('report', state, 'text about a code');
  }
  assert.deepEqual(log.changes(), []);
  home.devices[0].features.alarm.states.tamper = {};
  checkHome(home);
  assert.equal(log.changes().length, 1);
  assert.match(log.changes()[0], /"alarm.tamper" no longer has a value/);
});

const cases: Array<[string, (home: any) => void, RegExp]> = [
  [
    'new state',
    (h) => (h.devices[0].features.alarm.states.glass = { value: 'secret' }),
    /"alarm.glass" \(type string\)/,
  ],
  [
    'new feature',
    (h) => (h.devices[0].features.siren = { states: { on: { value: true } } }),
    /"siren.on" \(type boolean\)/,
  ],
  [
    'changed type',
    (h) => (h.devices[0].features.battery.states.voltage.value = 'secret'),
    /"battery.voltage" has type string, expected number/,
  ],
  [
    'missing alarm state',
    (h) => delete h.alarmState,
    /"alarmState" is missing from home/,
  ],
  [
    'missing online',
    (h) => delete h.devices[0].online,
    /"online" is missing from device/,
  ],
  [
    'missing features',
    (h) => delete h.devices[0].features,
    /"features" is missing from device/,
  ],
  [
    'missing states',
    (h) => (h.devices[0].features.battery.states = null),
    /"battery" has no usable "states"/,
  ],
  [
    'missing value',
    (h) => (h.devices[0].features.battery.states.low = {}),
    /"battery.low" has no "value"/,
  ],
  [
    'renamed value of an often empty state',
    (h) => (h.devices[0].features.alarm.states.tamper = { val: 'secret' }),
    /"alarm.tamper" has no "value"/,
  ],
  [
    'null instead of an often empty state',
    (h) => (h.devices[0].features.alarm.states.tamper = null),
    /"alarm.tamper" has no "value"/,
  ],
  [
    'new field',
    (h) => (h.devices[0].firmware = 'secret'),
    /New field "firmware" in device/,
  ],
];
for (const [name, change, expected] of cases) {
  test(`reports ${name} once, without the value`, () => {
    const found = findings(change);
    assert.equal(found.length, 1, found.join('\n'));
    assert.match(found[0], expected);
    assert.doesNotMatch(found[0], /secret/);
  });
}

test('reports a state that stops having a value', () => {
  const home = exampleHome();
  checkHome(home);
  delete home.devices[0].features.battery.states.voltage;
  delete home.devices[4].features.report.states.doorclosed;
  checkHome(home);
  checkHome(home);
  assert.equal(log.changes().length, 2);
  assert.match(log.changes()[0], /"battery.voltage" no longer .* keeps the/);
  assert.match(log.changes()[1], /"report.doorclosed" no longer .* unknown/);
});

test('reports unexpected locations', () => {
  checkLocations([{ locationId: 'a', gatewayserial: 'b', name: 'secret' }]);
  assert.deepEqual(log.changes(), []);
  checkLocations([{ id: 'secret' }, null]);
  checkLocations({});
  assert.equal(log.changes().length, 3);
  assert.doesNotMatch(log.lines.join(), /secret/);
});

test('notices when the system time is set', () => {
  let tick = () => {};
  mock.method(globalThis, 'setInterval', (callback: () => void) => {
    tick = callback;
    return { unref() {} };
  });
  let calls = 0;
  onSystemTimeSet(() => calls++);
  tick();
  assert.equal(calls, 0);
  const real = Date.now;
  mock.method(Date, 'now', () => real() - 3600_000);
  tick();
  tick();
  assert.equal(calls, 1);
});

test('runs once for a burst of scheduled calls', () => {
  let now = 0;
  mock.method(performance, 'now', () => now);
  let calls = 0;
  const run = firstOfBurst(() => calls++);
  for (; now < 5000; now += 10) run();
  assert.equal(calls, 1);
  now += 1000;
  run();
  assert.equal(calls, 2);
});

test('survives anything', () => {
  for (const home of [
    null,
    undefined,
    [],
    'text',
    1,
    { devices: [null, 1, {}] },
  ]) {
    checkHome(home);
  }
});

test('repeats a finding after a day', () => {
  let now = 1;
  mock.method(performance, 'now', () => now);
  checkState('a', 'b', 1);
  now += 23 * 3600_000;
  checkState('a', 'b', 1);
  assert.equal(log.changes().length, 1);
  now += 2 * 3600_000;
  checkState('a', 'b', 1);
  assert.equal(log.changes().length, 2);
});

test('limits the number of findings', () => {
  for (let i = 0; i < 1000; i++) reportApiChange(`finding ${i}`);
  assert.equal(log.changes().length, 201);
});

test('hides names that could be private', () => {
  assert.equal(safeName('ARMED_STAY'), 'ARMED_STAY');
  assert.equal(safeName('code_123456'), 'code_<number>');
  for (const name of ['zone_12', 'ActivePowerPhase1', 'networklinkstrength']) {
    assert.equal(safeName(name), name);
  }
  for (const raw of [
    '00000000-aaaa-bbbb-cccc-000000000000',
    'A1B2C3D4E5F6',
    'x12-34-56-78',
    '00-15-BC-00-1A-01-6A-18',
    'abcdefab-cdef-4abc-abcd-abcdefabcdef',
    'code_123',
  ]) {
    assert.match(safeName(raw), /^(x|code_)?<(number|id)>$/);
  }
  for (const raw of [
    'a.b',
    'eyJhbGciOiJIUzI1NiJ9.eyJzdWIi',
    'First Last',
    'me@example.com',
    'x'.repeat(65),
    'a\nb',
  ]) {
    assert.match(safeName(raw), /^<\d+ characters>$/);
  }
  assert.equal(safeName({ a: 1 }), '<object>');
});

test('error messages have no token without a prefix', () => {
  const token = `eyJhbGciOiJIUzI1NiJ9.${'a'.repeat(60)}.b-c_d`;
  assert.equal(errorSummary(`jwt ${token} expired`), 'jwt <hidden> expired');
});

test('error messages have no token or ids', () => {
  const err = Object.assign(
    new Error(
      'wss://host?locationId=00000000-aaaa-bbbb-cccc-000000000000&token=Bearer%20secret failed'
    ),
    { description: 'secret' }
  );
  assert.equal(
    errorSummary(err),
    'wss://host?locationId=<id>&token=Bearer <hidden> failed'
  );
});
