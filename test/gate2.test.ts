import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest';
import app from '../src/index';
import { Env, PostPayload, NotePayload, AuthorPayload } from '../src/types';
import {
  getPost,
  savePost,
  deletePost,
  listPosts,
  getNote,
  saveNote,
  deleteNote,
  listNotes,
  getAuthor,
  saveAuthor,
  listAuthors,
  createStorageEngine,
  computeHash,
} from '../src/storage';
import { mirrorToGitHub } from '../src/github';
import { invalidateAndWarmCache } from '../src/cache';

// In-Memory R2 Bucket Implementation for Deep Verification
class InMemoryR2Bucket implements Partial<R2Bucket> {
  private store = new Map<
    string,
    { body: string; customMetadata?: Record<string, string>; uploaded: Date }
  >();

  async get(key: string): Promise<R2ObjectBody | null> {
    const item = this.store.get(key);
    if (!item) return null;
    return {
      key,
      size: item.body.length,
      uploaded: item.uploaded,
      customMetadata: item.customMetadata,
      httpEtag: `etag-${key}`,
      version: 'v1',
      text: async () => item.body,
      json: async () => JSON.parse(item.body),
      arrayBuffer: async () => new TextEncoder().encode(item.body).buffer,
      body: null as any,
    } as unknown as R2ObjectBody;
  }

  async put(key: string, value: any, options?: any): Promise<R2Object> {
    const str = typeof value === 'string' ? value : new TextDecoder().decode(value);
    const uploaded = new Date();
    this.store.set(key, {
      body: str,
      customMetadata: options?.customMetadata,
      uploaded,
    });
    return {
      key,
      size: str.length,
      uploaded,
      customMetadata: options?.customMetadata,
      httpEtag: `etag-${key}`,
      version: 'v1',
    } as unknown as R2Object;
  }

  async delete(key: string | string[]): Promise<void> {
    const keys = Array.isArray(key) ? key : [key];
    for (const k of keys) {
      this.store.delete(k);
    }
  }

  async list(options?: R2ListOptions): Promise<R2Objects> {
    const prefix = options?.prefix || '';
    const matching: R2Object[] = [];
    for (const [k, v] of this.store.entries()) {
      if (k.startsWith(prefix)) {
        matching.push({
          key: k,
          size: v.body.length,
          uploaded: v.uploaded,
          customMetadata: v.customMetadata,
          httpEtag: `etag-${k}`,
          version: 'v1',
        } as unknown as R2Object);
      }
    }
    return {
      objects: matching,
      truncated: false,
      delimitedPrefixes: [],
    } as unknown as R2Objects;
  }

  hasKey(key: string): boolean {
    return this.store.has(key);
  }

  getKeysWithPrefix(prefix: string): string[] {
    return Array.from(this.store.keys()).filter((k) => k.startsWith(prefix));
  }

  clear(): void {
    this.store.clear();
  }
}

