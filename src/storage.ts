import yaml from 'js-yaml';
import {
  PostFrontmatter,
  Post,
  PostPayload,
  NoteFrontmatter,
  Note,
  NotePayload,
  AuthorFrontmatter,
  Author,
  AuthorPayload,
  ConflictResponse,
  MediaItem,
} from './types';
import {
  StorageAdapter,
  StorageObject,
  StorageObjectMeta,
  PutOptions,
  ListOptions,
  ListResult,
} from './storage/types';
import { R2StorageAdapter, FsStorageAdapter, S3StorageAdapter } from './storage/adapters';

export * from './storage/types';
export * from './storage/adapters';

export interface SavePostOptions {
  force?: boolean;
}

export interface SavePostResult {
  success: boolean;
  post: Post;
  conflict?: ConflictResponse;
}

/**
 * Checks if the provided object is already a StorageAdapter.
 */
export function isStorageAdapter(obj: any): obj is StorageAdapter {
  return (
    obj !== null &&
    typeof obj === 'object' &&
    ((obj as any).__isStorageAdapter === true ||
      (obj as any).isStorageAdapter === true ||
      obj instanceof R2StorageAdapter ||
      obj instanceof FsStorageAdapter ||
      obj instanceof S3StorageAdapter ||
      (typeof (obj as any).constructor?.name === 'string' &&
        (obj as any).constructor.name.endsWith('StorageAdapter')))
  );
}

/**
 * Polymorphic helper: converts an R2Bucket or StorageAdapter into a unified StorageAdapter.
 */
export function toStorageAdapter(storageOrBucket: StorageAdapter | R2Bucket): StorageAdapter {
  if (!storageOrBucket) {
    throw new Error('Storage adapter or R2 bucket must be provided');
  }
  if (isStorageAdapter(storageOrBucket)) {
    return storageOrBucket;
  }
  return new R2StorageAdapter(storageOrBucket as R2Bucket);
}

/**
 * Resolves active StorageAdapter from request context or optional fallback.
 */
export function getStorageFromContext(
  c: any,
  defaultAdapter?: StorageAdapter
): StorageAdapter | null {
  const fromVar = c?.get?.('storage');
  if (fromVar) return fromVar;
  const bindingName = c?.get?.('config')?.storage?.binding || 'BUCKET';
  const bucket = (c?.env as any)?.[bindingName] || c?.env?.BUCKET;
  if (bucket) {
    return toStorageAdapter(bucket);
  }
  return defaultAdapter || null;
}

/**
 * Computes SHA-256 hex string using standard Web Crypto API.
 * Contains zero Node.js native crypto imports.
 */
