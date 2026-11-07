import { Hono, Context } from 'hono';
import { Env, Variables, UploadResponse } from '../types';
import { listMedia, deleteMedia, getStorageFromContext } from '../storage';

export const mediaApp = new Hono<{ Bindings: Env; Variables: Variables }>();

// Allowed image MIME types as specified in requirements
export const ALLOWED_IMAGE_MIMES = new Set([
  'image/webp',
  'image/png',
  'image/jpeg',
  'image/jpg',
  'image/gif',
  'image/svg+xml',
  'image/svg',
  'image/avif',
]);

// Allowed file extensions
export const ALLOWED_EXTENSIONS = new Set([
  'webp',
  'png',
  'jpeg',
  'jpg',
  'gif',
  'svg',
  'avif',
]);

// Extension to canonical MIME type mapping
export const EXT_TO_MIME: Record<string, string> = {
  webp: 'image/webp',
  png: 'image/png',
  jpeg: 'image/jpeg',
  jpg: 'image/jpeg',
  gif: 'image/gif',
  svg: 'image/svg+xml',
  avif: 'image/avif',
};

/**
 * Returns canonical Content-Type from a key or filename.
 */
export function getContentTypeFromExtension(key: string): string {
  const ext = key.split('.').pop()?.toLowerCase() || '';
  return EXT_TO_MIME[ext] || 'application/octet-stream';
}

/**
 * Sanitizes original filename into a URL-safe, lowercase string with alphanumeric characters, dashes, and dots.
 */
export function sanitizeSafeName(originalName: string, mimeType?: string): string {
  // Strip directory paths / path traversal
  const basename = originalName.replace(/^.*[\\\/]/, '').trim();

  // Lowercase and replace non-alphanumeric chars (except . and -) with dash
  let safe = basename
    .toLowerCase()
    .replace(/[^a-z0-9._-]/g, '-')
    .replace(/-+/g, '-')
    .replace(/\.{2,}/g, '.');

  // Strip leading and trailing dots or dashes
  safe = safe.replace(/^[-.]+/, '').replace(/[-.]+$/, '');

  if (!safe) {
    safe = 'image';
  }

  // If filename lacks extension, append from MIME type
  if (!safe.includes('.') && mimeType) {
    const ext = Object.entries(EXT_TO_MIME).find(([_, m]) => m === mimeType)?.[0] || 'png';
    safe = `${safe}.${ext}`;
  }

  return safe;
}

/**
 * POST /api/upload handler
 * Parses multipart FormData, validates MIME type, saves directly to storage under images/${Date.now()}-${safeName},
 * and returns JSON { success: true, url, key, filename, size }.
 */
