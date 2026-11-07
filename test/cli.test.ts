import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execSync } from 'node:child_process';
import { runCli, parseArgs } from '../src/cli';
import { parseMarkdownWithFrontmatter } from '../src/templating';

describe('ChalkStudio CLI Tooling Suite (chalkstudio / chlk)', () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chalk-cli-test-'));
  });

  afterEach(() => {
    if (fs.existsSync(tempDir)) {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  describe('Argument Parser', () => {
    it('parses flags, positionals, and aliases cleanly', () => {
      const parsed = parseArgs([
        'new',
        'post',
        'edge-2026',
        '--title',
        'Edge in 2026',
        '--author',
        'samuel',
        '--draft',
        '-p',
        '9000',
        '-d',
        '/tmp/site',
      ]);

      expect(parsed.command).toBe('new');
      expect(parsed.positionals).toEqual(['post', 'edge-2026']);
      expect(parsed.flags.title).toBe('Edge in 2026');
      expect(parsed.flags.author).toBe('samuel');
      expect(parsed.flags.draft).toBe(true);
      expect(parsed.flags.port).toBe(9000);
      expect(parsed.flags.dir).toBe('/tmp/site');
    });

    it('differentiates -h as --host when followed by host argument versus help', () => {
      const devHost = parseArgs(['dev', '-h', '0.0.0.0']);
      expect(devHost.flags.host).toBe('0.0.0.0');
      expect(devHost.flags.help).toBeUndefined();

      const devHelp = parseArgs(['dev', '-h']);
      expect(devHelp.flags.help).toBe(true);

      const standaloneHelp = parseArgs(['-h']);
      expect(standaloneHelp.flags.help).toBe(true);
    });

    it('handles version and help flags', async () => {
      const pkg = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../package.json'), 'utf-8'));
      const v = await runCli(['--version']);
      expect(v).toBe(pkg.version);

      // Help does not throw
      await expect(runCli(['--help'])).resolves.not.toThrow();
    });
  });

  describe('1. chalkstudio init [directory]', () => {
    it('scaffolds a complete Jekyll-style publication directory', async () => {
      const targetDir = path.join(tempDir, 'my-publication');
      await runCli(['init', targetDir]);

      // 1. _config.yml
      const configPath = path.join(targetDir, '_config.yml');
      expect(fs.existsSync(configPath)).toBe(true);
      const configStr = fs.readFileSync(configPath, 'utf-8');
      expect(configStr).toContain('title:');
      expect(configStr).toContain('storage:');

      // 2. _layouts/
      const layoutsDir = path.join(targetDir, '_layouts');
      expect(fs.existsSync(layoutsDir)).toBe(true);
      const expectedLayouts = [
        'default.liquid',
        'home.liquid',
        'post.liquid',
        'stories.liquid',
        'author.liquid',
        'page.liquid',
      ];
      for (const layout of expectedLayouts) {
        expect(fs.existsSync(path.join(layoutsDir, layout))).toBe(true);
      }

      // 3. _includes/
      const includesDir = path.join(targetDir, '_includes');
      expect(fs.existsSync(includesDir)).toBe(true);
      const expectedIncludes = [
        'hero-card.liquid',
        'post-card-desktop.liquid',
        'post-card-mobile.liquid',
        'author-card.liquid',
        'post-meta.liquid',
        'seo-meta.liquid',
        'comments.liquid',
        'nav.liquid',
        'footer.liquid',
        'head.liquid',
      ];
      for (const inc of expectedIncludes) {
        expect(fs.existsSync(path.join(includesDir, inc))).toBe(true);
      }

      // 4. assets/
      expect(fs.existsSync(path.join(targetDir, 'assets', 'css', 'style.css'))).toBe(true);
      expect(fs.existsSync(path.join(targetDir, 'assets', 'logo.svg'))).toBe(true);

      // 5. feed.xml.liquid
      expect(fs.existsSync(path.join(targetDir, 'feed.xml.liquid'))).toBe(true);

      // 6. content/
      expect(fs.existsSync(path.join(targetDir, 'content', 'posts'))).toBe(true);
      expect(fs.existsSync(path.join(targetDir, 'content', 'notes'))).toBe(true);
      expect(fs.existsSync(path.join(targetDir, 'content', 'authors'))).toBe(true);
      expect(fs.existsSync(path.join(targetDir, 'content', 'images'))).toBe(true);

      // Seed content
      expect(fs.existsSync(path.join(targetDir, 'content', 'posts', 'welcome-to-chalkstudio.md'))).toBe(true);
      expect(fs.existsSync(path.join(targetDir, 'content', 'authors', 'admin.md'))).toBe(true);
      expect(fs.existsSync(path.join(targetDir, 'content', 'notes', 'sample-note.md'))).toBe(true);
    });

    it('supports chained init test-site and new post hello-world workflow', async () => {
      const siteDir = path.join(tempDir, 'test-site');
      await runCli(['init', siteDir]);
      expect(fs.existsSync(siteDir)).toBe(true);

      await runCli(['new', 'post', 'hello-world', '--title', 'Hello World', '--author', 'admin', '-d', siteDir]);
      const postFile = path.join(siteDir, 'content', 'posts', 'hello-world.md');
      expect(fs.existsSync(postFile)).toBe(true);

      const postContent = fs.readFileSync(postFile, 'utf-8');
      expect(postContent).toContain('title: Hello World');
      expect(postContent).toContain('slug: hello-world');
      expect(postContent).toContain('author: admin');
    });
  });

  describe('2. chalkstudio new <type> <slug>', () => {
    it('creates a new post with YAML frontmatter', async () => {
      await runCli([
        'new',
        'post',
        'edge-computing-in-2026',
        '--title',
        'Edge Computing in 2026',
        '--author',
        'samuel',
        '--draft',
        '-d',
        tempDir,
      ]);

      const postPath = path.join(tempDir, 'content', 'posts', 'edge-computing-in-2026.md');
      expect(fs.existsSync(postPath)).toBe(true);

      const raw = fs.readFileSync(postPath, 'utf-8');
      const parsed = parseMarkdownWithFrontmatter<any>(raw);
      expect(parsed.frontmatter.title).toBe('Edge Computing in 2026');
      expect(parsed.frontmatter.slug).toBe('edge-computing-in-2026');
      expect(parsed.frontmatter.author).toBe('samuel');
      expect(parsed.frontmatter.draft).toBe(true);
      expect(parsed.frontmatter.uploaded_at).toBeNull();
      expect(parsed.content).toContain('Write your content here...');
    });

    it('creates a new author profile', async () => {
      await runCli(['new', 'author', 'ada-lovelace', '--title', 'Ada Lovelace', '-d', tempDir]);

      const authorPath = path.join(tempDir, 'content', 'authors', 'ada-lovelace.md');
      expect(fs.existsSync(authorPath)).toBe(true);

      const parsed = parseMarkdownWithFrontmatter<any>(fs.readFileSync(authorPath, 'utf-8'));
      expect(parsed.frontmatter.name).toBe('Ada Lovelace');
      expect(parsed.frontmatter.username).toBe('ada-lovelace');
    });

    it('creates a new scratchpad note', async () => {
      await runCli(['new', 'note', 'arch-musings', '--title', 'Architectural Musings', '-d', tempDir]);

      const notePath = path.join(tempDir, 'content', 'notes', 'arch-musings.md');
      expect(fs.existsSync(notePath)).toBe(true);

      const parsed = parseMarkdownWithFrontmatter<any>(fs.readFileSync(notePath, 'utf-8'));
      expect(parsed.frontmatter.title).toBe('Architectural Musings');
      expect(parsed.frontmatter.pinned).toBe(false);
    });

    it('throws error when file already exists', async () => {
      await runCli(['new', 'post', 'duplicate-post', '-d', tempDir]);
      await expect(runCli(['new', 'post', 'duplicate-post', '-d', tempDir])).rejects.toThrow(
        /File already exists/
      );
    });
  });

  describe('3. chalkstudio clean', () => {
    it('wipes temporary directories (.chalkstudio, .wrangler, dist)', async () => {
      const chalkDir = path.join(tempDir, '.chalkstudio');
      const wranglerDir = path.join(tempDir, '.wrangler');
      const distDir = path.join(tempDir, 'dist');

      fs.mkdirSync(chalkDir);
      fs.mkdirSync(wranglerDir);
      fs.mkdirSync(distDir);

      const removed = await runCli(['clean', '-d', tempDir]);
      expect(removed).toContain('.chalkstudio');
      expect(removed).toContain('.wrangler');
      expect(removed).toContain('dist');

      expect(fs.existsSync(chalkDir)).toBe(false);
      expect(fs.existsSync(wranglerDir)).toBe(false);
      expect(fs.existsSync(distDir)).toBe(false);
    });
  });

  describe('4. chalkstudio archive [export|import]', () => {
    it('exports and safely imports content backup archive (.zip)', async () => {
      // 1. Create content in source directory
      const contentDir = path.join(tempDir, 'content');
      fs.mkdirSync(path.join(contentDir, 'posts'), { recursive: true });
      fs.writeFileSync(path.join(contentDir, 'posts', 'archive-post.md'), 'Archive Content', 'utf-8');

      // 2. Export archive
      const zipPath = path.join(tempDir, 'backup.zip');
      const exportedPath = await runCli(['archive', 'export', '-d', tempDir, '-o', zipPath]);
      expect(exportedPath).toBe(zipPath);
      expect(fs.existsSync(zipPath)).toBe(true);
      expect(fs.statSync(zipPath).size).toBeGreaterThan(0);

      // 3. Import into clean directory
      const destProjectDir = path.join(tempDir, 'imported-project');
      fs.mkdirSync(destProjectDir);

      const imported = await runCli(['archive', 'import', zipPath, '-d', destProjectDir]);
      expect(Array.isArray(imported)).toBe(true);
      expect(imported.length).toBeGreaterThan(0);

      const importedPost = path.join(destProjectDir, 'content', 'posts', 'archive-post.md');
      expect(fs.existsSync(importedPost)).toBe(true);
      expect(fs.readFileSync(importedPost, 'utf-8')).toBe('Archive Content');
    });

    it('extracts zip archives containing Windows backslash entry paths cleanly', async () => {
      const { buildZip } = await import('../src/cli/zip');
      const winZipBuf = buildZip([
        { name: 'posts\\nested\\win-post.md', data: Buffer.from('# Windows Path Note', 'utf-8') },
      ]);
      const zipPath = path.join(tempDir, 'windows.zip');
      fs.writeFileSync(zipPath, winZipBuf);

      const destDir = path.join(tempDir, 'win-imported');
      fs.mkdirSync(destDir);
      await runCli(['archive', 'import', zipPath, '-d', destDir]);

      const extracted = path.join(destDir, 'content', 'posts', 'nested', 'win-post.md');
      expect(fs.existsSync(extracted)).toBe(true);
      expect(fs.readFileSync(extracted, 'utf-8')).toBe('# Windows Path Note');
    });
  });

  describe('5. chalkstudio build [options]', () => {
    it('compiles templates into static bundle for Cloudflare Worker target', async () => {
      // Initialize site first
      await runCli(['init', tempDir]);

      const result = await runCli(['build', '--target', 'cloudflare', '-d', tempDir]);
      expect(result.target).toBe('cloudflare');
      expect(result.templateCount).toBeGreaterThan(0);

      const bundleFile = path.join(tempDir, 'dist', 'templates.bundle.js');
      expect(fs.existsSync(bundleFile)).toBe(true);
      const bundleContent = fs.readFileSync(bundleFile, 'utf-8');
      expect(bundleContent).toContain('_layouts/home.liquid');
    });

    it('generates standalone Node server entrypoint and Dockerfile for Node target', async () => {
      const result = await runCli(['build', '--target', 'node', '-d', tempDir]);
      expect(result.target).toBe('node');

      const serverFile = path.join(tempDir, 'dist', 'server.js');
      expect(fs.existsSync(serverFile)).toBe(true);
      expect(fs.readFileSync(serverFile, 'utf-8')).toContain('@chalklabs/chalkstudio/node');

      const dockerFile = path.join(tempDir, 'dist', 'Dockerfile');
      expect(fs.existsSync(dockerFile)).toBe(true);
    });

    it('generates Bun server entrypoint for Bun target', async () => {
      const result = await runCli(['build', '--target', 'bun', '-d', tempDir]);
      expect(result.target).toBe('bun');

      const bunFile = path.join(tempDir, 'dist', 'bun.js');
      expect(fs.existsSync(bunFile)).toBe(true);
    });
  });

  describe('6. Standalone Executable CLI Binary (bin/chalkstudio.js)', () => {
    it('executes via node child process and outputs valid version string', () => {
      const pkg = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../package.json'), 'utf-8'));
      const binPath = path.resolve(__dirname, '../bin/chalkstudio.js');
      const out = execSync(`node "${binPath}" --version`, { encoding: 'utf-8' });
      expect(out.trim()).toBe(`chalkstudio v${pkg.version}`);
    });

    it('scaffolds project and builds worker via real CLI binary execution', () => {
      const binPath = path.resolve(__dirname, '../bin/chalkstudio.js');
      const siteDir = path.join(tempDir, 'binary-site');
      execSync(`node "${binPath}" init "${siteDir}"`, { encoding: 'utf-8' });
      expect(fs.existsSync(path.join(siteDir, '_config.yml'))).toBe(true);
      expect(fs.existsSync(path.join(siteDir, '_layouts', 'home.liquid'))).toBe(true);

      execSync(`node "${binPath}" build --target cloudflare -d "${siteDir}"`, { encoding: 'utf-8' });
      expect(fs.existsSync(path.join(siteDir, 'dist', 'worker.js'))).toBe(true);
      expect(fs.existsSync(path.join(siteDir, 'dist', 'templates.bundle.js'))).toBe(true);
    });
  });
});
