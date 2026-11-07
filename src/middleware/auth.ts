import { MiddlewareHandler } from 'hono';
import { Env, Variables } from '../types';
import { AuthConfig } from '../config/types';

/**
 * Unified Authentication Middleware Factory for ChalkStudio CMS.
 * Supports:
 * - 'cloudflare_access': Cloudflare Zero Trust Access headers and cookies
 * - 'local': Frictionless local development with mock editor identity
 * - 'bearer': Simple Bearer token authentication for self-hosted instances
 */
export const createAuthMiddleware = (
  config?: AuthConfig
): MiddlewareHandler<{ Bindings: Env; Variables: Variables }> => {
  return async (c, next) => {
    // OPTIONS requests are CORS preflights and must never be blocked by auth
    if (c.req.method === 'OPTIONS') {
      return next();
    }

    const effectiveAuth = config || c.get('config')?.auth || { provider: 'cloudflare_access' };
    const provider = effectiveAuth.provider || 'cloudflare_access';

    // -------------------------------------------------------------------------
    // 1. Local Development Mode
    // -------------------------------------------------------------------------
    if (provider === 'local' || (provider as string) === 'dev') {
      const explicitEmail = c.req.header('Cf-Access-Authenticated-User-Email');
      const email = explicitEmail && explicitEmail.trim().length > 0
        ? explicitEmail.trim()
        : effectiveAuth.default_user?.email || 'dev@chalkstudio.local';

      c.set('userEmail', email);
      return next();
    }

    // -------------------------------------------------------------------------
    // 2. Bearer Token Mode
    // -------------------------------------------------------------------------
    if (provider === 'bearer') {
      const authHeader = c.req.header('Authorization');
      if (authHeader && authHeader.startsWith('Bearer ')) {
        const token = authHeader.slice(7).trim();
        const expectedToken =
          effectiveAuth.token ||
          (c.env as any)?.CHALKSTUDIO_API_TOKEN ||
          c.env?.GITHUB_TOKEN;

        if (expectedToken && token === expectedToken) {
          const email = effectiveAuth.default_user?.email || 'editor@chalkstudio.local';
          c.set('userEmail', email);
          return next();
        }
      }

      return c.json(
        {
          error: 'UNAUTHORIZED',
          message: 'Valid Bearer token required.',
        },
        401
      );
    }

    // -------------------------------------------------------------------------
    // 3. Cloudflare Zero Trust (Access) Mode (Default)
    // -------------------------------------------------------------------------
    const userEmail = c.req.header('Cf-Access-Authenticated-User-Email');
    if (userEmail && userEmail.trim().length > 0) {
      c.set('userEmail', userEmail.trim());
      return next();
    }

    const jwtAssertion = c.req.header('Cf-Access-Jwt-Assertion');
    const cookieHeader = c.req.header('Cookie');
    const hasCfAuthCookie = !!cookieHeader && cookieHeader.includes('CF_Authorization=');

    if ((jwtAssertion && jwtAssertion.trim().length > 0) || hasCfAuthCookie) {
      c.set('userEmail', 'staff@usechalkos.com');
      return next();
    }

    const authHeader = c.req.header('Authorization');
    if (authHeader && authHeader.startsWith('Bearer ')) {
      const token = authHeader.slice(7).trim();
      const expectedToken = effectiveAuth.token || c.env?.GITHUB_TOKEN;
      if (expectedToken && token === expectedToken) {
        c.set('userEmail', 'service-account@usechalkos.com');
        return next();
      }
    }

    return c.json(
      {
        error: 'UNAUTHORIZED',
        message: 'Cloudflare Zero Trust Access authentication required.',
      },
      401
    );
  };
};
