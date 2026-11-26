import { Hono, MiddlewareHandler } from 'hono';
import { cors } from 'hono/cors';
import { Env, Variables, Post } from './types';
import { loadConfig, ChalkStudioConfig, CollectionConfig, getEffectiveCollections, isValidCollection } from './config';
import {
  StorageAdapter,
  toStorageAdapter,
  getStorageFromContext,
  listPosts,
  getPost,
  listAuthors,
  getAuthor,
  getCollectionItem,
  listCollectionItems,
  getPermalinkOverrides,
  discoverNestedCollections,
} from './storage';
import { resolveDocumentPermalink, normalizePath } from './routing/permalinks';
import { FsStorageAdapter } from './storage/adapters/fs';
import { S3StorageAdapter } from './storage/adapters/s3';
import { R2StorageAdapter } from './storage/adapters/r2';
import {
  CacheAdapter,
  CloudflareCacheAdapter,
  MemoryCacheAdapter,
  NoopCacheAdapter,
} from './cache';
import { createAuthMiddleware } from './middleware/auth';
import { postsApp } from './routes/posts';
import { collectionsApp } from './routes/collections';
import { notesApp } from './routes/notes';
import { authorsApp } from './routes/authors';
import { mediaApp, uploadHandler, cdnImageHandler } from './routes/media';
import {
  renderTemplate,
  renderInlineLiquid,
  markdownToHtml,
  estimateReadingTime,
  TemplateResolver,
  MemoryTemplateResolver,
  FsTemplateResolver,
  defaultTemplateResolver,
  lookupTemplate,
} from './templating';
import { bundledTemplates } from './templates.bundle';
import adminHtml from '../public/admin/index.html';
import logoSvg from '../public/assets/logo.svg';

export interface ChalkStudioAppOptions {
  config?: ChalkStudioConfig;
  storage?: StorageAdapter;
  cache?: CacheAdapter;
  auth?: MiddlewareHandler<{ Bindings: Env; Variables: Variables }>;
  templates?: TemplateResolver | Record<string, string>;
}

// Standard edge caching headers for all public reader responses
export const readerHeaders: Record<string, string> = {
  'Cache-Control': 'public, max-age=3600, s-maxage=604800, stale-while-revalidate=86400',
};

// Helper to construct canonical site metadata with normalized origin URL
export function getSiteMeta(env?: Env, config?: ChalkStudioConfig) {
  const url = (env?.BLOG_URL || config?.url || 'https://chalkboard.usechalkos.com').replace(/\/+$/, '');
  const disqusShortname = env?.DISQUS_SHORTNAME || config?.comments?.disqus?.shortname || 'thechalkboard';
  const echothreadShortname = env?.ECHOTHREAD_SHORTNAME || config?.comments?.echothread?.shortname || 'thechalkboard';
  const echothreadApiKey =
    env?.ECHOTHREAD_API_KEY ||
    config?.comments?.echothread?.api_key ||
    (!env || (!env.DISQUS_SHORTNAME && !env.ECHOTHREAD_SHORTNAME)
      ? 'VWSqkitwuvlNRw1cHEwvm_TcDbqZd58lwvAozV0k41c'
      : undefined);

  return {
    title: env?.BLOG_TITLE || config?.title || 'The Chalkboard',
    url,
    disqus_shortname: disqusShortname,
    echothread_shortname: echothreadShortname,
    echothread_api_key: echothreadApiKey,
    description: config?.description || 'Edge publication platform',
  };
}

// Filter and sort live published posts (uploaded_at descending, secondary updated_at descending)
export function getSortedLivePosts(posts: Post[]): Post[] {
  return posts
    .filter(
      (p) => !p.frontmatter.draft && p.frontmatter.uploaded_at !== null && p.frontmatter.uploaded_at !== undefined
    )
    .sort((a, b) => {
      const timeA = new Date(a.frontmatter.uploaded_at || a.frontmatter.updated_at || 0).getTime();
      const timeB = new Date(b.frontmatter.uploaded_at || b.frontmatter.updated_at || 0).getTime();
      if (timeB !== timeA) return timeB - timeA;
      const upA = new Date(a.frontmatter.updated_at || 0).getTime();
      const upB = new Date(b.frontmatter.updated_at || 0).getTime();
      return upB - upA;
    });
}

export function getAuthorInitials(authorName?: string): string {
  if (!authorName) return 'CB';
  const parts = authorName.trim().split(/\s+/);
  if (parts.length >= 2) {
    return (parts[0][0] + parts[1][0]).toUpperCase();
  }
  return authorName.slice(0, 2).toUpperCase();
}

// Robust author lookup supporting direct username match, full name match, or slug match
export async function findAuthor(storage: StorageAdapter | R2Bucket, authorIdentifier?: string) {
  if (!authorIdentifier) return null;
  const clean = authorIdentifier.trim();
  if (!clean) return null;

  const adapter = toStorageAdapter(storage);

  // 1. Direct or lowercase lookup in authors collection
  let author = await getAuthor(adapter, clean.toLowerCase());
  if (author) return author;

  author = await getAuthor(adapter, clean);
  if (author) return author;

  // 2. Scan author collection to resolve by full name or slugified name
  const authors = await listAuthors(adapter);
  const cleanLower = clean.toLowerCase();
  const cleanSlug = cleanLower.replace(/\s+/g, '-');
  const cleanAlphaNumeric = cleanLower.replace(/[^a-z0-9]/g, '');

  for (const a of authors) {
    const uLower = (a.frontmatter.username || '').toLowerCase();
    const nLower = (a.frontmatter.name || '').toLowerCase();
    const nSlug = nLower.replace(/\s+/g, '-');
    const nAlphaNumeric = nLower.replace(/[^a-z0-9]/g, '');

    if (
      uLower === cleanLower ||
      uLower === cleanSlug ||
      nLower === cleanLower ||
      nSlug === cleanSlug ||
      (cleanAlphaNumeric && nAlphaNumeric === cleanAlphaNumeric)
    ) {
      return a;
    }
  }

  return null;
}

