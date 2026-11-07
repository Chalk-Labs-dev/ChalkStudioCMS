import { Hono } from 'hono';
import { Env, Variables, PostPayload } from '../types';
import {
  listPosts,
  getPost,
  savePost,
  deletePost,
  serializeMarkdownWithFrontmatter,
  getStorageFromContext,
  getPermalinkOverrides,
} from '../storage';
import { getEffectiveCollections } from '../config';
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

export const postsApp = new Hono<{ Bindings: Env; Variables: Variables }>();

// GET /api/posts - Lists all posts with frontmatter metadata and revision hash
postsApp.get('/', async (c) => {
  const storage = getStorageFromContext(c);
  if (!storage) {
    return c.json({ error: 'R2_ERROR', message: 'BUCKET binding unavailable' }, 500);
  }

  const overrides = await getPermalinkOverrides(storage);
  const effective = getEffectiveCollections(c.get('config'), overrides);
  const postsConfig = effective.posts;

  const posts = await listPosts(storage);
  const enriched = posts.map((post) => ({
    ...post,
    resolved_permalink: resolveDocumentPermalink(
      'posts',
      post.frontmatter.slug,
      post.frontmatter,
      postsConfig
    ),
  }));
  return c.json(enriched, 200);
});

// GET /api/posts/:slug - Fetches post content, metadata, and revision_hash
postsApp.get('/:slug', async (c) => {
  const storage = getStorageFromContext(c);
  if (!storage) {
    return c.json({ error: 'R2_ERROR', message: 'BUCKET binding unavailable' }, 500);
  }

  const slug = c.req.param('slug');
  const post = await getPost(storage, slug);

  if (!post) {
    return c.json({ error: 'NOT_FOUND', message: `Post "${slug}" not found` }, 404);
  }

  const overrides = await getPermalinkOverrides(storage);
  const effective = getEffectiveCollections(c.get('config'), overrides);
  const resolved_permalink = resolveDocumentPermalink(
    'posts',
    post.frontmatter.slug,
    post.frontmatter,
    effective.posts
  );

  return c.json({ ...post, resolved_permalink }, 200);
});

// POST /api/posts/:slug - OCC conditional write, timeline management, cache warming, and Git mirroring
postsApp.post('/:slug', async (c) => {
  const storage = getStorageFromContext(c);
  if (!storage) {
    return c.json({ error: 'R2_ERROR', message: 'BUCKET binding unavailable' }, 500);
  }

  const slug = c.req.param('slug');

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
  const targetSlug = frontmatterInput.slug || slug;

  const payload: PostPayload = {
    frontmatter: {
      ...frontmatterInput,
      title: frontmatterInput.title,
      slug: targetSlug,
      permalink: frontmatterInput.permalink,
      category: frontmatterInput.category,
      layout: frontmatterInput.layout,
      author: frontmatterInput.author || c.get('userEmail') || 'Isaac',
      kicker: frontmatterInput.kicker,
      excerpt: frontmatterInput.excerpt,
      uploaded_at: frontmatterInput.uploaded_at,
      updated_at: frontmatterInput.updated_at,
      featured: frontmatterInput.featured,
      thumb_style: frontmatterInput.thumb_style,
      tags: frontmatterInput.tags,
      enable_comments: frontmatterInput.enable_comments,
      draft: frontmatterInput.draft,
      meta_title: frontmatterInput.meta_title,
      og_image: frontmatterInput.og_image,
    },
    content: body.content ?? '',
    base_hash: body.base_hash ?? frontmatterInput.base_hash,
  };

  if (!payload.frontmatter.title) {
    return c.json({ error: 'BAD_REQUEST', message: 'Post title is required' }, 400);
  }

  const force =
    c.req.query('force') === 'true' ||
    c.req.query('force_overwrite') === 'true' ||
    body.force === true ||
    body.force_overwrite === true;

  // Retrieve current post before saving to check previous live/draft status
  const existingPost = await getPost(storage, slug);

  const result = await savePost(storage, slug, payload, { force });

  if (result.conflict) {
    return c.json(result.conflict, 409);
  }

  const savedPost = result.post;
  const isLive = !savedPost.frontmatter.draft;
  const wasLive = !!existingPost && !existingPost.frontmatter.draft;

  const overrides = await getPermalinkOverrides(storage);
  const effective = getEffectiveCollections(c.get('config'), overrides);
  const resolved_permalink = resolveDocumentPermalink(
    'posts',
    savedPost.frontmatter.slug,
    savedPost.frontmatter,
    effective.posts
  );

  // Trigger cache invalidation and warming if the post is live or was transitioned from live
  if (isLive || wasLive) {
    const paths = getPostCachePaths(
      targetSlug,
      savedPost.frontmatter.author,
      targetSlug !== slug ? slug : undefined
    );
    if (!paths.includes(resolved_permalink)) {
      paths.push(resolved_permalink);
    }
    const cachePromise = invalidateAndWarmCache(c, paths, c.get('cache'));
    await safeWaitUntil(c, cachePromise);
  }

  // Trigger non-blocking GitHub mirror backup via waitUntil
  const rawMarkdown = serializeMarkdownWithFrontmatter(savedPost.frontmatter, savedPost.content);
  const gitPromise = mirrorToGitHub(c.env, `posts/${targetSlug}.md`, rawMarkdown);

  if (targetSlug !== slug) {
    const delGitPromise = mirrorToGitHub(c.env, `posts/${slug}.md`, null);
    await safeWaitUntil(c, delGitPromise);
  }

  await safeWaitUntil(c, gitPromise);

  return c.json({ ...savedPost, resolved_permalink }, 200);
});

// DELETE /api/posts/:slug - Deletes post from storage, invalidates caches, and removes from GitHub backup
postsApp.delete('/:slug', async (c) => {
  const storage = getStorageFromContext(c);
  if (!storage) {
    return c.json({ error: 'R2_ERROR', message: 'BUCKET binding unavailable' }, 500);
  }

  const slug = c.req.param('slug');
  const post = await getPost(storage, slug);

  if (!post) {
    return c.json({ error: 'NOT_FOUND', message: `Post "${slug}" not found` }, 404);
  }

  await deletePost(storage, slug);

  // Purge edge caches targeting /, /stories, /posts/:slug, /authors/:author, /feed.xml
  const paths = getPostCachePaths(slug, post.frontmatter.author);
  const cachePromise = invalidateAndWarmCache(c, paths, c.get('cache'));
  await safeWaitUntil(c, cachePromise);

  // Mirror deletion to GitHub repository
  const gitPromise = mirrorToGitHub(c.env, `posts/${slug}.md`, null);
  await safeWaitUntil(c, gitPromise);

  return c.json({ status: 'ok', deleted: slug }, 200);
});