export async function computeHash(content: string): Promise<string> {
  const normalized = content.replace(/\r\n/g, '\n');
  const data = new TextEncoder().encode(normalized);
  const hashBuffer = await crypto.subtle.digest('SHA-256', data);
  const hashArray = Array.from(new Uint8Array(hashBuffer));
  return hashArray.map((b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * Parses raw markdown document containing YAML frontmatter.
 */
export function parseMarkdownWithFrontmatter<T extends object>(raw: string): {
  frontmatter: T;
  content: string;
} {
  const normalizedRaw = raw.replace(/\r\n/g, '\n');
  const lines = normalizedRaw.split('\n');
  if (lines.length >= 2 && lines[0].trim() === '---') {
    let closingIndex = -1;
    for (let i = 1; i < lines.length; i++) {
      if (lines[i].trim() === '---') {
        closingIndex = i;
        break;
      }
    }

    if (closingIndex !== -1) {
      const yamlStr = lines.slice(1, closingIndex).join('\n');
      const content = lines.slice(closingIndex + 1).join('\n');

      let frontmatter = {} as T;
      if (yamlStr.trim()) {
        const loaded = yaml.load(yamlStr) as any;
        if (loaded && typeof loaded === 'object') {
          delete (loaded as any).__proto__;
          delete (loaded as any).constructor;
          delete (loaded as any).prototype;
          frontmatter = loaded;
          // Normalize any Date objects loaded by js-yaml into ISO strings and strip prototype pollution keys
          for (const key of Object.keys(frontmatter)) {
            if (key === '__proto__' || key === 'constructor' || key === 'prototype') {
              delete (frontmatter as any)[key];
              continue;
            }
            const val = (frontmatter as any)[key];
            if (val instanceof Date) {
              (frontmatter as any)[key] = val.toISOString();
            }
          }
        }
      }

      return { frontmatter, content: content.startsWith('\n') ? content.slice(1) : content };
    }
  }

  return { frontmatter: {} as T, content: normalizedRaw };
}

/**
 * Serializes frontmatter object and markdown content into Jekyll-style document.
 */
export function serializeMarkdownWithFrontmatter<T extends object>(
  frontmatter: T,
  content: string
): string {
  const yamlString = yaml
    .dump(frontmatter, {
      lineWidth: -1,
      noRefs: true,
      quotingType: '"',
      forceQuotes: false,
    })
    .trim();

  const cleanContent = content ? (content.startsWith('\n') ? content.slice(1) : content) : '';
  const normalizedContent = cleanContent.replace(/\r\n/g, '\n');
  return `---\n${yamlString}\n---\n\n${normalizedContent}`;
}

// ---------------------------------------------------------------------------
// Post Storage Helpers (Abstracted & Backward Compatible)
// ---------------------------------------------------------------------------

export async function getPost(storage: StorageAdapter | R2Bucket, slug: string): Promise<Post | null>;
export async function getPost(slug: string, storage?: StorageAdapter | R2Bucket): Promise<Post | null>;
export async function getPost(
  arg1: StorageAdapter | R2Bucket | string,
  arg2?: string | StorageAdapter | R2Bucket
): Promise<Post | null> {
  const rawStorage = (typeof arg1 === 'string' ? arg2 : arg1) as StorageAdapter | R2Bucket;
  const slug = (typeof arg1 === 'string' ? arg1 : arg2) as string;

  if (!rawStorage || !slug) return null;
  const adapter = toStorageAdapter(rawStorage);

  const key = `posts/${slug}.md`;
  const obj = await adapter.get(key);
  if (!obj) return null;

  const raw = await obj.text();
  const { frontmatter, content } = parseMarkdownWithFrontmatter<PostFrontmatter>(raw);

  if (!frontmatter.slug) {
    frontmatter.slug = slug;
  }

  const hash = await computeHash(raw);

  return {
    frontmatter,
    content,
    revision_hash: hash,
  };
}

export async function savePost(
  storage: StorageAdapter | R2Bucket,
  slug: string,
  payload: PostPayload,
  options?: SavePostOptions
): Promise<SavePostResult>;
export async function savePost(
  slug: string,
  payload: PostPayload,
  storage?: StorageAdapter | R2Bucket,
  options?: SavePostOptions
): Promise<SavePostResult>;
export async function savePost(
  arg1: StorageAdapter | R2Bucket | string,
  arg2: string | PostPayload,
  arg3?: PostPayload | StorageAdapter | R2Bucket | SavePostOptions,
  arg4?: SavePostOptions
): Promise<SavePostResult> {
  let rawStorage: StorageAdapter | R2Bucket;
  let slug: string;
  let payload: PostPayload;
  let options: SavePostOptions | undefined;

  if (typeof arg1 === 'string') {
    slug = arg1;
    payload = arg2 as PostPayload;
    rawStorage = arg3 as StorageAdapter | R2Bucket;
    options = arg4;
  } else {
    rawStorage = arg1;
    slug = arg2 as string;
    payload = arg3 as PostPayload;
    options = arg4;
  }

  const adapter = toStorageAdapter(rawStorage);
  const targetSlug = payload.frontmatter.slug || slug;

  // Collision check if targetSlug is different from current route slug
  if (targetSlug !== slug) {
    const existingTarget = await getPost(adapter, targetSlug);
    if (existingTarget && !options?.force) {
      return {
        success: false,
        post: existingTarget,
        conflict: {
          error: 'CONFLICT_DETECTED',
          remote_author: existingTarget.frontmatter.author,
          remote_updated_at: existingTarget.frontmatter.updated_at,
          remote_content: existingTarget.content,
          remote_revision_hash: existingTarget.revision_hash,
          remote_frontmatter: existingTarget.frontmatter,
        },
      };
    }
  }

  const currentPost = await getPost(adapter, slug);

  // Optimistic Concurrency Control (OCC)
  if (currentPost) {
    const currentHash = currentPost.revision_hash;
    if (!options?.force && payload.base_hash !== currentHash) {
      return {
        success: false,
        post: currentPost,
        conflict: {
          error: 'CONFLICT_DETECTED',
          remote_author: currentPost.frontmatter.author,
          remote_updated_at: currentPost.frontmatter.updated_at,
          remote_content: currentPost.content,
          remote_revision_hash: currentHash,
          remote_frontmatter: currentPost.frontmatter,
        },
      };
    }

    // Archive previous version to posts/.revisions/${slug}@${Date.now()}.md with automated pruning
    const currentRaw = serializeMarkdownWithFrontmatter(
      currentPost.frontmatter,
      currentPost.content
    );
    const newRaw = serializeMarkdownWithFrontmatter(
      payload.frontmatter,
      payload.content
    );
    await archiveRevisionWithPruning(adapter, 'posts', slug, currentRaw, newRaw);
  }

  // Automated Timeline Mechanics
  const now = new Date().toISOString();
  const isDraft =
    payload.frontmatter.draft !== undefined
      ? !!payload.frontmatter.draft
      : currentPost
      ? !!currentPost.frontmatter.draft
      : true;

  let uploaded_at: string | null = null;
  if (isDraft) {
    uploaded_at = null;
  } else {
    // Going live or already live
    if (currentPost?.frontmatter?.uploaded_at) {
      // Once assigned, uploaded_at is immutable
      uploaded_at = currentPost.frontmatter.uploaded_at;
    } else if (payload.frontmatter.uploaded_at) {
      uploaded_at = payload.frontmatter.uploaded_at;
    } else {
      // Stamped when transitioning out of draft to live
      uploaded_at = now;
    }
  }

  const updated_at = now;

  const resolvedPermalink =
    payload.frontmatter.permalink !== undefined
      ? payload.frontmatter.permalink || undefined
      : currentPost?.frontmatter.permalink;
  const resolvedCategory =
    payload.frontmatter.category !== undefined
      ? payload.frontmatter.category || undefined
      : currentPost?.frontmatter.category;

  const standardFrontmatter: PostFrontmatter = {
    title: payload.frontmatter.title || currentPost?.frontmatter.title || 'Untitled Post',
    slug: targetSlug,
    ...(resolvedPermalink ? { permalink: resolvedPermalink } : {}),
    ...(resolvedCategory ? { category: resolvedCategory } : {}),
    layout: payload.frontmatter.layout || currentPost?.frontmatter.layout || 'post',
    author: payload.frontmatter.author || currentPost?.frontmatter.author || 'Anonymous',
    kicker: payload.frontmatter.kicker ?? currentPost?.frontmatter.kicker,
    excerpt: payload.frontmatter.excerpt ?? currentPost?.frontmatter.excerpt,
    uploaded_at,
    updated_at,
    featured:
      payload.frontmatter.featured !== undefined
        ? !!payload.frontmatter.featured
        : currentPost?.frontmatter.featured,
    thumb_style: payload.frontmatter.thumb_style || currentPost?.frontmatter.thumb_style,
    tags: payload.frontmatter.tags || currentPost?.frontmatter.tags || [],
    enable_comments:
      payload.frontmatter.enable_comments !== undefined
        ? !!payload.frontmatter.enable_comments
        : currentPost?.frontmatter.enable_comments ?? true,
    draft: isDraft,
    meta_title: payload.frontmatter.meta_title ?? currentPost?.frontmatter.meta_title,
    og_image: payload.frontmatter.og_image ?? currentPost?.frontmatter.og_image,
  };

  // Preserve arbitrary custom frontmatter properties
  const reservedKeys = new Set([
    'title',
    'slug',
    'permalink',
    'category',
    'layout',
    'author',
    'kicker',
    'excerpt',
    'uploaded_at',
    'updated_at',
    'featured',
    'thumb_style',
    'tags',
    'enable_comments',
    'draft',
    'meta_title',
    'og_image',
  ]);
  const customFrontmatter: Record<string, any> = {};
  if (currentPost?.frontmatter) {
    for (const [k, v] of Object.entries(currentPost.frontmatter)) {
      if (v !== undefined && !reservedKeys.has(k)) {
        customFrontmatter[k] = v;
      }
    }
  }
  if (payload.frontmatter) {
    for (const [k, v] of Object.entries(payload.frontmatter)) {
      if (v !== undefined && !reservedKeys.has(k)) {
        customFrontmatter[k] = v;
      }
    }
  }

  const frontmatter: PostFrontmatter = {
    ...customFrontmatter,
    ...standardFrontmatter,
  };

  const content = payload.content ?? currentPost?.content ?? '';
  const raw = serializeMarkdownWithFrontmatter(frontmatter, content);
  const newHash = await computeHash(raw);

  const targetKey = `posts/${targetSlug}.md`;
  await adapter.put(targetKey, raw, {
    contentType: 'text/markdown; charset=utf-8',
    customMetadata: {
      revision_hash: newHash,
      author: frontmatter.author,
      updated_at,
    },
  });

  // If slug was renamed, delete legacy post
  if (targetSlug !== slug) {
    await adapter.delete(`posts/${slug}.md`);
  }

  const savedPost: Post = {
    frontmatter,
    content,
    revision_hash: newHash,
  };

  return {
    success: true,
    post: savedPost,
  };
}

export async function deletePost(storage: StorageAdapter | R2Bucket, slug: string): Promise<boolean>;
export async function deletePost(slug: string, storage?: StorageAdapter | R2Bucket): Promise<boolean>;
export async function deletePost(
  arg1: StorageAdapter | R2Bucket | string,
  arg2?: string | StorageAdapter | R2Bucket
): Promise<boolean> {
  const rawStorage = (typeof arg1 === 'string' ? arg2 : arg1) as StorageAdapter | R2Bucket;
  const slug = (typeof arg1 === 'string' ? arg1 : arg2) as string;

  if (!rawStorage || !slug) return false;
  const adapter = toStorageAdapter(rawStorage);

  await adapter.delete(`posts/${slug}.md`);
  return true;
}

export async function listPosts(storage: StorageAdapter | R2Bucket): Promise<Post[]> {
  const adapter = toStorageAdapter(storage);
  let truncated = true;
  let cursor: string | undefined = undefined;
  const postKeys: string[] = [];

  while (truncated) {
    const listRes = await adapter.list({ prefix: 'posts/', cursor });
    for (const obj of listRes.objects) {
      if (obj.key.endsWith('.md') && !obj.key.includes('.revisions')) {
        postKeys.push(obj.key);
      }
    }
    truncated = listRes.truncated;
    cursor = listRes.truncated ? listRes.cursor : undefined;
  }

  const posts = await Promise.all(
    postKeys.map(async (key) => {
      const slug = key.replace(/^posts\//, '').replace(/\.md$/, '');
      return getPost(adapter, slug);
    })
  );

  const validPosts = posts.filter((p): p is Post => p !== null);

  // Sort updated_at descending
  validPosts.sort((a, b) => {
    const timeA = new Date(a.frontmatter.updated_at || 0).getTime();
    const timeB = new Date(b.frontmatter.updated_at || 0).getTime();
    return timeB - timeA;
  });

  return validPosts;
}

// ---------------------------------------------------------------------------
// Generic Collection Storage Helpers
// ---------------------------------------------------------------------------

export type SaveCollectionItemResult = SavePostResult;
export type SaveCollectionItemOptions = SavePostOptions;

export async function getCollectionItem(
  storage: StorageAdapter | R2Bucket,
  collection: string,
  slug: string
): Promise<Post | null> {
  if (!storage || !collection || !slug) return null;
  const adapter = toStorageAdapter(storage);
  const cleanCollection = collection.toLowerCase();
  const cleanSlug = slug.replace(/^\/+|\/+$/g, '');

  const key = `${cleanCollection}/${cleanSlug}.md`;
  const obj = await adapter.get(key);
  if (!obj) return null;

  const raw = await obj.text();
  const { frontmatter, content } = parseMarkdownWithFrontmatter<PostFrontmatter>(raw);

  if (!frontmatter.slug) {
    frontmatter.slug = cleanSlug;
  }
  if (!frontmatter.collection) {
    frontmatter.collection = cleanCollection;
  }

  const hash = await computeHash(raw);

  return {
    frontmatter,
    content,
    revision_hash: hash,
  };
}

export async function saveCollectionItem(
  storage: StorageAdapter | R2Bucket,
  collection: string,
  slug: string,
  payload: PostPayload,
  options?: SavePostOptions
): Promise<SavePostResult> {
  const adapter = toStorageAdapter(storage);
  const cleanCollection = collection.toLowerCase();
  const cleanSlug = slug.replace(/^\/+|\/+$/g, '');
  const targetSlug = (payload.frontmatter.slug || cleanSlug).replace(/^\/+|\/+$/g, '');

  // Collision check if targetSlug is different from current route slug
  if (targetSlug !== cleanSlug) {
    const existingTarget = await getCollectionItem(adapter, cleanCollection, targetSlug);
    if (existingTarget && !options?.force) {
      return {
        success: false,
        post: existingTarget,
        conflict: {
          error: 'CONFLICT_DETECTED',
          remote_author: existingTarget.frontmatter.author,
          remote_updated_at: existingTarget.frontmatter.updated_at,
          remote_content: existingTarget.content,
          remote_revision_hash: existingTarget.revision_hash,
          remote_frontmatter: existingTarget.frontmatter,
        },
      };
    }
  }

  const currentItem = await getCollectionItem(adapter, cleanCollection, cleanSlug);

  // Optimistic Concurrency Control (OCC)
  if (currentItem) {
    const currentHash = currentItem.revision_hash;
    if (!options?.force && payload.base_hash !== currentHash) {
      return {
        success: false,
        post: currentItem,
        conflict: {
          error: 'CONFLICT_DETECTED',
          remote_author: currentItem.frontmatter.author,
          remote_updated_at: currentItem.frontmatter.updated_at,
          remote_content: currentItem.content,
          remote_revision_hash: currentHash,
          remote_frontmatter: currentItem.frontmatter,
        },
      };
    }

    // Archive previous version with automated pruning
    const currentRaw = serializeMarkdownWithFrontmatter(
      currentItem.frontmatter,
      currentItem.content
    );
    const newRaw = serializeMarkdownWithFrontmatter(
      payload.frontmatter,
      payload.content
    );
    await archiveRevisionWithPruning(adapter, cleanCollection, cleanSlug, currentRaw, newRaw);
  }

  // Automated Timeline Mechanics
  const now = new Date().toISOString();
  const isDraft =
    payload.frontmatter.draft !== undefined
      ? !!payload.frontmatter.draft
      : currentItem
      ? !!currentItem.frontmatter.draft
      : true;

  let uploaded_at: string | null = null;
  if (isDraft) {
    uploaded_at = null;
  } else {
    if (currentItem?.frontmatter?.uploaded_at) {
      uploaded_at = currentItem.frontmatter.uploaded_at;
    } else if (payload.frontmatter.uploaded_at) {
      uploaded_at = payload.frontmatter.uploaded_at;
    } else {
      uploaded_at = now;
    }
  }

  const updated_at = now;

  const resolvedItemPermalink =
    payload.frontmatter.permalink !== undefined
      ? payload.frontmatter.permalink || undefined
      : currentItem?.frontmatter.permalink;
  const resolvedItemCategory =
    payload.frontmatter.category !== undefined
      ? payload.frontmatter.category || undefined
      : currentItem?.frontmatter.category;

  const standardFrontmatter: PostFrontmatter = {
    title: payload.frontmatter.title || currentItem?.frontmatter.title || 'Untitled',
    slug: targetSlug,
    collection: cleanCollection,
    ...(resolvedItemPermalink ? { permalink: resolvedItemPermalink } : {}),
    ...(resolvedItemCategory ? { category: resolvedItemCategory } : {}),
    layout: payload.frontmatter.layout || currentItem?.frontmatter.layout || 'post',
    author: payload.frontmatter.author || currentItem?.frontmatter.author || 'Anonymous',
    kicker: payload.frontmatter.kicker ?? currentItem?.frontmatter.kicker,
    excerpt: payload.frontmatter.excerpt ?? currentItem?.frontmatter.excerpt,
    uploaded_at,
    updated_at,
    featured:
      payload.frontmatter.featured !== undefined
        ? !!payload.frontmatter.featured
        : currentItem?.frontmatter.featured,
    thumb_style: payload.frontmatter.thumb_style || currentItem?.frontmatter.thumb_style,
    tags: payload.frontmatter.tags || currentItem?.frontmatter.tags || [],
    enable_comments:
      payload.frontmatter.enable_comments !== undefined
        ? !!payload.frontmatter.enable_comments
        : currentItem?.frontmatter.enable_comments ?? true,
    draft: isDraft,
    meta_title: payload.frontmatter.meta_title ?? currentItem?.frontmatter.meta_title,
    og_image: payload.frontmatter.og_image ?? currentItem?.frontmatter.og_image,
  };

  // Preserve custom frontmatter properties
  const reservedItemKeys = new Set([
    'title',
    'slug',
    'collection',
    'permalink',
    'category',
    'layout',
    'author',
    'kicker',
    'excerpt',
    'uploaded_at',
    'updated_at',
    'featured',
    'thumb_style',
    'tags',
    'enable_comments',
    'draft',
    'meta_title',
    'og_image',
  ]);
  const customFrontmatter: Record<string, any> = {};
  if (currentItem?.frontmatter) {
    for (const [k, v] of Object.entries(currentItem.frontmatter)) {
      if (v !== undefined && !reservedItemKeys.has(k)) {
        customFrontmatter[k] = v;
      }
    }
  }
  if (payload.frontmatter) {
    for (const [k, v] of Object.entries(payload.frontmatter)) {
      if (v !== undefined && !reservedItemKeys.has(k)) {
        customFrontmatter[k] = v;
      }
    }
  }

  const frontmatter: PostFrontmatter = {
    ...customFrontmatter,
    ...standardFrontmatter,
  };

  const content = payload.content ?? currentItem?.content ?? '';
  const raw = serializeMarkdownWithFrontmatter(frontmatter, content);
  const newHash = await computeHash(raw);

  const targetKey = `${cleanCollection}/${targetSlug}.md`;
  await adapter.put(targetKey, raw, {
    contentType: 'text/markdown; charset=utf-8',
    customMetadata: {
      revision_hash: newHash,
      author: frontmatter.author,
      updated_at,
    },
  });

  // If slug was renamed, delete legacy item
  if (targetSlug !== cleanSlug) {
    await adapter.delete(`${cleanCollection}/${cleanSlug}.md`);
  }

  const savedItem: Post = {
    frontmatter,
    content,
    revision_hash: newHash,
  };

  return {
    success: true,
    post: savedItem,
  };
}

export async function deleteCollectionItem(
  storage: StorageAdapter | R2Bucket,
  collection: string,
  slug: string
): Promise<boolean> {
  if (!storage || !collection || !slug) return false;
  const adapter = toStorageAdapter(storage);
  const cleanCollection = collection.toLowerCase();
  const cleanSlug = slug.replace(/^\/+|\/+$/g, '');

  await adapter.delete(`${cleanCollection}/${cleanSlug}.md`);
  return true;
}

export async function listCollectionItems(
  storage: StorageAdapter | R2Bucket,
  collection: string
): Promise<Post[]> {
  const adapter = toStorageAdapter(storage);
  const cleanCollection = collection.toLowerCase();
  const prefix = `${cleanCollection}/`;

  let truncated = true;
  let cursor: string | undefined = undefined;
  const itemKeys: string[] = [];

  while (truncated) {
    const listRes = await adapter.list({ prefix, cursor });
    for (const obj of listRes.objects) {
      if (obj.key.endsWith('.md') && !obj.key.includes('.revisions')) {
        itemKeys.push(obj.key);
      }
    }
    truncated = listRes.truncated;
    cursor = listRes.truncated ? listRes.cursor : undefined;
  }

  const items = await Promise.all(
    itemKeys.map(async (key) => {
      const slug = key.slice(prefix.length).replace(/\.md$/, '');
      return getCollectionItem(adapter, cleanCollection, slug);
    })
  );

  const validItems = items.filter((p): p is Post => p !== null);

  // Sort updated_at descending
  validItems.sort((a, b) => {
    const timeA = new Date(a.frontmatter.updated_at || 0).getTime();
    const timeB = new Date(b.frontmatter.updated_at || 0).getTime();
    return timeB - timeA;
  });

  return validItems;
}

// ---------------------------------------------------------------------------
// Note Scratchpad Helpers (Abstracted & Backward Compatible)
// ---------------------------------------------------------------------------

export async function getNote(storage: StorageAdapter | R2Bucket, id: string): Promise<Note | null>;
export async function getNote(id: string, storage?: StorageAdapter | R2Bucket): Promise<Note | null>;
export async function getNote(
  arg1: StorageAdapter | R2Bucket | string,
  arg2?: string | StorageAdapter | R2Bucket
): Promise<Note | null> {
  const rawStorage = (typeof arg1 === 'string' ? arg2 : arg1) as StorageAdapter | R2Bucket;
  const id = (typeof arg1 === 'string' ? arg1 : arg2) as string;

  if (!rawStorage || !id) return null;
  const adapter = toStorageAdapter(rawStorage);

  const key = `notes/${id}.md`;
  const obj = await adapter.get(key);
  if (!obj) return null;

  const raw = await obj.text();
  const { frontmatter, content } = parseMarkdownWithFrontmatter<NoteFrontmatter>(raw);

  if (!frontmatter.id) {
    frontmatter.id = id;
  }

  return {
    frontmatter,
    content,
  };
}

export async function saveNote(
  storage: StorageAdapter | R2Bucket,
  id: string,
  payload: NotePayload
): Promise<Note>;
export async function saveNote(
  id: string,
  payload: NotePayload,
  storage?: StorageAdapter | R2Bucket
): Promise<Note>;
export async function saveNote(
  arg1: StorageAdapter | R2Bucket | string,
  arg2: string | NotePayload,
  arg3?: NotePayload | StorageAdapter | R2Bucket
): Promise<Note> {
  let rawStorage: StorageAdapter | R2Bucket;
  let id: string;
  let payload: NotePayload;

  if (typeof arg1 === 'string') {
    id = arg1;
    payload = arg2 as NotePayload;
    rawStorage = arg3 as StorageAdapter | R2Bucket;
  } else {
    rawStorage = arg1;
    id = arg2 as string;
    payload = arg3 as NotePayload;
  }

  const adapter = toStorageAdapter(rawStorage);
  const now = new Date().toISOString();
  const frontmatter: NoteFrontmatter = {
    id,
    title: payload.title || 'Untitled Note',
    author: payload.author || 'Isaac',
    tags: payload.tags || [],
    pinned: payload.pinned !== undefined ? !!payload.pinned : false,
    updated_at: now,
  };

  const content = payload.content || '';
  const raw = serializeMarkdownWithFrontmatter(frontmatter, content);

  await adapter.put(`notes/${id}.md`, raw, {
    contentType: 'text/markdown; charset=utf-8',
  });

  return {
    frontmatter,
    content,
  };
}

export async function deleteNote(storage: StorageAdapter | R2Bucket, id: string): Promise<boolean>;
export async function deleteNote(id: string, storage?: StorageAdapter | R2Bucket): Promise<boolean>;
export async function deleteNote(
  arg1: StorageAdapter | R2Bucket | string,
  arg2?: string | StorageAdapter | R2Bucket
): Promise<boolean> {
  const rawStorage = (typeof arg1 === 'string' ? arg2 : arg1) as StorageAdapter | R2Bucket;
  const id = (typeof arg1 === 'string' ? arg1 : arg2) as string;

  if (!rawStorage || !id) return false;
  const adapter = toStorageAdapter(rawStorage);

  await adapter.delete(`notes/${id}.md`);
  return true;
}

export async function listNotes(storage: StorageAdapter | R2Bucket): Promise<Note[]> {
  const adapter = toStorageAdapter(storage);
  let truncated = true;
  let cursor: string | undefined = undefined;
  const noteKeys: string[] = [];

  while (truncated) {
    const listRes = await adapter.list({ prefix: 'notes/', cursor });
    for (const obj of listRes.objects) {
      if (obj.key.endsWith('.md')) {
        noteKeys.push(obj.key);
      }
    }
    truncated = listRes.truncated;
    cursor = listRes.truncated ? listRes.cursor : undefined;
  }

  const notes = await Promise.all(
    noteKeys.map(async (key) => {
      const id = key.replace(/^notes\//, '').replace(/\.md$/, '');
      return getNote(adapter, id);
    })
  );

  const validNotes = notes.filter((n): n is Note => n !== null);

  // Sort notes: pinned status first, then updated_at descending
  validNotes.sort((a, b) => {
    const pinA = a.frontmatter.pinned ? 1 : 0;
    const pinB = b.frontmatter.pinned ? 1 : 0;
    if (pinA !== pinB) {
      return pinB - pinA;
    }
    const timeA = new Date(a.frontmatter.updated_at || 0).getTime();
    const timeB = new Date(b.frontmatter.updated_at || 0).getTime();
    return timeB - timeA;
  });

  return validNotes;
}

// ---------------------------------------------------------------------------
// Author Collection Helpers (Abstracted & Backward Compatible)
// ---------------------------------------------------------------------------

export async function getAuthor(storage: StorageAdapter | R2Bucket, username: string): Promise<Author | null>;
export async function getAuthor(username: string, storage?: StorageAdapter | R2Bucket): Promise<Author | null>;
export async function getAuthor(
  arg1: StorageAdapter | R2Bucket | string,
  arg2?: string | StorageAdapter | R2Bucket
): Promise<Author | null> {
  const rawStorage = (typeof arg1 === 'string' ? arg2 : arg1) as StorageAdapter | R2Bucket;
  const username = (typeof arg1 === 'string' ? arg1 : arg2) as string;

  if (!rawStorage || !username) return null;
  const adapter = toStorageAdapter(rawStorage);

  const key = `authors/${username}.md`;
  const obj = await adapter.get(key);
  if (!obj) return null;

  const raw = await obj.text();
  const { frontmatter, content } = parseMarkdownWithFrontmatter<AuthorFrontmatter>(raw);

  if (!frontmatter.username) {
    frontmatter.username = username;
  }

  return {
    frontmatter,
    content,
  };
}

export async function saveAuthor(
  storage: StorageAdapter | R2Bucket,
  username: string,
  payload: AuthorPayload
): Promise<Author>;
export async function saveAuthor(
  username: string,
  payload: AuthorPayload,
  storage?: StorageAdapter | R2Bucket
): Promise<Author>;
export async function saveAuthor(
  arg1: StorageAdapter | R2Bucket | string,
  arg2: string | AuthorPayload,
  arg3?: AuthorPayload | StorageAdapter | R2Bucket
): Promise<Author> {
  let rawStorage: StorageAdapter | R2Bucket;
  let username: string;
  let payload: AuthorPayload;

  if (typeof arg1 === 'string') {
    username = arg1;
    payload = arg2 as AuthorPayload;
    rawStorage = arg3 as StorageAdapter | R2Bucket;
  } else {
    rawStorage = arg1;
    username = arg2 as string;
    payload = arg3 as AuthorPayload;
  }

  const adapter = toStorageAdapter(rawStorage);
  const payloadFm = payload.frontmatter;
  const frontmatter: AuthorFrontmatter = {
    username,
    name: payloadFm?.name || payload.name || username,
    role: payloadFm?.role || payload.role || 'Contributor',
    avatar: payloadFm?.avatar || payload.avatar,
    bio: payloadFm?.bio || payload.bio,
    twitter: payloadFm?.twitter || payload.twitter,
    github: payloadFm?.github || payload.github,
    email: payloadFm?.email || payload.email,
  };

  const content = payload.content || '';
  const raw = serializeMarkdownWithFrontmatter(frontmatter, content);

  await adapter.put(`authors/${username}.md`, raw, {
    contentType: 'text/markdown; charset=utf-8',
  });

  return {
    frontmatter,
    content,
  };
}

export async function deleteAuthor(storage: StorageAdapter | R2Bucket, username: string): Promise<boolean>;
export async function deleteAuthor(username: string, storage?: StorageAdapter | R2Bucket): Promise<boolean>;
export async function deleteAuthor(
  arg1: StorageAdapter | R2Bucket | string,
  arg2?: string | StorageAdapter | R2Bucket
): Promise<boolean> {
  const rawStorage = (typeof arg1 === 'string' ? arg2 : arg1) as StorageAdapter | R2Bucket;
  const username = (typeof arg1 === 'string' ? arg1 : arg2) as string;
  if (!rawStorage || !username) return false;
  const adapter = toStorageAdapter(rawStorage);
  const key = `authors/${username}.md`;
  const existing = await adapter.get(key);
  if (!existing) {
    return false;
  }
  await adapter.delete(key);
  return true;
}

export async function listAuthors(storage: StorageAdapter | R2Bucket): Promise<Author[]> {
  const adapter = toStorageAdapter(storage);
  let truncated = true;
  let cursor: string | undefined = undefined;
  const authorKeys: string[] = [];

  while (truncated) {
    const listRes = await adapter.list({ prefix: 'authors/', cursor });
    for (const obj of listRes.objects) {
      if (obj.key.endsWith('.md')) {
        authorKeys.push(obj.key);
      }
    }
    truncated = listRes.truncated;
    cursor = listRes.truncated ? listRes.cursor : undefined;
  }

  const authors = await Promise.all(
    authorKeys.map(async (key) => {
      const username = key.replace(/^authors\//, '').replace(/\.md$/, '');
      return getAuthor(adapter, username);
    })
  );

  const validAuthors = authors.filter((a): a is Author => a !== null);
  validAuthors.sort((a, b) =>
    (a.frontmatter.name || a.frontmatter.username || '').localeCompare(
      b.frontmatter.name || b.frontmatter.username || ''
    )
  );

  return validAuthors;
}

// ---------------------------------------------------------------------------
// Media Storage Helpers (Phase 4: Media Asset Pipeline)
// ---------------------------------------------------------------------------

function getMimeFromKey(key: string): string | undefined {
  const ext = key.split('.').pop()?.toLowerCase();
  const map: Record<string, string> = {
    webp: 'image/webp',
    png: 'image/png',
    jpeg: 'image/jpeg',
    jpg: 'image/jpeg',
    gif: 'image/gif',
    svg: 'image/svg+xml',
    avif: 'image/avif',
  };
  return ext ? map[ext] : undefined;
}

export async function listMedia(storage: StorageAdapter | R2Bucket): Promise<MediaItem[]> {
  const adapter = toStorageAdapter(storage);
  let truncated = true;
  let cursor: string | undefined = undefined;
  const items: MediaItem[] = [];

  while (truncated) {
    const listRes = await adapter.list({ prefix: 'images/', cursor });
    const objects = listRes?.objects || [];
    for (const obj of objects) {
      if (obj.key === 'images/' || obj.key.endsWith('/')) {
        continue;
      }
      const filename = obj.key.replace(/^images\//, '');
      const uploaded_at = (obj as any).uploaded
        ? new Date((obj as any).uploaded).toISOString()
        : obj.uploaded_at || obj.customMetadata?.uploaded_at || new Date().toISOString();

      items.push({
        key: obj.key,
        url: `/cdn/${obj.key}`,
        filename,
        size: obj.size,
        uploaded_at,
        etag: (obj as any).httpEtag || obj.etag,
        contentType: (obj as any).httpMetadata?.contentType || obj.contentType || getMimeFromKey(obj.key),
      });
    }
    truncated = !!listRes?.truncated;
    cursor = listRes?.truncated ? listRes.cursor : undefined;
  }

  // Sort by uploaded_at descending (newest uploads first)
  items.sort((a, b) => {
    const timeA = new Date(a.uploaded_at).getTime();
    const timeB = new Date(b.uploaded_at).getTime();
    return timeB - timeA;
  });

  return items;
}

export async function getMedia(
  storage: StorageAdapter | R2Bucket,
  key: string
): Promise<StorageObject | R2ObjectBody | null>;
export async function getMedia(
  key: string,
  storage?: StorageAdapter | R2Bucket
): Promise<StorageObject | R2ObjectBody | null>;
export async function getMedia(
  arg1: StorageAdapter | R2Bucket | string,
  arg2?: string | StorageAdapter | R2Bucket
): Promise<StorageObject | R2ObjectBody | null> {
  const rawStorage = (typeof arg1 === 'string' ? arg2 : arg1) as StorageAdapter | R2Bucket;
  const key = (typeof arg1 === 'string' ? arg1 : arg2) as string;
  if (!rawStorage || !key) return null;
  const cleanKey = key.trim().replace(/^\/+/, '');
  if (!cleanKey) return null;
  const normalizedKey = cleanKey.startsWith('images/') ? cleanKey : `images/${cleanKey}`;
  const adapter = toStorageAdapter(rawStorage);
  return (await adapter.get(normalizedKey)) as any;
}

export async function deleteMedia(storage: StorageAdapter | R2Bucket, key: string): Promise<boolean>;
export async function deleteMedia(key: string, storage?: StorageAdapter | R2Bucket): Promise<boolean>;
export async function deleteMedia(
  arg1: StorageAdapter | R2Bucket | string,
  arg2?: string | StorageAdapter | R2Bucket
): Promise<boolean> {
  const rawStorage = (typeof arg1 === 'string' ? arg2 : arg1) as StorageAdapter | R2Bucket;
  const key = (typeof arg1 === 'string' ? arg1 : arg2) as string;
  if (!rawStorage || !key) return false;
  const cleanKey = key.trim().replace(/^\/+/, '');
  if (!cleanKey) return false;
  const normalizedKey = cleanKey.startsWith('images/') ? cleanKey : `images/${cleanKey}`;
  const adapter = toStorageAdapter(rawStorage);
  const res = await adapter.delete(normalizedKey);
  return res !== false;
}

export async function saveMedia(
  storage: StorageAdapter | R2Bucket,
  key: string,
  value: ReadableStream | ArrayBuffer | Uint8Array | string,
  contentType: string,
  customMetadata?: Record<string, string>
): Promise<MediaItem>;
export async function saveMedia(
  key: string,
  value: ReadableStream | ArrayBuffer | Uint8Array | string,
  contentType: string,
  storage?: StorageAdapter | R2Bucket,
  customMetadata?: Record<string, string>
): Promise<MediaItem>;
export async function saveMedia(
  arg1: StorageAdapter | R2Bucket | string,
  arg2: string | ReadableStream | ArrayBuffer | Uint8Array,
  arg3: ReadableStream | ArrayBuffer | Uint8Array | string,
  arg4?: string | StorageAdapter | R2Bucket,
  arg5?: Record<string, string>
): Promise<MediaItem> {
  let rawStorage: StorageAdapter | R2Bucket;
  let key: string;
  let value: ReadableStream | ArrayBuffer | Uint8Array | string;
  let contentType: string;
  let customMetadata: Record<string, string> | undefined;

  if (typeof arg1 === 'string') {
    key = arg1;
    value = arg2 as any;
    contentType = arg3 as string;
    rawStorage = arg4 as StorageAdapter | R2Bucket;
    customMetadata = arg5;
  } else {
    rawStorage = arg1;
    key = arg2 as string;
    value = arg3;
    contentType = arg4 as string;
    customMetadata = arg5;
  }

  const cleanKey = key.trim().replace(/^\/+/, '');
  const normalizedKey = cleanKey.startsWith('images/') ? cleanKey : `images/${cleanKey}`;
  const now = new Date().toISOString();
  const adapter = toStorageAdapter(rawStorage);

  const meta = await adapter.put(normalizedKey, value, {
    contentType,
    customMetadata: {
      uploaded_at: now,
      ...customMetadata,
    },
  });

  const filename = normalizedKey.replace(/^images\//, '');
  return {
    key: normalizedKey,
    url: `/cdn/${normalizedKey}`,
    filename,
    size: meta.size,
    uploaded_at: meta.uploaded_at || now,
    etag: meta.etag,
    contentType,
  };
}

// ---------------------------------------------------------------------------
// Storage Engine Factory
// ---------------------------------------------------------------------------

export function createStorageEngine(storage: StorageAdapter | R2Bucket) {
  const adapter = toStorageAdapter(storage);
  return {
    getPost: (slug: string) => getPost(adapter, slug),
    savePost: (slug: string, payload: PostPayload, options?: SavePostOptions) =>
      savePost(adapter, slug, payload, options),
    deletePost: (slug: string) => deletePost(adapter, slug),
    listPosts: () => listPosts(adapter),
    getNote: (id: string) => getNote(adapter, id),
    saveNote: (id: string, payload: NotePayload) => saveNote(adapter, id, payload),
    deleteNote: (id: string) => deleteNote(adapter, id),
    listNotes: () => listNotes(adapter),
    getAuthor: (username: string) => getAuthor(adapter, username),
    saveAuthor: (username: string, payload: AuthorPayload) =>
      saveAuthor(adapter, username, payload),
    deleteAuthor: (username: string) => deleteAuthor(adapter, username),
    listAuthors: () => listAuthors(adapter),
    listMedia: () => listMedia(adapter),
    getMedia: (key: string) => getMedia(adapter, key),
    deleteMedia: (key: string) => deleteMedia(adapter, key),
    saveMedia: (
      key: string,
      value: ReadableStream | ArrayBuffer | Uint8Array | string,
      contentType: string,
      customMetadata?: Record<string, string>
    ) => saveMedia(adapter, key, value, contentType, customMetadata),
    listRevisions: (collection: string, slug: string) => listRevisions(adapter, collection, slug),
  };
}

// ---------------------------------------------------------------------------
// Revision Pruning, Patches & History Mechanics
// ---------------------------------------------------------------------------

export const MAX_REVISIONS_PER_DOCUMENT = 20;

export interface LineDiffChunk {
  type: 'same' | 'added' | 'removed' | 'modified';
  oldLines: string[];
  newLines: string[];
}

export function createLineDiff(oldText: string, newText: string): LineDiffChunk[] {
  const oldLines = oldText.split('\n');
  const newLines = newText.split('\n');
  const chunks: LineDiffChunk[] = [];

  let i = 0;
  let j = 0;

  while (i < oldLines.length || j < newLines.length) {
    if (i < oldLines.length && j < newLines.length && oldLines[i] === newLines[j]) {
      const same: string[] = [];
      while (i < oldLines.length && j < newLines.length && oldLines[i] === newLines[j]) {
        same.push(oldLines[i]);
        i++;
        j++;
      }
      chunks.push({ type: 'same', oldLines: same, newLines: same });
    } else {
      const removed: string[] = [];
      const added: string[] = [];

      let foundSync = false;
      let syncI = -1;
      let syncJ = -1;

      for (let look = 1; look <= 10; look++) {
        for (let di = 0; di <= look; di++) {
          const dj = look - di;
          if (
            i + di < oldLines.length &&
            j + dj < newLines.length &&
            oldLines[i + di] === newLines[j + dj]
          ) {
            syncI = i + di;
            syncJ = j + dj;
            foundSync = true;
            break;
          }
        }
        if (foundSync) break;
      }

      if (foundSync) {
        while (i < syncI) {
          removed.push(oldLines[i++]);
        }
        while (j < syncJ) {
          added.push(newLines[j++]);
        }
      } else {
        while (i < oldLines.length) {
          removed.push(oldLines[i++]);
        }
        while (j < newLines.length) {
          added.push(newLines[j++]);
        }
      }

      chunks.push({
        type: removed.length && added.length ? 'modified' : removed.length ? 'removed' : 'added',
        oldLines: removed,
        newLines: added,
      });
    }
  }

  return chunks;
}

export async function archiveRevisionWithPruning(
  storage: StorageAdapter | R2Bucket,
  collection: string,
  slug: string,
  currentRaw: string,
  newRaw: string,
  maxRevisions: number = MAX_REVISIONS_PER_DOCUMENT
): Promise<string | null> {
  if (currentRaw === newRaw) {
    return null;
  }

  const adapter = toStorageAdapter(storage);
  const cleanCollection = collection.toLowerCase();
  const cleanSlug = slug.replace(/^\/+|\/+$/g, '');
  const timestamp = Date.now();
  const revisionKey = `${cleanCollection}/.revisions/${cleanSlug}@${timestamp}.md`;

  const diff = createLineDiff(newRaw, currentRaw);
  const hash = await computeHash(currentRaw);

  await adapter.put(revisionKey, currentRaw, {
    contentType: 'text/markdown; charset=utf-8',
    customMetadata: {
      revision_hash: hash,
      timestamp: String(timestamp),
      diff_chunks: String(diff.length),
    },
  });

  try {
    const prefix = `${cleanCollection}/.revisions/${cleanSlug}@`;
    let truncated = true;
    let cursor: string | undefined;
    const revKeys: string[] = [];

    while (truncated) {
      const listRes = await adapter.list({ prefix, cursor });
      for (const obj of listRes.objects) {
        revKeys.push(obj.key);
      }
      truncated = listRes.truncated;
      cursor = listRes.truncated ? listRes.cursor : undefined;
    }

    revKeys.sort((a, b) => {
      const tsA = parseInt(a.slice(a.lastIndexOf('@') + 1).replace(/\.md$/, ''), 10) || 0;
      const tsB = parseInt(b.slice(b.lastIndexOf('@') + 1).replace(/\.md$/, ''), 10) || 0;
      return tsB - tsA;
    });

    if (revKeys.length > maxRevisions) {
      const toDelete = revKeys.slice(maxRevisions);
      await Promise.all(toDelete.map((k) => adapter.delete(k)));
    }
  } catch {
    // Non-blocking pruning failure
  }

  return revisionKey;
}

export async function listRevisions(
  storage: StorageAdapter | R2Bucket,
  collection: string,
  slug: string
): Promise<Array<{ key: string; timestamp: number }>> {
  const adapter = toStorageAdapter(storage);
  const cleanCollection = collection.toLowerCase();
  const cleanSlug = slug.replace(/^\/+|\/+$/g, '');
  const prefix = `${cleanCollection}/.revisions/${cleanSlug}@`;

  let truncated = true;
  let cursor: string | undefined;
  const revisions: Array<{ key: string; timestamp: number }> = [];

  while (truncated) {
    const listRes = await adapter.list({ prefix, cursor });
    for (const obj of listRes.objects) {
      const tsStr = obj.key.slice(obj.key.lastIndexOf('@') + 1).replace(/\.md$/, '');
      const timestamp = parseInt(tsStr, 10) || 0;
      revisions.push({ key: obj.key, timestamp });
    }
    truncated = listRes.truncated;
    cursor = listRes.truncated ? listRes.cursor : undefined;
  }

  revisions.sort((a, b) => b.timestamp - a.timestamp);
  return revisions;
}

// ---------------------------------------------------------------------------
// Runtime Collection Permalink Overrides & Nested Sub-Collection Discovery
// ---------------------------------------------------------------------------

export interface PermalinkOverrideEntry {
  output?: boolean;
  permalink?: string;
  sub_patterns?: Record<string, string>;
  title?: string;
  layout?: string;
}

export type PermalinkOverridesMap = Record<string, PermalinkOverrideEntry>;

const PERMALINK_SETTINGS_KEY = '_settings/permalinks.json';

export async function getPermalinkOverrides(
  storage: StorageAdapter | R2Bucket | null | undefined
): Promise<PermalinkOverridesMap> {
  if (!storage) return {};
  try {
    const adapter = toStorageAdapter(storage);
    const obj = await adapter.get(PERMALINK_SETTINGS_KEY);
    if (!obj) return {};
    const raw = await obj.text();
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

export async function savePermalinkOverrides(
  storage: StorageAdapter | R2Bucket,
  updates: PermalinkOverridesMap
): Promise<PermalinkOverridesMap> {
  const adapter = toStorageAdapter(storage);
  const existing = await getPermalinkOverrides(adapter);
  const merged: PermalinkOverridesMap = { ...existing };

  for (const [col, entry] of Object.entries(updates)) {
    if (!entry || typeof entry !== 'object') continue;
    const cleanCol = col.replace(/^\/+|\/+$/g, '').toLowerCase();
    if (!cleanCol) continue;
    merged[cleanCol] = {
      ...(merged[cleanCol] || {}),
      ...(entry.permalink !== undefined ? { permalink: entry.permalink } : {}),
      ...(entry.sub_patterns !== undefined ? { sub_patterns: entry.sub_patterns } : {}),
      ...(entry.title !== undefined ? { title: entry.title } : {}),
      ...(entry.layout !== undefined ? { layout: entry.layout } : {}),
    };
  }

  await adapter.put(PERMALINK_SETTINGS_KEY, JSON.stringify(merged, null, 2), {
    contentType: 'application/json; charset=utf-8',
  });

  return merged;
}

/**
 * Discovers nested sub-collection directories inside a root collection (e.g., 'novels/shadow-chronicles').
 */
export async function discoverNestedCollections(
  storage: StorageAdapter | R2Bucket,
  rootCollections: string[]
): Promise<string[]> {
  const adapter = toStorageAdapter(storage);
  const discovered = new Set<string>();

  for (const root of rootCollections) {
    const cleanRoot = root.replace(/^\/+|\/+$/g, '').toLowerCase();
    if (!cleanRoot) continue;
    const prefix = `${cleanRoot}/`;
    let truncated = true;
    let cursor: string | undefined;

    while (truncated) {
      const listRes = await adapter.list({ prefix, cursor });
      for (const obj of listRes.objects) {
        if (!obj.key.endsWith('.md') || obj.key.includes('.revisions')) continue;
        const rel = obj.key.slice(prefix.length).replace(/\.md$/, '');
        if (rel.includes('/')) {
          const parts = rel.split('/');
          // Register intermediate folder paths as nested sub-collections
          let currentPath = cleanRoot;
          for (let i = 0; i < parts.length - 1; i++) {
            if (parts[i] && !parts[i].startsWith('.') && !parts[i].startsWith('_')) {
              currentPath = `${currentPath}/${parts[i]}`;
              discovered.add(currentPath);
            }
          }
        }
      }
      truncated = listRes.truncated;
      cursor = listRes.truncated ? listRes.cursor : undefined;
    }
  }

  return Array.from(discovered);
}


