import https from 'node:https';
import { Response } from 'node-fetch';

/** node-fetch has no timeout of its own, and a stalled request never returns. */
export const HTTP_TIMEOUT_MS = 30_000;

/**
 * node-fetch asks the server to close the connection after each request, but
 * Node's default agent would use it again, and the server may not answer then.
 */
export const agent = new https.Agent({ keepAlive: false });

/** Parse a response without quoting its content in the error message. */
export async function readJson<T>(res: Response, label: string): Promise<T> {
  const body = await res.text();
  try {
    return JSON.parse(body);
  } catch {
    throw new Error(`Homely ${label} response is not valid JSON`);
  }
}
