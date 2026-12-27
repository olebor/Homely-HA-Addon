import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { afterEach, beforeEach, test, vi } from 'vitest';
import * as loggerModule from '../utils/logger';
import { homely, LOGIN, REFRESH } from './fake-homely';
import { recordLog } from './helpers';

const MINUTE = 60_000;

// Keep one logger when the rest is loaded again, because each has a thread
vi.doMock('../utils/logger', () => loggerModule);

// The system clock and the monotonic clock, set separately
let date: number;
let monotonic: number;
let authenticator: typeof import('../homely/auth').authenticator;
let log: ReturnType<typeof recordLog>;
beforeEach(async () => {
  homely.reset();
  date = Date.UTC(2026, 0, 1);
  monotonic = 1;
  vi.spyOn(Date, 'now').mockImplementation(() => date);
  vi.spyOn(performance, 'now').mockImplementation(() => monotonic);
  // Load it again, because it remembers the token and rejected logins
  vi.resetModules();
  ({ authenticator } = await import('../homely/auth'));
  log = recordLog();
});
afterEach(() => vi.restoreAllMocks());

const accessToken = async () => (await authenticator.getToken()).access_token;

test('logs in with the user name and password, and keeps the token', async () => {
  homely.reply(LOGIN, { body: homely.token({ access_token: 'first' }) });
  assert.equal(await accessToken(), 'first');
  assert.equal(await accessToken(), 'first');
  assert.equal(homely.requests.length, 1);
  const [{ method, path, contentType, body }] = homely.requests;
  assert.deepEqual([method, path], ['POST', LOGIN]);
  assert.equal(contentType, 'application/json');
  assert.deepEqual(body, {
    username: 'made-up-user',
    password: 'made-up-password',
  });
});

for (const [expires_in, usedFor] of [
  [3600, 3550],
  [60, 54],
]) {
  test(`renews a token for ${expires_in} s a little early`, async () => {
    homely.reply(LOGIN, {
      body: homely.token({ expires_in, refresh_token: 'refresh-me' }),
    });
    homely.reply(REFRESH, {
      body: homely.token({ expires_in, access_token: 'renewed' }),
    });
    await accessToken();
    date += usedFor * 1000 - 1;
    await accessToken();
    assert.deepEqual(homely.paths(), [LOGIN]);

    date += 1;
    assert.equal(await accessToken(), 'renewed');
    assert.equal(await accessToken(), 'renewed');
    assert.deepEqual(homely.paths(), [LOGIN, REFRESH]);
    assert.equal(homely.requests[1].contentType, 'application/json');
    assert.deepEqual(homely.requests[1].body, {
      grant_type: 'refresh_token',
      refresh_token: 'refresh-me',
    });

    // The same for the token from the refresh
    date += usedFor * 1000 - 1;
    await accessToken();
    assert.equal(homely.requests.length, 2);
    date += 1;
    await accessToken();
    assert.deepEqual(homely.paths(), [LOGIN, REFRESH, REFRESH]);
  });
}

test('refreshes with the newest refresh token', async () => {
  homely.reply(REFRESH, { body: homely.token({ refresh_token: 'second' }) });
  for (let i = 0; i < 3; i++) {
    await accessToken();
    date += 60 * MINUTE;
  }
  assert.deepEqual(homely.paths(), [LOGIN, REFRESH, REFRESH]);
  assert.equal(homely.requests[2].body?.refresh_token, 'second');
});

for (const [name, reply] of [
  ['is rejected', { status: 400, body: { secret: 'secret' } }],
  ['gives a server error', { status: 500, body: 'secret' }],
  [
    'gives no access_token',
    { body: { refresh_token: 'secret', expires_in: 1 } },
  ],
  [
    'gives no refresh_token',
    { body: { access_token: 'secret', expires_in: 1 } },
  ],
  [
    'gives no expires_in',
    { body: { access_token: 'secret', refresh_token: 'secret' } },
  ],
  ['gives something else than JSON', { body: '<html>secret' }],
  ['gets no answer', 'hang up'],
] as const) {
  test(`logs in again when refreshing ${name}`, async () => {
    await accessToken();
    date += 60 * MINUTE;
    homely.reply(REFRESH, reply);
    homely.reply(LOGIN, { body: homely.token({ access_token: 'new' }) });
    assert.equal(await accessToken(), 'new');
    assert.equal(await accessToken(), 'new');
    assert.deepEqual(homely.paths(), [LOGIN, REFRESH, LOGIN]);
    assert.match(log.lines.join('\n'), /^warn Refresh token failed; .+/);
    assert.doesNotMatch(log.lines.join('\n'), /secret|made-up/);
  });
}

test('simultaneous callers share one login and one refresh', async () => {
  const three = () => Promise.all([1, 2, 3].map(accessToken));
  assert.equal(new Set(await three()).size, 1);
  assert.deepEqual(homely.paths(), [LOGIN]);
  date += 60 * MINUTE;
  assert.equal(new Set(await three()).size, 1);
  assert.deepEqual(homely.paths(), [LOGIN, REFRESH]);
});

test('simultaneous callers share a failure, and the next one tries again', async () => {
  homely.reply(LOGIN, { status: 500 }, { body: homely.token() });
  const results = await Promise.allSettled([accessToken(), accessToken()]);
  assert.deepEqual(
    results.map((r) => r.status),
    ['rejected', 'rejected']
  );
  assert.equal(homely.requests.length, 1);
  await accessToken();
  assert.equal(homely.requests.length, 2);
});

for (const status of [400, 401, 403]) {
  test(`waits four minutes after a login rejected with ${status}`, async () => {
    homely.reply(LOGIN, { status, body: 'secret' }, { body: homely.token() });
    await assert.rejects(accessToken(), (err: Error) => {
      assert.match(
        err.message,
        new RegExp(`${status}.*user name and password`)
      );
      assert.doesNotMatch(err.message, /secret|made-up/);
      return true;
    });
    // Setting the system time must not end the wait
    date += 60 * MINUTE;
    monotonic += 4 * MINUTE - 1;
    await assert.rejects(accessToken(), /waiting before trying again/);
    assert.equal(homely.requests.length, 1);

    monotonic += 1;
    await accessToken();
    assert.equal(homely.requests.length, 2);
  });
}

for (const [name, reply] of [
  ['a server error', { status: 503 }],
  ['no answer', 'hang up'],
] as const) {
  test(`does not wait after ${name}`, async () => {
    homely.reply(LOGIN, reply, { body: homely.token() });
    await assert.rejects(accessToken());
    await accessToken();
    assert.equal(homely.requests.length, 2);
  });
}

for (const field of ['access_token', 'refresh_token', 'expires_in']) {
  test(`does not use a token without ${field}`, async () => {
    homely.reply(
      LOGIN,
      { body: homely.token({ [field]: undefined }) },
      { body: homely.token({ access_token: 'usable' }) }
    );
    await assert.rejects(accessToken(), /malformed token/);
    assert.match(log.lines.join('\n'), /^error .*missing required fields/);
    assert.doesNotMatch(log.lines.join('\n'), /made-up/);
    assert.equal(await accessToken(), 'usable');
  });
}

test('invalidating a token does not discard a newer one', async () => {
  const old = await authenticator.getToken();
  authenticator.invalidate(old);
  const newer = await authenticator.getToken();
  assert.notEqual(newer.access_token, old.access_token);
  authenticator.invalidate(old);
  assert.equal(await authenticator.getToken(), newer);
  assert.deepEqual(homely.paths(), [LOGIN, LOGIN]);
});
