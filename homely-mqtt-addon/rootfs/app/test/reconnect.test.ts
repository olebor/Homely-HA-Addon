import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mock, test } from 'node:test';
import { authenticator } from '../homely/auth';
import { Token } from '../models/token';

test('tells when the websocket connects and disconnects', async () => {
  const sockets: EventEmitter[] = [];
  const io = () => {
    const socket = Object.assign(new EventEmitter(), {
      io: { engine: {} },
      close: () => undefined,
    });
    sockets.push(socket);
    return socket;
  };
  const id = require.resolve('socket.io-client');
  require.cache[id] = { id, loaded: true, exports: io } as NodeJS.Module;
  const { listenToSocket } = await import('../homely/api');
  // Later attempts wait here, so that the test can end
  const never = new Promise<never>(() => undefined);
  const getToken = mock.method(authenticator, 'getToken', () => never);
  getToken.mock.mockImplementationOnce(async () => ({}) as Token);

  const calls: string[] = [];
  void listenToSocket(
    'loc-1',
    () => calls.push('connected'),
    () => calls.push('disconnected')
  );
  const settle = () => new Promise((resolve) => setImmediate(resolve));
  await settle();
  sockets[0].emit('connect');
  await settle();
  assert.deepEqual(calls, ['connected']);
  sockets[0].emit('disconnect', 'transport close');
  await settle();
  assert.deepEqual(calls, ['connected', 'disconnected']);
});
