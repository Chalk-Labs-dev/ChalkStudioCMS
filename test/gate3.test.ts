import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest';
import app from '../src/index';
import { Env, PostPayload, AuthorPayload } from '../src/types';
import {
  templateRegistry,
  liquidEngine,
  renderTemplate,
  lookupTemplate,
  resolveTemplatePath,
  markdownToHtml,
} from '../src/templating';
import { savePost, saveAuthor, getPost } from '../src/storage';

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
}

describe('Phase 3 Verification Gate 3: Modular Liquid Engine, Multi-Section Home, /stories & Edge RSS', () => {
  let bucket: InMemoryR2Bucket;
  let mockEnv: Env;
  const htmlHeaders = { Accept: 'text/html' };

  beforeEach(async () => {
    bucket = new InMemoryR2Bucket();

    mockEnv = {
      BUCKET: bucket as unknown as R2Bucket,
      APP: {
        fetch: vi.fn().mockResolvedValue(new Response('OK', { status: 200 })),
      } as unknown as Fetcher,
      BLOG_TITLE: 'The Chalkboard',
      BLOG_URL: 'https://thechalkboard.io',
      DISQUS_SHORTNAME: 'thechalkboard',
      GITHUB_REPO: 'chalklabs/the-chalkboard',
      GITHUB_TOKEN: 'ghp_phase3_token_test',
    };

    // Seed test author
    await saveAuthor(
      bucket as unknown as R2Bucket,
      'isaac',
      {
        name: 'Isaac',
        role: 'Editor-in-Chief & Systems Engineer',
        bio: 'Writing about distributed systems, edge runtimes, and engineering culture at Chalk Labs.',
        twitter: 'isaac_chalk',
        github: 'isaac-edge',
        email: 'isaac@chalklabs.io',
        content: '## Editorial Manifesto\nIsaac leads architecture at Chalk Labs.',
      }
    );

    await saveAuthor(
      bucket as unknown as R2Bucket,
      'elena',
      {
        name: 'Elena Rostova',
        role: 'Staff Infrastructure Engineer',
        bio: 'Distributed databases and storage protocols.',
        twitter: 'elena_db',
        github: 'elena-systems',
        email: 'elena@chalklabs.io',
      }
    );
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  // ---------------------------------------------------------------------------
  // 1. Virtual Filesystem Adapter & Template Registry
  // ---------------------------------------------------------------------------
  describe('1. Virtual Filesystem Adapter (templateRegistry)', () => {
    it('registers all required layouts, partials, and syndication templates in memory', () => {
      // Required Layouts
      expect(templateRegistry['_layouts/default.liquid']).toBeDefined();
      expect(templateRegistry['_layouts/home.liquid']).toBeDefined();
      expect(templateRegistry['_layouts/stories.liquid']).toBeDefined();
      expect(templateRegistry['_layouts/post.liquid']).toBeDefined();
      expect(templateRegistry['_layouts/page.liquid']).toBeDefined();
      expect(templateRegistry['_layouts/author.liquid']).toBeDefined();

      // Required Partials
      expect(templateRegistry['_includes/hero-card.liquid']).toBeDefined();
      expect(templateRegistry['_includes/feed.liquid']).toBeDefined();
      expect(templateRegistry['_includes/post-card-desktop.liquid']).toBeDefined();
      expect(templateRegistry['_includes/post-card-mobile.liquid']).toBeDefined();
      expect(templateRegistry['_includes/author-card.liquid']).toBeDefined();
      expect(templateRegistry['_includes/seo-meta.liquid']).toBeDefined();
      expect(templateRegistry['_includes/post-meta.liquid']).toBeDefined();
      expect(templateRegistry['_includes/disqus.liquid']).toBeDefined();
      expect(templateRegistry['_includes/echothread.liquid']).toBeDefined();
      expect(templateRegistry['_includes/comments.liquid']).toBeDefined();

      // Syndication Template
      expect(templateRegistry['templates/feed.xml.liquid']).toBeDefined();
      expect(templateRegistry['feed.xml.liquid']).toBeDefined();
    });

    it('resolves templates regardless of path prefix or extension format', () => {
      expect(lookupTemplate('_layouts/default.liquid')).toBeDefined();
      expect(lookupTemplate('_layouts/default')).toBeDefined();
      expect(lookupTemplate('./_layouts/default.liquid')).toBeDefined();
      expect(lookupTemplate('/_layouts/default.liquid')).toBeDefined();
      expect(lookupTemplate('templates/feed.xml.liquid')).toBeDefined();
      expect(lookupTemplate('feed.xml.liquid')).toBeDefined();
      expect(lookupTemplate('_includes/hero-card')).toBeDefined();
      expect(lookupTemplate('non-existent-template.liquid')).toBeUndefined();
    });

    it('liquidEngine compiles templates directly in memory with zero Node fs calls', async () => {
      const output = await liquidEngine.parseAndRender(
        'Hello {{ name }} from {{ site.title }}!',
        {
          name: 'Reader',
          site: { title: 'The Chalkboard' },
        }
      );
      expect(output).toBe('Hello Reader from The Chalkboard!');
    });

    it('throws expected error when attempting to render non-existent template', async () => {
      await expect(
        renderTemplate('non-existent-template.liquid', {})
      ).rejects.toThrow(/(Virtual template not found|Failed to lookup)/);
    });
  });

  // ---------------------------------------------------------------------------
  // 2. Homepage Partitioning & Constraints (Hero + 6 Feed Items)
  // ---------------------------------------------------------------------------
  describe('2. Homepage Partitioning (GET /)', () => {
    it('Verification Gate 3: Renders homepage with 1 featured_post and 6 feed_posts', async () => {
      // Create 10 live posts
      for (let i = 1; i <= 10; i++) {
        await savePost(
          bucket as unknown as R2Bucket,
          `post-${i}`,
          {
            frontmatter: {
              title: `Article ${i}`,
              author: 'Isaac',
              kicker: `CATEGORY • POST ${i}`,
              excerpt: `Summary excerpt for article number ${i}.`,
              featured: i === 3, // Article 3 explicitly flagged as featured
              draft: false,
              tags: ['edge', 'cloud'],
            },
            content: `Narrative body of post ${i}.`,
          }
        );
      }

      const res = await app.request('/', { headers: htmlHeaders }, mockEnv);
      expect(res.status).toBe(200);
      expect(res.headers.get('Content-Type')).toContain('text/html');

      const html = await res.text();

      // Featured Hero Slot
      expect(html).toContain('hero-card');
      expect(html).toContain('Article 3'); // Featured post
      expect(html).toContain('/posts/post-3');

      // Feed Section contains subsequent posts
      expect(html).toContain('Latest Dispatches');
      expect(html).toContain('CURATED EXPLAINERS');
      expect(html).toContain('View All Dispatches ➔');
      expect(html).toContain('More Dispatches & Deep Dives ➔');

      // Assert homepage contains at most 6 feed items (never infinite scroller)
      // Article 3 is the hero. Out of remaining 9 posts, exactly 6 are rendered.
      const desktopCards = html.match(/class="cb-card cb-card-desktop/g) || [];
      expect(desktopCards.length).toBe(6);

      // Verify link to full stories archive
      expect(html).toContain('href="/stories"');
    });

    it('falls back to latest post as hero when none has featured: true', async () => {
      for (let i = 1; i <= 4; i++) {
        await savePost(
          bucket as unknown as R2Bucket,
          `dispatch-${i}`,
          {
            frontmatter: {
              title: `Dispatch Number ${i}`,
              author: 'Isaac',
              draft: false,
              featured: false, // None explicitly featured
            },
            content: `Content of dispatch ${i}`,
          }
        );
      }

      const res = await app.request('/', { headers: htmlHeaders }, mockEnv);
      expect(res.status).toBe(200);

      const html = await res.text();
      // Hero slot exists and features the most recent post (Dispatch Number 4)
      expect(html).toContain('hero-card');
      expect(html).toContain('Dispatch Number 4');

      // Remaining 3 dispatches are in the feed
      const desktopCards = html.match(/class="cb-card cb-card-desktop/g) || [];
      expect(desktopCards.length).toBe(3);
    });

    it('never includes draft posts on the homepage', async () => {
      await savePost(
        bucket as unknown as R2Bucket,
        'draft-post',
        {
          frontmatter: {
            title: 'Top Secret Unreleased Architecture',
            author: 'Isaac',
            draft: true, // Draft!
          },
          content: 'Should never appear publicly.',
        }
      );

      await savePost(
        bucket as unknown as R2Bucket,
        'published-post',
        {
          frontmatter: {
            title: 'Published Public Dispatch',
            author: 'Isaac',
            draft: false,
          },
          content: 'Publicly visible content.',
        }
      );

      const res = await app.request('/', { headers: htmlHeaders }, mockEnv);
      const html = await res.text();

      expect(html).not.toContain('Top Secret Unreleased Architecture');
      expect(html).toContain('Published Public Dispatch');
    });

    it('handles empty bucket gracefully with zero runtime errors', async () => {
      const res = await app.request('/', { headers: htmlHeaders }, mockEnv);
      expect(res.status).toBe(200);
      const html = await res.text();
      expect(html).toContain('The Chalkboard');
      expect(html).toContain('No stories found in this section.');
    });
  });

  // ---------------------------------------------------------------------------
  // 3. Full Catalog Archive Feed (GET /stories)
  // ---------------------------------------------------------------------------
  describe('3. Full Catalog Archive (GET /stories)', () => {
    it('Verification Gate 3: Renders complete catalog of published stories', async () => {
      for (let i = 1; i <= 9; i++) {
        await savePost(
          bucket as unknown as R2Bucket,
          `archive-post-${i}`,
          {
            frontmatter: {
              title: `Archive Dispatch ${i}`,
              author: 'Elena',
              draft: false,
            },
            content: `Archive narrative text ${i}.`,
          }
        );
      }

      // Also create 2 drafts
      await savePost(
        bucket as unknown as R2Bucket,
        'archive-draft',
        {
          frontmatter: {
            title: 'Hidden Draft Post',
            author: 'Elena',
            draft: true,
          },
          content: 'Draft content.',
        }
      );

      const res = await app.request('/stories', {}, mockEnv);
      expect(res.status).toBe(200);
      expect(res.headers.get('Content-Type')).toContain('text/html');

      const html = await res.text();
      expect(html).toContain('All Dispatches & Stories');
      expect(html).toContain('ARCHIVE');

      // All 9 published posts must be present (no 6-item cap on /stories)
      const desktopCards = html.match(/class="cb-card cb-card-desktop/g) || [];
      expect(desktopCards.length).toBe(9);

      // Draft must NOT be present
      expect(html).not.toContain('Hidden Draft Post');
    });
  });

  // ---------------------------------------------------------------------------
  // 4. Full Article SSR View (GET /posts/:slug)
  // ---------------------------------------------------------------------------
  describe('4. Full Article SSR View (GET /posts/:slug)', () => {
    it('Verification Gate 3: Renders full article view with timeline metadata and Disqus hook', async () => {
      await savePost(
        bucket as unknown as R2Bucket,
        'building-at-the-edge-r2',
        {
          frontmatter: {
            title: 'Building at the Edge: Zero-Egress Storage with Cloudflare R2',
            author: 'Isaac',
            kicker: 'TECH ARCHITECTURE • SEP 09, 2026',
            excerpt: 'How modern media architectures eliminate cloud provider egress tax.',
            draft: false,
            tags: ['Cloudflare', 'EdgeWorkers', 'R2Storage'],
            enable_comments: true,
            og_image: '/cdn/images/edge-diagram.webp',
          },
          content: `## The Zero-Egress Revolution\nCloudflare R2 completely rewrites cloud unit economics.\n\n| Feature | AWS S3 | Cloudflare R2 |\n| --- | --- | --- |\n| Egress Fee | $0.09/GB | $0.00/GB |\n\n> "Storage without tax transforms publication pipelines."\n\n- Zero egress\n- S3 API compatibility`,
        }
      );

      const res = await app.request('/posts/building-at-the-edge-r2', {}, mockEnv);
      expect(res.status).toBe(200);
      expect(res.headers.get('Content-Type')).toContain('text/html');

      const html = await res.text();

      // Title & Excerpt
      expect(html).toContain('Building at the Edge: Zero-Egress Storage with Cloudflare R2');
      expect(html).toContain('How modern media architectures eliminate cloud provider egress tax.');
      expect(html).toContain('TECH ARCHITECTURE • SEP 09, 2026');

      // Reading Measure & Layout
      expect(html).toContain('cb-reading-measure');

      // Timeline Metadata & Tags
      expect(html).toContain('meta-date');
      expect(html).toContain('#CLOUDFLARE');
      expect(html).toContain('#EDGEWORKERS');
      expect(html).toContain('#R2STORAGE');

      // Author Card Integration
      expect(html).toContain('author-card');
      expect(html).toContain('Isaac');
      expect(html).toContain('Editor-in-Chief & Systems Engineer');

      // Markdown Rendering: Headings, Tables, Blockquotes, Lists
      expect(html).toContain('<h2>The Zero-Egress Revolution</h2>');
      expect(html).toContain('cb-preview-table');
      expect(html).toContain('Egress Fee');
      expect(html).toContain('$0.00/GB');
      expect(html).toContain('<blockquote><p>"Storage without tax transforms publication pipelines."</p></blockquote>');
      expect(html).toContain('<li>Zero egress</li>');

      // Disqus Comment Hook (Fallback)
      expect(html).toContain('id="disqus_thread"');
      expect(html).toContain('thechalkboard.disqus.com/embed.js');
      expect(html).toContain("this.page.identifier = 'building-at-the-edge-r2'");
    });

    it('Verification Gate 3: Renders full article view with EchoThread comments when ECHOTHREAD_API_KEY is configured', async () => {
      await savePost(
        bucket as unknown as R2Bucket,
        'echothread-article',
        {
          frontmatter: {
            title: 'Discussing Systems on The Chalkboard',
            author: 'Isaac',
            draft: false,
            uploaded_at: '2026-09-12T12:00:00.000Z',
            enable_comments: true,
          },
          content: 'Let us know your thoughts in the EchoThread discussion below.',
        }
      );

      const echoEnv: Env = {
        ...mockEnv,
        ECHOTHREAD_SHORTNAME: 'thechalkboard',
        ECHOTHREAD_API_KEY: 'VWSqkitwuvlNRw1cHEwvm_TcDbqZd58lwvAozV0k41c',
      };
      const res = await app.request('/posts/echothread-article', {}, echoEnv);
      expect(res.status).toBe(200);
      const html = await res.text();

      // EchoThread Comment Hook
      expect(html).toContain('id="echothread"');
      expect(html).toContain('data-shortname="thechalkboard"');
      expect(html).toContain('data-api-key="VWSqkitwuvlNRw1cHEwvm_TcDbqZd58lwvAozV0k41c"');
      expect(html).toContain('data-lang="en"');
      expect(html).toContain('data-theme="#f8fafc"');
      expect(html).toContain('data-accent-color="#6c29b9"');
      expect(html).toContain('data-auth-button-style="icons"');
      expect(html).toContain('https://cdn.echothread.io/widget.js');
      expect(html).not.toContain('id="disqus_thread"');
    });

    it('Verification Gate 3: Omits comment section when enable_comments is false', async () => {
      await savePost(
        bucket as unknown as R2Bucket,
        'no-comments-post',
        {
          frontmatter: {
            title: 'Article Without Comments',
            author: 'Isaac',
            draft: false,
            uploaded_at: '2026-09-01T12:00:00.000Z',
            enable_comments: false,
          },
          content: 'No discussion enabled on this announcement.',
        }
      );

      const res = await app.request('/posts/no-comments-post', {}, mockEnv);
      expect(res.status).toBe(200);
      const html = await res.text();
      expect(html).not.toContain('id="echothread"');
      expect(html).not.toContain('id="disqus_thread"');
      expect(html).not.toContain('class="post-comments"');
    });

    it('returns 404 on non-existent article slug', async () => {
      const res = await app.request('/posts/non-existent-article-slug', {}, mockEnv);
      expect(res.status).toBe(404);
      const text = await res.text();
      expect(text).toContain('Not Found');
    });

    it('returns 404 on draft article (unreleased)', async () => {
      await savePost(
        bucket as unknown as R2Bucket,
        'unreleased-draft',
        {
          frontmatter: {
            title: 'Unreleased Draft',
            author: 'Isaac',
            draft: true,
          },
          content: 'Draft content.',
        }
      );

      const res = await app.request('/posts/unreleased-draft', {}, mockEnv);
      expect(res.status).toBe(404);
    });

    it('renders gracefully when author profile is missing in R2 authors collection', async () => {
      await savePost(
        bucket as unknown as R2Bucket,
        'guest-post',
        {
          frontmatter: {
            title: 'Guest Contributor Post',
            author: 'Guest Writer',
            draft: false,
          },
          content: 'Guest article prose.',
        }
      );

      const res = await app.request('/posts/guest-post', {}, mockEnv);
      expect(res.status).toBe(200);
      const html = await res.text();
      expect(html).toContain('Guest Contributor Post');
      expect(html).toContain('Guest Writer');
    });
  });

  // ---------------------------------------------------------------------------
  // 5. Author Profile Hub (GET /authors/:username)
  // ---------------------------------------------------------------------------
  describe('5. Author Profile Hub (GET /authors/:username)', () => {
    it('Verification Gate 3: Renders author profile hero and author filtered post list', async () => {
      // 2 posts by Isaac
      await savePost(
        bucket as unknown as R2Bucket,
        'isaac-post-1',
        {
          frontmatter: {
            title: 'Isolate Memory Footprints',
            author: 'Isaac',
            draft: false,
          },
          content: 'Benchmark analysis.',
        }
      );

      await savePost(
        bucket as unknown as R2Bucket,
        'isaac-post-2',
        {
          frontmatter: {
            title: 'Zero Cold Start Edge Functions',
            author: 'Isaac',
            draft: false,
          },
          content: 'Cold start optimization.',
        }
      );

      // 1 post by Elena
      await savePost(
        bucket as unknown as R2Bucket,
        'elena-post-1',
        {
          frontmatter: {
            title: 'Consistent Hashing in Edge Caching',
            author: 'Elena Rostova',
            draft: false,
          },
          content: 'Storage mechanics.',
        }
      );

      const res = await app.request('/authors/isaac', {}, mockEnv);
      expect(res.status).toBe(200);

      const html = await res.text();
      expect(html).toContain('Isaac');
      expect(html).toContain('Editor-in-Chief & Systems Engineer');
      expect(html).toContain('Writing about distributed systems');
      expect(html).toContain('Articles by Isaac');

      // Must contain Isaac's 2 posts
      expect(html).toContain('Isolate Memory Footprints');
      expect(html).toContain('Zero Cold Start Edge Functions');

      // Must NOT contain Elena's post
      expect(html).not.toContain('Consistent Hashing in Edge Caching');
    });

    it('returns 404 for non-existent author', async () => {
      const res = await app.request('/authors/unknown-author', {}, mockEnv);
      expect(res.status).toBe(404);
      const text = await res.text();
      expect(text).toContain('Not Found');
    });
  });

  // ---------------------------------------------------------------------------
  // 6. RSS 2.0 XML Syndication (GET /feed.xml)
  // ---------------------------------------------------------------------------
  describe('6. RSS 2.0 Syndication (GET /feed.xml)', () => {
    it('Verification Gate 3: Returns valid RSS 2.0 XML with application/xml header', async () => {
      await savePost(
        bucket as unknown as R2Bucket,
        'rss-post-1',
        {
          frontmatter: {
            title: 'Edge Compute Frontiers & Cloud Economics',
            author: 'Isaac',
            excerpt: 'An analysis of sub-50ms compute runtimes.',
            draft: false,
          },
          content: 'Full article body here.',
        }
      );

      const res = await app.request('/feed.xml', {}, mockEnv);
      expect(res.status).toBe(200);

      const contentType = res.headers.get('Content-Type');
      expect(contentType).toMatch(/application\/xml/);

      const xml = await res.text();
      expect(xml).toContain('<?xml version="1.0" encoding="UTF-8"?>');
      expect(xml).toContain('<rss version="2.0"');
      expect(xml).toContain('<channel>');
      expect(xml).toContain('<title>The Chalkboard</title>');
      expect(xml).toContain('<link>https://thechalkboard.io</link>');

      // Post Item
      expect(xml).toContain('<item>');
      expect(xml).toContain('<title>Edge Compute Frontiers &amp; Cloud Economics</title>');
      expect(xml).toContain('<link>https://thechalkboard.io/posts/rss-post-1</link>');
      expect(xml).toContain('<guid isPermaLink="true">https://thechalkboard.io/posts/rss-post-1</guid>');
      expect(xml).toContain('<author>Isaac</author>');
      expect(xml).toContain('<pubDate>');
    });

    it('excludes draft posts from RSS 2.0 feed', async () => {
      await savePost(
        bucket as unknown as R2Bucket,
        'rss-draft',
        {
          frontmatter: {
            title: 'Hidden Draft RSS Article',
            author: 'Isaac',
            draft: true,
          },
          content: 'Draft content.',
        }
      );

      const res = await app.request('/feed.xml', {}, mockEnv);
      const xml = await res.text();
      expect(xml).not.toContain('Hidden Draft RSS Article');
    });
  });

  // ---------------------------------------------------------------------------
  // 7. Edge Cases, Boundary Testing & Special Characters
  // ---------------------------------------------------------------------------
  describe('7. Edge Cases & Boundary Conditions', () => {
    it('handles tag filtering archive route (GET /tags/:tag)', async () => {
      await savePost(
        bucket as unknown as R2Bucket,
        'tagged-post',
        {
          frontmatter: {
            title: 'Tagged With Cloudflare',
            author: 'Isaac',
            draft: false,
            tags: ['cloudflare', 'workers'],
          },
          content: 'Content about Cloudflare.',
        }
      );

      const res = await app.request('/tags/cloudflare', {}, mockEnv);
      expect(res.status).toBe(200);
      const html = await res.text();
      expect(html).toContain('Tagged With Cloudflare');
    });

    it('handles posts with Unicode characters and emojis cleanly in SSR and RSS', async () => {
      await savePost(
        bucket as unknown as R2Bucket,
        'unicode-post',
        {
          frontmatter: {
            title: '🚀 High Velocity Edge: ゼロ遅延の世界へ',
            author: 'Isaac ⚡',
            excerpt: 'Japanese unicode and emojis: ⚡ 🚀 💻',
            draft: false,
          },
          content: '### こんにちは世界\nUnicode body text with emojis: 🎉',
        }
      );

      // Verify HTML SSR
      const postRes = await app.request('/posts/unicode-post', {}, mockEnv);
      expect(postRes.status).toBe(200);
      const postHtml = await postRes.text();
      expect(postHtml).toContain('🚀 High Velocity Edge: ゼロ遅延の世界へ');
      expect(postHtml).toContain('<h3>こんにちは世界</h3>');

      // Verify RSS XML Escaping
      const rssRes = await app.request('/feed.xml', {}, mockEnv);
      expect(rssRes.status).toBe(200);
      const rssXml = await rssRes.text();
      expect(rssXml).toContain('🚀 High Velocity Edge: ゼロ遅延の世界へ');
    });

    it('handles posts with missing optional frontmatter fields without throwing', async () => {
      await savePost(
        bucket as unknown as R2Bucket,
        'minimal-post',
        {
          frontmatter: {
            title: 'Minimal Fields Post',
            author: 'Isaac',
            draft: false,
            // kicker, excerpt, tags, og_image omitted
          },
          content: 'Just a paragraph of body text.',
        }
      );

      const res = await app.request('/posts/minimal-post', {}, mockEnv);
      expect(res.status).toBe(200);
      const html = await res.text();
      expect(html).toContain('Minimal Fields Post');
    });

    it('markdownToHtml parser handles inline markdown, code blocks, tables, and blockquotes', () => {
      const md = `# Title\n\nParagraph with **bold**, *italic*, \`inline_code\`, and [Link](https://example.com).\n\n> Blockquote text\n\n- Item 1\n- Item 2\n\n| Header A | Header B |\n| --- | --- |\n| Cell 1 | Cell 2 |\n\n\`\`\`ts\nconst x: number = 42;\n\`\`\``;
      const html = markdownToHtml(md);

      expect(html).toContain('<h1>Title</h1>');
      expect(html).toContain('<strong>bold</strong>');
      expect(html).toContain('<em>italic</em>');
      expect(html).toContain('<code>inline_code</code>');
      expect(html).toContain('<a href="https://example.com">Link</a>');
      expect(html).toContain('<blockquote><p>Blockquote text</p></blockquote>');
      expect(html).toContain('<li>Item 1</li>');
      expect(html).toContain('<li>Item 2</li>');
      expect(html).toContain('<table class="cb-preview-table">');
      expect(html).toContain('<th>Header A</th>');
      expect(html).toContain('<td>Cell 1</td>');
      expect(html).toContain('<pre><code class="language-ts">const x: number = 42;</code></pre>');
    });

    it('markdownToHtml correctly parses images, ordered lists, strikethrough, and multi-line blockquotes', () => {
      const md = `![Architecture Overview](/cdn/images/edge-arch.webp)\n\n1. First step in workflow\n2. Second step in workflow\n\n~~Outdated info~~\n\n> First quote line\n> Second quote line`;
      const html = markdownToHtml(md);

      // Verify image tag with class and loading attribute
      expect(html).toContain('<img src="/cdn/images/edge-arch.webp" alt="Architecture Overview"');
      expect(html).toContain('class="cb-post-img"');
      expect(html).not.toContain('!<a href');

      // Verify ordered list
      expect(html).toContain('<ol>');
      expect(html).toContain('<li>First step in workflow</li>');
      expect(html).toContain('<li>Second step in workflow</li>');
      expect(html).toContain('</ol>');

      // Verify strikethrough
      expect(html).toContain('<del>Outdated info</del>');

      // Verify multi-line blockquote merged into single blockquote tag
      const blockquoteMatches = html.match(/<blockquote/g) || [];
      expect(blockquoteMatches.length).toBe(1);
      expect(html).toContain('First quote line<br>Second quote line');
    });

    it('markdownToHtml preserves snake_case identifiers without turning into italics', () => {
      const md = `The storage layer relies on uploaded_at and base_hash to detect conflict with remote_author.`;
      const html = markdownToHtml(md);

      expect(html).toContain('uploaded_at');
      expect(html).toContain('base_hash');
      expect(html).toContain('remote_author');
      expect(html).not.toContain('uploaded<em>at</em>');
      expect(html).not.toContain('base<em>hash</em>');
    });

    it('resolves author by full name when post author string does not match username filename directly', async () => {
      // Author Elena has username "elena" in authors/elena.md and name "Elena Rostova"
      await savePost(
        bucket as unknown as R2Bucket,
        'elena-named-article',
        {
          frontmatter: {
            title: 'Deep Dive on Consensus Protocols',
            author: 'Elena Rostova', // Full name, not username
            draft: false,
          },
          content: 'Protocol breakdown.',
        }
      );

      const res = await app.request('/posts/elena-named-article', {}, mockEnv);
      expect(res.status).toBe(200);

      const html = await res.text();
      // Should find Elena's author profile and display her actual role and bio
      expect(html).toContain('Elena Rostova');
      expect(html).toContain('Staff Infrastructure Engineer');
      expect(html).toContain('Distributed databases and storage protocols.');
      expect(html).toContain('/authors/elena');
    });

    it('resolves author profile routes by URL-encoded full name or username', async () => {
      // /authors/Elena%20Rostova resolves to Elena's profile
      const resName = await app.request('/authors/Elena%20Rostova', {}, mockEnv);
      expect(resName.status).toBe(200);
      const htmlName = await resName.text();
      expect(htmlName).toContain('Elena Rostova');
      expect(htmlName).toContain('Staff Infrastructure Engineer');
      expect(htmlName).toContain('author-card-hero');

      // /authors/elena resolves to Elena's profile
      const resUsername = await app.request('/authors/elena', {}, mockEnv);
      expect(resUsername.status).toBe(200);
      const htmlUsername = await resUsername.text();
      expect(htmlUsername).toContain('Elena Rostova');
    });

    it('attaches Cache-Control headers across all public reader endpoints for Cloudflare edge caching', async () => {
      await savePost(
        bucket as unknown as R2Bucket,
        'cache-header-post',
        {
          frontmatter: {
            title: 'Edge Cache Headers Post',
            author: 'Isaac',
            draft: false,
          },
          content: 'Post verifying Cache-Control headers.',
        }
      );

      const endpoints = [
        '/',
        '/stories',
        '/posts/cache-header-post',
        '/authors/isaac',
        '/feed.xml',
      ];

      for (const endpoint of endpoints) {
        const res = await app.request(endpoint, {}, mockEnv);
        expect(res.status).toBe(200);
        const cacheControl = res.headers.get('Cache-Control');
        expect(cacheControl).toBeDefined();
        expect(cacheControl).toContain('public');
        expect(cacheControl).toContain('max-age=');
      }
    });

    it('sorts reader feed by publication date (uploaded_at) so editing an old post does not bump it ahead of newer posts', async () => {
      // Older post published on 2026-09-01
      await savePost(
        bucket as unknown as R2Bucket,
        'older-post',
        {
          frontmatter: {
            title: 'Older Post From September 1',
            author: 'Isaac',
            uploaded_at: '2026-09-01T10:00:00.000Z',
            updated_at: '2026-09-12T15:00:00.000Z', // Edited later!
            draft: false,
          },
          content: 'Older content edited today.',
        }
      );

      // Newer post published on 2026-09-10
      await savePost(
        bucket as unknown as R2Bucket,
        'newer-post',
        {
          frontmatter: {
            title: 'Newer Post From September 10',
            author: 'Isaac',
            uploaded_at: '2026-09-10T10:00:00.000Z',
            updated_at: '2026-09-10T10:00:00.000Z',
            draft: false,
          },
          content: 'Newer content.',
        }
      );

      // Request /stories full catalog
      const res = await app.request('/stories', {}, mockEnv);
      expect(res.status).toBe(200);
      const html = await res.text();

      const newerIndex = html.indexOf('Newer Post From September 10');
      const olderIndex = html.indexOf('Older Post From September 1');
      expect(newerIndex).toBeGreaterThan(-1);
      expect(olderIndex).toBeGreaterThan(-1);
      // Newer post must appear BEFORE older post
      expect(newerIndex).toBeLessThan(olderIndex);
    });

    it('supports content negotiation on root endpoint returning JSON platform metadata when requested', async () => {
      // With format=json query parameter
      const resQuery = await app.request('/?format=json', {}, mockEnv);
      expect(resQuery.status).toBe(200);
      const jsonQuery = await resQuery.json() as any;
      expect(jsonQuery.name).toBe('The Chalkboard');
      expect(jsonQuery.bucket_bound).toBe(true);

      // With Accept: application/json header
      const resHeader = await app.request('/', { headers: { Accept: 'application/json' } }, mockEnv);
      expect(resHeader.status).toBe(200);
      const jsonHeader = await resHeader.json() as any;
      expect(jsonHeader.status).toBe('Phase 1 Initialized');

      // Standard request without Accept or format returns HTML SSR
      const resHtml = await app.request('/', {}, mockEnv);
      expect(resHtml.status).toBe(200);
      expect(resHtml.headers.get('Content-Type')).toContain('text/html');
    });

    it('renders _layouts/page.liquid standalone page template cleanly', async () => {
      const html = await renderTemplate('_layouts/page.liquid', {
        site: { title: 'The Chalkboard', url: 'https://thechalkboard.io' },
        title: 'About The Chalkboard',
        content: '<p>A publication platform built for Cloudflare Workers.</p>',
      });

      expect(html).toContain('About The Chalkboard');
      expect(html).toContain('A publication platform built for Cloudflare Workers.');
      expect(html).toContain('page-container');
    });

    it('includes Dublin Core dc:creator and atom:link in RSS 2.0 feed', async () => {
      await savePost(
        bucket as unknown as R2Bucket,
        'dc-post',
        {
          frontmatter: {
            title: 'Syndication Standards Article',
            author: 'Isaac',
            draft: false,
          },
          content: 'Syndication content.',
        }
      );

      const res = await app.request('/feed.xml', {}, mockEnv);
      const xml = await res.text();

      expect(xml).toContain('xmlns:dc="http://purl.org/dc/elements/1.1/"');
      expect(xml).toContain('<dc:creator>Isaac</dc:creator>');
      expect(xml).toContain('<author>Isaac</author>');
    });

    it('renders both desktop and mobile card wireframes in the feed', async () => {
      await savePost(
        bucket as unknown as R2Bucket,
        'card-wireframe-post',
        {
          frontmatter: {
            title: 'Card Wireframe Dual View Test',
            author: 'Isaac',
            draft: false,
          },
          content: 'Dual wireframe content.',
        }
      );

      const res = await app.request('/stories', {}, mockEnv);
      const html = await res.text();

      expect(html).toContain('cb-card-desktop');
      expect(html).toContain('cb-card-mobile');
    });
  });
});
