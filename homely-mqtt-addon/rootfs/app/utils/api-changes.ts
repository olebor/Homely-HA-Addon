import { sensors } from '../sensors';
import { monotonicNow } from './clock';
import { logger } from './logger';

/**
 * Detects when Homely sends something this bridge doesn't know about.
 *
 * Messages contain names and types only, never values (the raw alarm state is
 * the one exception), so users can paste them into a public issue.
 */

/** Findings are logged again after this long, so they survive log rotation. */
const REPEAT_AFTER_MS = 24 * 60 * 60 * 1000;
/** Most findings to log in that time, in case Homely starts sending random names. */
const MAX_FINDINGS = 200;

const PREFIX = '[API change]';

let since = -Infinity;
const reported = new Set<string>();
/** Per device: the states that have had a value since the bridge started. */
const seenStates = new Map<string, Set<string>>();

/** For tests. */
export function resetApiChanges() {
  reported.clear();
  seenStates.clear();
}

/** Log a finding as a warning, unless the same one was logged recently. */
export function reportApiChange(message: string) {
  if (monotonicNow() - since >= REPEAT_AFTER_MS) reported.clear();
  if (reported.size === 0) since = monotonicNow();
  if (reported.has(message) || reported.size > MAX_FINDINGS) return;
  reported.add(message);
  logger.warn(
    reported.size > MAX_FINDINGS
      ? `${PREFIX} Too many different findings; the rest are not logged`
      : `${PREFIX} ${message}`
  );
}

/**
 * Make a name from the API safe to share: a short single word, without ids or
 * long numbers. Anything else could be a person, a place, a token or a code.
 */
export function safeName(raw: unknown): string {
  if (typeof raw !== 'string') return `<${typeName(raw)}>`;
  if (!/^[\w-]{1,40}$/.test(raw)) return `<${raw.length} characters>`;
  return raw
    .replace(/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/gi, '<id>')
    .replace(/([0-9a-f]{2}[_-]){3,}[0-9a-f]{2}/gi, '<id>')
    .replace(/[0-9a-z]{16,}/gi, (word) =>
      /(\d.*){3}/.test(word) ? '<id>' : word
    )
    .replace(/[0-9a-f]{8,}/gi, (hex) => (/\d/.test(hex) ? '<number>' : hex))
    .replace(/\d[\d_-]+\d/g, '<number>');
}

