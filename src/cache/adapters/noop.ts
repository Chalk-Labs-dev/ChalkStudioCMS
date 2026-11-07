import { CacheAdapter } from '../types';

export class NoopCacheAdapter implements CacheAdapter {
  readonly __isCacheAdapter = true;

  async get(_req: Request | string): Promise<Response | null> {
    return null;
  }

  async put(_req: Request | string, _res: Response): Promise<void> {
    return;
  }

  async delete(_req: Request | string): Promise<boolean> {
    return false;
  }

  async purge(_paths: string[], _baseUrl?: string): Promise<void> {
    return;
  }
}