export async function enrichPostsForRender(
  storage: StorageAdapter | R2Bucket,
  posts: Post[],
  config?: ChalkStudioConfig
) {
  const adapter = toStorageAdapter(storage);
  const authors = await listAuthors(adapter).catch(() => []);
  const overrides = await getPermalinkOverrides(adapter);
  const effective = getEffectiveCollections(config, overrides);
  const postsColConfig = effective.posts;

  const authorAvatarMap = new Map<string, string>();
  for (const a of authors) {
    const avatar = a.frontmatter.avatar;
    if (avatar) {
      if (a.frontmatter.name) authorAvatarMap.set(a.frontmatter.name.toLowerCase().trim(), avatar);
      if (a.frontmatter.username) authorAvatarMap.set(a.frontmatter.username.toLowerCase().trim(), avatar);
    }
  }

  return posts.map((p) => {
    const authorName = (p.frontmatter.author || 'Contributor').trim();
    const avatar = p.frontmatter.author_avatar || authorAvatarMap.get(authorName.toLowerCase()) || null;
    const initials = getAuthorInitials(authorName);
    const resolvedPermalink = resolveDocumentPermalink(
      'posts',
      p.frontmatter.slug,
      p.frontmatter,
      postsColConfig
    );
    const leafName =
      p.frontmatter.name || p.frontmatter.slug.split('/').pop() || p.frontmatter.slug;
    return {
      ...p.frontmatter,
      name: leafName,
      url: resolvedPermalink,
      permalink: resolvedPermalink,
      content: p.content,
      author_avatar: avatar,
      author_initials: initials,
    };
  });
}

interface ResolvedRouteDocument {
  item: Post;
  collection: string;
  colConfig: CollectionConfig;
  permalink: string;
}

async function findPublishedDocumentByRoute(
  storage: StorageAdapter | R2Bucket,
  requestPath: string,
  config?: ChalkStudioConfig
): Promise<ResolvedRouteDocument | null> {
  const targetPath = normalizePath(requestPath);
  if (!targetPath || targetPath === '/') return null;

  const overrides = await getPermalinkOverrides(storage);
  const effective = getEffectiveCollections(config, overrides);
  const discovered = await discoverNestedCollections(storage, Object.keys(effective));
  for (const nestedKey of discovered) {
    if (!effective[nestedKey]) {
      const rootKey = nestedKey.split('/')[0];
      const parentCfg = effective[rootKey];
      const over = overrides[nestedKey];
      effective[nestedKey] = {
        output: over?.output !== undefined ? over.output : (parentCfg?.output ?? true),
        permalink: over?.permalink || `/${nestedKey}/:slug`,
        layout: over?.layout || parentCfg?.layout || 'post',
        sort_by: parentCfg?.sort_by || 'uploaded_at',
        title:
          over?.title ||
          nestedKey
            .split('/')
            .map((s) => s.charAt(0).toUpperCase() + s.slice(1))
            .join(' / '),
        sub_patterns: over?.sub_patterns || parentCfg?.sub_patterns,
        parent_collection: nestedKey.split('/').slice(0, -1).join('/'),
      };
    }
  }

  const resolveForItem = (
    rootCol: string,
    item: Post
  ): { colName: string; colConfig: CollectionConfig; permalink: string } | null => {
    const itemSlug = item.frontmatter.slug || '';
    let colName = rootCol;
    let relSlug = itemSlug;
    let colConfig = effective[rootCol];

    if (itemSlug.includes('/')) {
      const parts = itemSlug.split('/');
      for (let len = parts.length - 1; len >= 1; len--) {
        const candidate = `${rootCol}/${parts.slice(0, len).join('/')}`;
        if (effective[candidate]) {
          colName = candidate;
          relSlug = parts.slice(len).join('/');
          colConfig = effective[candidate];
          break;
        }
      }
    }

    if (!colConfig || colConfig.output === false) return null;
    const permalink = resolveDocumentPermalink(colName, relSlug, item.frontmatter, colConfig);
    return { colName, colConfig, permalink };
  };

  // Fast Path 1: Standard /posts/:slug lookup
  if (targetPath.startsWith('/posts/')) {
    const candidateSlug = targetPath.slice('/posts/'.length);
    if (candidateSlug && !candidateSlug.includes('..') && !candidateSlug.includes('\\')) {
      const post = await getPost(storage, candidateSlug);
      if (post && !post.frontmatter.draft && post.frontmatter.uploaded_at !== null) {
        const res = resolveForItem('posts', post);
        if (res && res.permalink === targetPath) {
          return {
            item: post,
            collection: res.colName,
            colConfig: res.colConfig,
            permalink: res.permalink,
          };
        }
      }
    }
  }

  // Fast Path 2: Standard /:collection/:slug lookup
  const pathSegments = targetPath.slice(1).split('/');
  if (pathSegments.length >= 2) {
    const firstSeg = pathSegments[0].toLowerCase();
    const restSlug = pathSegments.slice(1).join('/');
    if (
      firstSeg !== 'posts' &&
      !restSlug.includes('..') &&
      !restSlug.includes('\\') &&
      isValidCollection(firstSeg, config)
    ) {
      const item = await getCollectionItem(storage, firstSeg, restSlug);
      if (item && !item.frontmatter.draft && item.frontmatter.uploaded_at !== null) {
        const res = resolveForItem(firstSeg, item);
        if (res && res.permalink === targetPath) {
          return {
            item,
            collection: res.colName,
            colConfig: res.colConfig,
            permalink: res.permalink,
          };
        }
      }
    }
  }

  // Full Permalink Rules Resolution: scan all root collections for matching programmatic/custom permalinks
  const rootCollections = Array.from(
    new Set(['posts', ...Object.keys(effective).map((k) => k.split('/')[0])])
  );

  for (const rootCol of rootCollections) {
    if (!isValidCollection(rootCol, config)) continue;
    const items =
      rootCol === 'posts'
        ? await listPosts(storage)
        : await listCollectionItems(storage, rootCol);

    for (const item of items) {
      if (!item || item.frontmatter.draft || item.frontmatter.uploaded_at === null) continue;
      const res = resolveForItem(rootCol, item);
      if (res && res.permalink === targetPath) {
        return {
          item,
          collection: res.colName,
          colConfig: res.colConfig,
          permalink: res.permalink,
        };
      }
    }
  }

  return null;
}

