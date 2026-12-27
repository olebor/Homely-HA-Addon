import fetch from 'node-fetch';
import { Token } from '../models/token';
import { errorSummary, logger } from '../utils/logger';
import { monotonicNow } from '../utils/clock';
import { agent, HTTP_TIMEOUT_MS, readJson } from './http';
import config from 'config';

const LOGIN_REJECTED = new Set([400, 401, 403]);
/**
 * How long to wait after a rejected login. It can be temporary, but trying a
 * wrong password often could lock the account.
 */
const LOGIN_PAUSE_MS = 4 * 60 * 1000;

const host = config.get<string>('homely.host');
const uri = `https://${host}/homely`;

/** Renew the token a little early, without wasting most of a short-lived one. */
const expiresAt = (expiresIn: number) =>
  Date.now() + (expiresIn - Math.min(50, expiresIn * 0.1)) * 1000;

function setExpiry(token: Token) {
  token.exp = expiresAt(token.expires_in);
  // Without a lifetime, try the refresh token anyway
  token.refresh_exp = token.refresh_expires_in
    ? expiresAt(token.refresh_expires_in)
    : Infinity;
}

class Authentication {
  private token?: Token;
  private pending?: Promise<Token>;
  private rejectedAt = -Infinity;

  /**
   * Authenticate with homely and store the token
   * @private
   * @returns {Promise<Token>}
   */
  private async auth() {
    if (monotonicNow() - this.rejectedAt < LOGIN_PAUSE_MS) {
      throw new Error('Homely rejected the login; waiting before trying again');
    }
    const res = await fetch(`${uri}/oauth/token`, {
      method: 'POST',
      timeout: HTTP_TIMEOUT_MS,
      agent,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        username: process.env.HOMELY_USER,
        password: process.env.HOMELY_PASSWORD,
      }),
    });
    if (res.status >= 400) {
      const message = `Homely auth failed with status ${res.status}: ${res.statusText}`;
      if (!LOGIN_REJECTED.has(res.status)) throw new Error(message);
      this.rejectedAt = monotonicNow();
      throw new Error(`${message}. Check the user name and password`);
    }
    const token = await readJson<Token>(res, 'auth');
    if (!token.expires_in || !token.access_token || !token.refresh_token) {
      logger.error(
        'Token payload from Homely is missing required fields (access_token, expires_in, refresh_token)'
      );
      throw new Error('Homely auth returned malformed token payload');
    }
    setExpiry(token);
    this.token = token;
    logger.debug(
      `Authenticated. Token expires at ${new Date(token.exp).toISOString()}`
    );
    return token;
  }

  /**
   * Use the refresh token to get a new access token
   * @private
   * @returns {Promise<Token>}
   */
  private async refreshToken(refresh_token: string) {
    const res = await fetch(`${uri}/oauth/refresh-token`, {
      method: 'POST',
      timeout: HTTP_TIMEOUT_MS,
      agent,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        grant_type: 'refresh_token',
        refresh_token,
      }),
    });
    if (res.status >= 400) {
      throw new Error(
        `Homely refresh-token failed with status ${res.status}: ${res.statusText}`
      );
    }
    const refreshed = await readJson<Token>(res, 'refresh-token');
    if (
      !refreshed.expires_in ||
      !refreshed.access_token ||
      !refreshed.refresh_token
    ) {
      throw new Error('Homely refresh-token returned malformed token payload');
    }
    setExpiry(refreshed);
    this.token = refreshed;
    return refreshed;
  }

  /**
   * Stop using a token that Homely has rejected
   */
  public invalidate(token: Token) {
    if (this.token === token) this.token = undefined;
  }

  /**
   * Get the token. Simultaneous callers share one request.
   * @returns {Promise<Token>}
   */
  public getToken(): Promise<Token> {
    this.pending ??= this.fetchToken().finally(() => {
      this.pending = undefined;
    });
    return this.pending;
  }

  /**
   * Get the token, either from cache, by refresh-token or by authenticating
   * @returns {Promise<Token>}
   */
  private async fetchToken() {
    if (this.token && this.token.exp > Date.now()) {
      logger.debug('Using cached token');
      return this.token;
    }
    if (this.token && this.token.refresh_exp > Date.now()) {
      logger.debug('Refreshing token');
      try {
        return await this.refreshToken(this.token.refresh_token);
      } catch (err) {
        logger.warn(
          `Refresh token failed; falling back to full re-auth: ${errorSummary(
            err
          )}`
        );
      }
    }
    logger.debug('Authenticating');
    return await this.auth();
  }
}

export const authenticator = new Authentication();
