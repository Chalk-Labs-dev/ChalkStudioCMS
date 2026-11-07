import { serve, type ServerType } from '@hono/node-server';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createChalkStudioApp } from './app';
import { loadConfig, type ChalkStudioConfig } from './config';
import { FsStorageAdapter } from './storage/adapters/fs';
import { MemoryCacheAdapter } from './cache/adapters/memory';
import { FsTemplateResolver } from './templating/resolvers/fs';
import { defaultTemplateResolver } from './templating';
import { createAuthMiddleware } from './middleware/auth';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export interface StartServerOptions {
  port?: number;
  host?: string;
  dir?: string;
  config?: ChalkStudioConfig;
  prod?: boolean;
  silent?: boolean;
}

export interface ChalkStudioServer {
  app: any;
  server: ServerType;
  port: number;
  host: string;
  close: () => Promise<void>;
}

const MIME_TYPES: Record<string, string> = {
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
};

/**
 * Boots a local Node.js HTTP server for ChalkStudio.
 */
export async function startServer(options: StartServerOptions = {}): Promise<ChalkStudioServer> {
  const rootDir = path.resolve(options.dir || process.cwd());
  const port = options.port || Number(process.env.PORT) || 8787;
  const host = options.host || 'localhost';
  const prod = Boolean(options.prod);

  // 1. Load configuration from project root
  const configPath = path.join(rootDir, '_config.yml');
  const baseConfig = options.config || loadConfig({ configPath });
  const config: ChalkStudioConfig = {
    ...baseConfig,
    storage: {
      ...baseConfig.storage,
      provider: 'fs',
      directory: path.join(rootDir, baseConfig.storage?.directory || 'content'),
    },
    cache: {
      ...baseConfig.cache,
      provider: 'memory',
      ttl: baseConfig.cache?.ttl || 3600,
    },
    auth: {
      ...baseConfig.auth,
      provider: prod ? (baseConfig.auth?.provider || 'local') : 'local',
    },
  };

  // 2. Storage Adapter targeting ./content
  const contentDir = path.resolve(rootDir, config.storage.directory || 'content');
  const storage = new FsStorageAdapter(contentDir);

  // 3. Template Resolver targeting ./_layouts, ./_includes, and root
  const templates = new FsTemplateResolver({
    rootDir,
    fallback: defaultTemplateResolver,
  });

  // 4. Memory Cache Adapter
  const cache = new MemoryCacheAdapter({ ttl: config.cache.ttl });

  // 5. Auth Middleware
  const auth = createAuthMiddleware({
    provider: config.auth.provider,
    token: config.auth.token,
    default_user: config.auth.default_user || {
      email: 'editor@chalkstudio.local',
      name: 'Local Editor',
    },
  });

  // 6. Create ChalkStudio application instance
  const app = createChalkStudioApp({
    config,
    storage,
    cache,
    auth,
    templates,
  });

  // 7. Serve public assets from ./assets/
  const assetsDir = path.join(rootDir, 'assets');
  app.get('/assets/:filename{.*}', async (c) => {
    const filename = c.req.param('filename');
    const safePath = path.normalize(filename).replace(/^(\.\.[\/\\])+/, '');
    const assetPath = path.join(assetsDir, safePath);

    if (fs.existsSync(assetPath) && fs.statSync(assetPath).isFile()) {
      const ext = path.extname(assetPath).toLowerCase();
      const contentType = MIME_TYPES[ext] || 'application/octet-stream';
      const fileBytes = fs.readFileSync(assetPath);
      return c.body(fileBytes, 200, {
        'Content-Type': contentType,
        'Cache-Control': prod ? 'public, max-age=31536000, immutable' : 'no-cache',
      });
    }

    // Fallback: check public/assets in package
    const candidateFallbackDirs = [
      path.resolve(__dirname, '../public/assets'),
      path.resolve(__dirname, '../../public/assets'),
      path.resolve(process.cwd(), 'public/assets'),
    ];
    for (const fallbackDir of candidateFallbackDirs) {
      const fallbackPath = path.join(fallbackDir, safePath);
      if (fs.existsSync(fallbackPath) && fs.statSync(fallbackPath).isFile()) {
        const ext = path.extname(fallbackPath).toLowerCase();
        const contentType = MIME_TYPES[ext] || 'application/octet-stream';
        const fileBytes = fs.readFileSync(fallbackPath);
        return c.body(fileBytes, 200, {
          'Content-Type': contentType,
          'Cache-Control': 'public, max-age=3600',
        });
      }
    }

    return c.text('Asset Not Found', 404);
  });

  // 8. Start HTTP Server using @hono/node-server
  const server = serve({
    fetch: app.fetch,
    port,
    hostname: host,
  });

  const displayHost = host === '0.0.0.0' ? 'localhost' : host;

  if (!options.silent) {
    let pkgVersion = '1.0.0';
    for (const rel of ['../package.json', '../../package.json']) {
      try {
        const parsed = JSON.parse(fs.readFileSync(new URL(rel, import.meta.url), 'utf-8'));
        if (parsed?.version) {
          pkgVersion = parsed.version;
          break;
        }
      } catch {
        // ignore
      }
    }
    console.log(`\n  \x1b[35m\x1b[1mChalkStudio CMS\x1b[0m \x1b[2m(v${pkgVersion})\x1b[0m`);
    console.log(`  \x1b[32m✔\x1b[0m Server running at \x1b[1mhttp://${displayHost}:${port}\x1b[0m\n`);
    console.log(`  • Public reader:     \x1b[36mhttp://${displayHost}:${port}/\x1b[0m`);
    console.log(`  • Editorial studio:  \x1b[36mhttp://${displayHost}:${port}/admin\x1b[0m`);
    console.log(`  • Health check:      \x1b[36mhttp://${displayHost}:${port}/health\x1b[0m\n`);
  }

  return {
    app,
    server,
    port,
    host,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((err) => {
          if (err) reject(err);
          else resolve();
        });
      }),
  };
}
