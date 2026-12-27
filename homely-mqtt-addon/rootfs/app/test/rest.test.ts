import assert from 'node:assert/strict';
import { inspect } from 'node:util';
import { beforeEach, test } from 'vitest';
import { home, locations } from '../homely/api';
import { authenticator } from '../homely/auth';
import { errorSummary } from '../utils/logger';
import { homely, LOGIN } from './fake-homely';

const LOCATION = '00000000-aaaa-bbbb-cccc-000000000000';
const HOME = `/homely/home/${LOCATION}`;

beforeEach(async () => {
  authenticator.invalidate(await authenticator.getToken());
  homely.reset();
});

const requestsTo = (path: string) =>
  homely.requests.filter((r) => r.path === path);

test('returns what Homely answers, and sends the token', async () => {
  homely.reply(LOGIN, { body: homely.token({ access_token: 'first' }) });
  homely.reply('/homely/locations', { body: [{ locationId: 'æøå' }] });
  homely.reply(HOME, { body: { alarmState: 'DISARMED' } });
  assert.deepEqual(await locations(), [{ locationId: 'æøå' }]);
  assert.deepEqual(await home(LOCATION), { alarmState: 'DISARMED' });
  assert.deepEqual(homely.paths(), [LOGIN, '/homely/locations', HOME]);
  assert.deepEqual(
    homely.requests.slice(1).map((r) => [r.method, r.authorization]),
    [
      ['GET', 'Bearer first'],
      ['GET', 'Bearer first'],
    ]
  );
});

for (const status of [401, 403]) {
  test(`tries once more with a new token after ${status}`, async () => {
    homely.reply(HOME, { status }, { body: { name: 'Example' } });
    assert.deepEqual(await home(LOCATION), { name: 'Example' });
    assert.deepEqual(homely.paths(), [LOGIN, HOME, LOGIN, HOME]);
    const [first, second] = requestsTo(HOME).map((r) => r.authorization);
    assert.notEqual(first, second);
  });

  test(`gives up when a new token also gives ${status}`, async () => {
    homely.reply(HOME, { status });
    await assert.rejects(home(LOCATION), new RegExp(`status ${status}`));
    assert.equal(requestsTo(HOME).length, 2);
  });
}

test('does not repeat a request that failed for another reason', async () => {
  homely.reply(HOME, { status: 500 });
  await assert.rejects(home(LOCATION), /home request failed with status 500/);
  assert.deepEqual(homely.paths(), [LOGIN, HOME]);
});

for (const [name, reply] of [
  ['an error status', { status: 404, body: `secret ${LOCATION}` }],
  ['something else than JSON', { body: `secret ${LOCATION}` }],
] as const) {
  test(`${name} gives an error without ids or the response`, async () => {
    homely.reply(HOME, reply);
    await assert.rejects(home(LOCATION), (err) => {
      // Everything in it, also what isn't normally logged
      assert.doesNotMatch(inspect(err), /secret|00000000|made-up/);
      return true;
    });
  });
}

test('a broken connection gives a log message without ids', async () => {
  homely.reply(HOME, 'hang up');
  await assert.rejects(home(LOCATION), (err) => {
    assert.doesNotMatch(errorSummary(err), /00000000|made-up/);
    return true;
  });
});

test('uses a new connection for each request', async () => {
  homely.reply(HOME, { body: {} });
  await home(LOCATION);
  await home(LOCATION);
  assert.equal(new Set(homely.requests.map((r) => r.connection)).size, 3);
});
