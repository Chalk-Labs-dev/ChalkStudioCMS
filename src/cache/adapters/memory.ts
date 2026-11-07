import { CacheAdapter } from '../types';

export interface MemoryCacheOptions {
  ttl?: number; // Default TTL in seconds (default 3600)
}

interface StoredResponse {
  body: ArrayBuffer;
  status: number;
  statusText: string;
  headers: [string, string][];
  expiresAt: number;
}

export class MemoryCacheAdapter implements CacheAdapter {
  readonly __isCacheAdapter = true;
  private readonly defaultTtl: number;
  private readonly store = new Map<string, StoredResponse>();

  constructor(options?: MemoryCacheOptions) {
    this.defaultTtl = options?.ttl ?? 3600;
  }

  private normalizeKey(req: Request | string): string {
    if (typeof req === 'string') {
      try {
        return new URL(req, 'http://localhost').toString();
      } catch {
        return req;
      }
    }
    return req.url;
  }

  private parseMaxAge(res: Response): number | null {
    const cc = res.headers.get('Cache-Control');
    if (!cc) return null;
    const sMatch = cc.match(/s-maxage=(\d+)/i);
    if (sMatch) return parseInt(sMatch[1], 10);
    const match = cc.match(/max-age=(\d+)/i);
    return match ? parseInt(match[1], 10) : null;
  }

  async get(req: Request | string): Promise<Response | null> {
    const key = this.normalizeKey(req);
    const item = this.store.get(key);
    if (!item) {
      return null;
    }

    if (Date.now() > item.expiresAt) {
      this.store.delete(key);
      return null;
    }

    const headers = new Headers(item.headers);
    return new Response(item.body.slice(0), {
      status: item.status,
      statusText: item.statusText,
      headers,
    });
  }

  async put(req: Request | string, res: Response): Promise<void> {
    const key = this.normalizeKey(req);
    const bodyBuffer = await res.clone().arrayBuffer();

    const maxAge = this.parseMaxAge(res);
    const ttlSeconds = maxAge !== null ? maxAge : this.defaultTtl;
    const expiresAt = Date.now() + ttlSeconds * 1000;

    const headersList: [string, string][] = [];
    res.headers.forEach((val, name) => {
      headersList.push([name, val]);
    });

    this.store.set(key, {
      body: bodyBuffer,
      status: res.status,
      statusText: res.statusText,
      headers: headersList,
      expiresAt,
    });
  }

  async delete(req: Request | string): Promise<boolean> {
    const key = this.normalizeKey(req);
    return this.store.delete(key);
  }

  async purge(paths: string[], baseUrl = 'http://localhost'): Promise<void> {
    for (const p of paths) {
      const fullUrl = new URL(p, baseUrl).toString();
      this.store.delete(fullUrl);

      // Also clean any keys matching pathname
      try {
        const targetPath = new URL(p, baseUrl).pathname;
        for (const storedKey of this.store.keys()) {
          try {
            const storedPath = new URL(storedKey).pathname;
            if (storedPath === targetPath) {
              this.store.delete(storedKey);
            }
          } catch {
            if (storedKey === p) {
              this.store.delete(storedKey);
            }
          }
        }
      } catch {
        this.store.delete(p);
      }
    }
  }

  clear(): void {
    this.store.clear();
  }

  size(): number {
    return this.store.size;
  }

  keys(): string[] {
    return Array.from(this.store.keys());
  }
}