export async function uploadHandler(c: Context<{ Bindings: Env; Variables: Variables }>) {
  const storage = getStorageFromContext(c);
  if (!storage) {
    return c.json({ error: 'R2_ERROR', message: 'BUCKET binding unavailable' }, 500);
  }

  let formData: FormData;
  try {
    formData = await c.req.formData();
  } catch {
    return c.json({ error: 'BAD_REQUEST', message: 'Invalid or missing multipart/form-data payload' }, 400);
  }

  // Retrieve file from form data
  let file: File | null = null;
  const candidate = formData.get('file') || formData.get('image');
  if (
    candidate &&
    typeof candidate === 'object' &&
    'name' in candidate &&
    typeof (candidate as any).arrayBuffer === 'function'
  ) {
    file = candidate as File;
  } else {
    for (const value of formData.values()) {
      if (
        value &&
        typeof value === 'object' &&
        'name' in value &&
        typeof (value as any).arrayBuffer === 'function'
      ) {
        file = value as File;
        break;
      }
    }
  }

  if (!file) {
    return c.json({ error: 'BAD_REQUEST', message: 'No file provided in form data' }, 400);
  }

  if (file.size === 0) {
    return c.json({ error: 'BAD_REQUEST', message: 'File payload is empty (0 bytes)' }, 400);
  }

  // Validate MIME type & extension
  const rawType = (file.type || '').split(';')[0].trim().toLowerCase();
  const hasDot = !!file.name && file.name.includes('.');
  const ext = hasDot ? file.name.split('.').pop()?.toLowerCase() || '' : '';

  let contentType: string | null = null;

  if (ALLOWED_IMAGE_MIMES.has(rawType)) {
    // Canonicalize MIME type
    if (rawType === 'image/jpg') {
      contentType = 'image/jpeg';
    } else if (rawType === 'image/svg') {
      contentType = 'image/svg+xml';
    } else {
      contentType = rawType;
    }

    // Security check: if filename contains an extension, ensure it is an allowed image extension
    if (hasDot && ext && !ALLOWED_EXTENSIONS.has(ext)) {
      return c.json({
        error: 'BAD_REQUEST',
        message: `File extension ".${ext}" is not permitted. Allowed formats: webp, png, jpeg, gif, svg, avif`,
      }, 400);
    }
  } else if (!rawType || rawType === 'application/octet-stream') {
    // Attempt resolution via valid extension
    if (ext && EXT_TO_MIME[ext]) {
      contentType = EXT_TO_MIME[ext];
    }
  }

  if (!contentType) {
    return c.json({
      error: 'BAD_REQUEST',
      message: `Invalid or unsupported file type "${file.type || 'unknown'}". Allowed image formats: webp, png, jpeg, gif, svg, avif`,
    }, 400);
  }

  // Construct target key: images/${Date.now()}-${safeName}
  const safeName = sanitizeSafeName(file.name || 'image', contentType);
  const timestamp = Date.now();
  const filename = `${timestamp}-${safeName}`;
  const key = `images/${filename}`;
  const url = `/cdn/images/${filename}`;

  // Stream or write directly to storage
  const streamOrBuffer = typeof file.stream === 'function' ? file.stream() : await file.arrayBuffer();

  await storage.put(key, streamOrBuffer as any, {
    contentType,
    customMetadata: {
      original_filename: file.name,
      uploaded_at: new Date(timestamp).toISOString(),
    },
  });

  const response: UploadResponse = {
    success: true,
    url,
    key,
    filename,
    size: file.size,
  };

  return c.json(response, 201);
}

/**
 * GET /api/media handler
 * Lists media items stored under the images/ prefix.
 */
export async function listMediaHandler(c: Context<{ Bindings: Env; Variables: Variables }>) {
  const storage = getStorageFromContext(c);
  if (!storage) {
    return c.json({ error: 'R2_ERROR', message: 'BUCKET binding unavailable' }, 500);
  }

  const media = await listMedia(storage);
  return c.json(media, 200);
}

/**
 * DELETE /api/media/:key handler
 * Deletes asset from storage by key (or URL-encoded key).
 */
export async function deleteMediaHandler(c: Context<{ Bindings: Env; Variables: Variables }>) {
  const storage = getStorageFromContext(c);
  if (!storage) {
    return c.json({ error: 'R2_ERROR', message: 'BUCKET binding unavailable' }, 500);
  }

  const rawKey = c.req.param('key') || c.req.query('key') || '';
  let key: string;
  try {
    key = decodeURIComponent(rawKey).trim().replace(/^\/+/, '');
  } catch {
    return c.json({ error: 'BAD_REQUEST', message: 'Invalid URI encoding in media key' }, 400);
  }

  if (!key) {
    return c.json({ error: 'BAD_REQUEST', message: 'Media key is required' }, 400);
  }

  if (key.includes('..')) {
    return c.json({ error: 'BAD_REQUEST', message: 'Invalid media key' }, 400);
  }

  if (!key.startsWith('images/')) {
    key = `images/${key}`;
  }

  if (key === 'images/' || key === 'images') {
    return c.json({ error: 'BAD_REQUEST', message: 'Cannot delete root images prefix' }, 400);
  }

  // Check asset existence
  const existing =
    typeof storage.head === 'function'
      ? await storage.head(key)
      : await storage.get(key);

  if (!existing) {
    return c.json({ error: 'NOT_FOUND', message: `Media asset "${key}" not found` }, 404);
  }

  await deleteMedia(storage, key);

  return c.json({
    success: true,
    status: 'ok',
    message: `Media asset "${key}" successfully deleted`,
    key,
    deleted: key,
  }, 200);
}

