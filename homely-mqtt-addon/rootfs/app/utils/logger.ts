import pino from 'pino';
import config from 'config';
import { Config } from '../models/config';

const logLevel = config.get<Config['logLevel']>('logLevel');

export const logger = pino({
  level: logLevel ?? 'info',
  serializers: { err: pino.stdSerializers.err },
  transport: {
    target: 'pino-pretty',
    options: {
      colorize: true,
    },
  },
});

/** The message of an error, without other properties, tokens or ids. */
export const errorSummary = (err: unknown): string =>
  String(err instanceof Error ? err.message : err)
    .replace(/Bearer(\s|%20)*[^\s&"]+/gi, 'Bearer <hidden>')
    .replace(/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/gi, '<id>')
    .replace(/[\w.~+-]{40,}/g, '<hidden>')
    .slice(0, 200);
