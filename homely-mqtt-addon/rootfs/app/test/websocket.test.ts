import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import https from 'node:https';
import { mock, test } from 'node:test';
import { listenToSocket } from '../homely/api';
import { authenticator } from '../homely/auth';
import { Token } from '../models/token';

test('connects with ws, not with the WebSocket built into Node', async () => {
  const never = new Promise<never>(() => undefined);
  const token = { access_token: 'made-up' } as Token;
  const getToken = mock.method(authenticator, 'getToken', () => never);
  getToken.mock.mockImplementationOnce(async () => token);

  // Only ws makes its connection with https.get
  const requested = new Promise<string>((resolve) =>
    mock.method(https, 'get', (options: https.RequestOptions) => {
      resolve(String(options.path));
      const request = new EventEmitter();
      setImmediate(() => request.emit('error', new Error('refused')));
      return Object.assign(request, { abort: () => undefined });
    })
  );
  void listenToSocket(
    'loc-1',
    () => undefined,
    () => undefined
  );

  const timeout = new Promise<string>((resolve) =>
    setTimeout(resolve, 2_000, 'https.get was not used').unref()
  );
  assert.match(
    await Promise.race([requested, timeout]),
    /^\/socket\.io\/\?locationId=loc-1&/
  );
});
