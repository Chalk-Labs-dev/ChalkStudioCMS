import { Hono } from 'hono';
import { Env, Variables, PostPayload } from '../types';
import {
  getCollectionItem,
  saveCollectionItem,
  deleteCollectionItem,
  listCollectionItems,
  serializeMarkdownWithFrontmatter,
  getStorageFromContext,
  getPermalinkOverrides,
  savePermalinkOverrides,
  discoverNestedCollections,
  PermalinkOverridesMap,
} from '../storage';
import { getEffectiveCollections, isValidCollection, CollectionConfig } from '../config';
import { resolveDocumentPermalink } from '../routing/permalinks';
import { invalidateAndWarmCache, getPostCachePaths } from '../cache';
import { mirrorToGitHub } from '../github';

function safeWaitUntil(c: any, promise: Promise<any>): Promise<any> | void {
  try {
    if (c.executionCtx?.waitUntil) {
      c.executionCtx.waitUntil(promise);
      return;
    }
  } catch {
    // In standalone Node/Bun runtime without executionCtx
  }
  return promise;
}

async function resolveAllEffectiveCollections(
  storage: any,
  config: any
): Promise<Record<string, CollectionConfig>> {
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
  return effective;
}

function getCollectionConfigForDocument(
  collection: string,
  slug: string,
  effectiveCollections: Record<string, CollectionConfig>
): { colName: string; relSlug: string; colConfig: CollectionConfig | undefined } {
  if (slug.includes('/')) {
    const parts = slug.split('/');
    for (let len = parts.length - 1; len >= 1; len--) {
      const candidateCol = `${collection}/${parts.slice(0, len).join('/')}`;
      if (effectiveCollections[candidateCol]) {
        return {
          colName: candidateCol,
          relSlug: parts.slice(len).join('/'),
          colConfig: effectiveCollections[candidateCol],
        };
      }
    }
  }
  return {
    colName: collection,
    relSlug: slug,
    colConfig: effectiveCollections[collection],
  };
}

export const collectionsApp = new Hono<{ Bindings: Env; Variables: Variables }>();

// GET /api/collections - Lists all configured collections (including nested sub-collections) with metadata and document counts
collectionsApp.get('/', async (c) => {
  const storage = getStorageFromContext(c);
  if (!storage) {
    return c.json({ error: 'R2_ERROR', message: 'BUCKET binding unavailable' }, 500);
  }

  const config = c.get('config');
  const effectiveCollections = await resolveAllEffectiveCollections(storage, config);

  const collectionsList = await Promise.all(
    Object.entries(effectiveCollections).map(async ([name, colConfig]) => {
      const items = await listCollectionItems(storage, name);
      return {
        name,
        title: colConfig.title || name.charAt(0).toUpperCase() + name.slice(1),
        output: colConfig.output !== false,
        permalink: colConfig.permalink || (name === 'posts' ? '/posts/:slug' : `/${name}/:slug`),
        sub_patterns: colConfig.sub_patterns,
        parent_collection: colConfig.parent_collection || (name.includes('/') ? name.split('/').slice(0, -1).join('/') : undefined),
        layout: colConfig.layout || 'post',
        count: items.length,
      };
    })
  );

  return c.json(collectionsList, 200);
});

