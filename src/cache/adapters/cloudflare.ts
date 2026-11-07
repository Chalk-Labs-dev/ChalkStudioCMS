import { CacheAdapter } from '../types';

export class CloudflareCacheAdapter implements CacheAdapter {
  readonly __isCacheAdapter = true;
  private readonly customCache?: Cache;

  constructor(customCache?: Cache) {
    this.customCache = customCache;
  }

  private getCache(): Cache | undefined {
    if (this.customCache) return this.customCache;
    return typeof caches !== 'undefined' ? caches.default : undefined;
  }

  private toRequest(req: Request | string): Request {
    if (typeof req === 'string') {
      try {
        return new Request(new URL(req, 'http://localhost').toString());
      } catch {
        return new Request(req);
      }
    }
    return req;
  }

  async get(req: Request | string): Promise<Response | null> {
    const cache = this.getCache();
    if (!cache) return null;
    try {
      const match = await cache.match(this.toRequest(req));
      return match || null;
    } catch {
      return null;
    }
  }

  async put(req: Request | string, res: Response): Promise<void> {
    const cache = this.getCache();
    if (!cache) return;
    try {
      await cache.put(this.toRequest(req), res.clone());
    } catch (err) {
      console.error('CloudflareCacheAdapter.put error:', err);
    }
  }

  async delete(req: Request | string): Promise<boolean> {
    const cache = this.getCache();
    if (!cache) return false;
    try {
      return await cache.delete(this.toRequest(req));
    } catch {
      return false;
    }
  }

  async purge(paths: string[], baseUrl = 'http://localhost'): Promise<void> {
    const cache = this.getCache();
    if (!cache) return;

    for (const path of paths) {
      try {
        const targetUrl = new URL(path, baseUrl).toString();
        await cache.delete(new Request(targetUrl));
      } catch (err) {
        console.error(`CloudflareCacheAdapter.purge error for ${path}:`, err);
      }
    }
  }
}
