import { CacheAdapter, CacheWarmContext } from './types';
import { CloudflareCacheAdapter } from './adapters/cloudflare';

export * from './types';
export * from './adapters';

/**
 * Programmatic cache invalidation and eager background warming engine.
 * 1. Instantly purges paths using CacheAdapter (defaults to CloudflareCacheAdapter)
 * 2. Eagerly refetches fresh responses via internal c.env.APP.fetch and warms cache
 */
export async function invalidateAndWarmCache(
  c: CacheWarmContext,
  paths: string[],
  cacheAdapter?: CacheAdapter
): Promise<void> {
  const adapter = cacheAdapter || new CloudflareCacheAdapter();
  const baseUrl = new URL(c.req.url).origin;

  // 1. Instant Cache Busting
  await adapter.purge(paths, baseUrl);

  // 2. Eager Background Re-Warming
  const warmTask = async () => {
    const fetchFn: ((req: Request) => Promise<Response>) | undefined =
      c.env?.APP?.fetch
        ? (req: Request) => c.env!.APP!.fetch(req)
        : (c as any).get?.('app')?.request
        ? (req: Request) => (c as any).get('app').request(req)
        : (c as any).get?.('app')?.fetch
        ? (req: Request) => (c as any).get('app').fetch(req)
        : (c as any).get?.('appFetcher')?.fetch
        ? (req: Request) => (c as any).get('appFetcher').fetch(req)
        : c.fetcher?.fetch
        ? (req: Request) => c.fetcher!.fetch(req)
        : (c as any).app?.request
        ? (req: Request) => (c as any).app.request(req)
        : (c as any).app?.fetch
        ? (req: Request) => (c as any).app.fetch(req)
        : undefined;

    if (!fetchFn) return;

    for (const path of paths) {
      try {
        const targetUrl = new URL(path, baseUrl).toString();
        const acceptHeader = path.endsWith('.xml') ? 'application/xml' : 'text/html';
        const internalReq = new Request(targetUrl, {
          headers: { Accept: acceptHeader },
        });
        const freshResponse = await fetchFn(internalReq);
        if (freshResponse && freshResponse.ok) {
          await adapter.put(internalReq, freshResponse.clone());
        }
      } catch (err) {
        console.error(`Cache warming error for ${path}:`, err);
      }
    }
  };

  try {
    if (c.executionCtx?.waitUntil) {
      c.executionCtx.waitUntil(warmTask());
      return;
    }
  } catch {
    // In test environments or when executionCtx is not attached
  }
  await warmTask();
}

/**
 * Resolves standard publication cache paths targeting:
 * /, /stories, /posts/:slug, /authors/:author, and /feed.xml
 */
export function getPostCachePaths(slug: string, author?: string, oldSlug?: string): string[] {
  const authorPath = author ? `/authors/${encodeURIComponent(author)}` : '/authors';
  const paths = [
    '/',
    '/stories',
    `/posts/${slug}`,
    authorPath,
    '/feed.xml',
  ];
  if (oldSlug && oldSlug !== slug) {
    paths.push(`/posts/${oldSlug}`);
  }
  return paths;
}