describe('Phase 2 Verification Gate 2: R2 Storage, Timelines, OCC & Author Collections', () => {
  let bucket: InMemoryR2Bucket;
  let mockCache: { delete: any; put: any; match: any };
  let mockAppFetch: any;
  let mockWaitUntil: any;
  let mockExecutionContext: ExecutionContext;
  let mockEnv: Env;
  let authHeaders: Record<string, string>;

  beforeEach(() => {
    bucket = new InMemoryR2Bucket();

    mockCache = {
      delete: vi.fn().mockResolvedValue(true),
      put: vi.fn().mockResolvedValue(undefined),
      match: vi.fn().mockResolvedValue(null),
    };
    (globalThis as any).caches = { default: mockCache };

    mockAppFetch = vi.fn().mockImplementation(async (req: Request) => {
      return new Response('Mock response for ' + req.url, { status: 200 });
    });

    mockWaitUntil = vi.fn((p: Promise<any>) => p);
    mockExecutionContext = {
      waitUntil: mockWaitUntil,
      passThroughOnException: vi.fn(),
      props: {},
    } as unknown as ExecutionContext;

    mockEnv = {
      BUCKET: bucket as unknown as R2Bucket,
      APP: { fetch: mockAppFetch } as unknown as Fetcher,
      BLOG_TITLE: 'The Chalkboard',
      BLOG_URL: 'https://thechalkboard.io',
      DISQUS_SHORTNAME: 'thechalkboard',
      GITHUB_REPO: 'chalklabs/the-chalkboard',
      GITHUB_TOKEN: 'ghp_secret_token_12345',
    };

    authHeaders = {
      'Cf-Access-Authenticated-User-Email': 'isaac@chalklabs.io',
      'Content-Type': 'application/json',
    };
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  // -------------------------------------------------------------------------
  // 1. R2 Storage Engine Helpers
  // -------------------------------------------------------------------------
  describe('1. R2 Helpers and Storage Engine Factory', () => {
    it('creates storage engine and performs Post CRUD operations', async () => {
      const storage = createStorageEngine(bucket as unknown as R2Bucket);

      // Save a post
      const saveRes = await storage.savePost('test-post', {
        frontmatter: {
          title: 'Testing Engine',
          author: 'Isaac',
          draft: true,
        },
        content: '# Heading\nBody text.',
      });

      expect(saveRes.success).toBe(true);
      expect(saveRes.post.frontmatter.title).toBe('Testing Engine');
      expect(saveRes.post.frontmatter.uploaded_at).toBeNull();

      // Get post
      const loaded = await storage.getPost('test-post');
      expect(loaded).not.toBeNull();
      expect(loaded?.frontmatter.title).toBe('Testing Engine');
      expect(loaded?.content).toBe('# Heading\nBody text.');
      expect(loaded?.revision_hash).toBeDefined();

      // List posts
      const list = await storage.listPosts();
      expect(list.length).toBe(1);
      expect(list[0].frontmatter.slug).toBe('test-post');

      // Delete post
      const delSuccess = await storage.deletePost('test-post');
      expect(delSuccess).toBe(true);

      const afterDelete = await storage.getPost('test-post');
      expect(afterDelete).toBeNull();
    });

    it('handles alternative argument signatures for storage helpers', async () => {
      // Test getPost(slug, bucket)
      const nonExistent = await getPost('missing', bucket as unknown as R2Bucket);
      expect(nonExistent).toBeNull();

      // Test savePost(slug, payload, bucket)
      const saveRes = await savePost(
        'arg-test',
        {
          frontmatter: { title: 'Arg Test', author: 'Elena', draft: true },
          content: 'Content here',
        },
        bucket as unknown as R2Bucket
      );
      expect(saveRes.success).toBe(true);

      // Test deletePost(slug, bucket)
      const del = await deletePost('arg-test', bucket as unknown as R2Bucket);
      expect(del).toBe(true);
    });

    it('performs Note and Author CRUD via storage engine', async () => {
      const storage = createStorageEngine(bucket as unknown as R2Bucket);

      // Save Note
      const note = await storage.saveNote('note-1', {
        title: 'Draft note',
        author: 'Isaac',
        tags: ['v8', 'perf'],
        pinned: true,
        content: 'Scratchpad idea',
      });
      expect(note.frontmatter.id).toBe('note-1');
      expect(note.frontmatter.pinned).toBe(true);

      const loadedNote = await storage.getNote('note-1');
      expect(loadedNote?.content).toBe('Scratchpad idea');

      const notesList = await storage.listNotes();
      expect(notesList.length).toBe(1);

      // Save Author
      const author = await storage.saveAuthor('isaac', {
        name: 'Isaac Editor',
        role: 'Chief Editor',
        bio: 'Systems engineer',
      });
      expect(author.frontmatter.username).toBe('isaac');

      const loadedAuthor = await storage.getAuthor('isaac');
      expect(loadedAuthor?.frontmatter.name).toBe('Isaac Editor');

      const authorsList = await storage.listAuthors();
      expect(authorsList.length).toBe(1);

      // Delete note
      await storage.deleteNote('note-1');
      expect(await storage.getNote('note-1')).toBeNull();
    });
  });

  // -------------------------------------------------------------------------
  // 2. Automated Timeline Mechanics
  // -------------------------------------------------------------------------
  describe('2. Automated Timeline Mechanics', () => {
    it('Verification Gate 2: Draft post creation keeps uploaded_at: null', async () => {
      const payload = {
        frontmatter: {
          title: 'Zero Egress Edge Storage',
          author: 'Isaac',
          draft: true,
          tags: ['R2', 'Cloudflare'],
        },
        content: 'Draft content undergoing editorial review.',
      };

      const res = await app.request(
        '/api/posts/zero-egress-edge-storage',
        {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify(payload),
        },
        mockEnv,
        mockExecutionContext
      );

      expect(res.status).toBe(200);
      const post = (await res.json()) as any;
      expect(post.frontmatter.uploaded_at).toBeNull();
      expect(post.frontmatter.draft).toBe(true);
      expect(post.frontmatter.updated_at).toBeDefined();

      // Verify in storage
      const stored = await getPost(bucket as unknown as R2Bucket, 'zero-egress-edge-storage');
      expect(stored?.frontmatter.uploaded_at).toBeNull();
    });

    it('Verification Gate 2: Going live sets uploaded_at; subsequent edits update only updated_at', async () => {
      // Step A: Create a draft post
      const createRes = await app.request(
        '/api/posts/edge-timeline-lifecycle',
        {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({
            frontmatter: {
              title: 'Lifecycle Post',
              author: 'Isaac',
              draft: true,
            },
            content: 'Initial draft version.',
          }),
        },
        mockEnv,
        mockExecutionContext
      );
      const draftPost = (await createRes.json()) as any;
      expect(draftPost.frontmatter.uploaded_at).toBeNull();
      const draftRevisionHash = draftPost.revision_hash;

      // Small delay to ensure timestamp difference
      await new Promise((r) => setTimeout(r, 15));

      // Step B: Publish the article (Going Live)
      const publishRes = await app.request(
        '/api/posts/edge-timeline-lifecycle',
        {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({
            frontmatter: {
              title: 'Lifecycle Post Published',
              author: 'Isaac',
              draft: false, // Going live!
            },
            content: 'First published edition.',
            base_hash: draftRevisionHash,
          }),
        },
        mockEnv,
        mockExecutionContext
      );

      expect(publishRes.status).toBe(200);
      const publishedPost = (await publishRes.json()) as any;
      const originalUploadedAt = publishedPost.frontmatter.uploaded_at;
      const publishUpdatedAt = publishedPost.frontmatter.updated_at;

      expect(originalUploadedAt).not.toBeNull();
      expect(typeof originalUploadedAt).toBe('string');
      expect(publishedPost.frontmatter.draft).toBe(false);

      const liveRevisionHash = publishedPost.revision_hash;
      await new Promise((r) => setTimeout(r, 15));

      // Step C: Subsequent edit to the live post
      const editRes = await app.request(
        '/api/posts/edge-timeline-lifecycle',
        {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({
            frontmatter: {
              title: 'Lifecycle Post Published (Typo Fixed)',
              author: 'Isaac',
              draft: false,
            },
            content: 'First published edition with typo corrected.',
            base_hash: liveRevisionHash,
          }),
        },
        mockEnv,
        mockExecutionContext
      );

      expect(editRes.status).toBe(200);
      const editedPost = (await editRes.json()) as any;

      // Assert uploaded_at is completely immutable and retained
      expect(editedPost.frontmatter.uploaded_at).toBe(originalUploadedAt);

      // Assert updated_at was updated on write
      expect(editedPost.frontmatter.updated_at).not.toBe(publishUpdatedAt);
      expect(new Date(editedPost.frontmatter.updated_at).getTime()).toBeGreaterThan(
        new Date(publishUpdatedAt).getTime()
      );
    });
  });

  // -------------------------------------------------------------------------
  // 3. Optimistic Concurrency Control (OCC)
  // -------------------------------------------------------------------------
  describe('3. Optimistic Concurrency Control (OCC)', () => {
    it('Verification Gate 2: Concurrent saves trigger HTTP 409 Conflict', async () => {
      // Initial save by Editor 1
      const initialRes = await app.request(
        '/api/posts/collaborative-doc',
        {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({
            frontmatter: {
              title: 'Collaborative Document',
              author: 'Isaac',
              draft: false,
            },
            content: 'Initial content baseline.',
          }),
        },
        mockEnv,
        mockExecutionContext
      );
      const initialPost = (await initialRes.json()) as any;
      const initialHash = initialPost.revision_hash;

      // Editor 1 (Elena) saves a revision using initialHash
      const elenaRes = await app.request(
        '/api/posts/collaborative-doc',
        {
          method: 'POST',
          headers: {
            'Cf-Access-Authenticated-User-Email': 'elena@chalklabs.io',
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            frontmatter: {
              title: 'Collaborative Document - Elena Edition',
              author: 'Elena',
              draft: false,
            },
            content: '## Elena revision\nNew benchmarks added.',
            base_hash: initialHash,
          }),
        },
        mockEnv,
        mockExecutionContext
      );
      expect(elenaRes.status).toBe(200);
      const elenaPost = (await elenaRes.json()) as any;
      expect(elenaPost.revision_hash).not.toBe(initialHash);

      // Editor 2 (Isaac) tries to save using the now-stale initialHash (collision)
      const conflictRes = await app.request(
        '/api/posts/collaborative-doc',
        {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({
            frontmatter: {
              title: 'Collaborative Document - Isaac Concurrent Edit',
              author: 'Isaac',
              draft: false,
            },
            content: '## Isaac revision\nConflicting section updates.',
            base_hash: initialHash, // Stale!
          }),
        },
        mockEnv,
        mockExecutionContext
      );

      expect(conflictRes.status).toBe(409);
      const conflictBody = (await conflictRes.json()) as any;
      expect(conflictBody.error).toBe('CONFLICT_DETECTED');
      expect(conflictBody.remote_author).toBe('Elena');
      expect(conflictBody.remote_content).toContain('Elena revision');
      expect(conflictBody.remote_updated_at).toBeDefined();

      // Verify previous revision was archived in R2
      const revisions = bucket.getKeysWithPrefix('posts/.revisions/collaborative-doc@');
      expect(revisions.length).toBeGreaterThan(0);
    });

    it('allows Force Overwrite on 409 Conflict via query parameter', async () => {
      // Save initial
      const res1 = await app.request(
        '/api/posts/force-test',
        {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({
            frontmatter: { title: 'First', author: 'Elena', draft: false },
            content: 'Elena text',
          }),
        },
        mockEnv,
        mockExecutionContext
      );
      const post1 = (await res1.json()) as any;

      // Update once
      await app.request(
        '/api/posts/force-test',
        {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({
            frontmatter: { title: 'Second', author: 'Elena', draft: false },
            content: 'Elena updated text',
            base_hash: post1.revision_hash,
          }),
        },
        mockEnv,
        mockExecutionContext
      );

      // Force overwrite with stale hash
      const forceRes = await app.request(
        '/api/posts/force-test?force=true',
        {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({
            frontmatter: { title: 'Third Forced', author: 'Isaac', draft: false },
            content: 'Isaac forced text',
            base_hash: post1.revision_hash, // Stale hash
          }),
        },
        mockEnv,
        mockExecutionContext
      );

      expect(forceRes.status).toBe(200);
      const forcedPost = (await forceRes.json()) as any;
      expect(forcedPost.frontmatter.title).toBe('Third Forced');
      expect(forcedPost.content).toBe('Isaac forced text');
    });
  });

  // -------------------------------------------------------------------------
  // 4. Cache Invalidation and Eager Background Warming
  // -------------------------------------------------------------------------
  describe('4. Invalidate and Warm Cache Engine', () => {
    it('warms cache targeting /, /stories, /posts/:slug, /authors/:author, and /feed.xml when going live', async () => {
      const res = await app.request(
        '/api/posts/cache-warm-target-test',
        {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({
            frontmatter: {
              title: 'Cache Warming Spec Test',
              author: 'Isaac',
              draft: false,
            },
            content: 'Published post requiring warming.',
          }),
        },
        mockEnv,
        mockExecutionContext
      );

      expect(res.status).toBe(200);

      // Assert cache.delete was called for all 5 spec paths
      const deletedUrls = mockCache.delete.mock.calls.map((call: any[]) => {
        const req = call[0] as Request;
        return new URL(req.url).pathname;
      });

      expect(deletedUrls).toContain('/');
      expect(deletedUrls).toContain('/stories');
      expect(deletedUrls).toContain('/posts/cache-warm-target-test');
      expect(deletedUrls).toContain('/authors/Isaac');
      expect(deletedUrls).toContain('/feed.xml');

      // Assert APP.fetch and cache.put were called to re-warm
      expect(mockAppFetch).toHaveBeenCalled();
      expect(mockCache.put).toHaveBeenCalled();
    });

    it('warms cache on post deletion', async () => {
      // First create a post
      await app.request(
        '/api/posts/post-to-delete',
        {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({
            frontmatter: { title: 'To Delete', author: 'Isaac', draft: false },
            content: 'Will be deleted.',
          }),
        },
        mockEnv,
        mockExecutionContext
      );

      mockCache.delete.mockClear();
      mockCache.put.mockClear();

      const delRes = await app.request(
        '/api/posts/post-to-delete',
        {
          method: 'DELETE',
          headers: authHeaders,
        },
        mockEnv,
        mockExecutionContext
      );

      expect(delRes.status).toBe(200);

      const deletedUrls = mockCache.delete.mock.calls.map((call: any[]) => {
        return new URL((call[0] as Request).url).pathname;
      });

      expect(deletedUrls).toContain('/');
      expect(deletedUrls).toContain('/stories');
      expect(deletedUrls).toContain('/posts/post-to-delete');
      expect(deletedUrls).toContain('/authors/Isaac');
      expect(deletedUrls).toContain('/feed.xml');
    });

    it('Verification Gate 2: Notes CRUD functions independently and bypasses edge cache warming', async () => {
      mockCache.delete.mockClear();
      mockCache.put.mockClear();
      mockAppFetch.mockClear();

      // 1. Create Note
      const createRes = await app.request(
        '/api/notes/note-isolated-1',
        {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({
            title: 'Isolated Research Note',
            author: 'Isaac',
            tags: ['benchmarks'],
            pinned: true,
            content: 'Zero-cache test content.',
          }),
        },
        mockEnv,
        mockExecutionContext
      );
      expect(createRes.status).toBe(200);

      // 2. Fetch Note
      const getRes = await app.request(
        '/api/notes/note-isolated-1',
        { headers: authHeaders },
        mockEnv
      );
      expect(getRes.status).toBe(200);

      // 3. List Notes
      const listRes = await app.request('/api/notes', { headers: authHeaders }, mockEnv);
      expect(listRes.status).toBe(200);

      // 4. Delete Note
      const delRes = await app.request(
        '/api/notes/note-isolated-1',
        { method: 'DELETE', headers: authHeaders },
        mockEnv
      );
      expect(delRes.status).toBe(200);

      // ASSERTION: Edge cache was NEVER deleted or warmed for any note operation!
      expect(mockCache.delete).not.toHaveBeenCalled();
      expect(mockCache.put).not.toHaveBeenCalled();
      expect(mockAppFetch).not.toHaveBeenCalled();
    });
  });

  // -------------------------------------------------------------------------
  // 5. GitHub Mirroring Engine
  // -------------------------------------------------------------------------
  describe('5. GitHub Mirroring via c.executionCtx.waitUntil()', () => {
    it('triggers mirrorToGitHub via executionCtx.waitUntil on post write', async () => {
      const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url: any) => {
        if (typeof url === 'string' && url.includes('api.github.com')) {
          return new Response(JSON.stringify({ content: { sha: 'git_sha_abc' } }), {
            status: 200,
          });
        }
        return new Response('OK', { status: 200 });
      });

      const res = await app.request(
        '/api/posts/github-sync-post',
        {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({
            frontmatter: {
              title: 'GitHub Mirror Post',
              author: 'Isaac',
              draft: false,
            },
            content: 'Synchronized to private backup repository.',
          }),
        },
        mockEnv,
        mockExecutionContext
      );

      expect(res.status).toBe(200);
      expect(mockWaitUntil).toHaveBeenCalled();

      // Check GitHub PUT call
      const gitPutCall = fetchSpy.mock.calls.find((call) => {
        const url = call[0] as string;
        const init = call[1] as RequestInit;
        return (
          typeof url === 'string' &&
          url.includes('api.github.com/repos/chalklabs/the-chalkboard/contents/posts/github-sync-post.md') &&
          init?.method === 'PUT'
        );
      });

      expect(gitPutCall).toBeDefined();
      const body = JSON.parse(gitPutCall![1]?.body as string);
      expect(body.message).toContain('Sync posts/github-sync-post.md');
      expect(body.content).toBeDefined(); // base64 encoded content
    });

    it('unit test: mirrorToGitHub handles file create, update, delete, and errors gracefully', async () => {
      const fetchSpy = vi.spyOn(globalThis, 'fetch');

      // Test 1: Missing tokens returns false without throwing
      const noTokenRes = await mirrorToGitHub(
        { ...mockEnv, GITHUB_TOKEN: '' },
        'posts/test.md',
        'content'
      );
      expect(noTokenRes).toBe(false);

      // Test 2: Successful file mirror
      fetchSpy.mockResolvedValueOnce(new Response(JSON.stringify({}), { status: 404 })); // check existence
      fetchSpy.mockResolvedValueOnce(new Response(JSON.stringify({ ok: true }), { status: 201 })); // PUT

      const mirrorSuccess = await mirrorToGitHub(mockEnv, 'posts/test.md', 'Hello World');
      expect(mirrorSuccess).toBe(true);

      // Test 3: Successful deletion
      fetchSpy.mockResolvedValueOnce(
        new Response(JSON.stringify({ sha: 'sha123' }), { status: 200 })
      ); // check existence
      fetchSpy.mockResolvedValueOnce(new Response(JSON.stringify({ ok: true }), { status: 200 })); // DELETE

      const delSuccess = await mirrorToGitHub(mockEnv, 'posts/test.md', null);
      expect(delSuccess).toBe(true);
    });
  });

  // -------------------------------------------------------------------------
  // 6. Note Promotion and Sorting
  // -------------------------------------------------------------------------
  describe('6. Notes Sorting and Promotion', () => {
    it('sorts notes with pinned notes first, then updated_at descending', async () => {
      await app.request(
        '/api/notes/note-a',
        {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({ title: 'Note A', pinned: false, content: 'A' }),
        },
        mockEnv
      );

      await new Promise((r) => setTimeout(r, 15));

      await app.request(
        '/api/notes/note-b',
        {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({ title: 'Note B', pinned: false, content: 'B' }),
        },
        mockEnv
      );

      await app.request(
        '/api/notes/note-c-pinned',
        {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({ title: 'Note C', pinned: true, content: 'C' }),
        },
        mockEnv
      );

      const listRes = await app.request('/api/notes', { headers: authHeaders }, mockEnv);
      const notes = (await listRes.json()) as any[];

      expect(notes.length).toBe(3);
      // Pinned note C must be first
      expect(notes[0].frontmatter.id).toBe('note-c-pinned');
      // Then Note B (more recent than Note A)
      expect(notes[1].frontmatter.id).toBe('note-b');
      expect(notes[2].frontmatter.id).toBe('note-a');
    });

    it('promotes note to story draft under posts/${slug}.md with uploaded_at: null', async () => {
      await app.request(
        '/api/notes/idea-42',
        {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({
            title: 'Isolate Cold Start Metrics',
            author: 'Isaac',
            tags: ['benchmarks', 'isolates'],
            pinned: true,
            content: 'Benchmark data and latency numbers...',
          }),
        },
        mockEnv
      );

      const promoteRes = await app.request(
        '/api/notes/idea-42/promote',
        {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({ slug: 'isolate-cold-start-metrics' }),
        },
        mockEnv
      );

      expect(promoteRes.status).toBe(200);
      const promotedPost = (await promoteRes.json()) as any;

      expect(promotedPost.frontmatter.title).toBe('Isolate Cold Start Metrics');
      expect(promotedPost.frontmatter.slug).toBe('isolate-cold-start-metrics');
      expect(promotedPost.frontmatter.draft).toBe(true);
      expect(promotedPost.frontmatter.uploaded_at).toBeNull();
      expect(promotedPost.content).toBe('Benchmark data and latency numbers...');

      // Verify post exists in R2 under posts/
      const postInR2 = await getPost(
        bucket as unknown as R2Bucket,
        'isolate-cold-start-metrics'
      );
      expect(postInR2).not.toBeNull();
      expect(postInR2?.frontmatter.uploaded_at).toBeNull();
    });
  });

  // -------------------------------------------------------------------------
  // 7. Author Collections
  // -------------------------------------------------------------------------
  describe('7. Author Collections CRUD', () => {
    it('creates, retrieves, and lists author profiles in R2', async () => {
      // Create author
      const postRes = await app.request(
        '/api/authors/isaac',
        {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({
            name: 'Isaac',
            role: 'Editor-in-Chief & Systems Engineer',
            avatar: '/cdn/images/isaac.webp',
            bio: 'Writing about distributed systems and edge runtimes.',
            twitter: 'isaac_chalk',
            github: 'isaac-edge',
            email: 'isaac@chalklabs.io',
            content: 'Isaac editorial manifesto.',
          }),
        },
        mockEnv
      );
      expect(postRes.status).toBe(200);

      // Get author
      const getRes = await app.request('/api/authors/isaac', { headers: authHeaders }, mockEnv);
      expect(getRes.status).toBe(200);
      const author = (await getRes.json()) as any;
      expect(author.frontmatter.name).toBe('Isaac');
      expect(author.frontmatter.role).toBe('Editor-in-Chief & Systems Engineer');
      expect(author.content).toBe('Isaac editorial manifesto.');

      // List authors
      const listRes = await app.request('/api/authors', { headers: authHeaders }, mockEnv);
      expect(listRes.status).toBe(200);
      const authors = (await listRes.json()) as any[];
      expect(authors.length).toBe(1);
      expect(authors[0].frontmatter.username).toBe('isaac');
    });
  });

  // -------------------------------------------------------------------------
  // 8. Edge Cases & Boundary Conditions
  // -------------------------------------------------------------------------
  describe('8. Edge Cases & Boundary Conditions', () => {
    it('handles direct live post creation with immediate uploaded_at timestamp', async () => {
      const res = await app.request(
        '/api/posts/direct-live-post',
        {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({
            frontmatter: {
              title: 'Direct Live Post',
              author: 'Elena',
              draft: false,
            },
            content: 'Directly published.',
          }),
        },
        mockEnv,
        mockExecutionContext
      );

      expect(res.status).toBe(200);
      const post = (await res.json()) as any;
      expect(post.frontmatter.uploaded_at).not.toBeNull();
      expect(post.frontmatter.updated_at).toBeDefined();
      expect(post.frontmatter.draft).toBe(false);
    });

    it('handles slug renaming: creates new slug, deletes old slug, warms both paths', async () => {
      // 1. Create post at old slug
      const res1 = await app.request(
        '/api/posts/old-slug',
        {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({
            frontmatter: {
              title: 'Will Rename',
              slug: 'old-slug',
              author: 'Isaac',
              draft: false,
            },
            content: 'Original content',
          }),
        },
        mockEnv,
        mockExecutionContext
      );
      const post1 = (await res1.json()) as any;

      mockCache.delete.mockClear();

      // 2. Save to old-slug route with new-slug in frontmatter
      const renameRes = await app.request(
        '/api/posts/old-slug',
        {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({
            frontmatter: {
              title: 'Renamed Title',
              slug: 'new-slug',
              author: 'Isaac',
              draft: false,
            },
            content: 'Updated content with new slug',
            base_hash: post1.revision_hash,
          }),
        },
        mockEnv,
        mockExecutionContext
      );

      expect(renameRes.status).toBe(200);

      // Verify old slug deleted from R2
      expect(await getPost(bucket as unknown as R2Bucket, 'old-slug')).toBeNull();

      // Verify new slug exists in R2
      const newPost = await getPost(bucket as unknown as R2Bucket, 'new-slug');
      expect(newPost).not.toBeNull();
      expect(newPost?.frontmatter.title).toBe('Renamed Title');

      // Verify both old and new paths were invalidated in cache
      const deletedUrls = mockCache.delete.mock.calls.map((call: any[]) => {
        return new URL((call[0] as Request).url).pathname;
      });
      expect(deletedUrls).toContain('/posts/new-slug');
      expect(deletedUrls).toContain('/posts/old-slug');
    });

    it('returns 404 on non-existent post, note, or author', async () => {
      const pRes = await app.request('/api/posts/ghost-post', { headers: authHeaders }, mockEnv);
      expect(pRes.status).toBe(404);

      const nRes = await app.request('/api/notes/ghost-note', { headers: authHeaders }, mockEnv);
      expect(nRes.status).toBe(404);

      const aRes = await app.request('/api/authors/ghost-author', { headers: authHeaders }, mockEnv);
      expect(aRes.status).toBe(404);

      const delGhostPost = await app.request(
        '/api/posts/ghost-post',
        { method: 'DELETE', headers: authHeaders },
        mockEnv
      );
      expect(delGhostPost.status).toBe(404);

      const delGhostNote = await app.request(
        '/api/notes/ghost-note',
        { method: 'DELETE', headers: authHeaders },
        mockEnv
      );
      expect(delGhostNote.status).toBe(404);
    });

    it('returns 400 on invalid JSON or missing title', async () => {
      const badJson = await app.request(
        '/api/posts/bad-json',
        {
          method: 'POST',
          headers: authHeaders,
          body: 'not-valid-json{',
        },
        mockEnv
      );
      expect(badJson.status).toBe(400);

      const noTitle = await app.request(
        '/api/posts/no-title',
        {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({ frontmatter: { author: 'Isaac' }, content: 'No title' }),
        },
        mockEnv
      );
      expect(noTitle.status).toBe(400);
    });

    it('excludes revision files in posts/.revisions/ from listPosts()', async () => {
      // Put a revision directly into bucket
      await bucket.put(
        'posts/.revisions/test-doc@1725884210.md',
        '---\ntitle: "Old Revision"\n---\nArchive content'
      );
      // Put a normal post
      await bucket.put(
        'posts/normal-doc.md',
        '---\ntitle: "Normal Doc"\nauthor: "Isaac"\nupdated_at: "2026-09-11T12:00:00.000Z"\n---\nLive'
      );

      const posts = await listPosts(bucket as unknown as R2Bucket);
      const slugs = posts.map((p) => p.frontmatter.slug);

      expect(slugs).toContain('normal-doc');
      expect(slugs.some((s) => s.includes('.revisions'))).toBe(false);
    });

    it('correctly parses markdown containing horizontal rules (---) in body', async () => {
      const contentWithHr = '# Title\n\nIntro section\n\n---\n\nSecond section after horizontal rule\n\n---\n\nThird section';
      const saveRes = await savePost(
        bucket as unknown as R2Bucket,
        'hr-test',
        {
          frontmatter: {
            title: 'Horizontal Rule Test',
            author: 'Isaac',
            draft: true,
          },
          content: contentWithHr,
        }
      );
      expect(saveRes.success).toBe(true);

      const loaded = await getPost(bucket as unknown as R2Bucket, 'hr-test');
      expect(loaded?.frontmatter.title).toBe('Horizontal Rule Test');
      expect(loaded?.content).toContain('Second section after horizontal rule');
      expect(loaded?.content).toContain('Third section');
    });

    it('prevents slug renaming when target slug is already occupied by another post without force', async () => {
      // Create Post 1 at 'post-one'
      await app.request(
        '/api/posts/post-one',
        {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({
            frontmatter: { title: 'Post One', author: 'Isaac', draft: false },
            content: 'Content One',
          }),
        },
        mockEnv,
        mockExecutionContext
      );

      // Create Post 2 at 'post-two'
      const res2 = await app.request(
        '/api/posts/post-two',
        {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({
            frontmatter: { title: 'Post Two', author: 'Elena', draft: false },
            content: 'Content Two',
          }),
        },
        mockEnv,
        mockExecutionContext
      );
      const post2 = (await res2.json()) as any;

      // Try to rename post-two to post-one without force: should conflict!
      const renameConflictRes = await app.request(
        '/api/posts/post-two',
        {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({
            frontmatter: { title: 'Post Two Renamed', slug: 'post-one', author: 'Elena', draft: false },
            content: 'Content Two Updated',
            base_hash: post2.revision_hash,
          }),
        },
        mockEnv,
        mockExecutionContext
      );

      expect(renameConflictRes.status).toBe(409);
      const conflictBody = (await renameConflictRes.json()) as any;
      expect(conflictBody.error).toBe('CONFLICT_DETECTED');
      expect(conflictBody.remote_author).toBe('Isaac');

      // Verify post-one was NOT overwritten
      const p1 = await getPost(bucket as unknown as R2Bucket, 'post-one');
      expect(p1?.frontmatter.title).toBe('Post One');
      expect(p1?.content).toBe('Content One');
    });

    it('blocks update to existing post when base_hash is missing or empty without force', async () => {
      // Create post
      const createRes = await app.request(
        '/api/posts/occ-strict-test',
        {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({
            frontmatter: { title: 'Strict OCC', author: 'Isaac', draft: false },
            content: 'Initial',
          }),
        },
        mockEnv,
        mockExecutionContext
      );
      expect(createRes.status).toBe(200);

      // Update without base_hash: must be 409
      const missingHashRes = await app.request(
        '/api/posts/occ-strict-test',
        {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({
            frontmatter: { title: 'Strict OCC Edit', author: 'Isaac', draft: false },
            content: 'Overwritten without hash',
          }),
        },
        mockEnv,
        mockExecutionContext
      );
      expect(missingHashRes.status).toBe(409);

      // Update with empty string base_hash: must be 409
      const emptyHashRes = await app.request(
        '/api/posts/occ-strict-test',
        {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({
            frontmatter: { title: 'Strict OCC Edit 2', author: 'Isaac', draft: false },
            content: 'Overwritten with empty hash',
            base_hash: '',
          }),
        },
        mockEnv,
        mockExecutionContext
      );
      expect(emptyHashRes.status).toBe(409);
    });

    it('allows Force Overwrite on 409 Conflict via force_overwrite: true in JSON body', async () => {
      const res1 = await app.request(
        '/api/posts/force-body-test',
        {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({
            frontmatter: { title: 'First', author: 'Elena', draft: false },
            content: 'Elena content',
          }),
        },
        mockEnv,
        mockExecutionContext
      );
      expect(res1.status).toBe(200);

      // Overwrite with stale/missing hash but force_overwrite: true
      const forceRes = await app.request(
        '/api/posts/force-body-test',
        {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({
            frontmatter: { title: 'Overwritten By Force', author: 'Isaac', draft: false },
            content: 'Isaac forced content',
            force_overwrite: true,
          }),
        },
        mockEnv,
        mockExecutionContext
      );

      expect(forceRes.status).toBe(200);
      const forcedPost = (await forceRes.json()) as any;
      expect(forcedPost.frontmatter.title).toBe('Overwritten By Force');
    });

    it('normalizes CRLF newlines to LF so hashes and markdown are OS-independent', async () => {
      const crlfContent = '# Windows Title\r\n\r\nWindows line 1\r\nWindows line 2\r\n';
      const lfContent = '# Windows Title\n\nWindows line 1\nWindows line 2\n';

      const crlfHash = await computeHash(crlfContent);
      const lfHash = await computeHash(lfContent);
      expect(crlfHash).toBe(lfHash);

      const saveRes = await savePost(
        bucket as unknown as R2Bucket,
        'newline-test',
        {
          frontmatter: { title: 'Newline Test', author: 'Isaac', draft: false },
          content: crlfContent,
        }
      );
      expect(saveRes.success).toBe(true);

      const loaded = await getPost(bucket as unknown as R2Bucket, 'newline-test');
      expect(loaded?.content.includes('\r')).toBe(false);
    });

    it('mirrorToGitHub returns false on GitHub non-404 API error (rate limit / server error)', async () => {
      const fetchSpy = vi.spyOn(globalThis, 'fetch');

      // GitHub returns 403 Forbidden (e.g. rate limited)
      fetchSpy.mockResolvedValueOnce(new Response(JSON.stringify({ message: 'Rate limit exceeded' }), { status: 403 }));
      const rateLimitRes = await mirrorToGitHub(mockEnv, 'posts/test.md', null);
      expect(rateLimitRes).toBe(false);

      // GitHub returns 500 Internal Server Error
      fetchSpy.mockResolvedValueOnce(new Response('Server Error', { status: 500 }));
      const serverErrorRes = await mirrorToGitHub(mockEnv, 'posts/test.md', 'Some content');
      expect(serverErrorRes).toBe(false);
    });

    it('mirrorToGitHub correctly handles large markdown and Unicode characters (emojis / CJK)', async () => {
      const fetchSpy = vi.spyOn(globalThis, 'fetch');
      fetchSpy.mockResolvedValueOnce(new Response(JSON.stringify({}), { status: 404 })); // check existence
      fetchSpy.mockResolvedValueOnce(new Response(JSON.stringify({ ok: true }), { status: 201 })); // PUT

      const richUnicodeContent = '🚀 Global Edge Systems • 中文测试 • Café & Crème Brûlée — Em-dash\n'.repeat(500);
      const mirrorRes = await mirrorToGitHub(mockEnv, 'posts/unicode.md', richUnicodeContent);
      expect(mirrorRes).toBe(true);

      const putCall = fetchSpy.mock.calls[1];
      const sentBody = JSON.parse(putCall[1]?.body as string);
      // Decode base64 to ensure it roundtrips back to the exact utf8 string
      const decodedBytes = Uint8Array.from(atob(sentBody.content), (c) => c.charCodeAt(0));
      const decodedText = new TextDecoder().decode(decodedBytes);
      expect(decodedText).toBe(richUnicodeContent);
    });

    it('listAuthors sorts safely when author frontmatter is missing name field', async () => {
      await bucket.put(
        'authors/noname-author.md',
        '---\nusername: "noname-author"\nrole: "Contributor"\n---\nBio'
      );
      await bucket.put(
        'authors/named-author.md',
        '---\nusername: "named-author"\nname: "Zoe Named"\nrole: "Writer"\n---\nBio'
      );

      const authors = await listAuthors(bucket as unknown as R2Bucket);
      expect(authors.length).toBeGreaterThanOrEqual(2);
      expect(authors.every((a) => typeof a.frontmatter.username === 'string')).toBe(true);
    });
  });
});
