import { describe, it, expect } from 'vitest';
import {
  createLiquidEngine,
  markdownToHtml,
  estimateReadingTime,
  extractInitials,
  parseMarkdownWithFrontmatter,
  serializeMarkdownWithFrontmatter,
  MemoryTemplateResolver,
  renderTemplate,
} from '../src/templating';

describe('Liquid Engine, Custom Filters & Markdown Parsing', () => {
  const memoryResolver = new MemoryTemplateResolver({
    '_layouts/test.liquid': '<main>{{ content }}</main>',
    '_includes/badge.liquid': '<span class="badge">{{ label }}</span>',
  });
  const engine = createLiquidEngine(memoryResolver);

  describe('Custom Filters', () => {
    it('reading_time / readingTime estimates reading duration accurately', async () => {
      // 400 words = 2 min read
      const words400 = new Array(400).fill('word').join(' ');
      const t1 = await engine.parseAndRender('{{ text | reading_time }}', { text: words400 });
      expect(t1).toBe('2 min read');

      const t2 = await engine.parseAndRender('{{ text | readingTime }}', { text: 'Short note' });
      expect(t2).toBe('1 min read');

      expect(estimateReadingTime('')).toBe('1 min read');
    });

    it('initials filter extracts uppercase initials from author name', async () => {
      const res1 = await engine.parseAndRender('{{ "Samuel O." | initials }}');
      expect(res1).toBe('SO');

      const res2 = await engine.parseAndRender('{{ "Isaac" | initials }}');
      expect(res2).toBe('IS');

      const res3 = await engine.parseAndRender('{{ "" | initials }}');
      expect(res3).toBe('CB');

      expect(extractInitials('Ada Lovelace')).toBe('AL');
    });

    it('markdown filter parses markdown strings directly in Liquid', async () => {
      const md = '# Header\n\nA **bold** statement.';
      const res = await engine.parseAndRender('{{ md | markdown }}', { md });
      expect(res).toContain('<h1>Header</h1>');
      expect(res).toContain('<strong>bold</strong>');
    });

    it('formatDate and format_date format dates using standard strftime conventions', async () => {
      const dateStr = '2026-10-15T12:00:00.000Z';
      const res1 = await engine.parseAndRender('{{ date | formatDate }}', { date: dateStr });
      expect(res1).toContain('October');
      expect(res1).toContain('2026');

      const res2 = await engine.parseAndRender('{{ date | format_date: "%Y-%m-%d" }}', { date: dateStr });
      expect(res2).toContain('2026-10-15');
    });

    it('truncatewords, truncateWords, and truncate_words truncate excerpts cleanly', async () => {
      const longText = 'One two three four five six seven eight nine ten';
      const res1 = await engine.parseAndRender('{{ text | truncatewords: 3 }}', { text: longText });
      expect(res1).toBe('One two three...');

      const res2 = await engine.parseAndRender('{{ text | truncateWords: 4 }}', { text: longText });
      expect(res2).toBe('One two three four...');

      const res3 = await engine.parseAndRender('{{ text | truncate_words: 2 }}', { text: longText });
      expect(res3).toBe('One two...');
    });
  });

  describe('Marked Markdown Parser Specs', () => {
    it('renders tables with .cb-preview-table class and clean semantic thead/tbody', () => {
      const mdTable = `| Feature | Support |\n| --- | --- |\n| Liquid | Full |\n| Edge | 100% |`;
      const html = markdownToHtml(mdTable);
      expect(html).toContain('<table class="cb-preview-table">');
      expect(html).toContain('<thead>');
      expect(html).toContain('<tbody>');
      expect(html).toContain('<th>Feature</th>');
      expect(html).toContain('<td>Liquid</td>');
    });

    it('renders images with .cb-post-img class and loading="lazy"', () => {
      const mdImg = `![Diagram](https://example.com/arch.png "Architecture")`;
      const html = markdownToHtml(mdImg);
      expect(html).toContain('class="cb-post-img"');
      expect(html).toContain('loading="lazy"');
      expect(html).toContain('title="Architecture"');
      expect(html).toContain('alt="Diagram"');
    });

    it('renders code blocks with language classes and escapes code content', () => {
      const mdCode = '```typescript\nconst a = 1 < 2;\n```';
      const html = markdownToHtml(mdCode);
      expect(html).toContain('<pre><code class="language-typescript">');
      expect(html).toContain('const a = 1 &lt; 2;');
    });

    it('handles empty input gracefully', () => {
      expect(markdownToHtml('')).toBe('');
      expect(markdownToHtml(null as any)).toBe('');
    });
  });

  describe('Frontmatter Parsing & Serialization', () => {
    it('parses YAML frontmatter and markdown body correctly', () => {
      const raw = `---
title: "Edge Publication"
slug: "edge-pub"
draft: false
tags: ["edge", "cloudflare"]
---

# Hello World

This is the body.`;

      const parsed = parseMarkdownWithFrontmatter<{ title: string; slug: string; draft: boolean; tags: string[] }>(raw);
      expect(parsed.frontmatter.title).toBe('Edge Publication');
      expect(parsed.frontmatter.slug).toBe('edge-pub');
      expect(parsed.frontmatter.draft).toBe(false);
      expect(parsed.frontmatter.tags).toEqual(['edge', 'cloudflare']);
      expect(parsed.content).toContain('# Hello World');
    });

    it('serializes frontmatter back into Jekyll-compatible document', () => {
      const fm = {
        title: 'Serialized Post',
        slug: 'serialized-post',
        author: 'Isaac',
        draft: true,
      };
      const body = 'Body content goes here.';

      const doc = serializeMarkdownWithFrontmatter(fm, body);
      expect(doc).toContain('---');
      expect(doc).toContain('title: Serialized Post');
      expect(doc).toContain('Body content goes here.');

      // Re-parse to verify round-trip integrity
      const reParsed = parseMarkdownWithFrontmatter<typeof fm>(doc);
      expect(reParsed.frontmatter.title).toBe(fm.title);
      expect(reParsed.frontmatter.slug).toBe(fm.slug);
      expect(reParsed.content.trim()).toBe(body);
    });
  });

  describe('MemoryTemplateResolver & Isolated Rendering', () => {
    it('renders template with custom isolated resolver', async () => {
      const customResolver = new MemoryTemplateResolver({
        '_layouts/card.liquid': '<div class="card">{{ site.name }}: {{ title }}</div>',
      });

      const res = await renderTemplate('_layouts/card.liquid', { site: { name: 'Chalk' }, title: 'Article' }, customResolver);
      expect(res).toBe('<div class="card">Chalk: Article</div>');
    });
  });
});