// PUT & POST /api/collections/permalinks - Updates permalink formats for configured collections via Admin Studio
const handleUpdatePermalinks = async (c: any) => {
  const storage = getStorageFromContext(c);
  if (!storage) {
    return c.json({ error: 'R2_ERROR', message: 'BUCKET binding unavailable' }, 500);
  }

  let body: any;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: 'BAD_REQUEST', message: 'Invalid JSON payload' }, 400);
  }

  const config = c.get('config');
  const updates: PermalinkOverridesMap = {};

  if (body.collection && typeof body.collection === 'string') {
    const colName = body.collection.replace(/^\/+|\/+$/g, '').toLowerCase();
    if (!isValidCollection(colName, config)) {
      return c.json(
        {
          error: 'NOT_FOUND',
          message: `Collection "${colName}" is not declared in _config.yml`,
        },
        404
      );
    }
    if (typeof body.permalink !== 'string' || !body.permalink.trim()) {
      return c.json({ error: 'BAD_REQUEST', message: 'A non-empty permalink pattern is required' }, 400);
    }
    const cleanPattern = body.permalink.trim().startsWith('/')
      ? body.permalink.trim()
      : `/${body.permalink.trim()}`;
    updates[colName] = {
      permalink: cleanPattern,
      ...(body.sub_patterns && typeof body.sub_patterns === 'object' ? { sub_patterns: body.sub_patterns } : {}),
    };
  } else if (body.permalinks && typeof body.permalinks === 'object') {
    for (const [rawCol, val] of Object.entries(body.permalinks)) {
      const colName = rawCol.replace(/^\/+|\/+$/g, '').toLowerCase();
      if (!isValidCollection(colName, config)) {
        return c.json(
          {
            error: 'NOT_FOUND',
            message: `Collection "${colName}" is not declared in _config.yml`,
          },
          404
        );
      }
      if (typeof val === 'string' && val.trim()) {
        updates[colName] = {
          permalink: val.trim().startsWith('/') ? val.trim() : `/${val.trim()}`,
        };
      } else if (val && typeof val === 'object') {
        const entry = val as any;
        const p = typeof entry.permalink === 'string' && entry.permalink.trim()
          ? (entry.permalink.trim().startsWith('/') ? entry.permalink.trim() : `/${entry.permalink.trim()}`)
          : undefined;
        updates[colName] = {
          ...(p ? { permalink: p } : {}),
          ...(entry.sub_patterns && typeof entry.sub_patterns === 'object' ? { sub_patterns: entry.sub_patterns } : {}),
        };
      }
    }
  } else {
    return c.json({ error: 'BAD_REQUEST', message: 'Provide collection + permalink or permalinks map' }, 400);
  }

  await savePermalinkOverrides(storage, updates);

  // Also synchronize in-memory config if present
  if (config) {
    for (const [colName, entry] of Object.entries(updates)) {
      if (colName === 'posts' && entry.permalink) {
        config.permalink = entry.permalink;
      }
      if (config.collections && config.collections[colName]) {
        if (entry.permalink) config.collections[colName].permalink = entry.permalink;
        if (entry.sub_patterns) config.collections[colName].sub_patterns = entry.sub_patterns;
      }
    }
  }

  const effectiveCollections = await resolveAllEffectiveCollections(storage, config);
  const collectionsList = await Promise.all(
    Object.entries(effectiveCollections).map(async ([name, colConfig]) => {
      const items = await listCollectionItems(storage, name);
      return {
        name,
        title: colConfig.title || name.charAt(0).toUpperCase() + name.slice(1),
        output: colConfig.output !== false,
        permalink: colConfig.permalink || (name === 'posts' ? '/posts/:slug' : `/${name}/:slug`),
        sub_patterns: colConfig.sub_patterns,
        parent_collection: colConfig.parent_collection || (name.includes('/') ? name.split('/').slice(0, -1).join('/') : undefined),
        layout: colConfig.layout || 'post',
        count: items.length,
      };
    })
  );

  return c.json({ status: 'ok', collections: collectionsList }, 200);
};

collectionsApp.put('/permalinks', handleUpdatePermalinks);
collectionsApp.post('/permalinks', handleUpdatePermalinks);

// GET /api/collections/:collection - Lists items in a specific configured collection
collectionsApp.get('/:collection', async (c) => {
  const storage = getStorageFromContext(c);
  if (!storage) {
    return c.json({ error: 'R2_ERROR', message: 'BUCKET binding unavailable' }, 500);
  }

  const collection = decodeURIComponent(c.req.param('collection')).toLowerCase();
  const config = c.get('config');

  if (!isValidCollection(collection, config)) {
    return c.json(
      {
        error: 'NOT_FOUND',
        message: `Collection "${collection}" is not declared in _config.yml`,
      },
      404
    );
  }

  const effectiveCollections = await resolveAllEffectiveCollections(storage, config);
  const items = await listCollectionItems(storage, collection);

  const enrichedItems = items.map((item) => {
    const custom_permalink = item.frontmatter.permalink || undefined;
    const { colName, relSlug, colConfig } = getCollectionConfigForDocument(
      collection,
      item.frontmatter.slug,
      effectiveCollections
    );
    const permalink = resolveDocumentPermalink(
      colName,
      relSlug,
      item.frontmatter,
      colConfig
    );
    return {
      ...item,
      custom_permalink,
      resolved_permalink: permalink,
      frontmatter: {
        ...item.frontmatter,
        custom_permalink,
        permalink,
      },
    };
  });

  return c.json(enrichedItems, 200);
});

