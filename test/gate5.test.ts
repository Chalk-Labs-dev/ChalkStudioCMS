import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest';
import app from '../src/index';
import { Env, PostPayload, NotePayload, AuthorPayload } from '../src/types';
import {
  templateRegistry,
  renderTemplate,
  lookupTemplate,
  markdownToHtml,
} from '../src/templating';
import {
  savePost,
  saveAuthor,
  saveNote,
  getPost,
  getNote,
  listPosts,
  listNotes,
  listAuthors,
  archiveRevisionWithPruning,
  listRevisions,
  createLineDiff,
  MAX_REVISIONS_PER_DOCUMENT,
} from '../src/storage';

// In-Memory R2 Bucket Implementation for Gate 5 Verification
class InMemoryR2Bucket implements Partial<R2Bucket> {
  private store = new Map<
    string,
    { body: string | Uint8Array; customMetadata?: Record<string, string>; uploaded: Date; httpMetadata?: Record<string, string> }
  >();

  async get(key: string): Promise<R2ObjectBody | null> {
    const item = this.store.get(key);
    if (!item) return null;
    const isBinary = item.body instanceof Uint8Array;
    const bodyStr = isBinary ? new TextDecoder().decode(item.body as Uint8Array) : (item.body as string);
    const bodyBytes = isBinary ? (item.body as Uint8Array) : new TextEncoder().encode(item.body as string);

    return {
      key,
      size: bodyBytes.length,
      uploaded: item.uploaded,
      customMetadata: item.customMetadata,
      httpMetadata: item.httpMetadata,
      httpEtag: `etag-${key}`,
      version: 'v1',
      text: async () => bodyStr,
      json: async () => JSON.parse(bodyStr),
      arrayBuffer: async () => bodyBytes.buffer.slice(bodyBytes.byteOffset, bodyBytes.byteOffset + bodyBytes.byteLength),
      body: {
        pipeTo: async (dest: WritableStream) => {
          const writer = dest.getWriter();
          await writer.write(bodyBytes);
          await writer.close();
        },
      } as any,
    } as unknown as R2ObjectBody;
  }

