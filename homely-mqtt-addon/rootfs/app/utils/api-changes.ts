import { sensors } from '../sensors';
import { logger } from './logger';

/**
 * Detects when Homely sends something this bridge doesn't know about.
 *
 * Messages contain names and types only, never values (the raw alarm state is
 * the one exception), so users can paste them into a public issue.
 */

/** The same finding is logged again after this long, so it survives log rotation. */
const REPEAT_AFTER_MS = 24 * 60 * 60 * 1000;
/** Upper bound on distinct findings, in case Homely starts sending random names. */
const MAX_FINDINGS = 200;

const PREFIX = '[API change]';

const lastReported = new Map<string, number>();
/** Per device: the states that have had a value since the bridge started. */
const seenStates = new Map<string, Set<string>>();

/** For tests. */
export function resetApiChanges() {
  lastReported.clear();
  seenStates.clear();
}

/** Log a finding as a warning, at most once per day for each key. */
export function reportApiChange(key: string, message: string) {
  const now = Date.now();
  const last = lastReported.get(key);
  if (last !== undefined && now - last < REPEAT_AFTER_MS) return;
  if (last === undefined && lastReported.size >= MAX_FINDINGS) {
    if (lastReported.size === MAX_FINDINGS) {
      lastReported.set('too-many', now);
      logger.warn(`${PREFIX} Too many different findings; ignoring new ones`);
    }
    return;
  }
  lastReported.set(key, now);
  logger.warn(`${PREFIX} ${message}`);
}

/**
 * Make a name from the API safe to share: a short single word, without long
 * numbers or ids. Anything else could be a person, a place or a code.
 */
export function safeName(raw: unknown): string {
  if (typeof raw !== 'string') return `<${typeName(raw)}>`;
  if (!/^[\w.\-]{1,64}$/.test(raw)) return `<${raw.length} characters>`;
  return raw
    .replace(/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/gi, '<id>')
    .replace(/[0-9a-f]*\d{4,}[0-9a-f]*/gi, '<number>');
}

export function typeName(value: unknown): string {
  if (value === null) return 'null';
  if (value === undefined) return 'missing';
  return Array.isArray(value) ? 'array' : typeof value;
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeName(value) === 'object';

/** `feature.state` -> expected type, for everything published as a sensor. */
const MAPPED = new Map<string, string>(
  sensors.map((s) => {
    const [feature, , state] = String(s.path).split('.');
    return [`${feature}.${state}`, s.format];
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
  'report.doorclosed', // Yale Doorman door position
  'thermostat.LocalTemperature',
  'thermostat.AbsMinHeatSetpointLimit',
  'thermostat.AbsMaxHeatSetpointLimit',
  'thermostat.OccupiedCoolingSetpoint',
  'thermostat.OccupiedHeatingSetpoint',
  'thermostat.ControlSequenceOfOperation',
  'thermostat.SystemMode',
]);

const isKnownUnmapped = (name: string) =>
  KNOWN_UNMAPPED.has(name) || /^thermostat\.mf\d+$/.test(name);

/** Check one state value, from either the REST API or the websocket. */
export function checkState(feature: unknown, state: unknown, value: unknown) {
  const name = `${feature}.${state}`;
  const expected = MAPPED.get(name);
  const actual = typeName(value);
  if (expected === undefined) {
    if (!isKnownUnmapped(name)) {
      reportApiChange(
        `state:${name}`,
        `Unknown state "${safeName(feature)}.${safeName(state)}" (type ${actual}); it is not sent to Home Assistant`
      );
    }
    return;
  }
  // null means "no value yet" and is normal
  if (actual !== expected && actual !== 'null') {
    reportApiChange(
      `type:${name}:${actual}`,
      `State "${name}" has type ${actual}, expected ${expected}`
    );
  }
}

type Fields = Record<string, string>;

/** Report missing fields and changed types. */
export function checkFields(where: string, data: unknown, expected: Fields) {
  for (const [field, type] of Object.entries(expected)) {
    const actual = typeName(isObject(data) ? data[field] : undefined);
    if (actual !== type) {
      reportApiChange(
        `field:${where}.${field}:${actual}`,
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
      reportApiChange(
        `new-field:${where}.${field}`,
        `New field "${safeName(field)}" in ${where}`
      );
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
    'serialNumber',
    'location',
    'modelId',
  ]);
  if (!isObject(device.features)) return;

  const present = new Set<string>();
  for (const [feature, content] of Object.entries(device.features)) {
    const states = isObject(content) ? content.states : undefined;
    if (!isObject(states)) {
      reportApiChange(
        `states:${feature}`,
        `Feature "${safeName(feature)}" has no usable "states" (${typeName(states)})`
      );
      continue;
    }
    for (const [state, entry] of Object.entries(states)) {
      if (!isObject(entry) || !('value' in entry)) {
        reportApiChange(
          `value:${feature}.${state}`,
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
    if (MAPPED.has(name) && !present.has(name)) {
      reportApiChange(
        `gone:${name}`,
        `State "${name}" no longer has a value for one of the devices; Home Assistant keeps the last one`
      );
    }
  }
  present.forEach((name) => seen.add(name));
}
