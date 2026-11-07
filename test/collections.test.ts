import { describe, it, expect, beforeEach, afterAll } from 'vitest';
import { createChalkStudioApp } from '../src/app';
import { FsStorageAdapter } from '../src/storage/adapters/fs';
import { MemoryCacheAdapter } from '../src/cache/adapters/memory';
import {
  resolveDocumentPermalink,
  normalizePath,
  slugify,
} from '../src/routing/permalinks';
import {
  getEffectiveCollections,
  isValidCollection,
  ChalkStudioConfig,
  getDefaultConfig,
} from '../src/config';
import fs from 'node:fs';
import path from 'node:path';

describe('Config-Driven Collections & Permalink Engine', () => {
  const tmpContentDir = path.resolve('.tmp-collections-test');
  const authHeaders = {
    'Cf-Access-Authenticated-User-Email': 'editor@chalkstudio.local',
  };

  beforeEach(() => {
    if (fs.existsSync(tmpContentDir)) {
      fs.rmSync(tmpContentDir, { recursive: true, force: true });
    }
    fs.mkdirSync(tmpContentDir, { recursive: true });
  });

  afterAll(() => {
    if (fs.existsSync(tmpContentDir)) {
      fs.rmSync(tmpContentDir, { recursive: true, force: true });
    }
  });

  describe('1. Permalink Resolution Engine', () => {
    it('normalizes paths removing duplicate slashes and trailing slashes', () => {
      expect(normalizePath('///novels//chapter-1///')).toBe('/novels/chapter-1');
      expect(normalizePath('posts/')).toBe('/posts');
      expect(normalizePath('')).toBe('/');
      expect(normalizePath('/')).toBe('/');
    });

    it('slugifies arbitrary titles and strings', () => {
      expect(slugify('Volume 14: The Black Guild!')).toBe('volume-14-the-black-guild');
      expect(slugify('Café & Résumé')).toBe('cafe-resume');
    });

    it('resolves standard /posts/:slug permalink', () => {
      const url = resolveDocumentPermalink('posts', 'first-dispatch', {
        title: 'First Dispatch',
      });
      expect(url).toBe('/posts/first-dispatch');
    });

    it('resolves collection wildcard root inheritance (/<collection>/* -> /<collection>/:slug)', () => {
      const colConfig = { permalink: '/novels/*' };
      const topLevelUrl = resolveDocumentPermalink('novels', 'black-guild', {}, colConfig);
      expect(topLevelUrl).toBe('/novels/black-guild');

      const nestedUrl = resolveDocumentPermalink('novels', 'black-guild/v14-c8', {}, colConfig);
      expect(nestedUrl).toBe('/novels/black-guild/v14-c8');
    });

    it('resolves non-slash flat templates like /novels/{:novel}-{:chapter}', () => {
      const colConfig = { permalink: '/novels/{:novel}-{:chapter}' };
      const url = resolveDocumentPermalink(
        'novels',
        'ch8',
        { novel: 'black-guild', chapter: 'v14-c8' },
        colConfig
      );
      expect(url).toBe('/novels/black-guild-v14-c8');
    });

    it('resolves hierarchical parent/slug patterns', () => {
      const colConfig = { permalink: '/novels/:parent/:subslug' };
      const url = resolveDocumentPermalink(
        'novels',
        'reincarnated-slime/chapter-1',
        {},
        colConfig
      );
      expect(url).toBe('/novels/reincarnated-slime/chapter-1');
    });

    it('respects frontmatter absolute permalink override', () => {
      const url = resolveDocumentPermalink('novels', 'ch8', {
        permalink: '/canon/novels/special-edition-c8',
      });
      expect(url).toBe('/canon/novels/special-edition-c8');
    });

    it('respects frontmatter relative permalink override prefixed with collection base', () => {
      const url = resolveDocumentPermalink('novels', 'ch8', {
        permalink: 'specials/black-guild-c8',
      });
      expect(url).toBe('/novels/specials/black-guild-c8');
    });
  });

  describe('2. Collection Configuration Validation & Effective Collections', () => {
    it('always considers posts valid even with no custom collections declared', () => {
      const emptyConfig = getDefaultConfig();
      expect(isValidCollection('posts', emptyConfig)).toBe(true);
      expect(isValidCollection('novels', emptyConfig)).toBe(false);
      expect(isValidCollection('', emptyConfig)).toBe(false);

      const effective = getEffectiveCollections(emptyConfig);
      expect(Object.keys(effective)).toEqual(['posts']);
      expect(effective.posts.permalink).toBe('/posts/:slug');
      expect(effective.posts.output).toBe(true);
    });

    it('correctly registers declared collections from config', () => {
      const customConfig: ChalkStudioConfig = {
        ...getDefaultConfig(),
        collections: {
          novels: {
            title: 'Light Novels',
            permalink: '/novels/:slug',
            layout: 'novel',
            output: true,
          },
          lore: {
            title: 'World Lore',
            output: false,
          },
        },
      };

      expect(isValidCollection('posts', customConfig)).toBe(true);
      expect(isValidCollection('novels', customConfig)).toBe(true);
      expect(isValidCollection('lore', customConfig)).toBe(true);
      expect(isValidCollection('docs', customConfig)).toBe(false);

      const effective = getEffectiveCollections(customConfig);
      expect(Object.keys(effective).sort()).toEqual(['lore', 'novels', 'posts']);
      expect(effective.novels.title).toBe('Light Novels');
      expect(effective.lore.output).toBe(false);
    });
  });

  describe('3. API Collection Endpoints & Strict _config.yml Governance', () => {
    it('GET /api/collections returns only posts when no collections declared', async () => {
      const storage = new FsStorageAdapter(tmpContentDir);
      const app = createChalkStudioApp({
        storage,
        cache: new MemoryCacheAdapter(),
      });

      const res = await app.request('/api/collections', { headers: authHeaders });
      expect(res.status).toBe(200);
      const data = (await res.json()) as any[];
      expect(data.length).toBe(1);
      expect(data[0].name).toBe('posts');
      expect(data[0].title).toBe('Posts');
    });

    it('rejects unconfigured collections with 404 Not Found', async () => {
      const storage = new FsStorageAdapter(tmpContentDir);
      const app = createChalkStudioApp({
        storage,
        cache: new MemoryCacheAdapter(),
      });

      // GET unconfigured collection list
      const listRes = await app.request('/api/collections/novels', { headers: authHeaders });
      expect(listRes.status).toBe(404);
      const listBody = (await listRes.json()) as any;
      expect(listBody.error).toBe('NOT_FOUND');

      // GET unconfigured collection item
      const itemRes = await app.request('/api/collections/novels/chapter-1', { headers: authHeaders });
      expect(itemRes.status).toBe(404);

      // POST unconfigured collection item
      const postRes = await app.request('/api/collections/novels/chapter-1', {
        method: 'POST',
        headers: { ...authHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          frontmatter: { title: 'Chapter 1' },
          content: 'Hello world',
        }),
      });
      expect(postRes.status).toBe(404);
    });

    it('performs full CRUD with custom frontmatter preservation on configured collections', async () => {
      const storage = new FsStorageAdapter(tmpContentDir);
      const customConfig: ChalkStudioConfig = {
        ...getDefaultConfig(),
        collections: {
          novels: {
            title: 'Light Novels',
            permalink: '/novels/:slug',
            layout: 'post',
            output: true,
          },
        },
      };

      const app = createChalkStudioApp({
        config: customConfig,
        storage,
        cache: new MemoryCacheAdapter(),
      });

      // 1. Create a novel chapter with arbitrary custom frontmatter keys
      const createRes = await app.request('/api/collections/novels/black-guild-c8', {
        method: 'POST',
        headers: { ...authHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          frontmatter: {
            title: 'Volume 14 Chapter 8: The Shadow Encampment',
            author: 'Samuel',
            volume: 14,
            chapter: 8,
            category: 'action-fantasy',
            raw_source: 'JP Web Novel #342',
            draft: false,
          },
          content: 'The moonlight filtered through the dark forest canopy...',
        }),
      });

      expect(createRes.status).toBe(200);
      const createdItem = (await createRes.json()) as any;
      expect(createdItem.frontmatter.title).toBe('Volume 14 Chapter 8: The Shadow Encampment');
      expect(createdItem.frontmatter.volume).toBe(14);
      expect(createdItem.frontmatter.chapter).toBe(8);
      expect(createdItem.frontmatter.category).toBe('action-fantasy');
      expect(createdItem.frontmatter.raw_source).toBe('JP Web Novel #342');
      expect(createdItem.frontmatter.permalink).toBe('/novels/black-guild-c8');
      expect(createdItem.revision_hash).toBeDefined();

      const initialHash = createdItem.revision_hash;

      // 2. Fetch the created document via GET /api/collections/:collection/:slug
      const getRes = await app.request('/api/collections/novels/black-guild-c8', { headers: authHeaders });
      expect(getRes.status).toBe(200);
      const fetchedItem = (await getRes.json()) as any;
      expect(fetchedItem.frontmatter.volume).toBe(14);
      expect(fetchedItem.frontmatter.chapter).toBe(8);
      expect(fetchedItem.content).toContain('moonlight filtered');

      // 3. Test OCC Concurrency collision
      const staleRes = await app.request('/api/collections/novels/black-guild-c8', {
        method: 'POST',
        headers: { ...authHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          frontmatter: {
            title: 'Stale Edit Attempt',
            author: 'Concurrent Editor',
          },
          content: 'Conflicting text',
          base_hash: 'outdated-hash-0000000',
        }),
      });
      expect(staleRes.status).toBe(409);
      const staleBody = (await staleRes.json()) as any;
      expect(staleBody.error).toBe('CONFLICT_DETECTED');

      // 4. Update with matching base_hash
      const updateRes = await app.request('/api/collections/novels/black-guild-c8', {
        method: 'POST',
        headers: { ...authHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          frontmatter: {
            title: 'Volume 14 Chapter 8: The Shadow Encampment (Revised)',
            author: 'Samuel',
            volume: 14,
            chapter: 8,
            category: 'action-fantasy',
            status: 'proofread',
          },
          content: 'The moonlight filtered gently through the dark forest canopy...',
          base_hash: initialHash,
        }),
      });
      expect(updateRes.status).toBe(200);
      const updatedItem = (await updateRes.json()) as any;
      expect(updatedItem.frontmatter.title).toContain('(Revised)');
      expect(updatedItem.frontmatter.status).toBe('proofread');

      // 5. List items in collection
      const listRes = await app.request('/api/collections/novels', { headers: authHeaders });
      expect(listRes.status).toBe(200);
      const itemsList = (await listRes.json()) as any[];
      expect(itemsList.length).toBe(1);
      expect(itemsList[0].frontmatter.slug).toBe('black-guild-c8');

      // 6. Delete item
      const delRes = await app.request('/api/collections/novels/black-guild-c8', {
        method: 'DELETE',
        headers: authHeaders,
      });
      expect(delRes.status).toBe(200);

      const postDelRes = await app.request('/api/collections/novels/black-guild-c8', { headers: authHeaders });
      expect(postDelRes.status).toBe(404);
    });
  });

  describe('4. Public Collection Reader SSR & Static Style Serving', () => {
    it('renders published collection document via public reader route', async () => {
      const storage = new FsStorageAdapter(tmpContentDir);
      const customConfig: ChalkStudioConfig = {
        ...getDefaultConfig(),
        collections: {
          novels: {
            title: 'Light Novels',
            permalink: '/novels/:slug',
            layout: 'post',
            output: true,
          },
        },
      };

      const app = createChalkStudioApp({
        config: customConfig,
        storage,
        cache: new MemoryCacheAdapter(),
      });

      // Save a live novel chapter
      await app.request('/api/collections/novels/arc-1-ch1', {
        method: 'POST',
        headers: { ...authHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          frontmatter: {
            title: 'Arc 1: The Beginning',
            author: 'Samuel',
            draft: false,
          },
          content: '# The Beginning\n\nChapter story content here.',
        }),
      });

      // Public reader request
      const readerRes = await app.request('/novels/arc-1-ch1');
      expect(readerRes.status).toBe(200);
      const html = await readerRes.text();
      expect(html).toContain('Arc 1: The Beginning');
      expect(html).toContain('Chapter story content here.');
    });

    it('returns 404 for collection items with output: false or draft: true', async () => {
      const storage = new FsStorageAdapter(tmpContentDir);
      const customConfig: ChalkStudioConfig = {
        ...getDefaultConfig(),
        collections: {
          private_docs: {
            title: 'Private Internal Docs',
            output: false,
          },
        },
      };

      const app = createChalkStudioApp({
        config: customConfig,
        storage,
        cache: new MemoryCacheAdapter(),
      });

      // Save an item in output: false collection
      await app.request('/api/collections/private_docs/secret-plan', {
        method: 'POST',
        headers: { ...authHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          frontmatter: {
            title: 'Secret Plan',
            author: 'Admin',
            draft: false,
          },
          content: 'Confidential content',
        }),
      });

      // Public reader route should return 404
      const readerRes = await app.request('/private_docs/secret-plan');
      expect(readerRes.status).toBe(404);
    });

    it('serves reader stylesheet at /assets/css/style.css', async () => {
      const app = createChalkStudioApp();
      const res = await app.request('/assets/css/style.css');
      expect(res.status).toBe(200);
      expect(res.headers.get('content-type')).toContain('text/css');
      const css = await res.text();
      expect(css).toContain('--cb-purple-primary');
      expect(css).toContain('--cb-prose');
    });

    it('serves safe publication configuration at /api/config', async () => {
      const customConfig: ChalkStudioConfig = {
        ...getDefaultConfig(),
        collections: {
          novels: {
            title: 'Light Novels',
            permalink: '/novels/:slug',
          },
        },
      };

      const app = createChalkStudioApp({ config: customConfig });
      const res = await app.request('/api/config', { headers: authHeaders });
      expect(res.status).toBe(200);
      const data = (await res.json()) as any;
      expect(data.title).toBe(customConfig.title);
      expect(data.collections.posts).toBeDefined();
      expect(data.collections.novels).toBeDefined();
      expect(data.collections.novels.title).toBe('Light Novels');
    });

    it('dynamically routes documents according to per-page permalink frontmatter overrides and updates feed links', async () => {
      const storage = new FsStorageAdapter(tmpContentDir);
      const app = createChalkStudioApp({
        storage,
        cache: new MemoryCacheAdapter(),
      });

      // Create a post with a custom frontmatter permalink override
      const createRes = await app.request('/api/posts/edge-manifesto', {
        method: 'POST',
        headers: { ...authHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          frontmatter: {
            title: 'The Edge Manifesto',
            author: 'Isaac',
            permalink: '/manifesto/zero-egress',
            draft: false,
            featured: true,
          },
          content: '# Zero Egress Forever\n\nCustom permalink routed content.',
        }),
      });
      expect(createRes.status).toBe(200);

      // 1. Visiting the custom permalink renders the post
      const customRouteRes = await app.request('/manifesto/zero-egress');
      expect(customRouteRes.status).toBe(200);
      const customHtml = await customRouteRes.text();
      expect(customHtml).toContain('The Edge Manifesto');
      expect(customHtml).toContain('Zero Egress Forever');

      // 2. Visiting the default /posts/edge-manifesto returns 404 because the route was overridden
      const oldRouteRes = await app.request('/posts/edge-manifesto');
      expect(oldRouteRes.status).toBe(404);

      // 3. Homepage card link points to the resolved permalink (/manifesto/zero-egress)
      const homeRes = await app.request('/');
      expect(homeRes.status).toBe(200);
      const homeHtml = await homeRes.text();
      expect(homeHtml).toContain('href="/manifesto/zero-egress"');
    });

    it('allows changing collection permalink formats via Admin Studio API (PUT /api/collections/permalinks) and routes live traffic accordingly', async () => {
      const storage = new FsStorageAdapter(tmpContentDir);
      const customConfig: ChalkStudioConfig = {
        ...getDefaultConfig(),
        collections: {
          novels: {
            title: 'Light Novels',
            permalink: '/novels/:slug',
            layout: 'post',
            output: true,
          },
        },
      };

      const app = createChalkStudioApp({
        config: customConfig,
        storage,
        cache: new MemoryCacheAdapter(),
      });

      // Create a novel chapter with custom frontmatter tokens + category
      await app.request('/api/collections/novels/ch8', {
        method: 'POST',
        headers: { ...authHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          frontmatter: {
            title: 'Shadow Guild Chapter 8',
            author: 'Samuel',
            novel: 'black-guild',
            chapter: 'v14-c8',
            category: 'dark-fantasy',
            draft: false,
          },
          content: 'The guild master stepped into the chamber.',
        }),
      });

      // Initially routes at /novels/ch8
      const initialRes = await app.request('/novels/ch8');
      expect(initialRes.status).toBe(200);

      // Update collection permalink rule in Admin Studio to programmatic pattern
      const updateRuleRes = await app.request('/api/collections/permalinks', {
        method: 'PUT',
        headers: { ...authHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          collection: 'novels',
          permalink: '/fiction/:category/{:novel}-{:chapter}',
        }),
      });
      expect(updateRuleRes.status).toBe(200);

      // Now routes at /fiction/dark-fantasy/black-guild-v14-c8
      const newRouteRes = await app.request('/fiction/dark-fantasy/black-guild-v14-c8');
      expect(newRouteRes.status).toBe(200);
      const newHtml = await newRouteRes.text();
      expect(newHtml).toContain('Shadow Guild Chapter 8');
      expect(newHtml).toContain('The guild master stepped into the chamber.');

      // Old route /novels/ch8 now returns 404
      const oldRouteRes = await app.request('/novels/ch8');
      expect(oldRouteRes.status).toBe(404);
    });

    it('supports nested collections and category metadata tags in permalink routing', async () => {
      const storage = new FsStorageAdapter(tmpContentDir);
      const customConfig: ChalkStudioConfig = {
        ...getDefaultConfig(),
        collections: {
          novels: {
            title: 'Light Novels',
            permalink: '/novels/:slug',
            output: true,
            collections: {
              'shadow-chronicles': {
                title: 'Shadow Chronicles',
                permalink: '/series/shadow-chronicles/:slug',
                output: true,
              },
            },
          },
        },
      };

      const app = createChalkStudioApp({
        config: customConfig,
        storage,
        cache: new MemoryCacheAdapter(),
      });

      // Verify nested collection is registered in GET /api/collections
      const colsRes = await app.request('/api/collections', { headers: authHeaders });
      expect(colsRes.status).toBe(200);
      const cols = (await colsRes.json()) as any[];
      const nestedCol = cols.find((c) => c.name === 'novels/shadow-chronicles');
      expect(nestedCol).toBeDefined();
      expect(nestedCol.parent_collection).toBe('novels');
      expect(nestedCol.permalink).toBe('/series/shadow-chronicles/:slug');

      // Save document inside nested collection path
      const saveRes = await app.request('/api/collections/novels/shadow-chronicles/prologue', {
        method: 'POST',
        headers: { ...authHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          frontmatter: {
            title: 'Shadow Chronicles: Prologue',
            author: 'Samuel',
            category: 'prologue',
            draft: false,
          },
          content: 'In the age before the eclipse...',
        }),
      });
      expect(saveRes.status).toBe(200);
      const savedData = (await saveRes.json()) as any;
      expect(savedData.frontmatter.permalink).toBe('/series/shadow-chronicles/prologue');

      // Public route follows nested collection permalink rule
      const publicRes = await app.request('/series/shadow-chronicles/prologue');
      expect(publicRes.status).toBe(200);
      expect(await publicRes.text()).toContain('Shadow Chronicles: Prologue');
    });

    it('evaluates Jekyll-style Liquid filters (where, group_by_exp, sort_exp, to_integer, relative_url) inside page {{ content }}', async () => {
      const storage = new FsStorageAdapter(tmpContentDir);
      const app = createChalkStudioApp({
        storage,
        cache: new MemoryCacheAdapter(),
      });

      const chapters = [
        { slug: 'SC-V2C2', title: 'Chapter 2: The Aftermath', category: 'shadow-chronicles' },
        { slug: 'SC-V1C10', title: 'Chapter 10: Finale of Volume 1', category: 'shadow-chronicles' },
        {
          slug: 'SC-V1C1',
          title: 'Chapter 1: Awakening',
          category: 'shadow-chronicles',
          volume_title: 'The Awakening',
        },
        {
          slug: 'SC-V2C1Extra',
          title: 'Chapter 1: Eclipse',
          category: 'shadow-chronicles',
          volume_title: 'The Eclipse',
        },
        { slug: 'unrelated-post', title: 'Unrelated Dispatch', category: 'engineering' },
      ];

      for (const ch of chapters) {
        const res = await app.request(`/api/posts/${ch.slug}`, {
          method: 'POST',
          headers: { ...authHeaders, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            frontmatter: {
              title: ch.title,
              author: 'Samuel',
              category: ch.category,
              ...(ch.volume_title ? { volume_title: ch.volume_title } : {}),
              draft: false,
            },
            content: `Body of ${ch.title}`,
          }),
        });
        expect(res.status).toBe(200);
      }

      const indexPageLiquidContent = `<div class="posts noList">
{%- assign filtered_posts = site.posts | where: 'category', page.category -%}
{%- assign posts_by_volume = filtered_posts | group_by_exp: "post", "post.name | split: 'V' | last | to_integer" -%}
{%- assign sorted_volumes = posts_by_volume | sort: "name" -%}
{%- for volume in sorted_volumes -%}
    {%- if volume.name != "" and volume.name != nil -%}
        {%- assign chapters_sorted_by_number = volume.items | sort_exp: "post", "post.name | split: 'C' | last | to_integer" -%}
        {%- assign first_chapter = chapters_sorted_by_number | first -%}
        {%- assign volume_title = first_chapter.volume_title -%}
        <h3>Volume {{ volume.name }}: {{ volume_title | default: " " }}</h3>
        <ul>
            {%- for post in chapters_sorted_by_number -%}
                <li>
                    <h5>
                        <a class="post-link" href="{{ post.url | relative_url }}">{{ post.title }}</a>
                    </h5>
                </li>
            {%- endfor -%}
        </ul>
    {%- endif -%}
{%- endfor -%}
</div>`;

      const saveIndex = await app.request('/api/posts/shadow-chronicles-index', {
        method: 'POST',
        headers: { ...authHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          frontmatter: {
            title: 'Shadow Chronicles — Table of Contents',
            author: 'Samuel',
            category: 'shadow-chronicles',
            permalink: '/novels/shadow-chronicles',
            draft: false,
          },
          content: indexPageLiquidContent,
        }),
      });
      expect(saveIndex.status).toBe(200);

      const pageRes = await app.request('/novels/shadow-chronicles');
      expect(pageRes.status).toBe(200);
      const html = await pageRes.text();
      expect(html).toContain('Volume 1: The Awakening');
      expect(html).toContain('Volume 2: The Eclipse');
      expect(html).toContain('href="/posts/SC-V1C1"');
      expect(html).toContain('href="/posts/SC-V1C10"');
      expect(html).toContain('href="/posts/SC-V2C1Extra"');
      expect(html).toContain('href="/posts/SC-V2C2"');
      // Verify Volume 1 Chapter 1 appears before Chapter 10 (numeric sort, not string sort)
      expect(html.indexOf('Chapter 1: Awakening')).toBeLessThan(
        html.indexOf('Chapter 10: Finale of Volume 1')
      );
      expect(html).not.toContain('Unrelated Dispatch');
    });
  });
});
