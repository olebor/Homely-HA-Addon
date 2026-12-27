import assert from 'node:assert/strict';
import { beforeEach, test, vi } from 'vitest';
import { home } from '../homely/api';
import { authenticator } from '../homely/auth';
import { homely, LOGIN, REFRESH } from './fake-homely';

// Shorter, so that the test doesn't depend on how the timeout is made
vi.mock('../homely/http', async (original) => ({
  ...(await original<typeof import('../homely/http')>()),
  HTTP_TIMEOUT_MS: 100,
}));

beforeEach(() => homely.reset());

for (const [name, stall] of [
  ['no answer', 'stall'],
  ['half an answer', 'stall body'],
] as const) {
  test(`gives up on a login with ${name}`, async () => {
    homely.reply(LOGIN, stall);
    await assert.rejects(authenticator.getToken());
    assert.equal(homely.requests.length, 1);
  });

  test(`gives up on a refresh with ${name}`, async () => {
    // Expires at once
    homely.reply(LOGIN, { body: homely.token({ expires_in: 1e-9 }) });
    const old = await authenticator.getToken();
    homely.reply(REFRESH, stall);
    homely.reply(LOGIN, { body: homely.token() });
    const token = await authenticator.getToken();
    assert.notEqual(token.access_token, old.access_token);
    assert.deepEqual(homely.paths(), [LOGIN, REFRESH, LOGIN]);
    authenticator.invalidate(token);
  });

  test(`gives up on a request with ${name}`, async () => {
    homely.reply('/homely/home/loc-1', stall);
    await assert.rejects(home('loc-1'));
    assert.deepEqual(homely.paths(), [LOGIN, '/homely/home/loc-1']);
    authenticator.invalidate(await authenticator.getToken());
  });
}
