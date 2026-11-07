import { describe, it, expect, vi } from 'vitest';
import app from '../src/index';
import { Env } from '../src/types';

describe('Phase 1 Infrastructure & Bindings Smoke Test', () => {
  const mockBucket: Partial<R2Bucket> = {
    list: vi.fn().mockResolvedValue({
      objects: [],
      truncated: false,
      cursor: undefined,
      delimitedPrefixes: []
    }),
    get: vi.fn().mockResolvedValue(null),
    put: vi.fn().mockResolvedValue(null),
    delete: vi.fn().mockResolvedValue(undefined)
  };

  const mockEnv: Env = {
    BUCKET: mockBucket as R2Bucket,
    APP: {
      fetch: vi.fn().mockResolvedValue(new Response('OK', { status: 200 }))
    } as unknown as Fetcher,
    BLOG_TITLE: 'The Chalkboard',
    BLOG_URL: 'https://thechalkboard.io',
    DISQUS_SHORTNAME: 'thechalkboard',
    ECHOTHREAD_SHORTNAME: 'thechalkboard',
    ECHOTHREAD_API_KEY: 'VWSqkitwuvlNRw1cHEwvm_TcDbqZd58lwvAozV0k41c',
    GITHUB_REPO: 'chalklabs/the-chalkboard',
    GITHUB_TOKEN: 'ghp_test_token'
  };

  it('Gate 1: Smoke test returns 200 OK confirming access to c.env.BUCKET', async () => {
    const res = await app.request('/health', {}, mockEnv);
    expect(res.status).toBe(200);

    const body = await res.json() as any;
    expect(body.status).toBe('ok');
    expect(body.bindings.bucket).toBe(true);
    expect(body.bindings.blog_title).toBe('The Chalkboard');
    expect(body.bindings.blog_url).toBe('https://thechalkboard.io');
    expect(body.bindings.echothread_shortname).toBe('thechalkboard');
    expect(body.bindings.echothread_api_key).toBe('configured');
    expect(mockBucket.list).toHaveBeenCalledWith({ limit: 1 });
  });

  it('Gate 1: Fails with 500 if c.env.BUCKET is missing', async () => {
    const envWithoutBucket = { ...mockEnv, BUCKET: undefined as unknown as R2Bucket };
    const res = await app.request('/health', {}, envWithoutBucket);
    expect(res.status).toBe(500);

    const body = await res.json() as any;
    expect(body.status).toBe('error');
    expect(body.message).toContain('R2 BUCKET binding not found');
  });

  it('Gate 1: Safely handles missing env object with 500', async () => {
    const res = await app.request('/health', {});
    expect(res.status).toBe(500);

    const body = await res.json() as any;
    expect(body.status).toBe('error');
    expect(body.message).toContain('R2 BUCKET binding not found');
  });

  it('Gate 1: Returns 500 if c.env.BUCKET.list throws an error', async () => {
    const failingBucket: Partial<R2Bucket> = {
      list: vi.fn().mockRejectedValue(new Error('R2 storage connection timeout'))
    };
    const envWithFailingBucket = { ...mockEnv, BUCKET: failingBucket as R2Bucket };
    const res = await app.request('/health', {}, envWithFailingBucket);
    expect(res.status).toBe(500);

    const body = await res.json() as any;
    expect(body.status).toBe('error');
    expect(body.message).toContain('Failed to access R2 bucket: R2 storage connection timeout');
  });

  it('Root endpoint returns 200 OK with platform metadata', async () => {
    const res = await app.request('/', { headers: { Accept: 'application/json' } }, mockEnv);
    expect(res.status).toBe(200);

    const body = await res.json() as any;
    expect(body.name).toBe('The Chalkboard');
    expect(body.status).toBe('Phase 1 Initialized');
    expect(body.bucket_bound).toBe(true);
  });

  it('CORS: Preflight OPTIONS request to /api/posts returns allowed headers without 401', async () => {
    const res = await app.request('/api/posts', {
      method: 'OPTIONS',
      headers: {
        Origin: 'https://thechalkboard.io',
        'Access-Control-Request-Method': 'POST',
        'Access-Control-Request-Headers': 'Content-Type, Cf-Access-Jwt-Assertion'
      }
    }, mockEnv);

    expect(res.status).toBe(204);
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe('https://thechalkboard.io');
    expect(res.headers.get('Access-Control-Allow-Methods')).toContain('POST');
  });

  it('Zero Trust: Blocks unauthenticated access to /admin with 401', async () => {
    const res = await app.request('/admin', {}, mockEnv);
    expect(res.status).toBe(401);
    const body = await res.json() as any;
    expect(body.error).toBe('UNAUTHORIZED');
  });

  it('Zero Trust: Blocks unauthenticated access to /api/posts with 401', async () => {
    const res = await app.request('/api/posts', {}, mockEnv);
    expect(res.status).toBe(401);
    const body = await res.json() as any;
    expect(body.error).toBe('UNAUTHORIZED');
  });

  it('Zero Trust: Allows access with authenticated user email verified by Cloudflare Access', async () => {
    const res = await app.request('/admin', {
      headers: {
        'Cf-Access-Authenticated-User-Email': 'ogoinjasamuel@gmail.com'
      }
    }, mockEnv);
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).toContain('The Chalkboard CMS Studio Shell');
  });

  it('Zero Trust: Allows access with valid staff email (isaac@chalklabs.io)', async () => {
    const res = await app.request('/admin', {
      headers: {
        'Cf-Access-Authenticated-User-Email': 'isaac@chalklabs.io'
      }
    }, mockEnv);
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).toContain('The Chalkboard CMS Studio Shell');
  });

  it('Zero Trust: Allows access with valid staff domain (@chalklabs.io)', async () => {
    const res = await app.request('/admin', {
      headers: {
        'Cf-Access-Authenticated-User-Email': 'elena@chalklabs.io'
      }
    }, mockEnv);
    expect(res.status).toBe(200);
  });

  it('Zero Trust: Allows access with valid Bearer token matching GITHUB_TOKEN', async () => {
    const res = await app.request('/admin', {
      headers: {
        Authorization: 'Bearer ghp_test_token'
      }
    }, mockEnv);
    expect(res.status).toBe(200);
  });

  it('Zero Trust: Blocks invalid Bearer token with 401 Unauthorized', async () => {
    const res = await app.request('/admin', {
      headers: {
        Authorization: 'Bearer invalid_secret_token'
      }
    }, mockEnv);
    expect(res.status).toBe(401);
  });

  it('Zero Trust: Allows access with Cf-Access-Jwt-Assertion header', async () => {
    const res = await app.request('/admin', {
      headers: {
        'Cf-Access-Jwt-Assertion': 'mock.cf-access.jwt-assertion-token'
      }
    }, mockEnv);
    expect(res.status).toBe(200);
  });

  it('Admin shell route returns 200 OK for both /admin and /admin/ when authenticated', async () => {
    const resSlash = await app.request('/admin/', {
      headers: {
        'Cf-Access-Authenticated-User-Email': 'isaac@chalklabs.io'
      }
    }, mockEnv);
    expect(resSlash.status).toBe(200);
    const text = await resSlash.text();
    expect(text).toContain('The Chalkboard CMS Studio Shell');
  });

  it('Favicon and Logo delivery: /favicon.svg, /favicon.ico, and /assets/logo.svg return logo mark (1).svg with image/svg+xml', async () => {
    const resSvg = await app.request('/favicon.svg', {}, mockEnv);
    expect(resSvg.status).toBe(200);
    expect(resSvg.headers.get('Content-Type')).toBe('image/svg+xml; charset=utf-8');
    expect(resSvg.headers.get('Cache-Control')).toContain('immutable');
    const svgText = await resSvg.text();
    expect(svgText).toContain('<svg');
    expect(svgText).toContain('#6C29B9');
    expect(svgText).toContain('M286.396 70.6963');

    const resIco = await app.request('/favicon.ico', {}, mockEnv);
    expect(resIco.status).toBe(200);
    expect(resIco.headers.get('Content-Type')).toBe('image/svg+xml; charset=utf-8');
    const icoText = await resIco.text();
    expect(icoText).toContain('<svg');
    expect(icoText).toContain('M286.396 70.6963');

    const resLogo = await app.request('/assets/logo.svg', {}, mockEnv);
    expect(resLogo.status).toBe(200);
    expect(resLogo.headers.get('Content-Type')).toBe('image/svg+xml; charset=utf-8');
    const logoText = await resLogo.text();
    expect(logoText).toContain('M286.396 70.6963');
  });
});
