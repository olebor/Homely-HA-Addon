import assert from 'node:assert/strict';
import { afterEach, beforeEach, test, vi } from 'vitest';
import {
  addAlarmPanel,
  alarmPanelsOffline,
  alarmPollFailed,
  alarmStateFromPoll,
  alarmStateFromSocket,
} from '../entities/alarm-panel';
import { toHomeAssistantAlarmState } from '../models/alarm-state';
import { monotonicNow } from '../utils/clock';
import { resetApiChanges } from '../utils/api-changes';
import { recordLog, recordMqtt } from './helpers';

const panel = {
  state_topic: 'panel/state',
  availability_topic: 'panel/online',
};
const poll = (raw: unknown, requestedAt = monotonicNow() + 1) =>
  alarmStateFromPoll('loc', panel, raw, requestedAt);

let mqtt: ReturnType<typeof recordMqtt>;
let log: ReturnType<typeof recordLog>;
beforeEach(() => {
  resetApiChanges();
  mqtt = recordMqtt();
  log = recordLog();
});
afterEach(() => vi.restoreAllMocks());

const shown = () => [mqtt.last('panel/state'), mqtt.last('panel/online')];

test('maps every known alarm state', () => {
  const expected = {
    DISARMED: 'disarmed',
    ARMED_AWAY: 'armed_away',
    ARMED_NIGHT: 'armed_night',
    ARMED_PARTLY: 'armed_home',
    ARMED_STAY: 'armed_home',
    BREACHED: 'triggered',
    ALARM_PENDING: 'pending',
    ARM_PENDING: 'arming',
    ARM_STAY_PENDING: 'arming',
    ARM_NIGHT_PENDING: 'arming',
    ARM_AWAY_PENDING: 'arming',
    ALARM_STAY_PENDING: 'arming',
    ARMED_NIGHT_PENDING: 'arming',
    ARMED_AWAY_PENDING: 'arming',
  };
  for (const [raw, state] of Object.entries(expected)) {
    assert.equal(toHomeAssistantAlarmState(raw), state);
  }
});

test('does not map anything else', () => {
  for (const raw of [
    'NEW',
    'disarmed',
    '',
    'constructor',
    null,
    undefined,
    1,
    {},
  ]) {
    assert.equal(toHomeAssistantAlarmState(raw), undefined);
  }
});

for (const [source, send] of [
  ['poll', poll],
  ['websocket', (raw: unknown) => alarmStateFromSocket('loc', 'loc', raw)],
] as const) {
  test(`an unknown state from the ${source} replaces an old disarmed`, () => {
    poll('DISARMED');
    assert.deepEqual(shown(), ['disarmed', 'online']);
    for (const raw of ['ARMED_SOMEHOW', undefined, null, { toString: 1 }]) {
      send(raw);
      assert.deepEqual(shown(), ['None', 'offline']);
    }
    send('ARMED_AWAY');
    assert.deepEqual(shown(), ['armed_away', 'online']);
  });
}

test('a panel that has not been polled in this run is unavailable', () => {
  addAlarmPanel('other', {
    state_topic: 'b/state',
    availability_topic: 'b/online',
  });
  poll('DISARMED');
  assert.equal(mqtt.last('b/online'), 'offline');
});

test('logs an object once', () => {
  for (let i = 0; i < 5; i++) poll({ mode: 'x' });
  assert.equal(log.lines.length, 2);
});

test('logs the raw value of an unknown state once', () => {
  for (let i = 0; i < 5; i++) poll('ARMED_SOMEHOW');
  assert.equal(log.changes().length, 1);
  assert.match(log.changes()[0], /^warn .*ARMED_SOMEHOW/);
});

test('a poll does not overwrite a newer websocket state', () => {
  poll('DISARMED');
  const requestedAt = monotonicNow() - 10;
  alarmStateFromSocket('loc', 'loc', 'ARMED_AWAY');
  poll('DISARMED', requestedAt);
  assert.deepEqual(shown(), ['armed_away', 'online']);
  poll('DISARMED');
  assert.deepEqual(shown(), ['disarmed', 'online']);
});

test('setting the system time back does not hide new states', () => {
  alarmStateFromSocket('loc', 'loc', 'ARMED_AWAY');
  vi.spyOn(Date, 'now').mockImplementation(() => 0);
  poll('DISARMED');
  assert.deepEqual(shown(), ['disarmed', 'online']);
});

test('the panel of a replaced gateway becomes unavailable', () => {
  poll('DISARMED');
  const replacement = {
    state_topic: 'new/state',
    availability_topic: 'new/online',
  };
  alarmStateFromPoll('loc', replacement, 'ARMED_AWAY', monotonicNow() + 1);
  assert.equal(mqtt.last('panel/online'), 'offline');
  assert.equal(mqtt.last('new/online'), 'online');
  poll('DISARMED');
});

test('the panel becomes unavailable after three failed polls in a row', () => {
  poll('DISARMED');
  alarmPollFailed('loc');
  alarmPollFailed('loc');
  assert.deepEqual(shown(), ['disarmed', 'online']);
  alarmPollFailed('loc');
  assert.equal(mqtt.last('panel/online'), 'offline');
  poll('DISARMED');
  assert.deepEqual(shown(), ['disarmed', 'online']);
});

test('the panel is unavailable after the bridge has stopped', () => {
  poll('DISARMED');
  alarmPanelsOffline();
  assert.equal(mqtt.last('panel/online'), 'offline');
});
