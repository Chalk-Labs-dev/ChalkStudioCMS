import { describe, it, expect, vi } from 'vitest';
import { MemoryCacheAdapter } from '../src/cache/adapters/memory';
import { NoopCacheAdapter } from '../src/cache/adapters/noop';
import { CloudflareCacheAdapter } from '../src/cache/adapters/cloudflare';
import { invalidateAndWarmCache } from '../src/cache';

describe('MemoryCacheAdapter & Cache Abstraction', () => {
  it('stores and retrieves cached HTTP responses', async () => {
    const cache = new MemoryCacheAdapter({ ttl: 60 });
    const req = new Request('http://localhost:8787/stories');
    const res = new Response('<html>Stories Page</html>', {
      status: 200,
      headers: { 'Content-Type': 'text/html; charset=utf-8' },
    });

    await cache.put(req, res);

    // First get
    const cached1 = await cache.get(req);
    expect(cached1).not.toBeNull();
    expect(cached1?.status).toBe(200);
    expect(await cached1?.text()).toBe('<html>Stories Page</html>');

    // Second get confirms response body is reusable (not locked / drained)
    const cached2 = await cache.get(req);
    expect(cached2).not.toBeNull();
    expect(await cached2?.text()).toBe('<html>Stories Page</html>');
  });

  it('respects TTL expiration and purges expired entries', async () => {
    const cache = new MemoryCacheAdapter({ ttl: 1 }); // 1 second TTL
    const req = 'http://localhost:8787/temporary';
    const res = new Response('Ephemeral', {
      headers: { 'Cache-Control': 'max-age=1' },
    });

    await cache.put(req, res);
    expect(await cache.get(req)).not.toBeNull();

    // Advance time or wait beyond 1s
    await new Promise((resolve) => setTimeout(resolve, 1100));

    const expired = await cache.get(req);
    expect(expired).toBeNull();
  });

  it('deletes individual keys and purges multiple paths', async () => {
    const cache = new MemoryCacheAdapter();
    await cache.put('http://localhost:8787/', new Response('Home'));
    await cache.put('http://localhost:8787/stories', new Response('Stories'));
    await cache.put('http://localhost:8787/posts/my-post', new Response('Post'));

    expect(cache.size()).toBe(3);

    // Delete single key
    const deleted = await cache.delete('http://localhost:8787/stories');
    expect(deleted).toBe(true);
    expect(await cache.get('http://localhost:8787/stories')).toBeNull();

    // Purge multiple paths
    await cache.purge(['/', '/posts/my-post'], 'http://localhost:8787');
    expect(await cache.get('http://localhost:8787/')).toBeNull();
    expect(await cache.get('http://localhost:8787/posts/my-post')).toBeNull();
    expect(cache.size()).toBe(0);
  });

  it('NoopCacheAdapter safely ignores puts and returns null gets', async () => {
    const noop = new NoopCacheAdapter();
    await noop.put('http://localhost:8787/anything', new Response('OK'));
    expect(await noop.get('http://localhost:8787/anything')).toBeNull();
    expect(await noop.delete('http://localhost:8787/anything')).toBe(false);
    await noop.purge(['/anything']);
  });

  it('CloudflareCacheAdapter handles environment without caches.default gracefully', async () => {
    const cfCache = new CloudflareCacheAdapter();
    expect(await cfCache.get('http://localhost/test')).toBeNull();
    await cfCache.put('http://localhost/test', new Response('OK'));
    expect(await cfCache.delete('http://localhost/test')).toBe(false);
    await cfCache.purge(['/test']);
  });

  it('works with invalidateAndWarmCache using custom CacheAdapter', async () => {
    const cache = new MemoryCacheAdapter();
    await cache.put('http://localhost:8787/stories', new Response('Old Stories'));

    const mockFetch = vi.fn().mockResolvedValue(
      new Response('Fresh Stories', { status: 200, headers: { 'Content-Type': 'text/html' } })
    );

    const warmCtx = {
      req: { url: 'http://localhost:8787/stories' },
      env: {
        APP: { fetch: mockFetch } as any,
      } as any,
    };

    await invalidateAndWarmCache(warmCtx, ['/stories'], cache);

    expect(mockFetch).toHaveBeenCalled();
    const warmed = await cache.get('http://localhost:8787/stories');
    expect(warmed).not.toBeNull();
    expect(await warmed?.text()).toBe('Fresh Stories');
  });

  it('warms cache using local app dispatcher when c.env.APP.fetch is absent', async () => {
    const cache = new MemoryCacheAdapter();
    const mockRequest = vi.fn().mockResolvedValue(
      new Response('Dispatched Fresh Content', { status: 200, headers: { 'Content-Type': 'text/html' } })
    );

    const warmCtx = {
      req: { url: 'http://localhost:8787/posts/my-post' },
      get: (key: string) => {
        if (key === 'app') {
          return { request: mockRequest };
        }
        return undefined;
      },
    };

    await invalidateAndWarmCache(warmCtx as any, ['/posts/my-post'], cache);

    expect(mockRequest).toHaveBeenCalled();
    const cached = await cache.get('http://localhost:8787/posts/my-post');
    expect(cached).not.toBeNull();
    expect(await cached?.text()).toBe('Dispatched Fresh Content');
  });

  it('safely handles relative paths in CloudflareCacheAdapter', async () => {
    const cfCache = new CloudflareCacheAdapter();
    // In node test env without caches.default, get/put/delete should gracefully resolve
    const match = await cfCache.get('/relative-path');
    expect(match).toBeNull();

    await expect(cfCache.put('/relative-path', new Response('OK'))).resolves.not.toThrow();
    const deleted = await cfCache.delete('/relative-path');
    expect(deleted).toBe(false);
  });

  it('respects s-maxage directive in Cache-Control header over max-age in MemoryCacheAdapter', async () => {
    const cache = new MemoryCacheAdapter({ ttl: 100 });
    const res = new Response('Shared Cached Content', {
      headers: {
        'Cache-Control': 'public, max-age=10, s-maxage=2',
      },
    });

    await cache.put('http://localhost/shared', res);
    expect(await cache.get('http://localhost/shared')).not.toBeNull();

    // After 2.1 seconds, s-maxage expires
    await new Promise((r) => setTimeout(r, 2100));
    expect(await cache.get('http://localhost/shared')).toBeNull();
  });

  it('warms cache using appFetcher or fetcher fallback when c.env.APP is absent', async () => {
    const cache = new MemoryCacheAdapter();
    const mockFetcher = vi.fn().mockResolvedValue(
      new Response('AppFetcher Content', { status: 200, headers: { 'Content-Type': 'text/html' } })
    );

    const warmCtx = {
      req: { url: 'http://localhost:8787/stories' },
      get: (key: string) => (key === 'appFetcher' ? { fetch: mockFetcher } : undefined),
    };

    await invalidateAndWarmCache(warmCtx as any, ['/stories'], cache);
    expect(mockFetcher).toHaveBeenCalled();
    const cached = await cache.get('http://localhost:8787/stories');
    expect(cached).not.toBeNull();
    expect(await cached?.text()).toBe('AppFetcher Content');
  });
});
