import { CollectionConfig } from '../config/types';

/**
 * Normalizes a URL path ensuring a single leading slash and no trailing slash (unless root '/').
 */
export function normalizePath(path: string): string {
  if (!path || path === '/') return '/';
  const withLeading = path.startsWith('/') ? path : `/${path}`;
  const cleaned = withLeading.replace(/\/+/g, '/');
  return cleaned.length > 1 && cleaned.endsWith('/') ? cleaned.slice(0, -1) : cleaned;
}

/**
 * Converts arbitrary text into a URL-friendly slug.
 */
export function slugify(text: string): string {
  return String(text || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_\-\/]/g, '-')
    .replace(/-+/g, '-')
    .replace(/^[-]+|[-]+$/g, '');
}

/**
 * Resolves the canonical permalink for any document in any collection.
 * 
 * Precedence:
 * 1. Document frontmatter `permalink` override:
 *    - Absolute path starting with '/': used directly as root-relative (e.g. '/standalone-page')
 *    - Relative path: appended to the collection base prefix (e.g. 'extra/path' -> '/novels/extra/path')
 * 2. Collection configured pattern (e.g. '/novels/:slug', '/novels/{:novel}-{:chapter}', '/novels/*')
 * 3. Default fallback: '/<collection>/<slug>'
 */
export function resolveDocumentPermalink(
  collection: string,
  slug: string,
  frontmatter: Record<string, any> = {},
  collectionConfig?: CollectionConfig
): string {
  const normCollection = (collection || 'posts').toLowerCase();
  const cleanSlug = (slug || frontmatter.slug || '').replace(/^\/+|\/+$/g, '');

  // 1. Explicit document frontmatter permalink
  if (frontmatter.permalink && typeof frontmatter.permalink === 'string') {
    const rawFmPermalink = frontmatter.permalink.trim();
    if (rawFmPermalink.startsWith('/')) {
      return normalizePath(rawFmPermalink);
    }
    return normalizePath(`/${normCollection}/${rawFmPermalink}`);
  }

  // 2. Determine pattern from collection config
  let pattern = collectionConfig?.permalink || `/${normCollection}/:slug`;

  // Handle wildcard root inheritance: e.g. "/novels/*" -> "/novels/:slug"
  if (pattern.endsWith('/*')) {
    pattern = pattern.slice(0, -2) + '/:slug';
  } else if (pattern === '*') {
    pattern = '/:slug';
  }

  // 3. Check for sub-patterns if slug matches a sub-category or custom condition
  if (collectionConfig?.sub_patterns) {
    for (const [key, subPattern] of Object.entries(collectionConfig.sub_patterns)) {
      if (
        (frontmatter.category && String(frontmatter.category).toLowerCase() === key.toLowerCase()) ||
        cleanSlug.startsWith(`${key}/`) ||
        cleanSlug === key
      ) {
        pattern = subPattern;
        break;
      }
    }
  }

  // Build token dictionary
  const slugParts = cleanSlug.split('/');
  const parent = slugParts.length > 1 ? slugParts[0] : '';
  const subslug = slugParts.length > 1 ? slugParts.slice(1).join('/') : cleanSlug;
  const leafSlug = slugParts[slugParts.length - 1];

  let year = '';
  let month = '';
  let day = '';
  const dateStr = frontmatter.uploaded_at || frontmatter.updated_at;
  if (dateStr) {
    const d = new Date(dateStr);
    if (!isNaN(d.getTime())) {
      year = String(d.getUTCFullYear());
      month = String(d.getUTCMonth() + 1).padStart(2, '0');
      day = String(d.getUTCDate()).padStart(2, '0');
    }
  }

  const tokens: Record<string, string> = {
    collection: normCollection,
    slug: cleanSlug,
    parent,
    subslug,
    leaf: leafSlug,
    year,
    month,
    day,
  };

  // Add all frontmatter properties as potential tokens (without overwriting structural slug/collection tokens)
  const structuralTokens = new Set(['collection', 'slug', 'parent', 'subslug', 'leaf']);
  for (const [k, v] of Object.entries(frontmatter)) {
    if (v !== undefined && v !== null && typeof v !== 'object') {
      const tokenKey = k.toLowerCase();
      if (!structuralTokens.has(tokenKey) || !tokens[tokenKey]) {
        tokens[tokenKey] = String(v);
      }
    }
  }

  // If title is available and needed, slugify title
  if (frontmatter.title) {
    tokens.title = slugify(frontmatter.title);
  }

  // Interpolate both {:token}, {token}, and :token
  let resolved = pattern;

  // Replace bracketed tokens: {:token} or {token}
  resolved = resolved.replace(/\{:?([a-zA-Z0-9_\-]+)\}/g, (match, tokenName) => {
    const key = tokenName.toLowerCase();
    if (tokens[key] !== undefined && tokens[key] !== '') {
      return tokens[key];
    }
    return '';
  });

  // Replace colon tokens: :token (matching alphanumeric + underscore/dash)
  resolved = resolved.replace(/:([a-zA-Z0-9_\-]+)/g, (match, tokenName) => {
    const key = tokenName.toLowerCase();
    if (tokens[key] !== undefined && tokens[key] !== '') {
      return tokens[key];
    }
    return '';
  });

  return normalizePath(resolved);
}
