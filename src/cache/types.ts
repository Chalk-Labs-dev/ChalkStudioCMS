import { Env } from '../types';

export interface CacheAdapter {
  readonly __isCacheAdapter?: true;
  get(req: Request | string): Promise<Response | null>;
  put(req: Request | string, res: Response): Promise<void>;
  delete(req: Request | string): Promise<boolean>;
  purge(paths: string[], baseUrl?: string): Promise<void>;
}

export interface CacheWarmContext {
  req: { url: string };
  env?: Env;
  executionCtx?: { waitUntil: (promise: Promise<any>) => void };
  fetcher?: { fetch: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response> };
  app?: { fetch: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response> };
}
