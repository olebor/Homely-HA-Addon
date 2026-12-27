// Runs before every test file: no broker, no database file, no real account
import tls from 'node:tls';
import { homely, TLS_CERT } from './fake-homely';

process.env.NODE_CONFIG = JSON.stringify({
  logLevel: 'silent',
  mqtt: { enabled: false },
  homely: { host: await homely.listen() },
  database: { connection: { storage: ':memory:' } },
});
process.env.SUPPRESS_NO_CONFIG_WARNING = '1';
// Vitest sets it, and `config` would look for other files than in the add-on
delete process.env.NODE_ENV;
// Also when the shell or a .env file has a real account
process.env.HOMELY_USER = 'made-up-user';
process.env.HOMELY_PASSWORD = 'made-up-password';

// Trust the fake Homely, and nothing else. Not in the types for Node 20.
(
  tls as unknown as { setDefaultCACertificates(certs: string[]): void }
).setDefaultCACertificates([TLS_CERT]);