// GET /api/collections/:collection/:slug{.*} - Fetches a single collection item OR lists a nested sub-collection
collectionsApp.get('/:collection/:slug{.*}', async (c) => {
  const storage = getStorageFromContext(c);
  if (!storage) {
    return c.json({ error: 'R2_ERROR', message: 'BUCKET binding unavailable' }, 500);
  }

  const collection = decodeURIComponent(c.req.param('collection')).toLowerCase();
  const config = c.get('config');

  if (!isValidCollection(collection, config)) {
    return c.json(
      {
        error: 'NOT_FOUND',
        message: `Collection "${collection}" is not declared in _config.yml`,
      },
      404
    );
  }

  const rawSlug = c.req.param('slug');
  const slug = rawSlug.replace(/^\/+|\/+$/g, '');
  if (slug.includes('..') || slug.includes('\\')) {
    return c.json({ error: 'BAD_REQUEST', message: 'Invalid slug path containing traversal characters' }, 400);
  }

  const effectiveCollections = await resolveAllEffectiveCollections(storage, config);
  const item = await getCollectionItem(storage, collection, slug);

  // If no single markdown item exists at this path, check if it is a nested sub-collection directory
  const nestedColCandidate = `${collection}/${slug}`.toLowerCase();
  if (!item && (effectiveCollections[nestedColCandidate] || c.req.query('list') === 'true')) {
    const nestedItems = await listCollectionItems(storage, nestedColCandidate);
    const nestedConfig = effectiveCollections[nestedColCandidate] || effectiveCollections[collection];
    const enrichedNested = nestedItems.map((ni) => {
      const custom_permalink = ni.frontmatter.permalink || undefined;
      const permalink = resolveDocumentPermalink(
        nestedColCandidate,
        ni.frontmatter.slug,
        ni.frontmatter,
        nestedConfig
      );
      return {
        ...ni,
        custom_permalink,
        resolved_permalink: permalink,
        frontmatter: {
          ...ni.frontmatter,
          custom_permalink,
          permalink,
        },
      };
    });
    return c.json(enrichedNested, 200);
  }

  if (!item) {
    return c.json(
      {
        error: 'NOT_FOUND',
        message: `Item "${slug}" not found in collection "${collection}"`,
      },
      404
    );
  }

  const custom_permalink = item.frontmatter.permalink || undefined;
  const { colName, relSlug, colConfig } = getCollectionConfigForDocument(
    collection,
    item.frontmatter.slug,
    effectiveCollections
  );
  const permalink = resolveDocumentPermalink(
    colName,
    relSlug,
    item.frontmatter,
    colConfig
  );

  return c.json(
    {
      ...item,
      custom_permalink,
      resolved_permalink: permalink,
      frontmatter: {
        ...item.frontmatter,
        custom_permalink,
        permalink,
      },
    },
    200
  );
});

