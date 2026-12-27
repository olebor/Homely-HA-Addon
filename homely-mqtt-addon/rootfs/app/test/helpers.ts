import { performance } from 'node:perf_hooks';
import { mock } from 'node:test';
import { logger } from '../utils/logger';
import { mqttClient } from '../utils/mqtt';

type Published = { topic: string; payload: string };

/** Record what is published, and confirm it like a broker would. */
export function recordMqtt() {
  const published: Published[] = [];
  mock.method(
    mqttClient,
    'publish',
    (topic: string, payload: string, _opts: unknown, done?: () => void) => {
      published.push({ topic, payload: String(payload) });
      done?.();
      return mqttClient;
    }
  );
  return {
    published,
    clear: () => published.splice(0),
    last: (topic: string) =>
      published.filter((p) => p.topic === topic).pop()?.payload,
  };
}

/** Record everything logged at the levels that are visible by default. */
export function recordLog() {
  const lines: string[] = [];
  for (const level of ['info', 'warn', 'error', 'fatal'] as const) {
    mock.method(logger, level, (...args: unknown[]) => {
      lines.push(
        `${level} ${args
          .map((a) => (typeof a === 'string' ? a : JSON.stringify(a)))
          .join(' ')}`
      );
    });
  }
  return {
    lines,
    clear: () => lines.splice(0),
    changes: () => lines.filter((l) => l.includes('[API change]')),
  };
}

/** Kept between tests, because a monotonic clock never goes back. */
let now = 0;

/** Control the timers and `monotonicNow()`. Moves in steps, so async work can run. */
export function mockClock() {
  now = Math.max(now, performance.now());
  mock.method(performance, 'now', () => now);
  // The installed types are older than Node, and don't have this signature
  const options = { apis: ['setTimeout'] };
  mock.timers.enable(options as unknown as ['setTimeout']);
  return {
    async advance(ms: number, stepMs = 1_000) {
      for (let left = ms; left > 0; left -= stepMs) {
        const step = Math.min(left, stepMs);
        now += step;
        mock.timers.tick(step);
        await new Promise((resolve) => setImmediate(resolve));
      }
    },
  };
}

const state = (value: unknown) => ({
  value,
  lastUpdated: '2024-01-01T00:00:00.000Z',
});

/** A made-up location with one device of each kind. */
export function exampleHome(alarmState: unknown = 'DISARMED', id = 'loc-1') {
  const common = () => ({
    battery: { states: { low: state(false), voltage: state(2.9) } },
    diagnostic: {
      states: {
        networklinkstrength: state(80),
        networklinkaddress: state('address'),
      },
    },
  });
  const device = (name: string, modelName: string, features: object) => ({
    id: `${id}-${name}`,
    name,
    modelName,
    modelId: 'model',
    serialNumber: `serial-${name}`,
    location: 'Somewhere',
    online: true,
    features: { ...common(), ...features },
  });
  return {
    locationId: id,
    gatewayserial: `gw-${id}`,
    name: 'Example',
    alarmState,
    userRoleAtLocation: 'OWNER',
    devices: [
      device('contact', 'Entry Sensor', {
        alarm: { states: { alarm: state(false), tamper: state(false) } },
      }),
      device('motion', 'Motion Sensor', {
        alarm: { states: { alarm: state(false) } },
      }),
      device('smoke', 'Smoke Alarm', {
        alarm: { states: { fire: state(false) } },
      }),
      device('flood', 'Flood Alarm', {
        alarm: { states: { flood: state(false) } },
      }),
      device('lock', 'Lock', {
        lock: {
          states: {
            state: state(true),
            autorelocktime: state(0),
            soundvolume: state(1),
            language: state('en'),
          },
        },
        report: {
          states: {
            event: state('opened'),
            doorclosed: state(true),
            Broken: state(false),
            autolock: state(false),
            errorcode: state('Success'),
            added: state('text about a code'),
            deleted: {},
            unknowncard: {},
            locked: state(true),
            lowbat: state(false),
            securesensor: state(false),
            lockmodel: state('model'),
            partofalarm: state(false),
          },
        },
      }),
    ],
  } as any;
}