export function typeName(value: unknown): string {
  if (value === null) return 'null';
  if (value === undefined) return 'missing';
  return Array.isArray(value) ? 'array' : typeof value;
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeName(value) === 'object';

/** `feature.state` -> its sensor, for everything published as a sensor. */
const MAPPED = new Map<string, (typeof sensors)[number]>(
  sensors.map((s) => {
    const [feature, , state] = String(s.path).split('.');
    return [`${feature}.${state}`, s] as const;
  })
);

/** States Homely is known to send that deliberately have no entity. */
const KNOWN_UNMAPPED = new Set([
  'alarm.sensitivitylevel',
  'setup.appledenable',
  'setup.errledenable',
  'setup.sensitivitylevel',
  'metering.check',
  'report.locked', // duplicates lock.state on Yale Doorman
  // About codes and cards. Their values can be private.
  'report.added',
  'report.deleted',
  'report.unknowncard',
  'report.lockmodel',
  'report.lowbat', // low battery; Yale Doorman V2N has no battery.low
  'report.partofalarm',
  'report.securesensor',
  'lock.language',
  'thermostat.LocalTemperature',
  'thermostat.AbsMinHeatSetpointLimit',
  'thermostat.AbsMaxHeatSetpointLimit',
  'thermostat.OccupiedCoolingSetpoint',
  'thermostat.OccupiedHeatingSetpoint',
  'thermostat.ControlSequenceOfOperation',
  'thermostat.SystemMode',
]);

/** States that Homely normally sends as `{}`, until they get a value. */
const OFTEN_EMPTY = new Set([
  'alarm.tamper',
  'report.added',
  'report.deleted',
  'report.unknowncard',
]);

const isKnownUnmapped = (name: string) =>
  KNOWN_UNMAPPED.has(name) || /^thermostat\.mf\d+$/.test(name);

/** Check one state value, from either the REST API or the websocket. */
export function checkState(feature: unknown, state: unknown, value: unknown) {
  const name = `${feature}.${state}`;
  const expected = MAPPED.get(name)?.format;
  const actual = typeName(value);
  if (expected === undefined) {
    if (!isKnownUnmapped(name)) {
      reportApiChange(
        `Unknown state "${safeName(feature)}.${safeName(
          state
        )}" (type ${actual}); it is not sent to Home Assistant`
      );
    }
    return;
  }
  // null means "no value yet" and is normal
  if (actual !== expected && actual !== 'null') {
    reportApiChange(`State "${name}" has type ${actual}, expected ${expected}`);
  }
}

type Fields = Record<string, string>;

/** Report missing fields and changed types. */
export function checkFields(where: string, data: unknown, expected: Fields) {
  for (const [field, type] of Object.entries(expected)) {
    const actual = typeName(isObject(data) ? data[field] : undefined);
    if (actual !== type) {
      reportApiChange(
        actual === 'missing'
          ? `Field "${field}" is missing from ${where}`
          : `Field "${field}" in ${where} has type ${actual}, expected ${type}`
      );
    }
  }
}

function checkNewFields(where: string, data: object, known: string[]) {
  for (const field of Object.keys(data)) {
    if (!known.includes(field)) {
      reportApiChange(`New field "${safeName(field)}" in ${where}`);
    }
  }
}

const HOME_FIELDS: Fields = {
  locationId: 'string',
  gatewayserial: 'string',
  alarmState: 'string',
  devices: 'array',
};
const DEVICE_FIELDS: Fields = {
  id: 'string',
  name: 'string',
  modelName: 'string',
  online: 'boolean',
  features: 'object',
};

/** Not needed by the bridge, so only their type matters. */
const OPTIONAL_DEVICE_FIELDS = ['serialNumber', 'location', 'modelId'];

/** Check the list of locations. */
export function checkLocations(locations: unknown) {
  if (!Array.isArray(locations)) {
    reportApiChange(
      `The list of locations has type ${typeName(locations)}, expected array`
    );
    return;
  }
  for (const location of locations) {
    checkFields('location', location, {
      locationId: 'string',
      gatewayserial: 'string',
    });
  }
}

/** Compare a response from the home endpoint with what the bridge expects. */
export function checkHome(home: unknown) {
  checkFields('home', home, HOME_FIELDS);
  if (!isObject(home)) return;
  checkNewFields('home', home, [
    ...Object.keys(HOME_FIELDS),
    'name',
    'userRoleAtLocation',
  ]);
  if (Array.isArray(home.devices)) home.devices.forEach(checkDevice);
}

function checkDevice(device: unknown) {
  checkFields('device', device, DEVICE_FIELDS);
  if (!isObject(device)) return;
  checkNewFields('device', device, [
    ...Object.keys(DEVICE_FIELDS),
    ...OPTIONAL_DEVICE_FIELDS,
  ]);
  for (const field of OPTIONAL_DEVICE_FIELDS) {
    if (device[field] != null)
      checkFields('device', device, { [field]: 'string' });
  }
  if (!isObject(device.features)) return;

  const present = new Set<string>();
  for (const [feature, content] of Object.entries(device.features)) {
    const states = isObject(content) ? content.states : undefined;
    if (!isObject(states)) {
      reportApiChange(
        `Feature "${safeName(feature)}" has no usable "states" (${typeName(
          states
        )})`
      );
      continue;
    }
    for (const [state, entry] of Object.entries(states)) {
      if (!isObject(entry) || !('value' in entry)) {
        const isEmpty = isObject(entry) && Object.keys(entry).length === 0;
        if (isEmpty && OFTEN_EMPTY.has(`${feature}.${state}`)) continue;
        reportApiChange(
          `State "${safeName(feature)}.${safeName(state)}" has no "value" field`
        );
        continue;
      }
      checkState(feature, state, entry.value);
      if (entry.value !== null) present.add(`${feature}.${state}`);
    }
  }

  if (typeof device.id !== 'string') return;
  const seen = seenStates.get(device.id) ?? new Set<string>();
  seenStates.set(device.id, seen);
  for (const name of seen) {
    const sensor = MAPPED.get(name);
    if (sensor && !present.has(name)) {
      reportApiChange(
        `State "${name}" no longer has a value for one of the devices; Home Assistant ${
          sensor.unknownWithoutValue ? 'shows unknown' : 'keeps the last one'
        }`
      );
    }
  }
  present.forEach((name) => seen.add(name));
}