// POST /api/collections/:collection/:slug{.*} - Saves/updates a collection item with OCC
collectionsApp.post('/:collection/:slug{.*}', async (c) => {
  const storage = getStorageFromContext(c);
  if (!storage) {
    return c.json({ error: 'R2_ERROR', message: 'BUCKET binding unavailable' }, 500);
  }

  const collection = decodeURIComponent(c.req.param('collection')).toLowerCase();
  const config = c.get('config');

  if (!isValidCollection(collection, config)) {
    return c.json(
      {
        error: 'NOT_FOUND',
        message: `Collection "${collection}" is not declared in _config.yml`,
      },
      404
    );
  }

  const rawSlug = c.req.param('slug');
  const slug = rawSlug.replace(/^\/+|\/+$/g, '');
  if (slug.includes('..') || slug.includes('\\')) {
    return c.json({ error: 'BAD_REQUEST', message: 'Invalid slug path containing traversal characters' }, 400);
  }

  let body: any;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: 'BAD_REQUEST', message: 'Invalid JSON payload' }, 400);
  }

  const frontmatterInput = { ...(body.frontmatter || body) };
  delete frontmatterInput.__proto__;
  delete frontmatterInput.constructor;
  delete frontmatterInput.prototype;
  delete frontmatterInput.custom_permalink;
  const targetSlug = (frontmatterInput.slug || slug).replace(/^\/+|\/+$/g, '');
  if (targetSlug.includes('..') || targetSlug.includes('\\')) {
    return c.json({ error: 'BAD_REQUEST', message: 'Target slug contains invalid traversal characters' }, 400);
  }

  const payload: PostPayload = {
    frontmatter: {
      ...frontmatterInput,
      title: frontmatterInput.title,
      slug: targetSlug,
      collection,
      author: frontmatterInput.author || c.get('userEmail') || 'Editor',
    },
    content: body.content ?? '',
    base_hash: body.base_hash ?? frontmatterInput.base_hash,
  };

  if (!payload.frontmatter.title) {
    return c.json({ error: 'BAD_REQUEST', message: 'Item title is required' }, 400);
  }

  const force =
    c.req.query('force') === 'true' ||
    c.req.query('force_overwrite') === 'true' ||
    body.force === true ||
    body.force_overwrite === true;

  const existingItem = await getCollectionItem(storage, collection, slug);
  const result = await saveCollectionItem(storage, collection, slug, payload, { force });

  if (result.conflict) {
    return c.json(result.conflict, 409);
  }

  const savedItem = result.post;
  const isLive = !savedItem.frontmatter.draft;
  const wasLive = !!existingItem && !existingItem.frontmatter.draft;

  const effectiveCollections = await resolveAllEffectiveCollections(storage, config);
  const custom_permalink = savedItem.frontmatter.permalink || undefined;
  const { colName, relSlug, colConfig } = getCollectionConfigForDocument(
    collection,
    savedItem.frontmatter.slug,
    effectiveCollections
  );
  const permalink = resolveDocumentPermalink(
    colName,
    relSlug,
    savedItem.frontmatter,
    colConfig
  );

  // Cache invalidation & warming
  if (isLive || wasLive) {
    const paths =
      collection === 'posts'
        ? getPostCachePaths(
            targetSlug,
            savedItem.frontmatter.author,
            targetSlug !== slug ? slug : undefined
          )
        : [permalink, `/api/collections/${collection}`, `/api/collections`];
    if (!paths.includes(permalink)) paths.push(permalink);
    const cachePromise = invalidateAndWarmCache(c, paths, c.get('cache'));
    await safeWaitUntil(c, cachePromise);
  }

  // Git mirror backup if enabled
  const rawMarkdown = serializeMarkdownWithFrontmatter(savedItem.frontmatter, savedItem.content);
  const gitPromise = mirrorToGitHub(c.env, `${collection}/${targetSlug}.md`, rawMarkdown);

  if (targetSlug !== slug) {
    const delGitPromise = mirrorToGitHub(c.env, `${collection}/${slug}.md`, null);
    await safeWaitUntil(c, delGitPromise);
  }

  await safeWaitUntil(c, gitPromise);

  return c.json(
    {
      ...savedItem,
      custom_permalink,
      resolved_permalink: permalink,
      frontmatter: {
        ...savedItem.frontmatter,
        custom_permalink,
        permalink,
      },
    },
    200
  );
});

// DELETE /api/collections/:collection/:slug{.*} - Deletes an item from a collection
collectionsApp.delete('/:collection/:slug{.*}', async (c) => {
  const storage = getStorageFromContext(c);
  if (!storage) {
    return c.json({ error: 'R2_ERROR', message: 'BUCKET binding unavailable' }, 500);
  }

  const collection = decodeURIComponent(c.req.param('collection')).toLowerCase();
  const config = c.get('config');

  if (!isValidCollection(collection, config)) {
    return c.json(
      {
        error: 'NOT_FOUND',
        message: `Collection "${collection}" is not declared in _config.yml`,
      },
      404
    );
  }

  const rawSlug = c.req.param('slug');
  const slug = rawSlug.replace(/^\/+|\/+$/g, '');
  if (slug.includes('..') || slug.includes('\\')) {
    return c.json({ error: 'BAD_REQUEST', message: 'Invalid slug path containing traversal characters' }, 400);
  }
  const item = await getCollectionItem(storage, collection, slug);

  if (!item) {
    return c.json(
      {
        error: 'NOT_FOUND',
        message: `Item "${slug}" not found in collection "${collection}"`,
      },
      404
    );
  }

  await deleteCollectionItem(storage, collection, slug);

  const effectiveCollections = await resolveAllEffectiveCollections(storage, config);
  const { colName, relSlug, colConfig } = getCollectionConfigForDocument(
    collection,
    item.frontmatter.slug,
    effectiveCollections
  );
  const permalink = resolveDocumentPermalink(
    colName,
    relSlug,
    item.frontmatter,
    colConfig
  );

  const paths =
    collection === 'posts'
      ? getPostCachePaths(slug, item.frontmatter.author)
      : [permalink, `/api/collections/${collection}`, `/api/collections`];
  const cachePromise = invalidateAndWarmCache(c, paths, c.get('cache'));
  await safeWaitUntil(c, cachePromise);

  const gitPromise = mirrorToGitHub(c.env, `${collection}/${slug}.md`, null);
  await safeWaitUntil(c, gitPromise);

  return c.json({ status: 'ok', deleted: slug, collection }, 200);
});
