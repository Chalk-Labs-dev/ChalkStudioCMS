import { MiddlewareHandler } from 'hono';
import { Env, Variables } from '../types';
import { createAuthMiddleware } from './auth';

/**
 * Cloudflare Zero Trust (Access) Authentication Middleware.
 * Thin backwards-compatible wrapper around createAuthMiddleware.
 */
export const zeroTrustAuth = (): MiddlewareHandler<{ Bindings: Env; Variables: Variables }> => {
  return createAuthMiddleware({ provider: 'cloudflare_access' });
};
