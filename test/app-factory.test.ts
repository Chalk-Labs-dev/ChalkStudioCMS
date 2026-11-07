import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createChalkStudioApp } from '../src/app';
import { FsStorageAdapter } from '../src/storage/adapters/fs';
import { MemoryCacheAdapter } from '../src/cache/adapters/memory';
import { createAuthMiddleware } from '../src/middleware/auth';
import { PostPayload } from '../src/types';

describe('createChalkStudioApp Application Factory & Modular Runtimes', () => {
  let tempDir: string;
  let fsAdapter: FsStorageAdapter;
  let memoryCache: MemoryCacheAdapter;

  beforeEach(async () => {
    tempDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'chalkstudio-app-'));
    fsAdapter = new FsStorageAdapter(tempDir);
    memoryCache = new MemoryCacheAdapter({ ttl: 60 });
  });

  afterEach(async () => {
    if (fs.existsSync(tempDir)) {
      await fs.promises.rm(tempDir, { recursive: true, force: true });
    }
  });

  it('runs locally with FsStorageAdapter, MemoryCacheAdapter, and local auth without Zero Trust', async () => {
    const app = createChalkStudioApp({
      storage: fsAdapter,
      cache: memoryCache,
      config: {
        title: 'Local Standalone Publication',
        url: 'http://localhost:8787',
        storage: { provider: 'fs', directory: tempDir },
        cache: { provider: 'memory', ttl: 3600 },
        auth: {
          provider: 'local',
          default_user: {
            email: 'local-editor@test.org',
            name: 'Local Editor',
          },
        },
      },
    });

    // 1. Health check returns 200 with fs storage provider and memory cache provider
    const healthRes = await app.request('/health');
    expect(healthRes.status).toBe(200);
    const healthBody = (await healthRes.json()) as any;
    expect(healthBody.status).toBe('ok');
    expect(healthBody.storage_provider).toBe('fs');
    expect(healthBody.cache_provider).toBe('memory');
    expect(healthBody.config.title).toBe('Local Standalone Publication');

    // 2. Local auth allows immediate access to /api/me without Cloudflare headers
    const meRes = await app.request('/api/me');
    expect(meRes.status).toBe(200);
    const meBody = (await meRes.json()) as any;
    expect(meBody.email).toBe('local-editor@test.org');

    // 3. Local auth allows immediate access to /admin
    const adminRes = await app.request('/admin');
    expect(adminRes.status).toBe(200);
    const adminHtml = await adminRes.text();
    expect(adminHtml).toContain('local-editor');

    // 4. Create a post through /api/posts/:slug using FsStorageAdapter
    const postPayload: PostPayload = {
      frontmatter: {
        title: 'Standalone Node Post',
        slug: 'standalone-node',
        author: 'Local Editor',
        draft: false,
      },
      content: 'This was published completely offline on local filesystem.',
    };

    const createRes = await app.request('/api/posts/standalone-node', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(postPayload),
    });
    expect(createRes.status).toBe(200);

    // 5. Verify post is saved on filesystem
    const diskPath = path.join(tempDir, 'posts', 'standalone-node.md');
    expect(fs.existsSync(diskPath)).toBe(true);

    // 6. Public SSR reader endpoint renders post cleanly
    const readerRes = await app.request('/posts/standalone-node');
    expect(readerRes.status).toBe(200);
    const readerHtml = await readerRes.text();
    expect(readerHtml).toContain('Standalone Node Post');
    expect(readerHtml).toContain('This was published completely offline');

    // 7. Full catalog archive /stories renders the post
    const storiesRes = await app.request('/stories');
    expect(storiesRes.status).toBe(200);
    const storiesHtml = await storiesRes.text();
    expect(storiesHtml).toContain('Standalone Node Post');

    // 8. RSS 2.0 Feed syndication /feed.xml renders the post
    const feedRes = await app.request('/feed.xml');
    expect(feedRes.status).toBe(200);
    const feedXml = await feedRes.text();
    expect(feedXml).toContain('Standalone Node Post');
  });

  it('enforces Bearer token authentication in bearer mode', async () => {
    const app = createChalkStudioApp({
      storage: fsAdapter,
      cache: memoryCache,
      config: {
        title: 'Token Protected CMS',
        url: 'http://localhost:8787',
        storage: { provider: 'fs' },
        cache: { provider: 'memory' },
        auth: {
          provider: 'bearer',
          token: 'chalkstudio-secret-key-42',
          default_user: {
            email: 'api-bot@chalkstudio.local',
          },
        },
      },
    });

    // Request without Bearer token is rejected with 401
    const unauthRes = await app.request('/api/posts');
    expect(unauthRes.status).toBe(401);
    const unauthBody = (await unauthRes.json()) as any;
    expect(unauthBody.error).toBe('UNAUTHORIZED');

    // Request with invalid Bearer token is rejected with 401
    const badTokenRes = await app.request('/api/posts', {
      headers: { Authorization: 'Bearer wrong-token' },
    });
    expect(badTokenRes.status).toBe(401);

    // Request with valid Bearer token succeeds
    const validRes = await app.request('/api/posts', {
      headers: { Authorization: 'Bearer chalkstudio-secret-key-42' },
    });
    expect(validRes.status).toBe(200);
    const posts = (await validRes.json()) as any[];
    expect(Array.isArray(posts)).toBe(true);
  });

  it('handles custom auth middleware overrides', async () => {
    const customAuth = createAuthMiddleware({
      provider: 'local',
      default_user: { email: 'custom-injected@chalkstudio.local' },
    });

    const app = createChalkStudioApp({
      storage: fsAdapter,
      auth: customAuth,
    });

    const res = await app.request('/api/me');
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body.email).toBe('custom-injected@chalkstudio.local');
  });

  it('handles HTTP OCC conflict detection (409) and force resolution with FsStorageAdapter', async () => {
    const app = createChalkStudioApp({
      storage: fsAdapter,
      cache: memoryCache,
      config: {
        title: 'OCC Test Studio',
        url: 'http://localhost:8787',
        storage: { provider: 'fs' },
        cache: { provider: 'memory' },
        auth: { provider: 'local' },
      },
    });

    // 1. Create initial post
    const postPayload: PostPayload = {
      frontmatter: {
        title: 'Initial Version',
        slug: 'occ-http-test',
        author: 'Isaac',
        draft: false,
      },
      content: 'Original content.',
    };

    const res1 = await app.request('/api/posts/occ-http-test', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(postPayload),
    });
    expect(res1.status).toBe(200);
    const body1 = (await res1.json()) as any;
    const initialHash = body1.revision_hash;

    // 2. Conflicting update with stale hash
    const stalePayload: PostPayload = {
      frontmatter: {
        title: 'Conflicting Version',
        slug: 'occ-http-test',
        author: 'Alice',
      },
      content: 'Conflicting edit.',
      base_hash: 'stale-dummy-hash',
    };

    const conflictRes = await app.request('/api/posts/occ-http-test', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(stalePayload),
    });
    expect(conflictRes.status).toBe(409);
    const conflictBody = (await conflictRes.json()) as any;
    expect(conflictBody.error).toBe('CONFLICT_DETECTED');
    expect(conflictBody.remote_author).toBe('Isaac');
    expect(conflictBody.remote_content).toBe('Original content.');
    expect(conflictBody.remote_revision_hash).toBe(initialHash);

    // 3. Force overwrite resolution via ?force=true
    const forceRes = await app.request('/api/posts/occ-http-test?force=true', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(stalePayload),
    });
    expect(forceRes.status).toBe(200);
    const forceBody = (await forceRes.json()) as any;
    expect(forceBody.frontmatter.title).toBe('Conflicting Version');

    // 4. Verify revision snapshot was created in posts/.revisions/
    const revisionsDir = path.join(tempDir, 'posts', '.revisions');
    expect(fs.existsSync(revisionsDir)).toBe(true);
    const revFiles = await fs.promises.readdir(revisionsDir);
    expect(revFiles.length).toBeGreaterThan(0);
    expect(revFiles[0]).toContain('occ-http-test');
  });

  it('performs eager cache invalidation and warming via local app fetcher when saving live post', async () => {
    const app = createChalkStudioApp({
      storage: fsAdapter,
      cache: memoryCache,
      config: {
        title: 'Cache Warming Studio',
        url: 'http://localhost:8787',
        storage: { provider: 'fs' },
        cache: { provider: 'memory', ttl: 3600 },
        auth: { provider: 'local' },
      },
    });

    const livePayload: PostPayload = {
      frontmatter: {
        title: 'Warmed Post',
        slug: 'warmed-post',
        author: 'Isaac',
        draft: false,
        uploaded_at: '2026-02-01T12:00:00.000Z',
      },
      content: 'This post will be eagerly warmed into memory cache.',
    };

    const saveRes = await app.request('http://localhost:8787/api/posts/warmed-post', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(livePayload),
    });
    expect(saveRes.status).toBe(200);

    // Eager warming ran synchronously via local app fetcher since executionCtx is absent
    const cachedStories = await memoryCache.get('http://localhost:8787/stories');
    expect(cachedStories).not.toBeNull();
    const storiesHtml = await cachedStories?.text();
    expect(storiesHtml).toContain('Warmed Post');

    const cachedPost = await memoryCache.get('http://localhost:8787/posts/warmed-post');
    expect(cachedPost).not.toBeNull();
    const postHtml = await cachedPost?.text();
    expect(postHtml).toContain('This post will be eagerly warmed into memory cache.');
  });

  it('handles multipart image upload, binary streaming, ETag 304, and media deletion', async () => {
    const app = createChalkStudioApp({
      storage: fsAdapter,
      cache: memoryCache,
      config: {
        title: 'Media Studio',
        url: 'http://localhost:8787',
        storage: { provider: 'fs' },
        cache: { provider: 'memory' },
        auth: { provider: 'local' },
      },
    });

    // 1. Upload an image via FormData
    const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x02]);
    const formData = new FormData();
    formData.append('file', new File([pngBytes], 'hero-banner.png', { type: 'image/png' }));

    const uploadRes = await app.request('/api/upload', {
      method: 'POST',
      body: formData,
    });
    expect(uploadRes.status).toBe(201);
    const uploadBody = (await uploadRes.json()) as any;
    expect(uploadBody.success).toBe(true);
    expect(uploadBody.filename).toContain('hero-banner.png');
    expect(uploadBody.url).toContain('/cdn/images/');

    // 2. Stream binary image back
    const imageRes = await app.request(uploadBody.url);
    expect(imageRes.status).toBe(200);
    expect(imageRes.headers.get('Content-Type')).toBe('image/png');
    expect(imageRes.headers.get('Cache-Control')).toContain('immutable');
    const etag = imageRes.headers.get('ETag');
    expect(etag).toBeDefined();

    const downloadedBytes = new Uint8Array(await imageRes.arrayBuffer());
    expect(downloadedBytes).toEqual(pngBytes);

    // 3. Conditional request with If-None-Match returns 304 Not Modified
    const conditionalRes = await app.request(uploadBody.url, {
      headers: { 'If-None-Match': etag! },
    });
    expect(conditionalRes.status).toBe(304);

    // 4. List media items
    const listRes = await app.request('/api/media');
    expect(listRes.status).toBe(200);
    const mediaList = (await listRes.json()) as any[];
    expect(mediaList.length).toBe(1);
    expect(mediaList[0].key).toBe(uploadBody.key);

    // 5. Delete media item
    const deleteRes = await app.request(`/api/media/${uploadBody.key}`, {
      method: 'DELETE',
    });
    expect(deleteRes.status).toBe(200);

    // 6. Accessing deleted image returns 404
    const notFoundRes = await app.request(uploadBody.url);
    expect(notFoundRes.status).toBe(404);
  });

  it('manages notes and promotes note to story draft via HTTP endpoints', async () => {
    const app = createChalkStudioApp({
      storage: fsAdapter,
      cache: memoryCache,
      config: {
        title: 'Notes Studio',
        url: 'http://localhost:8787',
        storage: { provider: 'fs' },
        cache: { provider: 'memory' },
        auth: { provider: 'local' },
      },
    });

    // 1. Create a scratchpad note
    const notePayload = {
      title: 'Architectural Musings',
      author: 'Isaac',
      pinned: true,
      tags: ['drafts', 'ideas'],
      content: 'Brainstorming decoupled CMS architectures.',
    };

    const noteRes = await app.request('/api/notes/arch-musings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(notePayload),
    });
    expect(noteRes.status).toBe(200);

    // 2. Promote note to story draft
    const promoteRes = await app.request('/api/notes/arch-musings/promote', {
      method: 'POST',
    });
    expect(promoteRes.status).toBe(200);
    const postDraft = (await promoteRes.json()) as any;
    expect(postDraft.frontmatter.title).toBe('Architectural Musings');
    expect(postDraft.frontmatter.draft).toBe(true);
    expect(postDraft.frontmatter.slug).toBe('architectural-musings');

    // 3. Verify draft exists under posts
    const fetchPostRes = await app.request('/api/posts/architectural-musings');
    expect(fetchPostRes.status).toBe(200);
    const fetched = (await fetchPostRes.json()) as any;
    expect(fetched.content).toBe('Brainstorming decoupled CMS architectures.');
  });

  it('blocks path traversal attacks on FsStorageAdapter', async () => {
    await expect(fsAdapter.get('../../etc/passwd')).rejects.toThrow('traverses outside storage root');
    await expect(fsAdapter.put('../outside-file.txt', 'evil')).rejects.toThrow('traverses outside storage root');
  });

  it('dynamically adapts to c.env.CONFIG_YAML passed at request time', async () => {
    const app = createChalkStudioApp();

    const mockWorkerEnv = {
      CONFIG_YAML: `
title: "Dynamic Worker Publication"
url: "https://worker.internal"
storage:
  provider: "fs"
  directory: "${tempDir}"
cache:
  provider: "memory"
auth:
  provider: "local"
  default_user:
    email: "worker-dev@chalkstudio.local"
`,
    };

    const healthRes = await app.request('/health', {}, mockWorkerEnv as any);
    expect(healthRes.status).toBe(200);
    const body = (await healthRes.json()) as any;
    expect(body.status).toBe('ok');
    expect(body.config.title).toBe('Dynamic Worker Publication');
    expect(body.config.storage_provider).toBe('fs');
    expect(body.config.cache_provider).toBe('memory');
    expect(body.config.auth_provider).toBe('local');

    // Local auth should also be active
    const meRes = await app.request('/api/me', {}, mockWorkerEnv as any);
    expect(meRes.status).toBe(200);
    const meBody = (await meRes.json()) as any;
    expect(meBody.email).toBe('worker-dev@chalkstudio.local');
  });

  it('supports custom R2 storage binding name from config', async () => {
    const mockCustomBucket = {
      list: vi.fn().mockResolvedValue({ objects: [], truncated: false }),
      get: vi.fn().mockResolvedValue(null),
      put: vi.fn().mockResolvedValue({}),
      delete: vi.fn().mockResolvedValue(true),
      createMultipartUpload: vi.fn(),
    };

    const app = createChalkStudioApp({
      config: {
        title: 'Custom Binding App',
        url: 'http://localhost',
        storage: { provider: 'r2', binding: 'CUSTOM_CONTENT_BUCKET' },
        cache: { provider: 'memory' },
        auth: { provider: 'local' },
      },
    });

    const res = await app.request('/health', {}, {
      CUSTOM_CONTENT_BUCKET: mockCustomBucket,
    } as any);

    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body.status).toBe('ok');
    expect(body.storage_provider).toBe('r2');
    expect(mockCustomBucket.list).toHaveBeenCalled();
  });

  it('accepts custom class StorageAdapter matching naming convention', async () => {
    class CustomMemoryStorageAdapter {
      get = vi.fn().mockResolvedValue(null);
      put = vi.fn().mockResolvedValue({ key: 'test.md', size: 10 });
      delete = vi.fn().mockResolvedValue(true);
      list = vi.fn().mockResolvedValue({ objects: [], truncated: false });
    }
    const customAdapter = new CustomMemoryStorageAdapter();

    const app = createChalkStudioApp({
      storage: customAdapter as any,
      cache: memoryCache,
      config: {
        title: 'Custom Storage App',
        url: 'http://localhost',
        storage: { provider: 'fs' },
        cache: { provider: 'memory' },
        auth: { provider: 'local' },
      },
    });

    const res = await app.request('/health');
    expect(res.status).toBe(200);
    expect(customAdapter.list).toHaveBeenCalled();
  });
});