function renderAdminHtml(c: any) {
  const email = c.get('userEmail') || c.req.header('Cf-Access-Authenticated-User-Email') || '';
  if (!email) {
    return c.html(adminHtml);
  }
  const username = email.split('@')[0];
  const initials = username.slice(0, 2).toUpperCase();
  const customizedHtml = adminHtml
    .replace(/<span id="auth-email">.*?<\/span>/, `<span id="auth-email" title="${email}">${username}</span>`)
    .replace(/<span class="cb-avatar-circle" id="auth-avatar">.*?<\/span>/, `<span class="cb-avatar-circle" id="auth-avatar">${initials}</span>`);
  return c.html(customizedHtml);
}

/**
 * Creates and configures a decoupled ChalkStudio CMS application instance.
 */
export function createChalkStudioApp(options?: ChalkStudioAppOptions) {
  const config = options?.config || loadConfig();
  const app = new Hono<{ Bindings: Env; Variables: Variables }>();

  // Determine storage adapter if explicitly configured or provided
  let configuredStorage: StorageAdapter | undefined = options?.storage;
  if (!configuredStorage) {
    if (config.storage.provider === 'fs') {
      configuredStorage = new FsStorageAdapter(config.storage.directory || './content');
    } else if (config.storage.provider === 's3' && config.storage.bucket) {
      configuredStorage = new S3StorageAdapter({
        bucket: config.storage.bucket,
        region: config.storage.region,
        endpoint: config.storage.endpoint,
        accessKeyId: config.storage.access_key_id,
        secretAccessKey: config.storage.secret_access_key,
      });
    }
  }

  // Determine cache adapter if explicitly configured or provided
  let configuredCache: CacheAdapter | undefined = options?.cache;
  if (!configuredCache) {
    if (config.cache.provider === 'memory') {
      configuredCache = new MemoryCacheAdapter({ ttl: config.cache.ttl });
    } else if (config.cache.provider === 'noop' || (config.cache.provider as string) === 'none') {
      configuredCache = new NoopCacheAdapter();
    } else {
      configuredCache = new CloudflareCacheAdapter();
    }
  }

  // Determine template resolver if explicitly configured or provided
  let configuredTemplates: TemplateResolver;
  if (options?.templates) {
    if (typeof (options.templates as any).getTemplate === 'function') {
      configuredTemplates = options.templates as TemplateResolver;
    } else {
      configuredTemplates = new MemoryTemplateResolver(options.templates as Record<string, string>);
    }
  } else if (config.storage.provider === 'fs') {
    configuredTemplates = new FsTemplateResolver({
      rootDir: '.',
      fallback: defaultTemplateResolver,
    });
  } else {
    configuredTemplates = defaultTemplateResolver;
  }

  // Determine auth middleware
  const authMiddleware = options?.auth || createAuthMiddleware();

  // Context injection middleware
  app.use('*', async (c, next) => {
    // 1. Resolve configuration (options override -> c.env.CONFIG_YAML -> boot config)
    let reqConfig = config;
    if (c.env?.CONFIG_YAML && !options?.config) {
      reqConfig = loadConfig({
        rawYaml: c.env.CONFIG_YAML,
        env: c.env as any,
      });
    }

    // 2. Resolve storage adapter
    let storage = options?.storage;
    if (!storage) {
      if (reqConfig.storage.provider === 'fs') {
        storage = new FsStorageAdapter(reqConfig.storage.directory || './content');
      } else if (reqConfig.storage.provider === 's3' && reqConfig.storage.bucket) {
        storage = new S3StorageAdapter({
          bucket: reqConfig.storage.bucket,
          region: reqConfig.storage.region,
          endpoint: reqConfig.storage.endpoint,
          accessKeyId: reqConfig.storage.access_key_id,
          secretAccessKey: reqConfig.storage.secret_access_key,
        });
      } else {
        const bindingName = reqConfig.storage.binding || 'BUCKET';
        const bucket = (c.env as any)?.[bindingName] || c.env?.BUCKET;
        if (bucket) {
          storage = toStorageAdapter(bucket);
        } else {
          storage = configuredStorage;
        }
      }
    }

    // 3. Resolve cache adapter
    let cache = options?.cache;
    if (!cache) {
      if (reqConfig.cache.provider === 'memory') {
        cache = new MemoryCacheAdapter({ ttl: reqConfig.cache.ttl });
      } else if (reqConfig.cache.provider === 'noop' || (reqConfig.cache.provider as string) === 'none') {
        cache = new NoopCacheAdapter();
      } else if (reqConfig.cache.provider === 'cloudflare') {
        cache = new CloudflareCacheAdapter();
      } else {
        cache = configuredCache || new CloudflareCacheAdapter();
      }
    }

    // 4. Resolve template resolver
    let templates = options?.templates
      ? typeof (options.templates as any).getTemplate === 'function'
        ? (options.templates as TemplateResolver)
        : new MemoryTemplateResolver(options.templates as Record<string, string>)
      : configuredTemplates;

    if (storage) {
      c.set('storage', storage);
    }
    if (cache) {
      c.set('cache', cache);
    }
    if (templates) {
      c.set('templates', templates);
    }
    c.set('config', reqConfig);
    c.set('app', app);

    if (!c.env?.APP) {
      let safeExecCtx: any = undefined;
      try {
        safeExecCtx = c.executionCtx;
      } catch {
        safeExecCtx = undefined;
      }
      const localFetcher = {
        fetch: async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> =>
          app.fetch(new Request(input as any, init), c.env, safeExecCtx),
      };
      c.set('appFetcher', localFetcher);
      if (c.env) {
        try {
          c.env.APP = localFetcher as any;
        } catch {
          // In case c.env is frozen
        }
      }
    }

    await next();
  });

  // Enable CORS for allowed origins matching Zero Trust config and spec
  app.use(
    '*',
    cors({
      origin: (origin, c) => {
        const allowedOrigins = [
          'https://chalkboard.usechalkos.com',
          'https://thechalkboard.io',
          'http://localhost:8787',
          'http://127.0.0.1:8787',
        ];
        if (config.url) {
          allowedOrigins.push(config.url);
        }
        if (c.env?.BLOG_URL) {
          allowedOrigins.push(c.env.BLOG_URL);
        }
        if (
          !origin ||
          allowedOrigins.includes(origin) ||
          origin.endsWith('.usechalkos.com') ||
          origin.endsWith('.thechalkboard.io')
        ) {
          return origin || '*';
        }
        return allowedOrigins[0];
      },
      allowMethods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
      allowHeaders: [
        'Content-Type',
        'Authorization',
        'Cf-Access-Jwt-Assertion',
        'Cf-Access-Authenticated-User-Email',
      ],
      credentials: true,
    })
  );

  // Attach Authentication to /admin* and /api/*
  app.use('/admin*', authMiddleware);
  app.use('/api/*', authMiddleware);

  // Mount administrative and editorial API routers
  app.route('/api/posts', postsApp);
  app.route('/api/collections', collectionsApp);
  app.route('/api/notes', notesApp);
  app.route('/api/authors', authorsApp);
  app.route('/api/media', mediaApp);
  app.post('/api/upload', uploadHandler);
  app.post('/api/upload/', uploadHandler);

  // Safe publication config endpoint
  app.get('/api/config', (c) => {
    const reqConfig = c.get('config') || config;
    const effective = getEffectiveCollections(reqConfig);
    return c.json(
      {
        title: reqConfig.title,
        tagline: reqConfig.tagline,
        url: reqConfig.url,
        description: reqConfig.description,
        permalink: reqConfig.permalink,
        collections: effective,
      },
      200
    );
  });

  // Current authenticated user identity endpoint
  app.get('/api/me', (c) => {
    const email = c.get('userEmail') || c.req.header('Cf-Access-Authenticated-User-Email') || '';
    const username = email ? email.split('@')[0] : 'staff';
    return c.json(
      {
        email,
        username,
        name: username.charAt(0).toUpperCase() + username.slice(1),
      },
      200
    );
  });

  // Live site-styled preview endpoint using the active site's real Liquid layout & stylesheets
  app.post('/api/preview', async (c) => {
    const storage = getStorageFromContext(c, configuredStorage);
    const reqConfig = c.get('config') || config;
    const activeTemplates = c.get('templates') || configuredTemplates;
    const activeResolver = activeTemplates || defaultTemplateResolver;

    let body: any = {};
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: 'Invalid JSON payload' }, 400);
    }

    const rawContent = typeof body.content === 'string' ? body.content : '';
    const fm: Record<string, any> =
      body.frontmatter && typeof body.frontmatter === 'object' ? { ...body.frontmatter } : {};
    const collection = (typeof body.collection === 'string' && body.collection.trim()) || fm.collection || 'posts';
    const slug = (typeof body.slug === 'string' && body.slug.trim()) || fm.slug || 'untitled';

    const overrides = storage ? await getPermalinkOverrides(storage) : {};
    const effective = getEffectiveCollections(reqConfig, overrides);
    const colConfig = effective[collection] || effective[collection.split('/')[0]];
    const permalink = resolveDocumentPermalink(collection, slug, fm, colConfig);

    const rawAuthor = (fm.author || 'Isaac').trim();
    const authorObj = storage ? await findAuthor(storage, rawAuthor) : null;
    const author = authorObj
      ? authorObj.frontmatter
      : {
          name: rawAuthor,
          username: rawAuthor.toLowerCase().replace(/\s+/g, '-'),
          role: 'Contributor',
        };

    const site: Record<string, any> = getSiteMeta(c.env, reqConfig);
    const rawLayout = (fm.layout || colConfig?.layout || 'post').trim();
    const layoutName = rawLayout === 'posts' ? 'post' : rawLayout;
    const candidatePath = `_layouts/${layoutName}.liquid`;
    const hasCustomLayout =
      (await activeResolver.hasTemplate(candidatePath)) ||
      lookupTemplate(candidatePath) !== undefined;
    const templatePath = hasCustomLayout ? candidatePath : '_layouts/post.liquid';

    const leafName = fm.name || slug.split('/').pop() || slug;
    const enrichedPostFm = {
      ...fm,
      title: fm.title || 'Untitled Post',
      slug,
      collection,
      layout: layoutName,
      name: leafName,
      url: permalink,
      permalink,
      reading_time: estimateReadingTime(rawContent),
      uploaded_at: fm.uploaded_at || new Date().toISOString(),
      updated_at: fm.updated_at || new Date().toISOString(),
    };

    if (storage && (rawContent.includes('{%') || rawContent.includes('{{') || hasCustomLayout)) {
      const allLiveDocs: any[] = [];
      const rootCols = Array.from(
        new Set(['posts', ...Object.keys(effective).map((k) => k.split('/')[0])])
      );
      for (const rc of rootCols) {
        if (!isValidCollection(rc, reqConfig)) continue;
        const rawList =
          rc === 'posts' ? await listPosts(storage) : await listCollectionItems(storage, rc);
        const liveItems = getSortedLivePosts(rawList).map((doc) => {
          const dSlug = doc.frontmatter.slug || '';
          let dCol = rc;
          let dRel = dSlug;
          let dCfg = effective[rc];
          if (dSlug.includes('/')) {
            const parts = dSlug.split('/');
            for (let len = parts.length - 1; len >= 1; len--) {
              const cand = `${rc}/${parts.slice(0, len).join('/')}`;
              if (effective[cand]) {
                dCol = cand;
                dRel = parts.slice(len).join('/');
                dCfg = effective[cand];
                break;
              }
            }
          }
          const dUrl = resolveDocumentPermalink(dCol, dRel, doc.frontmatter, dCfg);
          const dName = doc.frontmatter.name || dSlug.split('/').pop() || dSlug;
          return {
            ...doc.frontmatter,
            name: dName,
            url: dUrl,
            permalink: dUrl,
            collection: dCol,
            content: doc.content,
          };
        });
        site[rc] = liveItems;
        allLiveDocs.push(...liveItems);
      }
      site.posts = allLiveDocs;
    }

    try {
      const renderedMarkdown = await renderInlineLiquid(
        rawContent,
        {
          site,
          page: enrichedPostFm,
          post: enrichedPostFm,
          item: enrichedPostFm,
          author,
        },
        activeTemplates
      );
      const parsedContentHtml = markdownToHtml(renderedMarkdown);

      let html = await renderTemplate(
        templatePath,
        {
          site,
          page: enrichedPostFm,
          post: enrichedPostFm,
          item: enrichedPostFm,
          content: parsedContentHtml,
          author,
          page_title: `${enrichedPostFm.title} | ${site.title}`,
          canonical_url: `${site.url}${permalink}`,
          og_image: fm.og_image,
          excerpt: fm.excerpt,
        },
        activeTemplates
      );

      // Ensure relative asset URLs resolve cleanly inside an iframe srcdoc
      if (!/<base\s/i.test(html) && /<head[^>]*>/i.test(html)) {
        html = html.replace(/<head([^>]*)>/i, '<head$1><base href="/">');
      }

      return c.json({ html, layout: templatePath }, 200);
    } catch (error: any) {
      return c.json(
        { error: `Preview render failed: ${error?.message || 'Unknown error'}`, layout: templatePath },
        500
      );
    }
  });

  // Smoke test & health verification endpoint (Gate 1)
  app.get('/health', async (c) => {
    const storage = getStorageFromContext(c, configuredStorage);
    if (!storage) {
      return c.json(
        {
          status: 'error',
          message: 'R2 BUCKET binding not found',
        },
        500
      );
    }

    try {
      // Verify active storage connection and capabilities
      const listResult = await storage.list({ limit: 1 });
      const activeConfig = c.get('config') || config;
      const activeStorage = c.get('storage') || storage;
      const activeCache = c.get('cache') || configuredCache;

      const activeStorageProvider =
        activeStorage instanceof FsStorageAdapter
          ? 'fs'
          : activeStorage instanceof S3StorageAdapter
          ? 's3'
          : activeStorage instanceof R2StorageAdapter || c.env?.BUCKET
          ? 'r2'
          : activeConfig.storage.provider;

      const activeCacheProvider =
        activeCache instanceof MemoryCacheAdapter
          ? 'memory'
          : activeCache instanceof NoopCacheAdapter
          ? 'noop'
          : 'cloudflare';

      return c.json(
        {
          status: 'ok',
          message: 'The Chalkboard Edge Engine is healthy',
          phase: 2,
          storage_provider: activeStorageProvider,
          cache_provider: activeCacheProvider,
          config: {
            title: activeConfig.title,
            url: activeConfig.url,
            storage_provider: activeStorageProvider,
            cache_provider: activeCacheProvider,
            auth_provider: activeConfig.auth.provider,
          },
          bindings: {
            bucket: true,
            bucket_objects_found: listResult.objects.length,
            blog_title: c.env?.BLOG_TITLE || activeConfig.title,
            blog_url: c.env?.BLOG_URL || activeConfig.url,
            disqus_shortname: c.env?.DISQUS_SHORTNAME || activeConfig.comments?.disqus?.shortname,
            echothread_shortname: c.env?.ECHOTHREAD_SHORTNAME || activeConfig.comments?.echothread?.shortname,
            echothread_api_key:
              c.env?.ECHOTHREAD_API_KEY || activeConfig.comments?.echothread?.api_key ? 'configured' : undefined,
            github_repo: c.env?.GITHUB_REPO || activeConfig.git_mirror?.repo,
            has_github_token: !!(c.env?.GITHUB_TOKEN || activeConfig.git_mirror?.token),
          },
        },
        200
      );
    } catch (error: any) {
      const isR2 = !configuredStorage || configuredStorage instanceof R2StorageAdapter;
      const errorPrefix = isR2 ? 'Failed to access R2 bucket: ' : 'Failed to access storage: ';
      return c.json(
        {
          status: 'error',
          message: `${errorPrefix}${error?.message || 'Unknown storage error'}`,
        },
        500
      );
    }
  });

  // ---------------------------------------------------------------------------
  // Public Reader Route Handlers
  // ---------------------------------------------------------------------------

  // GET /: Homepage partitioned into 1 featured_post and 6 feed_posts
  app.get('/', async (c) => {
    const storage = getStorageFromContext(c, configuredStorage);
    const accept = c.req.header('Accept') || '';
    const wantsJson = accept.includes('application/json') || c.req.query('format') === 'json';

    if (wantsJson) {
      return c.json(
        {
          name: c.env?.BLOG_TITLE || config.title || 'The Chalkboard',
          url: c.env?.BLOG_URL || config.url || 'https://thechalkboard.io',
          engine: 'Cloudflare Workers (Hono) + R2',
          status: 'Phase 1 Initialized',
          bucket_bound: !!storage,
        },
        200
      );
    }

    if (!storage) {
      return c.text('R2 BUCKET binding not found', 500);
    }

    const allPosts = await listPosts(storage);
    const livePosts = getSortedLivePosts(allPosts);

    let featuredPost = livePosts.find((p) => p.frontmatter.featured === true) || null;
    if (!featuredPost && livePosts.length > 0) {
      featuredPost = livePosts[0];
    }

    const limit = config.pagination?.home_feed_limit || 6;
    const feedPosts = livePosts
      .filter((p) => p.frontmatter.slug !== featuredPost?.frontmatter.slug)
      .slice(0, limit);

    const reqConfig = c.get('config') || config;
    const [enrichedFeatured] = featuredPost ? await enrichPostsForRender(storage, [featuredPost], reqConfig) : [null];
    const enrichedFeed = await enrichPostsForRender(storage, feedPosts, reqConfig);

    const site = getSiteMeta(c.env, config);
    const activeTemplates = c.get('templates') || configuredTemplates;

    const html = await renderTemplate(
      '_layouts/home.liquid',
      {
        site,
        page_title: site.title,
        canonical_url: site.url,
        featured_post: enrichedFeatured || null,
        feed_posts: enrichedFeed,
        feed_title: 'Latest Dispatches',
        feed_kicker: 'CURATED EXPLAINERS',
      },
      activeTemplates
    );

    return c.html(html, 200, readerHeaders);
  });

  // GET /stories: Full catalog archive feed
  app.get('/stories', async (c) => {
    const storage = getStorageFromContext(c, configuredStorage);
    if (!storage) {
      return c.text('R2 BUCKET binding not found', 500);
    }

    const reqConfig = c.get('config') || config;
    const allPosts = await listPosts(storage);
    const livePosts = getSortedLivePosts(allPosts);
    const enrichedPosts = await enrichPostsForRender(storage, livePosts, reqConfig);

    const site = getSiteMeta(c.env, config);
    const activeTemplates = c.get('templates') || configuredTemplates;

    const html = await renderTemplate(
      '_layouts/stories.liquid',
      {
        site,
        page_title: `All Dispatches & Stories | ${site.title}`,
        canonical_url: `${site.url}/stories`,
        posts: enrichedPosts,
      },
      activeTemplates
    );

    return c.html(html, 200, readerHeaders);
  });

  // Helper to render any resolved document (post or collection item) at its permalink route
  const renderResolvedDocument = async (c: any, found: ResolvedRouteDocument, storage: any) => {
    const reqConfig = c.get('config') || config;
    const { item, colConfig, permalink } = found;

    const rawAuthor = (item.frontmatter.author || 'Isaac').trim();
    const authorObj = await findAuthor(storage, rawAuthor);
    const author = authorObj
      ? authorObj.frontmatter
      : {
          name: rawAuthor,
          username: rawAuthor.toLowerCase().replace(/\s+/g, '-'),
          role: 'Contributor',
        };

    const site: Record<string, any> = getSiteMeta(c.env, reqConfig);
    const activeTemplates = c.get('templates') || configuredTemplates;
    const rawLayout = (item.frontmatter.layout || colConfig?.layout || 'post').trim();
    const layoutName = rawLayout === 'posts' ? 'post' : rawLayout;
    const candidatePath = `_layouts/${layoutName}.liquid`;
    const activeResolver = activeTemplates || defaultTemplateResolver;
    const hasCustomLayout =
      (await activeResolver.hasTemplate(candidatePath)) ||
      lookupTemplate(candidatePath) !== undefined;
    const templatePath = hasCustomLayout ? candidatePath : '_layouts/post.liquid';

    const leafName =
      item.frontmatter.name || item.frontmatter.slug.split('/').pop() || item.frontmatter.slug;
    const enrichedPostFm = {
      ...item.frontmatter,
      name: leafName,
      url: permalink,
      permalink,
    };

    if (item.content.includes('{%') || item.content.includes('{{') || hasCustomLayout) {
      const overrides = await getPermalinkOverrides(storage);
      const effective = getEffectiveCollections(reqConfig, overrides);
      const allLiveDocs: any[] = [];
      const rootCols = Array.from(
        new Set(['posts', ...Object.keys(effective).map((k) => k.split('/')[0])])
      );
      for (const rc of rootCols) {
        if (!isValidCollection(rc, reqConfig)) continue;
        const rawList =
          rc === 'posts' ? await listPosts(storage) : await listCollectionItems(storage, rc);
        const liveItems = getSortedLivePosts(rawList).map((doc) => {
          const dSlug = doc.frontmatter.slug || '';
          let dCol = rc;
          let dRel = dSlug;
          let dCfg = effective[rc];
          if (dSlug.includes('/')) {
            const parts = dSlug.split('/');
            for (let len = parts.length - 1; len >= 1; len--) {
              const cand = `${rc}/${parts.slice(0, len).join('/')}`;
              if (effective[cand]) {
                dCol = cand;
                dRel = parts.slice(len).join('/');
                dCfg = effective[cand];
                break;
              }
            }
          }
          const dUrl = resolveDocumentPermalink(dCol, dRel, doc.frontmatter, dCfg);
          const dName = doc.frontmatter.name || dSlug.split('/').pop() || dSlug;
          return {
            ...doc.frontmatter,
            name: dName,
            url: dUrl,
            permalink: dUrl,
            collection: dCol,
            content: doc.content,
          };
        });
        site[rc] = liveItems;
        allLiveDocs.push(...liveItems);
      }
      site.posts = allLiveDocs;
    }

    const renderedMarkdown = await renderInlineLiquid(
      item.content,
      {
        site,
        page: enrichedPostFm,
        post: enrichedPostFm,
        item: enrichedPostFm,
        author,
      },
      activeTemplates
    );
    const parsedContentHtml = markdownToHtml(renderedMarkdown);

    const html = await renderTemplate(
      templatePath,
      {
        site,
        page: enrichedPostFm,
        post: enrichedPostFm,
        item: enrichedPostFm,
        content: parsedContentHtml,
        author,
        page_title: `${item.frontmatter.title} | ${site.title}`,
        canonical_url: `${site.url}${permalink}`,
        og_image: item.frontmatter.og_image,
        excerpt: item.frontmatter.excerpt,
      },
      activeTemplates
    );

    return c.html(html, 200, readerHeaders);
  };

  // GET /posts/:slug: Full article SSR following permalink rules
  app.get('/posts/:slug', async (c) => {
    const storage = getStorageFromContext(c, configuredStorage);
    if (!storage) {
      return c.text('Not Found', 404);
    }

    const slug = c.req.param('slug');
    const reqConfig = c.get('config') || config;
    const reqPath = new URL(c.req.url).pathname;

    const found = await findPublishedDocumentByRoute(storage, reqPath, reqConfig);
    if (!found) {
      return c.text(`Post "${slug}" Not Found`, 404);
    }

    return renderResolvedDocument(c, found, storage);
  });

  // GET /authors/:username: Author bio and filtered post list
  app.get('/authors/:username', async (c) => {
    const storage = getStorageFromContext(c, configuredStorage);
    if (!storage) {
      return c.text('Author Not Found', 404);
    }

    const rawUsername = decodeURIComponent(c.req.param('username'));
    const author = await findAuthor(storage, rawUsername);

    if (!author) {
      return c.text(`Author "${rawUsername}" Not Found`, 404);
    }

    const allPosts = await listPosts(storage);
    const livePosts = getSortedLivePosts(allPosts);

    const authorNameLower = (author.frontmatter.name || '').toLowerCase();
    const authorUsernameLower = (author.frontmatter.username || rawUsername).toLowerCase();
    const authorSlug = authorNameLower.replace(/\s+/g, '-');

    const authorPosts = livePosts.filter((p) => {
      const postAuthorLower = (p.frontmatter.author || '').toLowerCase();
      const postAuthorSlug = postAuthorLower.replace(/\s+/g, '-');
      return (
        postAuthorLower === authorUsernameLower ||
        postAuthorLower === authorNameLower ||
        postAuthorSlug === authorUsernameLower ||
        postAuthorSlug === authorSlug
      );
    });

    const reqConfig = c.get('config') || config;
    const site = getSiteMeta(c.env, reqConfig);
    const parsedBioHtml = author.content ? markdownToHtml(author.content) : '';
    const enrichedAuthorPosts = await enrichPostsForRender(storage, authorPosts, reqConfig);
    const activeTemplates = c.get('templates') || configuredTemplates;

    const html = await renderTemplate(
      '_layouts/author.liquid',
      {
        site,
        author: author.frontmatter,
        author_content: parsedBioHtml,
        posts: enrichedAuthorPosts,
        page_title: `${author.frontmatter.name} | ${site.title}`,
        canonical_url: `${site.url}/authors/${encodeURIComponent(author.frontmatter.username || rawUsername)}`,
      },
      activeTemplates
    );

    return c.html(html, 200, readerHeaders);
  });

  // GET /tags/:tag: Tag-filtered feed archive
  app.get('/tags/:tag', async (c) => {
    const storage = getStorageFromContext(c, configuredStorage);
    if (!storage) {
      return c.text('Not Found', 404);
    }

    const tag = decodeURIComponent(c.req.param('tag')).toLowerCase();
    const allPosts = await listPosts(storage);
    const livePosts = getSortedLivePosts(allPosts);

    const tagPosts = livePosts.filter((p) => {
      const tags = (p.frontmatter.tags || []).map((t) => t.toLowerCase());
      return tags.includes(tag);
    });

    const reqConfig = c.get('config') || config;
    const site = getSiteMeta(c.env, reqConfig);
    const enrichedTagPosts = await enrichPostsForRender(storage, tagPosts, reqConfig);
    const activeTemplates = c.get('templates') || configuredTemplates;

    const html = await renderTemplate(
      '_layouts/stories.liquid',
      {
        site,
        kicker: 'TAG ARCHIVE',
        header_title: `#${tag.toUpperCase()} Dispatches`,
        header_description: `All published dispatches and technical articles tagged with #${tag.toUpperCase()}.`,
        page_title: `#${tag.toUpperCase()} Dispatches | ${site.title}`,
        canonical_url: `${site.url}/tags/${encodeURIComponent(tag)}`,
        posts: enrichedTagPosts,
      },
      activeTemplates
    );

    return c.html(html, 200, readerHeaders);
  });

  // GET /feed.xml: RSS 2.0 XML syndication
  app.get('/feed.xml', async (c) => {
    let livePosts: Post[] = [];
    const storage = getStorageFromContext(c, configuredStorage);
    if (storage) {
      const allPosts = await listPosts(storage);
      livePosts = getSortedLivePosts(allPosts);
    }

    const site = getSiteMeta(c.env, config);

    const postsForRss = livePosts.map((p) => ({
      ...p.frontmatter,
      content: p.content,
      pub_date: p.frontmatter.uploaded_at
        ? new Date(p.frontmatter.uploaded_at).toUTCString()
        : new Date().toUTCString(),
    }));

    const lastBuildDate =
      postsForRss.length > 0 && postsForRss[0].pub_date
        ? postsForRss[0].pub_date
        : new Date().toUTCString();

    const activeTemplates = c.get('templates') || configuredTemplates;

    const xml = await renderTemplate(
      'templates/feed.xml.liquid',
      {
        site,
        last_build_date: lastBuildDate,
        posts: postsForRss,
      },
      activeTemplates
    );

    return c.text(xml, 200, {
      'Content-Type': 'application/xml; charset=utf-8',
      ...readerHeaders,
    });
  });

  // GET & HEAD /cdn/images/*: CDN Binary media streaming with immutable caching
  app.on(['GET', 'HEAD'], '/cdn/images/:filename{.*}', cdnImageHandler);
  app.on(['GET', 'HEAD'], '/cdn/images', (c) => c.text('Not Found', 404));
  app.on(['GET', 'HEAD'], '/cdn/images/', (c) => c.text('Not Found', 404));

  // Brand Assets & Stylesheet delivery
  const serveReaderCss = async (c: any) => {
    const activeTemplates = c.get('templates') || configuredTemplates;
    const chunks: string[] = [];
    const extractStyles = (tpl?: string) => {
      if (!tpl) return;
      const matches = tpl.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/gi);
      for (const m of matches) {
        if (m[1]?.trim()) chunks.push(m[1].trim());
      }
    };

    const headTpl =
      (activeTemplates ? await activeTemplates.getTemplate('_includes/head.liquid') : undefined) ||
      bundledTemplates['_includes/head.liquid'] ||
      '';
    extractStyles(headTpl);

    if (activeTemplates) {
      extractStyles(await activeTemplates.getTemplate('_layouts/default.liquid'));
      extractStyles(await activeTemplates.getTemplate('_layouts/post.liquid'));
    }

    const css = chunks.join('\n\n');
    return c.text(css, 200, {
      'Content-Type': 'text/css; charset=utf-8',
      'Cache-Control': 'public, max-age=3600, s-maxage=86400',
    });
  };
  app.get('/assets/css/style.css', serveReaderCss);
  app.get('/assets/style.css', serveReaderCss);

  app.get('/assets/logo.svg', (c) =>
    c.text(logoSvg, 200, {
      'Content-Type': 'image/svg+xml; charset=utf-8',
      'Cache-Control': 'public, max-age=31536000, immutable',
    })
  );
  app.get('/assets/logo-mark.svg', (c) =>
    c.text(logoSvg, 200, {
      'Content-Type': 'image/svg+xml; charset=utf-8',
      'Cache-Control': 'public, max-age=31536000, immutable',
    })
  );
  app.get('/favicon.svg', (c) =>
    c.text(logoSvg, 200, {
      'Content-Type': 'image/svg+xml; charset=utf-8',
      'Cache-Control': 'public, max-age=31536000, immutable',
    })
  );
  app.get('/favicon.ico', (c) =>
    c.text(logoSvg, 200, {
      'Content-Type': 'image/svg+xml; charset=utf-8',
      'Cache-Control': 'public, max-age=31536000, immutable',
    })
  );

  // Administrative CMS Panel (Single-Page Studio)
  app.get('/admin', renderAdminHtml);
  app.get('/admin/', renderAdminHtml);
  app.get('/admin/*', renderAdminHtml);

  // Dynamic Permalink & Collection Reader Route (matches any custom or programmatic permalink)
  const handleDynamicPermalinkRoute = async (c: any) => {
    const reqPath = new URL(c.req.url).pathname;
    const firstSeg = reqPath.replace(/^\/+/, '').split('/')[0]?.toLowerCase() || '';
    const reserved = [
      'admin',
      'api',
      'assets',
      'cdn',
      'favicon.ico',
      'favicon.svg',
      'health',
      'stories',
      'authors',
      'tags',
      'feed.xml',
    ];
    if (!firstSeg || reserved.includes(firstSeg) || reqPath.includes('..') || reqPath.includes('\\')) {
      return c.text('Not Found', 404);
    }

    const storage = getStorageFromContext(c, configuredStorage);
    if (!storage) return c.text('Not Found', 404);

    const reqConfig = c.get('config') || config;
    const found = await findPublishedDocumentByRoute(storage, reqPath, reqConfig);
    if (!found) {
      return c.text('Not Found', 404);
    }

    return renderResolvedDocument(c, found, storage);
  };

  app.get('/:collection/:slug{.*}', handleDynamicPermalinkRoute);
  app.get('/:customPermalink', handleDynamicPermalinkRoute);

  return app;
}
