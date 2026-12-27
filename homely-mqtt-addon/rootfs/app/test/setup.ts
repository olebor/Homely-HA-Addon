// Runs before every test file: no broker, no database file, no real account
process.env.NODE_CONFIG = JSON.stringify({
  logLevel: 'silent',
  mqtt: { enabled: false },
  homely: { host: '127.0.0.1:1' },
  database: { connection: { storage: ':memory:' } },
});
process.env.SUPPRESS_NO_CONFIG_WARNING = '1';
// Vitest sets it, and `config` would look for other files than in the add-on
delete process.env.NODE_ENV;
