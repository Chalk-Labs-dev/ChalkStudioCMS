import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { FsTemplateResolver } from '../src/templating/resolvers/fs';
import { MemoryTemplateResolver } from '../src/templating/resolvers/memory';
import { createLiquidEngine } from '../src/templating/engine';

describe('FsTemplateResolver & Filesystem Template Live-Loading', () => {
  let tempDir: string;
  let layoutsDir: string;
  let includesDir: string;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chalk-templating-fs-'));
    layoutsDir = path.join(tempDir, '_layouts');
    includesDir = path.join(tempDir, '_includes');
    fs.mkdirSync(layoutsDir, { recursive: true });
    fs.mkdirSync(includesDir, { recursive: true });
  });

  afterEach(() => {
    if (fs.existsSync(tempDir)) {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('resolves templates across _layouts, _includes, and project root with flexible key lookups', () => {
    fs.writeFileSync(path.join(layoutsDir, 'default.liquid'), '<html>{{ content }}</html>', 'utf-8');
    fs.writeFileSync(path.join(includesDir, 'header.liquid'), '<header>{{ title }}</header>', 'utf-8');
    fs.writeFileSync(path.join(tempDir, 'feed.xml.liquid'), '<rss>{{ feed }}</rss>', 'utf-8');

    const resolver = new FsTemplateResolver({ rootDir: tempDir });

    // Exact and flexible lookups
    expect(resolver.getTemplate('_layouts/default.liquid')).toBe('<html>{{ content }}</html>');
    expect(resolver.getTemplate('_layouts/default')).toBe('<html>{{ content }}</html>');
    expect(resolver.getTemplate('default')).toBe('<html>{{ content }}</html>');
    expect(resolver.getTemplate('_includes/header.liquid')).toBe('<header>{{ title }}</header>');
    expect(resolver.getTemplate('header')).toBe('<header>{{ title }}</header>');
    expect(resolver.getTemplate('feed.xml')).toBe('<rss>{{ feed }}</rss>');
    expect(resolver.getTemplate('feed.xml.liquid')).toBe('<rss>{{ feed }}</rss>');

    // hasTemplate checks
    expect(resolver.hasTemplate('_layouts/default.liquid')).toBe(true);
    expect(resolver.hasTemplate('header')).toBe(true);
    expect(resolver.hasTemplate('feed.xml')).toBe(true);
    expect(resolver.hasTemplate('nonexistent')).toBe(false);
  });

  it('live file reading on disk reflects template updates immediately without caching', () => {
    const resolver = new FsTemplateResolver({ rootDir: tempDir });
    const postLayout = path.join(layoutsDir, 'post.liquid');

    fs.writeFileSync(postLayout, 'Version 1', 'utf-8');
    expect(resolver.getTemplate('post')).toBe('Version 1');

    // Live update on disk
    fs.writeFileSync(postLayout, 'Version 2 (Instant Reload)', 'utf-8');
    expect(resolver.getTemplate('post')).toBe('Version 2 (Instant Reload)');
  });

  it('renders nested layout and includes using LiquidJS with FsTemplateResolver', async () => {
    fs.writeFileSync(
      path.join(layoutsDir, 'default.liquid'),
      '<!doctype html><body>{% include "nav" %}<main>{% block %}{% endblock %}</main></body>',
      'utf-8'
    );
    fs.writeFileSync(
      path.join(includesDir, 'nav.liquid'),
      '<nav><a href="/">{{ site.title }}</a></nav>',
      'utf-8'
    );
    fs.writeFileSync(
      path.join(layoutsDir, 'post.liquid'),
      '{% layout "default" %}<article><h1>{{ post.title }}</h1><p>{{ post.body }}</p></article>',
      'utf-8'
    );

    const resolver = new FsTemplateResolver({ rootDir: tempDir });
    const engine = createLiquidEngine(resolver);

    const html = await engine.renderFile('_layouts/post.liquid', {
      site: { title: 'The Chalkboard' },
      post: { title: 'Edge Runtimes', body: 'Decoupled architecture.' },
    });

    expect(html).toContain('<!doctype html>');
    expect(html).toContain('<nav><a href="/">The Chalkboard</a></nav>');
    expect(html).toContain('<h1>Edge Runtimes</h1>');
    expect(html).toContain('<p>Decoupled architecture.</p>');
  });

  it('falls back to fallback resolver when template is missing on disk', () => {
    const fallbackResolver = new MemoryTemplateResolver({
      '_includes/fallback-badge.liquid': '<span class="badge">Fallback</span>',
    });

    const resolver = new FsTemplateResolver({
      rootDir: tempDir,
      fallback: fallbackResolver,
    });

    expect(resolver.hasTemplate('fallback-badge')).toBe(true);
    expect(resolver.getTemplate('fallback-badge')).toBe('<span class="badge">Fallback</span>');
    expect(resolver.hasTemplate('unknown-template')).toBe(false);
  });

  it('lists all templates available in _layouts, _includes, and root', () => {
    fs.writeFileSync(path.join(layoutsDir, 'home.liquid'), 'Home', 'utf-8');
    fs.writeFileSync(path.join(includesDir, 'card.liquid'), 'Card', 'utf-8');
    fs.writeFileSync(path.join(tempDir, 'feed.xml.liquid'), 'Feed', 'utf-8');

    const resolver = new FsTemplateResolver({ rootDir: tempDir });
    const list = resolver.listTemplates();

    expect(list).toContain('_layouts/home.liquid');
    expect(list).toContain('_includes/card.liquid');
    expect(list).toContain('feed.xml.liquid');
  });
});