  async put(key: string, value: any, options?: any): Promise<R2Object> {
    let storedBody: string | Uint8Array;
    let size = 0;
    if (value instanceof Uint8Array) {
      storedBody = value;
      size = value.length;
    } else if (value instanceof ArrayBuffer) {
      storedBody = new Uint8Array(value);
      size = storedBody.length;
    } else if (typeof value === 'string') {
      storedBody = value;
      size = new TextEncoder().encode(value).length;
    } else if (value && typeof value.pipeTo === 'function') {
      // ReadableStream
      const reader = (value as ReadableStream<Uint8Array>).getReader();
      const chunks: Uint8Array[] = [];
      let total = 0;
      while (true) {
        const { done, value: chunk } = await reader.read();
        if (done) break;
        if (chunk) {
          chunks.push(chunk);
          total += chunk.length;
        }
      }
      const combined = new Uint8Array(total);
      let offset = 0;
      for (const ch of chunks) {
        combined.set(ch, offset);
        offset += ch.length;
      }
      storedBody = combined;
      size = total;
    } else {
      storedBody = String(value);
      size = new TextEncoder().encode(storedBody).length;
    }

    const uploaded = new Date();
    this.store.set(key, {
      body: storedBody,
      customMetadata: options?.customMetadata,
      httpMetadata: options?.httpMetadata,
      uploaded,
    });

    return {
      key,
      size,
      uploaded,
      customMetadata: options?.customMetadata,
      httpMetadata: options?.httpMetadata,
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
        const sz = v.body instanceof Uint8Array ? v.body.length : new TextEncoder().encode(v.body).length;
        matching.push({
          key: k,
          size: sz,
          uploaded: v.uploaded,
          customMetadata: v.customMetadata,
          httpMetadata: v.httpMetadata,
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

  clear(): void {
    this.store.clear();
  }
}

describe('Phase 5 Verification Gate 5: Semantic Wireframing & CMS Studio Integration', () => {
  let bucket: InMemoryR2Bucket;
  let mockCache: { delete: any; put: any; match: any };
  let mockAppFetch: any;
  let mockWaitUntil: any;
  let mockExecutionContext: ExecutionContext;
  let mockEnv: Env;
  let authHeaders: Record<string, string>;

  beforeEach(async () => {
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
      GITHUB_TOKEN: 'ghp_secret_test_token_gate5',
    };

    authHeaders = {
      'Cf-Access-Authenticated-User-Email': 'isaac@chalklabs.io',
      'Content-Type': 'application/json',
    };

    // Seed primary author profile
    await saveAuthor(bucket as unknown as R2Bucket, 'isaac', {
      name: 'Isaac Flath',
      role: 'Founding Engineer & Editor',
      bio: 'Building edge-native publications on Cloudflare Workers and R2.',
      twitter: 'isaac_flath',
      github: 'isaac-flath',
      email: 'isaac@chalklabs.io',
      content: 'Isaac explores edge compute, serverless V8 isolates, and web performance.',
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  // =========================================================================
  // SECTION 1: Administrative Panel Delivery & Cloudflare Zero Trust (5B)
  // =========================================================================
  describe('1. Administrative Studio Delivery & Zero Trust Gate', () => {
    it('rejects unauthenticated GET /admin requests with HTTP 401 Unauthorized', async () => {
      const res = await app.fetch(
        new Request('http://localhost/admin'),
        mockEnv,
        mockExecutionContext
      );

      expect(res.status).toBe(401);
      const data = (await res.json()) as any;
      expect(data.error).toBe('UNAUTHORIZED');
    });

    it('rejects unauthenticated GET /admin/ requests with HTTP 401 Unauthorized', async () => {
      const res = await app.fetch(
        new Request('http://localhost/admin/'),
        mockEnv,
        mockExecutionContext
      );

      expect(res.status).toBe(401);
      const data = (await res.json()) as any;
      expect(data.error).toBe('UNAUTHORIZED');
    });

    it('allows access with user email verified by Cloudflare Access', async () => {
      const res = await app.fetch(
        new Request('http://localhost/admin', {
          headers: {
            'Cf-Access-Authenticated-User-Email': 'ogoinjasamuel@gmail.com',
          },
        }),
        mockEnv,
        mockExecutionContext
      );

      expect(res.status).toBe(200);
      const text = await res.text();
      expect(text).toContain('The Chalkboard CMS Studio Shell');
    });

    it('serves production single-page Studio HTML at GET /admin with valid Zero Trust headers', async () => {
      const res = await app.fetch(
        new Request('http://localhost/admin', {
          headers: authHeaders,
        }),
        mockEnv,
        mockExecutionContext
      );

      expect(res.status).toBe(200);
      expect(res.headers.get('content-type')).toContain('text/html');
      const html = await res.text();
      expect(html).toContain('<!DOCTYPE html>');
      expect(html).toContain('The Chalkboard CMS');
    });

    it('serves production single-page Studio HTML at GET /admin/ with trailing slash', async () => {
      const res = await app.fetch(
        new Request('http://localhost/admin/', {
          headers: authHeaders,
        }),
        mockEnv,
        mockExecutionContext
      );

      expect(res.status).toBe(200);
      expect(res.headers.get('content-type')).toContain('text/html');
      const html = await res.text();
      expect(html).toContain('The Chalkboard CMS');
    });

    it('serves production single-page Studio HTML at wildcard subpaths (GET /admin/*)', async () => {
      const paths = ['/admin/stories', '/admin/notes', '/admin/editor', '/admin/deep/route'];
      for (const path of paths) {
        const res = await app.fetch(
          new Request(`http://localhost${path}`, {
            headers: authHeaders,
          }),
          mockEnv,
          mockExecutionContext
        );

        expect(res.status).toBe(200);
        expect(res.headers.get('content-type')).toContain('text/html');
        const html = await res.text();
        expect(html).toContain('The Chalkboard CMS');
      }
    });

    it('allows access via Cf-Access-Jwt-Assertion header', async () => {
      const res = await app.fetch(
        new Request('http://localhost/admin', {
          headers: {
            'Cf-Access-Jwt-Assertion': 'valid.test.jwt.assertion',
          },
        }),
        mockEnv,
        mockExecutionContext
      );

      expect(res.status).toBe(200);
      const html = await res.text();
      expect(html).toContain('The Chalkboard CMS');
    });

    it('allows access via Bearer Token matching GITHUB_TOKEN', async () => {
      const res = await app.fetch(
        new Request('http://localhost/admin', {
          headers: {
            Authorization: `Bearer ${mockEnv.GITHUB_TOKEN}`,
          },
        }),
        mockEnv,
        mockExecutionContext
      );

      expect(res.status).toBe(200);
      const html = await res.text();
      expect(html).toContain('The Chalkboard CMS');
    });

    it('allows CORS preflight OPTIONS /admin without authentication', async () => {
      const res = await app.fetch(
        new Request('http://localhost/admin', {
          method: 'OPTIONS',
        }),
        mockEnv,
        mockExecutionContext
      );

      expect(res.status).toBe(204);
    });
  });

  // =========================================================================
  // SECTION 2: Studio DOM Elements & Layout Verification (5B)
  // =========================================================================
  describe('2. Studio DOM Elements & Structural Verification', () => {
    let adminHtml: string;

    beforeEach(async () => {
      const res = await app.fetch(
        new Request('http://localhost/admin', {
          headers: authHeaders,
        }),
        mockEnv,
        mockExecutionContext
      );
      adminHtml = await res.text();
    });

    it('contains Split-Pane Studio DOM architecture (50/50 Markdown source vs live reader preview)', () => {
      // Split grid container
      expect(adminHtml).toMatch(/id=["']split-grid["']/);
      expect(adminHtml).toContain('cb-split-grid');

      // Markdown Source side
      expect(adminHtml).toMatch(/id=["']md-source["']/);
      expect(adminHtml).toContain('cb-source-box');
      expect(adminHtml).toMatch(/id=["']line-gutter["']/);
      expect(adminHtml).toContain('cb-fmt-bar');

      // Live Reader Preview side
      expect(adminHtml).toMatch(/id=["']reader-preview-frame["']/);
      expect(adminHtml).toContain('cb-preview-box');
      expect(adminHtml).toMatch(/id=["']view-rendered-body["']/);
      expect(adminHtml).toMatch(/id=["']view-title["']/);
      expect(adminHtml).toMatch(/id=["']view-kicker["']/);
      expect(adminHtml).toMatch(/id=["']view-author["']/);

      // Markdown table styling
      expect(adminHtml).toContain('.cb-preview-table');
    });

    it('contains Notes Workspace DOM elements with pinned cards, search, and promote action', () => {
      // Notes section container
      expect(adminHtml).toMatch(/id=["']notes-view["']/);
      expect(adminHtml).toContain('notes-workspace');

      // Search bar
      expect(adminHtml).toMatch(/id=["']note-search["']/);

      // Grid container for cards
      expect(adminHtml).toMatch(/id=["']notes-grid-container["']/);

      // Note modal overlay and fields
      expect(adminHtml).toMatch(/id=["']note-modal-overlay["']/);
      expect(adminHtml).toMatch(/id=["']inp-note-title["']/);
      expect(adminHtml).toMatch(/id=["']inp-note-tags["']/);
      expect(adminHtml).toMatch(/id=["']inp-note-pinned["']/);
      expect(adminHtml).toMatch(/id=["']inp-note-body["']/);

      // Explicit "Promote to Story Draft ➔" button
      expect(adminHtml).toMatch(/id=["']btn-promote-draft["']/);
      expect(adminHtml).toContain('Promote to Story Draft ➔');
    });

    it('contains OCC Conflict Resolution Modal DOM elements with all 3 resolution actions', () => {
      // Conflict warning banner & diff card
      expect(adminHtml).toMatch(/id=["']conflict-alert-box["']/);
      expect(adminHtml).toMatch(/id=["']conflict-diff-card["']/);
      expect(adminHtml).toContain('occ-modal');

      // Side-by-side diff columns
      expect(adminHtml).toMatch(/id=["']diff-my-copy["']/);
      expect(adminHtml).toMatch(/id=["']diff-remote-copy["']/);

      // Three explicit resolution buttons
      expect(adminHtml).toMatch(/id=["']btn-conflict-rescue["']/);
      expect(adminHtml).toContain('Rescue to Notes');

      expect(adminHtml).toMatch(/id=["']btn-conflict-accept["']/);
      expect(adminHtml).toContain('Accept Remote');

      expect(adminHtml).toMatch(/id=["']btn-conflict-force["']/);
      expect(adminHtml).toContain('Force Overwrite');
    });

    it('contains Bidirectional YAML Synchronization form fields and controls', () => {
      expect(adminHtml).toMatch(/id=["']inp-headline["']/);
      expect(adminHtml).toMatch(/id=["']inp-slug["']/);
      expect(adminHtml).toMatch(/id=["']inp-author["']/);
      expect(adminHtml).toMatch(/id=["']inp-kicker["']/);
      expect(adminHtml).toMatch(/id=["']inp-hero-slot["']/);
      expect(adminHtml).toMatch(/id=["']inp-disqus["']/);
      expect(adminHtml).toMatch(/id=["']inp-og-image["']/);
      expect(adminHtml).toMatch(/id=["']editor-status-switch["']/);
      expect(adminHtml).toMatch(/id=["']tag-box-wrapper["']/);
      expect(adminHtml).toContain('cb-swatch-btn');

      // Verify inp-og-image is in Properties (#dock-view-props), not SEO (#dock-view-seo)
      const propsIdx = adminHtml.indexOf('id="dock-view-props"');
      const previewIdx = adminHtml.indexOf('id="dock-view-preview"');
      const ogInputIdx = adminHtml.indexOf('id="inp-og-image"');
      expect(propsIdx).toBeGreaterThan(-1);
      expect(ogInputIdx).toBeGreaterThan(propsIdx);
      expect(ogInputIdx).toBeLessThan(previewIdx);
    });

    it('contains modern typography tokens and refined elevation', () => {
      expect(adminHtml).toContain('--shadow-sm');
      expect(adminHtml).toContain('--cb-border');
      expect(adminHtml).toContain('Outfit');
      expect(adminHtml).toContain('Inter');
      expect(adminHtml).toContain('JetBrains Mono');
      expect(adminHtml).toContain('Lora');
    });

    it('contains inline SVG icons across the interface', () => {
      expect(adminHtml).toContain('<svg');
      expect(adminHtml).toContain('</svg>');
    });

    it('executes bidirectional YAML parsing and serialization with high fidelity', () => {
      // Extract serializeFrontmatter and parseFrontmatter from adminHtml
      const parseMatch = adminHtml.match(/function parseFrontmatter\(text\)[\s\S]*?\n  \}/);
      const serializeMatch = adminHtml.match(/function serializeFrontmatter\(meta\)[\s\S]*?\n  \}/);
      expect(parseMatch).not.toBeNull();
      expect(serializeMatch).not.toBeNull();

      const parseFn = new Function(`${parseMatch![0]}; return parseFrontmatter;`)();
      const serializeFn = new Function(`${serializeMatch![0]}; return serializeFrontmatter;`)();

      // Test 1: Serialization of complete metadata
      const initialMeta = {
        title: 'Building Edge CMS with R2',
        slug: 'building-edge-cms-with-r2',
        author: 'Isaac Flath',
        kicker: 'ARCHITECTURE',
        excerpt: 'Zero egress publication platform.',
        slot: 'hero',
        featured: true,
        palette: 'var(--thumb-bg-2)',
        draft: false,
        tags: ['Cloudflare', 'Workers', 'R2'],
        disqus: true,
        enable_comments: true,
        ogImage: 'https://cdn.example.com/hero.png',
        uploaded_at: '2026-08-01T12:00:00.000Z',
        updated_at: '2026-08-02T14:30:00.000Z',
      };

      const serialized = serializeFn(initialMeta);
      expect(serialized).toContain('title: "Building Edge CMS with R2"');
      expect(serialized).toContain('slug: "building-edge-cms-with-r2"');
      expect(serialized).toContain('layout: "post"');
      expect(serialized).toContain('excerpt: "Zero egress publication platform."');
      expect(serialized).toContain('slot: "hero"');
      expect(serialized).toContain('featured: true');
      expect(serialized).toContain('draft: false');
      expect(serialized).toContain('uploaded_at: "2026-08-01T12:00:00.000Z"');
      expect(serialized).toContain('updated_at: "2026-08-02T14:30:00.000Z"');

      // Test 2: Parsing back preserves all types and values
      const parsed = parseFn(serialized + '## Document Body\n\nContent here.');
      expect(parsed.data).not.toBeNull();
      expect(parsed.data.title).toBe('Building Edge CMS with R2');
      expect(parsed.data.slug).toBe('building-edge-cms-with-r2');
      expect(parsed.data.excerpt).toBe('Zero egress publication platform.');
      expect(parsed.data.featured).toBe(true);
      expect(parsed.data.draft).toBe(false);
      expect(parsed.data.tags).toEqual(['Cloudflare', 'Workers', 'R2']);
      expect(parsed.data.uploaded_at).toBe('2026-08-01T12:00:00.000Z');
      expect(parsed.data.updated_at).toBe('2026-08-02T14:30:00.000Z');
      expect(parsed.body.trim()).toBe('## Document Body\n\nContent here.');

      // Test 3: Unsaved draft preserves uploaded_at as null
      const draftMeta = { ...initialMeta, uploaded_at: null, draft: true };
      const serializedDraft = serializeFn(draftMeta);
      expect(serializedDraft).toContain('uploaded_at: null');
      expect(serializedDraft).toContain('draft: true');

      const parsedDraft = parseFn(serializedDraft + 'Draft text');
      expect(parsedDraft.data.uploaded_at).toBeNull();
      expect(parsedDraft.data.draft).toBe(true);
    });

    it('parses markdown tables into .cb-preview-table structures', () => {
      const parseMdMatch = adminHtml.match(/function parseMd\(text\)[\s\S]*?\n  \}/);
      expect(parseMdMatch).not.toBeNull();
      const escapeHtmlMatch = adminHtml.match(/function escapeHtml\(str\)[\s\S]*?\n  \}/);
      const parseMdFn = new Function(`${escapeHtmlMatch ? escapeHtmlMatch[0] : ''}; ${parseMdMatch![0]}; return parseMd;`)();

      const mdTable = `| Feature | Worker | Lambda |\n|---|---|---|\n| Egress | $0.00 | $0.09/GB |\n| Cold Start | 0ms | 250ms |`;
      const html = parseMdFn(mdTable);
      expect(html).toContain('<table class="cb-preview-table">');
      expect(html).toContain('<th>Feature</th>');
      expect(html).toContain('<td>Egress</td>');
      expect(html).toContain('<td>$0.00</td>');
    });

    it('parses markdown links and images into semantic HTML in live preview', () => {
      const parseMdMatch = adminHtml.match(/function parseMd\(text\)[\s\S]*?\n  \}/);
      const escapeHtmlMatch = adminHtml.match(/function escapeHtml\(str\)[\s\S]*?\n  \}/);
      const parseMdFn = new Function(`${escapeHtmlMatch ? escapeHtmlMatch[0] : ''}; ${parseMdMatch![0]}; return parseMd;`)();

      const mdContent = `Check out [The Chalkboard](https://thechalkboard.io) and diagram:\n\n![Architecture Diagram](/cdn/images/arch.png)`;
      const html = parseMdFn(mdContent);
      expect(html).toContain('<a href="https://thechalkboard.io" target="_blank" rel="noopener"');
      expect(html).toContain('The Chalkboard</a>');
      expect(html).toContain('<img src="/cdn/images/arch.png" alt="Architecture Diagram"');
    });

    it('enforces modern tactile design tokens with clean border-radius and subtle elevation', () => {
      expect(adminHtml).toContain('--radius-sm: 4px;');
      expect(adminHtml).toContain('--radius-md: 6px;');
      expect(adminHtml).toContain('--radius-lg: 8px;');
      expect(adminHtml).toContain('--shadow-md:');
      expect(adminHtml).toContain('--shadow-modal:');
    });

    it('replaces all Unicode emojis in buttons and controls with inline SVGs', () => {
      // Swatch button contains SVG, not literal checkmark emoji
      expect(adminHtml).toContain('<button class="cb-swatch-btn active" data-color="var(--thumb-bg-1)" style="background: var(--thumb-bg-1);" onclick="window.selectPalette(\'var(--thumb-bg-1)\')"><svg');

      // Control buttons do not contain emoji glyphs (✏, ✕, 📌, 🔒, ✓)
      const emojiPatterns = [/\u270F/g, /\u2715/g, /\u1F4CC/g, /\u1F512/g, /\u2713/g];
      for (const pattern of emojiPatterns) {
        expect(adminHtml).not.toMatch(pattern);
      }
    });
  });

  // =========================================================================
  // SECTION 3: Full Editorial Loop (End-to-End Publication Lifecycle)
  // =========================================================================
  describe('3. Full Editorial Loop (Create Note -> Promote -> Publish -> Public Reflection)', () => {
    it('completes the entire end-to-end editorial loop across all 5 public reader surfaces', async () => {
      // Step 1: Create a scratchpad note in R2
      const createNoteRes = await app.fetch(
        new Request('http://localhost/api/notes/v8-edge-benchmarks', {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({
            title: 'V8 Isolate Performance Benchmarks',
            author: 'Isaac',
            tags: ['V8', 'EdgeWorkers', 'Benchmarks'],
            pinned: true,
            content: `## Measured Performance Benchmarks

| Metric | Node.js Container | V8 Isolate |
| :--- | :--- | :--- |
| Cold Start | 450ms | 3.8ms |
| Memory Base | 128MB | 1.8MB |
| P95 Latency | 62ms | 11ms |

> Edge architecture completely eliminates container spin-up tax.`,
          }),
        }),
        mockEnv,
        mockExecutionContext
      );

      expect(createNoteRes.status).toBe(200);
      const createdNote = (await createNoteRes.json()) as any;
      expect(createdNote.frontmatter.title).toBe('V8 Isolate Performance Benchmarks');
      expect(createdNote.frontmatter.pinned).toBe(true);

      // Verify note is listed in scratchpad
      const listNotesRes = await app.fetch(
        new Request('http://localhost/api/notes', { headers: authHeaders }),
        mockEnv,
        mockExecutionContext
      );
      const notesList = (await listNotesRes.json()) as any;
      expect(notesList.some((n: any) => n.frontmatter.id === 'v8-edge-benchmarks')).toBe(true);

      // Step 2: Promote scratchpad note to story draft
      const promoteRes = await app.fetch(
        new Request('http://localhost/api/notes/v8-edge-benchmarks/promote', {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({ slug: 'v8-isolate-performance-benchmarks' }),
        }),
        mockEnv,
        mockExecutionContext
      );

      expect(promoteRes.status).toBe(200);
      const promotedPost = (await promoteRes.json()) as any;
      expect(promotedPost.frontmatter.slug).toBe('v8-isolate-performance-benchmarks');
      expect(promotedPost.frontmatter.draft).toBe(true);
      expect(promotedPost.frontmatter.uploaded_at).toBeNull();
      expect(promotedPost.revision_hash).toBeDefined();

      // Step 3: Verify draft is completely excluded from all public reader views
      // 3a. Not on homepage (/)
      const homeDraftRes = await app.fetch(
        new Request('http://localhost/'),
        mockEnv,
        mockExecutionContext
      );
      expect(homeDraftRes.status).toBe(200);
      const homeDraftHtml = await homeDraftRes.text();
      expect(homeDraftHtml).not.toContain('v8-isolate-performance-benchmarks');
      expect(homeDraftHtml).not.toContain('V8 Isolate Performance Benchmarks');

      // 3b. Not on archive (/stories)
      const storiesDraftRes = await app.fetch(
        new Request('http://localhost/stories'),
        mockEnv,
        mockExecutionContext
      );
      expect(storiesDraftRes.status).toBe(200);
      const storiesDraftHtml = await storiesDraftRes.text();
      expect(storiesDraftHtml).not.toContain('v8-isolate-performance-benchmarks');

      // 3c. Article SSR route returns 404 for draft
      const articleDraftRes = await app.fetch(
        new Request('http://localhost/posts/v8-isolate-performance-benchmarks'),
        mockEnv,
        mockExecutionContext
      );
      expect(articleDraftRes.status).toBe(404);

      // 3d. Not in RSS feed (/feed.xml)
      const feedDraftRes = await app.fetch(
        new Request('http://localhost/feed.xml'),
        mockEnv,
        mockExecutionContext
      );
      expect(feedDraftRes.status).toBe(200);
      const feedDraftXml = await feedDraftRes.text();
      expect(feedDraftXml).not.toContain('v8-isolate-performance-benchmarks');

      // Step 4: Save & publish post via POST /api/posts/:slug
      const publishRes = await app.fetch(
        new Request('http://localhost/api/posts/v8-isolate-performance-benchmarks', {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({
            frontmatter: {
              title: 'V8 Isolate Performance Benchmarks',
              slug: 'v8-isolate-performance-benchmarks',
              author: 'Isaac Flath',
              kicker: 'BENCHMARK DEEP DIVE',
              excerpt: 'Empirical latency measurements of V8 micro-isolates versus containerized execution.',
              featured: true,
              thumb_style: 'thumb-bg-1',
              tags: ['Cloudflare', 'V8Isolates', 'EdgeWorkers'],
              draft: false,
              enable_comments: true,
            },
            content: promotedPost.content,
            base_hash: promotedPost.revision_hash,
          }),
        }),
        mockEnv,
        mockExecutionContext
      );

      expect(publishRes.status).toBe(200);
      const publishedPost = (await publishRes.json()) as any;
      expect(publishedPost.frontmatter.draft).toBe(false);
      expect(publishedPost.frontmatter.uploaded_at).not.toBeNull();
      expect(publishedPost.frontmatter.featured).toBe(true);

      // Step 5: Verify public site reflects the published article across all 5 surfaces:

      // 5a. Homepage (GET /)
      const homeRes = await app.fetch(
        new Request('http://localhost/'),
        mockEnv,
        mockExecutionContext
      );
      expect(homeRes.status).toBe(200);
      const homeHtml = await homeRes.text();
      expect(homeHtml).toContain('V8 Isolate Performance Benchmarks');
      expect(homeHtml).toContain('BENCHMARK DEEP DIVE');
      expect(homeHtml).toContain('/posts/v8-isolate-performance-benchmarks');
      expect(homeHtml).toContain('Isaac Flath');
      expect(homeHtml).toContain('View All Dispatches ➔');
      expect(homeHtml).toContain('More Dispatches & Deep Dives ➔');

      // 5b. Archive (GET /stories)
      const storiesRes = await app.fetch(
        new Request('http://localhost/stories'),
        mockEnv,
        mockExecutionContext
      );
      expect(storiesRes.status).toBe(200);
      const storiesHtml = await storiesRes.text();
      expect(storiesHtml).toContain('V8 Isolate Performance Benchmarks');
      expect(storiesHtml).toContain('/posts/v8-isolate-performance-benchmarks');

      // 5c. Full Article SSR View (GET /posts/:slug)
      const postRes = await app.fetch(
        new Request('http://localhost/posts/v8-isolate-performance-benchmarks'),
        mockEnv,
        mockExecutionContext
      );
      expect(postRes.status).toBe(200);
      const postHtml = await postRes.text();
      expect(postHtml).toContain('V8 Isolate Performance Benchmarks');
      expect(postHtml).toContain('cb-preview-table');
      expect(postHtml).toContain('Cold Start');
      expect(postHtml).toContain('3.8ms');
      expect(postHtml).toContain('blockquote');
      expect(postHtml).toContain('Isaac Flath');
      expect(postHtml).toContain('cb-reading-measure');

      // 5d. Author Hub (GET /authors/:username)
      const authorRes = await app.fetch(
        new Request('http://localhost/authors/isaac'),
        mockEnv,
        mockExecutionContext
      );
      expect(authorRes.status).toBe(200);
      const authorHtml = await authorRes.text();
      expect(authorHtml).toContain('Isaac Flath');
      expect(authorHtml).toContain('V8 Isolate Performance Benchmarks');

      // 5e. Native RSS 2.0 Syndication (GET /feed.xml)
      const feedRes = await app.fetch(
        new Request('http://localhost/feed.xml'),
        mockEnv,
        mockExecutionContext
      );
      expect(feedRes.status).toBe(200);
      expect(feedRes.headers.get('content-type')).toContain('application/xml');
      const feedXml = await feedRes.text();
      expect(feedXml).toContain('<title>V8 Isolate Performance Benchmarks</title>');
      expect(feedXml).toContain('https://thechalkboard.io/posts/v8-isolate-performance-benchmarks');
      expect(feedXml).toContain('<dc:creator>Isaac Flath</dc:creator>');
      expect(feedXml).toContain('<pubDate>');
    });
  });

  // =========================================================================
  // SECTION 4: OCC Conflict Collision & Resolution Modes (HTTP 409)
  // =========================================================================
  describe('4. OCC 409 Conflict Collision & Resolution Options', () => {
    const slug = 'edge-cache-architecture';

    beforeEach(async () => {
      // Seed an initial post
      await savePost(
        bucket as unknown as R2Bucket,
        slug,
        {
          frontmatter: {
            title: 'Initial Edge Architecture',
            slug,
            author: 'Isaac Flath',
            kicker: 'ARCHITECTURE',
            draft: false,
          },
          content: '## Initial section\n\nOriginal content from Isaac.',
        },
        { force: true }
      );
    });

    it('returns HTTP 409 with CONFLICT_DETECTED payload on concurrent edit collision', async () => {
      // Step A: Client 1 and Client 2 fetch the post at hash H1
      const initial = await getPost(bucket as unknown as R2Bucket, slug);
      const baseHash = initial!.revision_hash!;

      // Step B: Client 2 (Elena) saves a revision first, advancing hash to H2
      const elenaSave = await app.fetch(
        new Request(`http://localhost/api/posts/${slug}`, {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({
            frontmatter: {
              title: 'Remote Revision by Elena',
              slug,
              author: 'Elena Rostova',
              kicker: 'ARCHITECTURE',
              draft: false,
            },
            content: '## Elena revision\n\nElena added AWS S3 zero-egress comparisons.',
            base_hash: baseHash,
          }),
        }),
        mockEnv,
        mockExecutionContext
      );
      expect(elenaSave.status).toBe(200);

      // Step C: Client 1 (Isaac) attempts to save with the stale baseHash H1
      const isaacCollisionRes = await app.fetch(
        new Request(`http://localhost/api/posts/${slug}`, {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({
            frontmatter: {
              title: 'Isaac Conflicting Revision',
              slug,
              author: 'Isaac Flath',
              kicker: 'ARCHITECTURE',
              draft: false,
            },
            content: '## Isaac revision\n\nIsaac was editing simultaneously.',
            base_hash: baseHash, // Stale!
          }),
        }),
        mockEnv,
        mockExecutionContext
      );

      // Asserts HTTP 409 Conflict with full remote context payload
      expect(isaacCollisionRes.status).toBe(409);
      const conflictData = (await isaacCollisionRes.json()) as any;
      expect(conflictData.error).toBe('CONFLICT_DETECTED');
      expect(conflictData.remote_author).toBe('Elena Rostova');
      expect(conflictData.remote_updated_at).toBeDefined();
      expect(conflictData.remote_content).toContain('Elena added AWS S3 zero-egress comparisons.');
    });

    it('Resolution Option 1: "Rescue to Notes" stores conflicting working copy safely in scratchpad', async () => {
      const rescuedContent = '## Isaac Unsaved Work\n\nRescued before overwriting Elena\'s edits.';
      const noteId = `note-rescued-${Date.now()}`;

      const rescueRes = await app.fetch(
        new Request(`http://localhost/api/notes/${noteId}`, {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({
            title: '[Rescued Draft] Edge Architecture Work',
            author: 'Isaac Flath',
            tags: ['Rescued', 'ConflictBackup'],
            pinned: true,
            content: rescuedContent,
          }),
        }),
        mockEnv,
        mockExecutionContext
      );

      expect(rescueRes.status).toBe(200);
      const savedNote = await getNote(bucket as unknown as R2Bucket, noteId);
      expect(savedNote).not.toBeNull();
      expect(savedNote!.frontmatter.pinned).toBe(true);
      expect(savedNote!.content).toBe(rescuedContent);
    });

    it('Resolution Option 2: "Accept Remote" reloads remote post and adopts latest revision hash', async () => {
      const getRemoteRes = await app.fetch(
        new Request(`http://localhost/api/posts/${slug}`, {
          headers: authHeaders,
        }),
        mockEnv,
        mockExecutionContext
      );

      expect(getRemoteRes.status).toBe(200);
      const remotePost = (await getRemoteRes.json()) as any;
      expect(remotePost.frontmatter.title).toBe('Initial Edge Architecture');
      expect(remotePost.revision_hash).toBeDefined();
    });

    it('Resolution Option 3: "Force Overwrite" bypasses OCC check and archives prior version in .revisions/', async () => {
      const forceContent = '## Overwritten content\n\nIsaac forced this overwrite after review.';

      const forceRes = await app.fetch(
        new Request(`http://localhost/api/posts/${slug}?force=true`, {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({
            frontmatter: {
              title: 'Forced Edge Architecture',
              slug,
              author: 'Isaac Flath',
              kicker: 'OVERRIDE',
              draft: false,
            },
            content: forceContent,
            force: true,
          }),
        }),
        mockEnv,
        mockExecutionContext
      );

      expect(forceRes.status).toBe(200);
      const updatedPost = await getPost(bucket as unknown as R2Bucket, slug);
      expect(updatedPost!.frontmatter.title).toBe('Forced Edge Architecture');
      expect(updatedPost!.content).toBe(forceContent);

      // Verify that prior revision was archived into posts/.revisions/
      const revisions = await bucket.list({ prefix: `posts/.revisions/${slug}@` });
      expect(revisions.objects.length).toBeGreaterThanOrEqual(1);
    });
  });

  // =========================================================================
  // SECTION 5: Public Liquid Skeletons & Figma Design Integration (5A)
  // =========================================================================
  describe('5. Public Reader Templates & Figma Layout Tokens', () => {
    beforeEach(async () => {
      await savePost(
        bucket as unknown as R2Bucket,
        'figma-layout-showcase',
        {
          frontmatter: {
            title: 'Figma Layout Showcase',
            slug: 'figma-layout-showcase',
            author: 'Isaac Flath',
            kicker: 'DESIGN SYSTEM',
            draft: false,
            featured: true,
            uploaded_at: '2026-09-12T10:00:00.000Z',
          },
          content: `## Section Heading\n\nBody paragraph with **bold** text and \`code\` span.\n\n> "Design is how it works."\n\n\`\`\`javascript\nconst fast = true;\n\`\`\`\n\n| Feature | Value |\n| --- | --- |\n| Border | 2px Solid |\n| Shadows | Zero |`,
        },
        { force: true }
      );
    });

    it('renders Inter display font, Inter body font, Lora blockquotes, and JetBrains Mono code', async () => {
      const res = await app.fetch(
        new Request('http://localhost/posts/figma-layout-showcase'),
        mockEnv,
        mockExecutionContext
      );

      expect(res.status).toBe(200);
      const html = await res.text();

      // Font inclusions in <head>
      expect(html).toContain('family=Inter');
      expect(html).toContain('family=Lora');
      expect(html).toContain('family=JetBrains+Mono');

      // Typography assignments
      expect(html).toContain('--font-display: \'Inter\'');
      expect(html).toContain('--font-sans: \'Inter\'');
      expect(html).toContain('--font-serif: \'Lora\'');
      expect(html).toContain('--font-mono: \'JetBrains Mono\'');
    });

    it('enforces flat slate geometry: solid 2px borders, zero drop shadows, and flat fills', async () => {
      const res = await app.fetch(
        new Request('http://localhost/'),
        mockEnv,
        mockExecutionContext
      );

      expect(res.status).toBe(200);
      const html = await res.text();

      // Zero drop shadows
      expect(html).toContain('box-shadow: none !important');

      // 2px solid border tokens
      expect(html).toContain('--cb-border: #D8CDE5');
      expect(html).toContain('2px solid');
    });

    it('enforces responsive grid geometry: 1160px desktop container, 680px reading measure, and 393px mobile baseline', async () => {
      const res = await app.fetch(
        new Request('http://localhost/posts/figma-layout-showcase'),
        mockEnv,
        mockExecutionContext
      );

      expect(res.status).toBe(200);
      const html = await res.text();

      // Layout dimensions
      expect(html).toContain('--cb-max-width: 1160px');
      expect(html).toContain('--cb-measure: 680px');
      expect(html).toContain('--cb-mobile-baseline: 393px');
      expect(html).toContain('cb-container');
      expect(html).toContain('cb-reading-measure');
    });

    it('provides 76px + safe-area bottom bar clearance for docked mobile app bar', async () => {
      const res = await app.fetch(
        new Request('http://localhost/'),
        mockEnv,
        mockExecutionContext
      );

      expect(res.status).toBe(200);
      const html = await res.text();

      // Safe area clearance
      expect(html).toContain('calc(76px + env(safe-area-inset-bottom');
      expect(html).toContain('cb-mobile-appbar');
    });

    it('wires explicit archive links to /stories on homepage ("View All Dispatches ➔" and "More Dispatches & Deep Dives ➔")', async () => {
      const res = await app.fetch(
        new Request('http://localhost/'),
        mockEnv,
        mockExecutionContext
      );

      expect(res.status).toBe(200);
      const html = await res.text();

      // Top archive link
      expect(html).toContain('href="/stories"');
      expect(html).toContain('View All Dispatches ➔');

      // Bottom CTA button
      expect(html).toContain('More Dispatches & Deep Dives ➔');
    });

    it('renders modular mobile bottom appbar with Home, Stories, and Settings modal triggers and no dummy items', async () => {
      const res = await app.fetch(
        new Request('http://localhost/'),
        mockEnv,
        mockExecutionContext
      );

      expect(res.status).toBe(200);
      const html = await res.text();

      // Mobile appbar exists
      expect(html).toContain('cb-mobile-appbar');
      // Functional tabs: Home, Stories, Settings
      expect(html).toContain('id="tab-home"');
      expect(html).toContain('Home');
      expect(html).toContain('href="/"');
      expect(html).toContain('href="/stories"');
      expect(html).toContain('openSettingsModal');
      // Dummy items removed
      expect(html).not.toContain('aria-label="Saved"');
      expect(html).not.toContain('aria-label="Labs"');

      // Settings modal included in layout
      expect(html).toContain('id="cb-settings-modal"');
      expect(html).toContain('setThemeMode(\'light\')');
      expect(html).toContain('setThemeMode(\'dark\')');
      expect(html).toContain('setFontSize(\'sm\')');
      expect(html).toContain('setFontSize(\'md\')');
      expect(html).toContain('setFontSize(\'lg\')');
    });

    it('enforces responsive stylesheet rules: mobile nav action-less header, full measure article prose, blockquote styling, and tag wrapping', async () => {
      const res = await app.fetch(
        new Request('http://localhost/posts/figma-layout-showcase'),
        mockEnv,
        mockExecutionContext
      );

      expect(res.status).toBe(200);
      const html = await res.text();

      // Mobile top navbar covers full width and hides desktop links
      expect(html).toContain('.nav-links-desktop');
      expect(html).toContain('display: none !important');
      expect(html).toContain('overflow-x: hidden');
      expect(html).toContain('max-width: 100vw');

      // Paragraph spacing and full measure
      expect(html).toContain('margin-bottom: 1.6em');
      expect(html).toContain('.cb-reading-measure');
      expect(html).toContain('width: 100%');

      // Blockquote boxed styling matching editor preview
      expect(html).toContain('border: 2px solid var(--cb-border)');
      expect(html).toContain('border-left: 4px solid var(--cb-purple-primary)');
      expect(html).toContain('background: var(--cb-surface-elev)');

      // Tag wrapping to prevent width extension
      expect(html).toContain('flex-wrap: wrap !important');
    });
  });

  // =========================================================================
  // SECTION 6: Edge Cases & Additional Boundary Conditions
  // =========================================================================
  describe('6. Edge Cases & Boundary Conditions', () => {
    it('handles note promotion with auto-generated slug when slug is omitted in promote payload', async () => {
      await saveNote(bucket as unknown as R2Bucket, 'raw-ideas', {
        title: 'Zero-Egress Storage Patterns with Cloudflare R2',
        author: 'Isaac Flath',
        tags: ['R2'],
        content: 'Draft content without explicit slug.',
      });

      const res = await app.fetch(
        new Request('http://localhost/api/notes/raw-ideas/promote', {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({}), // empty body
        }),
        mockEnv,
        mockExecutionContext
      );

      expect(res.status).toBe(200);
      const post = (await res.json()) as any;
      expect(post.frontmatter.slug).toBe('zero-egress-storage-patterns-with-cloudflare-r2');
      expect(post.frontmatter.draft).toBe(true);
      expect(post.frontmatter.uploaded_at).toBeNull();
    });

    it('returns 404 when attempting to promote non-existent note', async () => {
      const res = await app.fetch(
        new Request('http://localhost/api/notes/ghost-note-404/promote', {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({ slug: 'ghost' }),
        }),
        mockEnv,
        mockExecutionContext
      );

      expect(res.status).toBe(404);
      const err = (await res.json()) as any;
      expect(err.error).toBe('NOT_FOUND');
    });

    it('populates authors list for dropdown via GET /api/authors', async () => {
      const res = await app.fetch(
        new Request('http://localhost/api/authors', {
          headers: authHeaders,
        }),
        mockEnv,
        mockExecutionContext
      );

      expect(res.status).toBe(200);
      const authors = (await res.json()) as any;
      expect(Array.isArray(authors)).toBe(true);
      expect(authors.some((a: any) => a.frontmatter.username === 'isaac')).toBe(true);
    });

    it('preserves original uploaded_at timestamp during updates to already-published post', async () => {
      const originalTime = '2026-08-01T12:00:00.000Z';
      await savePost(
        bucket as unknown as R2Bucket,
        'preserve-timeline-post',
        {
          frontmatter: {
            title: 'Timeline Anchor Post',
            slug: 'preserve-timeline-post',
            author: 'Isaac Flath',
            draft: false,
            uploaded_at: originalTime,
          },
          content: 'Original body.',
        },
        { force: true }
      );

      const existing = await getPost(bucket as unknown as R2Bucket, 'preserve-timeline-post');
      const hash = existing!.revision_hash!;

      const updateRes = await app.fetch(
        new Request('http://localhost/api/posts/preserve-timeline-post', {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({
            frontmatter: {
              title: 'Timeline Anchor Post (Edited)',
              slug: 'preserve-timeline-post',
              author: 'Isaac Flath',
              draft: false,
            },
            content: 'Updated content.',
            base_hash: hash,
          }),
        }),
        mockEnv,
        mockExecutionContext
      );

      expect(updateRes.status).toBe(200);
      const updated = (await updateRes.json()) as any;
      expect(updated.frontmatter.uploaded_at).toBe(originalTime);
    });

    it('integrates media asset upload (POST /api/upload) and streams from /cdn/images/*', async () => {
      const testImageBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82]); // PNG magic bytes
      const formData = new FormData();
      const blob = new Blob([testImageBytes], { type: 'image/png' });
      formData.append('file', blob, 'figma-diagram.png');

      const uploadRes = await app.fetch(
        new Request('http://localhost/api/upload', {
          method: 'POST',
          headers: {
            'Cf-Access-Authenticated-User-Email': 'isaac@chalklabs.io',
          },
          body: formData,
        }),
        mockEnv,
        mockExecutionContext
      );

      expect(uploadRes.status).toBe(201);
      const uploadData = (await uploadRes.json()) as any;
      expect(uploadData.success).toBe(true);
      expect(uploadData.url).toContain('/cdn/images/');
      expect(uploadData.key).toContain('images/');

      // Stream back from CDN endpoint with immutable cache headers
      const cdnRes = await app.fetch(
        new Request(`http://localhost${uploadData.url}`),
        mockEnv,
        mockExecutionContext
      );
      expect(cdnRes.status).toBe(200);
      expect(cdnRes.headers.get('content-type')).toBe('image/png');
      expect(cdnRes.headers.get('cache-control')).toContain('immutable');
    });
  });

  describe('7. Editorial Notes Studio, Author Management, Note Deletion & Identity Handling', () => {
    it('GET /api/me returns authenticated user identity derived from Zero Trust header', async () => {
      const res = await app.fetch(
        new Request('http://localhost/api/me', {
          headers: {
            'Cf-Access-Authenticated-User-Email': 'ogoinjasamuel@gmail.com',
          },
        }),
        mockEnv,
        mockExecutionContext
      );

      expect(res.status).toBe(200);
      const data = (await res.json()) as any;
      expect(data.email).toBe('ogoinjasamuel@gmail.com');
      expect(data.username).toBe('ogoinjasamuel');
      expect(data.name).toBe('Ogoinjasamuel');
    });

    it('GET /admin replaces admin header identity dynamically avoiding conflict with samuel@usechalkos.com', async () => {
      const res = await app.fetch(
        new Request('http://localhost/admin', {
          headers: {
            'Cf-Access-Authenticated-User-Email': 'ogoinjasamuel@gmail.com',
          },
        }),
        mockEnv,
        mockExecutionContext
      );

      expect(res.status).toBe(200);
      const html = await res.text();
      expect(html).toContain('id="auth-email" title="ogoinjasamuel@gmail.com">ogoinjasamuel<');
      expect(html).toContain('id="auth-avatar">OG<');
      expect(html).not.toContain('samuel@usechalkos.com');
    });

    it('admin studio HTML contains Note editorial workspace, Authors workspace, and note deletion controls', async () => {
      const res = await app.fetch(
        new Request('http://localhost/admin', {
          headers: {
            'Cf-Access-Authenticated-User-Email': 'ogoinjasamuel@gmail.com',
          },
        }),
        mockEnv,
        mockExecutionContext
      );

      const html = await res.text();
      // Navigation
      expect(html).toContain('id="ws-tab-authors"');
      // Full Note Studio workspace
      expect(html).toContain('id="note-editor-view"');
      expect(html).toContain('id="inp-note-editor-title"');
      expect(html).toContain('id="inp-note-editor-tags"');
      expect(html).toContain('id="inp-note-editor-pinned"');
      expect(html).toContain('id="inp-note-editor-body"');
      expect(html).toContain('id="note-preview-frame"');
      expect(html).toContain('id="note-view-rendered-body"');
      expect(html).toContain('id="btn-note-editor-delete"');
      expect(html).toContain('id="btn-note-editor-promote"');
      expect(html).toContain('id="btn-save-note-editor"');
      // Authors Workspace
      expect(html).toContain('id="authors-view"');
      expect(html).toContain('id="author-search"');
      expect(html).toContain('id="authors-grid-container"');
      expect(html).toContain('id="author-modal-overlay"');
      expect(html).toContain('id="inp-author-username"');
      expect(html).toContain('id="inp-author-name"');
      expect(html).toContain('id="inp-author-role"');
      expect(html).toContain('id="inp-author-content"');
      expect(html).toContain('id="btn-author-delete"');
    });

    it('DELETE /api/notes/:id deletes note from R2 scratchpad', async () => {
      // 1. Create a note
      const createRes = await app.fetch(
        new Request('http://localhost/api/notes/test-del-1', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Cf-Access-Authenticated-User-Email': 'ogoinjasamuel@gmail.com',
          },
          body: JSON.stringify({
            title: 'Temporary Scratchpad Note',
            tags: ['Temp'],
            pinned: false,
            content: 'Note content to be deleted',
          }),
        }),
        mockEnv,
        mockExecutionContext
      );
      expect(createRes.status).toBe(200);

      // Verify exists
      const getRes1 = await app.fetch(
        new Request('http://localhost/api/notes/test-del-1', {
          headers: {
            'Cf-Access-Authenticated-User-Email': 'ogoinjasamuel@gmail.com',
          },
        }),
        mockEnv,
        mockExecutionContext
      );
      expect(getRes1.status).toBe(200);

      // 2. Delete note
      const delRes = await app.fetch(
        new Request('http://localhost/api/notes/test-del-1', {
          method: 'DELETE',
          headers: {
            'Cf-Access-Authenticated-User-Email': 'ogoinjasamuel@gmail.com',
          },
        }),
        mockEnv,
        mockExecutionContext
      );
      expect(delRes.status).toBe(200);
      const delData = (await delRes.json()) as any;
      expect(delData.status).toBe('ok');
      expect(delData.deleted).toBe('test-del-1');

      // 3. Verify 404 after deletion
      const getRes2 = await app.fetch(
        new Request('http://localhost/api/notes/test-del-1', {
          headers: {
            'Cf-Access-Authenticated-User-Email': 'ogoinjasamuel@gmail.com',
          },
        }),
        mockEnv,
        mockExecutionContext
      );
      expect(getRes2.status).toBe(404);
    });

    it('POST and DELETE /api/authors/:username manages author profiles in R2 without RBAC restrictions', async () => {
      // 1. Create or update author
      const postAuthorRes = await app.fetch(
        new Request('http://localhost/api/authors/samuel-ogoinja', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Cf-Access-Authenticated-User-Email': 'ogoinjasamuel@gmail.com',
          },
          body: JSON.stringify({
            name: 'Samuel Ogoinja',
            role: 'Staff Writer & Systems Architect',
            bio: 'Building lightweight blog CMS on Cloudflare Workers & R2.',
            email: 'ogoinjasamuel@gmail.com',
            twitter: 'ChalkLabs',
            github: 'Chalk-Labs-dev',
            content: '## Editorial Philosophy\n\nSpeed, durability, and decentralization.',
          }),
        }),
        mockEnv,
        mockExecutionContext
      );
      expect(postAuthorRes.status).toBe(200);
      const savedAuthor = (await postAuthorRes.json()) as any;
      expect(savedAuthor.frontmatter.name).toBe('Samuel Ogoinja');
      expect(savedAuthor.frontmatter.username).toBe('samuel-ogoinja');

      // 2. Query authors list
      const listRes = await app.fetch(
        new Request('http://localhost/api/authors', {
          headers: {
            'Cf-Access-Authenticated-User-Email': 'ogoinjasamuel@gmail.com',
          },
        }),
        mockEnv,
        mockExecutionContext
      );
      expect(listRes.status).toBe(200);
      const authors = (await listRes.json()) as any[];
      expect(authors.some(a => a.frontmatter.username === 'samuel-ogoinja')).toBe(true);

      // 3. Delete author profile
      const delAuthorRes = await app.fetch(
        new Request('http://localhost/api/authors/samuel-ogoinja', {
          method: 'DELETE',
          headers: {
            'Cf-Access-Authenticated-User-Email': 'ogoinjasamuel@gmail.com',
          },
        }),
        mockEnv,
        mockExecutionContext
      );
      expect(delAuthorRes.status).toBe(200);
      const delAuthorData = (await delAuthorRes.json()) as any;
      expect(delAuthorData.status).toBe('ok');
      expect(delAuthorData.deleted).toBe('samuel-ogoinja');

      // 4. Verify 404 after deletion
      const getAuthor404 = await app.fetch(
        new Request('http://localhost/api/authors/samuel-ogoinja', {
          headers: {
            'Cf-Access-Authenticated-User-Email': 'ogoinjasamuel@gmail.com',
          },
        }),
        mockEnv,
        mockExecutionContext
      );
      expect(getAuthor404.status).toBe(404);
    });

    it('renders real image thumbnails in media library drawer and dynamic og:image in social preview card', async () => {
      const res = await app.fetch(
        new Request('http://localhost/admin', {
          headers: {
            'Cf-Access-Authenticated-User-Email': 'ogoinjasamuel@gmail.com',
          },
        }),
        mockEnv,
        mockExecutionContext
      );
      expect(res.status).toBe(200);
      const html = await res.text();

      // 1. Assert real image thumbnail rendering in media drawer
      expect(html).toContain('class="cb-media-thumb"');
      expect(html).toContain('<img src="${m.url}"');
      expect(html).toContain('cb-media-thumb-fallback');

      // 2. Assert Delete button in media actions
      expect(html).toContain('window.deleteMediaAsset');
      expect(html).toContain('Delete</button>');

      // 3. Assert embedding warning and dependency scanner
      expect(html).toContain('SPECIAL WARNING: This image is currently embedded or referenced');
      expect(html).toContain('Permanently deleting');
      expect(html).toContain('State.posts');
      expect(html).toContain('State.notes');

      // 4. Assert social media feed preview logic with real og_image
      expect(html).toContain('socialCover.style.backgroundImage = `url(\'${ogImgVal}\')`');
      expect(html).toContain('socialThumb.style.display = \'none\'');
      expect(html).toContain('background-size: cover; background-position: center; background-repeat: no-repeat;');
    });

    it('successfully handles media asset deletion from R2 storage with full dependency checking', async () => {
      // 1. Put an image into mock R2 storage
      const imageBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]); // PNG header
      await bucket.put('images/1726210000000-hero-banner.png', imageBytes, {
        httpMetadata: { contentType: 'image/png' },
      });

      // 2. Create a story referencing the image in its body and og_image
      const postPayload: PostPayload = {
        frontmatter: {
          title: 'Media Architecture at the Edge',
          slug: 'media-architecture-edge',
          author: 'Isaac',
          kicker: 'SYSTEMS ARCHITECTURE',
          thumb_style: 'var(--thumb-bg-1)',
          uploaded_at: '2026-09-13T12:00:00.000Z',
          updated_at: '2026-09-13T12:00:00.000Z',
          og_image: '/cdn/images/1726210000000-hero-banner.png',
        },
        content: '# Systems\n\n![Hero Banner](/cdn/images/1726210000000-hero-banner.png)\n\nDetailed analysis of edge caching.',
      };
      await savePost(bucket as any, 'media-architecture-edge', postPayload);

      // 3. Create a note referencing the image
      const notePayload: NotePayload = {
        title: 'Media CDN Notes',
        author: 'Isaac',
        tags: ['media', 'r2'],
        pinned: false,
        content: 'Check out the diagram at /cdn/images/1726210000000-hero-banner.png before publishing.',
      };
      await saveNote(bucket as any, 'note-media-ref', notePayload);

      // 4. Verify asset appears in GET /api/media
      const listMediaRes = await app.fetch(
        new Request('http://localhost/api/media', {
          headers: {
            'Cf-Access-Authenticated-User-Email': 'ogoinjasamuel@gmail.com',
          },
        }),
        mockEnv,
        mockExecutionContext
      );
      expect(listMediaRes.status).toBe(200);
      const mediaList = (await listMediaRes.json()) as any[];
      expect(mediaList.some(m => m.key === 'images/1726210000000-hero-banner.png')).toBe(true);

      // 5. Delete media asset via DELETE /api/media/:key
      const delMediaRes = await app.fetch(
        new Request('http://localhost/api/media/images/1726210000000-hero-banner.png', {
          method: 'DELETE',
          headers: {
            'Cf-Access-Authenticated-User-Email': 'ogoinjasamuel@gmail.com',
          },
        }),
        mockEnv,
        mockExecutionContext
      );
      expect(delMediaRes.status).toBe(200);
      const delMediaData = (await delMediaRes.json()) as any;
      expect(delMediaData.success).toBe(true);
      expect(delMediaData.deleted).toBe('images/1726210000000-hero-banner.png');

      // 6. Verify asset is no longer returned in GET /api/media
      const listAfterDel = await app.fetch(
        new Request('http://localhost/api/media', {
          headers: {
            'Cf-Access-Authenticated-User-Email': 'ogoinjasamuel@gmail.com',
          },
        }),
        mockEnv,
        mockExecutionContext
      );
      const mediaAfter = (await listAfterDel.json()) as any[];
      expect(mediaAfter.some(m => m.key === 'images/1726210000000-hero-banner.png')).toBe(false);

      // 7. Verify GET /cdn/images/1726210000000-hero-banner.png now returns 404
      const cdnRes = await app.fetch(
        new Request('http://localhost/cdn/images/1726210000000-hero-banner.png'),
        mockEnv,
        mockExecutionContext
      );
      expect(cdnRes.status).toBe(404);
    });

    it('asserts post cards (desktop, mobile, hero) link image to article and render author avatar / default purple initials', async () => {
      // 1. Create author profile with avatar
      await saveAuthor(bucket as any, 'isaac', {
        name: 'Isaac',
        avatar: '/cdn/images/isaac-avatar.png',
        role: 'Founder & Lead Architect',
      });

      // 2. Create post with author avatar
      await savePost(bucket as any, 'post-with-avatar', {
        frontmatter: {
          title: 'Post With Author Avatar',
          slug: 'post-with-avatar',
          author: 'Isaac',
          featured: true,
          draft: false,
          uploaded_at: '2099-01-01T12:00:00.000Z',
          updated_at: '2099-01-01T12:00:00.000Z',
          og_image: '/cdn/images/post-avatar-og.png',
        },
        content: 'Content with author avatar',
      });

      // 3. Create post without author avatar (Samuel Ogoinja)
      await savePost(bucket as any, 'post-default-initials', {
        frontmatter: {
          title: 'Post With Default Initials',
          slug: 'post-default-initials',
          author: 'Samuel Ogoinja',
          featured: false,
          draft: false,
          uploaded_at: '2099-01-01T11:00:00.000Z',
          updated_at: '2099-01-01T11:00:00.000Z',
          og_image: '/cdn/images/post-initials-og.png',
        },
        content: 'Content with default author initials',
      });

      // 4. Request Homepage (GET /)
      const homeRes = await app.fetch(
        new Request('http://localhost/'),
        mockEnv,
        mockExecutionContext
      );
      expect(homeRes.status).toBe(200);
      const html = await homeRes.text();

      // Assert Hero Card Image is a link to the article
      expect(html).toContain('<a href="/posts/post-with-avatar" class="hero-visual hero-visual-card"');

      // Assert Feed Desktop Card Image is a link to the article
      expect(html).toContain('<a href="/posts/post-default-initials" class="feed-card-thumb card-visual');

      // Assert Feed Mobile Card Image is a link to the article
      expect(html).toContain('<a href="/posts/post-default-initials" class="mobile-card-thumb');

      // Assert Hero Card renders author avatar image for Isaac
      expect(html).toContain('src="/cdn/images/isaac-avatar.png"');
      expect(html).toContain('class="card-author-avatar"');

      // Assert Desktop & Mobile Cards render default purple author initials ("SO") for Samuel Ogoinja
      expect(html).toContain('class="card-author-avatar-default"');
      expect(html).toContain('SO');
      expect(html).toContain('#6C29B9');

      // 5. Request Post Page with default author initials (GET /posts/post-default-initials)
      const postRes = await app.fetch(
        new Request('http://localhost/posts/post-default-initials'),
        mockEnv,
        mockExecutionContext
      );
      expect(postRes.status).toBe(200);
      const postHtml = await postRes.text();

      // Assert author-card is present and theme-responsive
      expect(postHtml).toContain('author-card');
      expect(postHtml).toContain('background: var(--cb-surface)');
      expect(postHtml).toContain('border: 2px solid var(--cb-border)');

      // Assert author-card renders initials "SO" with purple background in fallback div
      expect(postHtml).toContain('class="author-avatar-fallback"');
      expect(postHtml).toContain('SO');

      // 6. Request Post Page with avatar (GET /posts/post-with-avatar)
      const postWithAvatarRes = await app.fetch(
        new Request('http://localhost/posts/post-with-avatar'),
        mockEnv,
        mockExecutionContext
      );
      expect(postWithAvatarRes.status).toBe(200);
      const postWithAvatarHtml = await postWithAvatarRes.text();

      // Assert author-card renders avatar with onerror fallback handler and fallback div
      expect(postWithAvatarHtml).toContain('class="author-avatar"');
      expect(postWithAvatarHtml).toContain('onerror="this.style.display=\'none\'; if(this.nextElementSibling) this.nextElementSibling.style.display=\'flex\';"');
      expect(postWithAvatarHtml).toContain('class="author-avatar-fallback"');
      expect(postWithAvatarHtml).toContain('IS');
    });
  });

  // =========================================================================
  // SECTION 8: Permalink Inspector, Studio Console, Autosave, 3-Way Merge & Revision Pruning
  // =========================================================================
  describe('8. Permalink Inspector, Studio Console, Autosave, 3-Way Merge & Revision Pruning', () => {
    it('contains dedicated Permalink Configuration & Studio Console workspace in Admin HTML', async () => {
      const res = await app.fetch(
        new Request('http://localhost/admin', {
          headers: { 'Cf-Access-Authenticated-User-Email': 'isaac@thechalkboard.io' },
        }),
        mockEnv,
        mockExecutionContext
      );
      const html = await res.text();

      // Permalink configuration controls in properties dock
      expect(html).toContain('id="inp-permalink"');
      expect(html).toContain('id="canonical-url-display"');
      expect(html).toContain('id="btn-copy-permalink"');
      expect(html).toContain('id="btn-view-live"');

      // Studio Console workspace & nav tab
      expect(html).toContain('id="ws-tab-console"');
      expect(html).toContain('id="console-view"');
      expect(html).toContain('id="btn-purge-cache"');
      expect(html).toContain('id="console-collections-tbody"');
    });

    it('contains Autosave engine controls and 3-Way Intelligent Merge modal in Admin HTML', async () => {
      const res = await app.fetch(
        new Request('http://localhost/admin', {
          headers: { 'Cf-Access-Authenticated-User-Email': 'isaac@thechalkboard.io' },
        }),
        mockEnv,
        mockExecutionContext
      );
      const html = await res.text();

      // Autosave controls
      expect(html).toContain('id="telemetry-autosave"');
      expect(html).toContain('id="telemetry-autosave-status"');
      expect(html).toContain('id="btn-toggle-autosave"');
      expect(html).toContain('window.triggerAutosave');
      expect(html).toContain('window.toggleAutosave');

      // 3-Way Intelligent Merge Reconciliation controls
      expect(html).toContain('id="btn-conflict-reconcile"');
      expect(html).toContain('id="conflict-merge-modal"');
      expect(html).toContain('id="reconcile-diff-stream"');
      expect(html).toContain('id="reconciled-preview-editor"');
      expect(html).toContain('id="btn-apply-reconcile"');
      expect(html).toContain('window.applyReconciledMerge');
    });

    it('computes line diff chunks and prunes old revisions beyond retention cap while skipping identical snapshots', async () => {
      const diff = createLineDiff('Line 1\nLine 2\nLine 3', 'Line 1\nLine 2 modified\nLine 3');
      expect(diff.length).toBe(3);
      expect(diff[0].type).toBe('same');
      expect(diff[1].type).toBe('modified');
      expect(diff[2].type).toBe('same');

      // Skip identical revision snapshot
      const skipped = await archiveRevisionWithPruning(
        bucket as unknown as R2Bucket,
        'posts',
        'pruning-test',
        'Same content',
        'Same content',
        3
      );
      expect(skipped).toBeNull();

      // Create 5 distinct revisions with a cap of 3
      for (let i = 1; i <= 5; i++) {
        await archiveRevisionWithPruning(
          bucket as unknown as R2Bucket,
          'posts',
          'pruning-test',
          `Version ${i}`,
          `Version ${i + 1}`,
          3
        );
        // Ensure distinct timestamps
        await new Promise((r) => setTimeout(r, 2));
      }

      const remaining = await listRevisions(bucket as unknown as R2Bucket, 'posts', 'pruning-test');
      expect(remaining.length).toBeLessThanOrEqual(3);
      expect(MAX_REVISIONS_PER_DOCUMENT).toBe(20);
    });

    it('defaults posts permalink to /posts/:slug and exposes Studio Console collection permalink rule editor and category metadata tag', async () => {
      const res = await app.fetch(
        new Request('http://localhost/admin', {
          headers: { 'Cf-Access-Authenticated-User-Email': 'isaac@thechalkboard.io' },
        }),
        mockEnv,
        mockExecutionContext
      );
      const html = await res.text();

      expect(html).toContain('/posts/:slug');
      expect(html).toContain('/posts/untitled');
      expect(html).toContain('id="inp-category"');
      expect(html).toContain('window.resolveClientPermalink');
      expect(html).toContain('window.saveCollectionPermalink');
      expect(html).toContain('window.addNestedCollectionRule');
      expect(html).toContain('id="delete-confirm-modal"');
      expect(html).toContain('id="btn-delete-post"');
      expect(html).toContain('window.requestDeleteStory');
      expect(html).toContain('window.requestDeleteCurrentStory');
      expect(html).toContain('window.openDeleteConfirmModal');
      expect(html).toContain('id="mobile-editor-bar"');
      expect(html).toContain('id="mob-tab-props"');
      expect(html).toContain('id="mob-tab-preview"');
      expect(html).toContain('window.setMobileEditorTab');
      expect(html).toContain('id="btn-toggle-right-dock"');
      expect(html).toContain('id="site-css-preview-iframe"');
      expect(html).toContain('window.refreshSiteCssPreview');
      expect(html).toContain('function populateAuthorDropdown');
      expect(html).toContain('function ensureAuthorOptionAndSelect');
    });

    it('renders full site layout and CSS via POST /api/preview for Use Site CSS live preview', async () => {
      const res = await app.fetch(
        new Request('http://localhost/api/preview', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Cf-Access-Authenticated-User-Email': 'isaac@thechalkboard.io',
          },
          body: JSON.stringify({
            content: '# Preview Heading\n\nRendered through **actual site layout**.',
            frontmatter: {
              title: 'Live Site CSS Preview Test',
              slug: 'live-css-preview',
              author: 'Isaac',
              layout: 'post',
            },
            collection: 'posts',
            slug: 'live-css-preview',
          }),
        }),
        mockEnv,
        mockExecutionContext
      );

      expect(res.status).toBe(200);
      const data = (await res.json()) as { html: string; layout: string };
      expect(data.layout).toBe('_layouts/post.liquid');
      expect(data.html).toContain('<base href="/">');
      expect(data.html).toContain('<style>');
      expect(data.html).toContain('Live Site CSS Preview Test');
      expect(data.html).toContain('actual site layout');
    });
  });
});