/**
 * GET /cdn/images/* handler
 * Streams binary response directly from storage with immutable cache headers and proper Content-Type & ETag.
 */
export async function cdnImageHandler(c: Context<{ Bindings: Env; Variables: Variables }>) {
  const storage = getStorageFromContext(c);
  if (!storage) {
    return c.text('R2 BUCKET binding not found', 500);
  }

  const rawParam = c.req.param('filename') || c.req.path.replace(/^\/cdn\/images\/?/, '');
  let decoded: string;
  try {
    decoded = decodeURIComponent(rawParam).trim().replace(/^\/+/, '');
  } catch {
    return c.text('Invalid URI encoding', 400);
  }

  if (!decoded || decoded === 'images' || decoded === 'images/') {
    return c.text('Asset Not Found', 404);
  }

  if (decoded.includes('..')) {
    return c.text('Invalid asset path', 400);
  }

  const key = decoded.startsWith('images/') ? decoded : `images/${decoded}`;

  const object = await storage.get(key);
  if (!object) {
    return c.text('Asset Not Found', 404);
  }

  const headers = new Headers();

  // Immutable cache headers matching spec: Cache-Control: public, max-age=31536000, immutable
  headers.set('Cache-Control', 'public, max-age=31536000, immutable');

  // Allow writeHttpMetadata if available on object
  if (typeof (object as any).writeHttpMetadata === 'function') {
    (object as any).writeHttpMetadata(headers);
    // Ensure Cache-Control was not overwritten
    headers.set('Cache-Control', 'public, max-age=31536000, immutable');
  }

  // Ensure matching Content-Type is set
  if (!headers.get('Content-Type')) {
    const ct = (object as any).httpMetadata?.contentType || object.contentType || getContentTypeFromExtension(key);
    headers.set('Content-Type', ct);
  }

  // Set ETag
  const etag =
    (object as any).httpEtag ||
    (object.etag ? (object.etag.startsWith('"') ? object.etag : `"${object.etag}"`) : undefined);
  if (etag) {
    headers.set('ETag', etag);
  }

  // Set Content-Length if available
  if (object.size !== undefined) {
    headers.set('Content-Length', String(object.size));
  }

  // Conditional request: If-None-Match (RFC 7232 comma-separated list of ETags & weak ETags)
  const ifNoneMatch = c.req.header('If-None-Match');
  if (ifNoneMatch && etag) {
    const cleanEtag = etag.replace(/^W\//, '');
    const tokens = ifNoneMatch.split(',').map((t) => t.trim());
    const matches =
      ifNoneMatch === '*' ||
      tokens.some((t) => t === etag || t === '*' || t.replace(/^W\//, '') === cleanEtag);

    if (matches) {
      return new Response(null, {
        status: 304,
        headers: {
          'Cache-Control': 'public, max-age=31536000, immutable',
          'ETag': etag,
        },
      });
    }
  }

  // Stream binary body directly (null for HEAD requests)
  const isHead = c.req.method === 'HEAD';
  const body = isHead
    ? null
    : (object.body ??
      (typeof (object as any).arrayBuffer === 'function'
        ? await (object as any).arrayBuffer()
        : typeof (object as any).text === 'function'
        ? await (object as any).text()
        : null));

  return new Response(body, {
    status: 200,
    headers,
  });
}

// Mount mediaApp routes
mediaApp.get('/', listMediaHandler);
mediaApp.post('/upload', uploadHandler);
mediaApp.post('/', uploadHandler);
mediaApp.delete('/:key{.*}', deleteMediaHandler);
mediaApp.delete('/', deleteMediaHandler);
