import assert from 'node:assert/strict';
import https from 'node:https';
import { PassThrough } from 'node:stream';
import { test, vi } from 'vitest';
import { home, locations } from '../homely/api';
import { authenticator } from '../homely/auth';
import { Token } from '../models/token';

test('uses a new connection for every request', async () => {
  const requests: Array<{ path: unknown; reused: boolean }> = [];
  vi.spyOn(https, 'request').mockImplementation(((
    options: https.RequestOptions
  ) => {
    const agent = (options.agent || https.globalAgent) as https.Agent;
    requests.push({ path: options.path, reused: !!agent.options.keepAlive });
    const request = new PassThrough();
    setImmediate(() => request.emit('error', new Error('refused')));
    return Object.assign(request, { abort: () => undefined });
  }) as unknown as typeof https.request);

  // An expired token, so that it is refreshed, and then logs in again
  (authenticator as unknown as { token: Token }).token = {
    access_token: 'old',
    refresh_token: 'old',
    exp: 0,
    refresh_exp: Infinity,
  } as Token;
  await assert.rejects(authenticator.getToken());
  vi.spyOn(authenticator, 'getToken').mockImplementation(
    async () => ({ access_token: 'new' }) as Token
  );
  await assert.rejects(locations());
  await assert.rejects(home('loc-1'));

  assert.deepEqual(requests, [
    { path: '/homely/oauth/refresh-token', reused: false },
    { path: '/homely/oauth/token', reused: false },
    { path: '/homely/locations', reused: false },
    { path: '/homely/home/loc-1', reused: false },
  ]);
});

test('logs in again when the refresh token has expired too', async () => {
  vi.restoreAllMocks();
  const paths: unknown[] = [];
  vi.spyOn(https, 'request').mockImplementation(((
    options: https.RequestOptions
  ) => {
    paths.push(options.path);
    const request = new PassThrough();
    setImmediate(() => request.emit('error', new Error('refused')));
    return Object.assign(request, { abort: () => undefined });
  }) as unknown as typeof https.request);
  (authenticator as unknown as { token: Token }).token = {
    refresh_token: 'old',
    exp: 0,
    refresh_exp: 0,
  } as Token;
  await assert.rejects(authenticator.getToken());
  assert.deepEqual(paths, ['/homely/oauth/token']);
});
