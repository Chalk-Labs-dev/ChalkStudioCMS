import fs from 'node:fs';
import path from 'node:path';
import { TemplateResolver } from '../types';

export interface FsTemplateResolverOptions {
  rootDir?: string;
  fallback?: TemplateResolver;
}

/**
 * FsTemplateResolver
 * Used in Node.js, Bun, and `chalkstudio dev`.
 * Reads directly from disk on every lookup without caching so edits appear instantly.
 */
export class FsTemplateResolver implements TemplateResolver {
  readonly rootDir: string;
  private fallback?: TemplateResolver;

  constructor(options?: string | FsTemplateResolverOptions) {
    if (typeof options === 'string') {
      this.rootDir = path.resolve(options);
    } else {
      this.rootDir = path.resolve(options?.rootDir || process.cwd());
      this.fallback = options?.fallback;
    }
  }

  getTemplate(templatePath: string): string | undefined {
    const diskPath = this.resolveDiskPath(templatePath);
    if (diskPath) {
      try {
        return fs.readFileSync(diskPath, 'utf-8');
      } catch {
        // Fallback below
      }
    }

    if (this.fallback) {
      return this.fallback.getTemplate(templatePath) as string | undefined;
    }

    return undefined;
  }

  hasTemplate(templatePath: string): boolean {
    const diskPath = this.resolveDiskPath(templatePath);
    if (diskPath) {
      return true;
    }
    if (this.fallback) {
      return Boolean(this.fallback.hasTemplate(templatePath));
    }
    return false;
  }

  listTemplates(): string[] {
    const templates = new Set<string>();

    const dirsToScan = [
      { dir: path.join(this.rootDir, '_layouts'), prefix: '_layouts' },
      { dir: path.join(this.rootDir, '_includes'), prefix: '_includes' },
    ];

    for (const { dir, prefix } of dirsToScan) {
      if (fs.existsSync(dir)) {
        try {
          const files = fs.readdirSync(dir);
          for (const file of files) {
            if (file.endsWith('.liquid') || file.endsWith('.html')) {
              templates.add(`${prefix}/${file}`);
            }
          }
        } catch {
          // ignore scan error
        }
      }
    }

    // Check root directory for .liquid files (like feed.xml.liquid)
    try {
      if (fs.existsSync(this.rootDir)) {
        const rootFiles = fs.readdirSync(this.rootDir);
        for (const file of rootFiles) {
          if (file.endsWith('.liquid')) {
            templates.add(file);
          }
        }
      }
    } catch {
      // ignore scan error
    }

    if (this.fallback) {
      const fallbackTemplates = this.fallback.listTemplates();
      const list = Array.isArray(fallbackTemplates) ? fallbackTemplates : [];
      for (const t of list) {
        templates.add(t);
      }
    }

    return Array.from(templates);
  }

  resolveDiskPath(file: string): string | undefined {
    if (!file) return undefined;

    const clean = file.replace(/^\.?\//, '');
    const withExt = clean.endsWith('.liquid') ? clean : `${clean}.liquid`;

    // Candidate paths ordered by priority
    const candidates: string[] = [
      path.join(this.rootDir, file),
      path.join(this.rootDir, clean),
      path.join(this.rootDir, withExt),
    ];

    if (!clean.startsWith('_includes/') && !clean.startsWith('_layouts/')) {
      candidates.push(
        path.join(this.rootDir, '_includes', withExt),
        path.join(this.rootDir, '_layouts', withExt),
        path.join(this.rootDir, '_includes', clean),
        path.join(this.rootDir, '_layouts', clean)
      );
    }

    if (clean.startsWith('_includes/')) {
      const stripped = clean.replace(/^_includes\//, '');
      const strippedWithExt = stripped.endsWith('.liquid') ? stripped : `${stripped}.liquid`;
      candidates.push(
        path.join(this.rootDir, '_includes', strippedWithExt),
        path.join(this.rootDir, '_includes', stripped)
      );
    }

    if (clean.startsWith('_layouts/')) {
      const stripped = clean.replace(/^_layouts\//, '');
      const strippedWithExt = stripped.endsWith('.liquid') ? stripped : `${stripped}.liquid`;
      candidates.push(
        path.join(this.rootDir, '_layouts', strippedWithExt),
        path.join(this.rootDir, '_layouts', stripped)
      );
    }

    if (withExt.startsWith('templates/')) {
      const stripped = withExt.replace(/^templates\//, '');
      candidates.push(
        path.join(this.rootDir, stripped),
        path.join(this.rootDir, '_includes', stripped),
        path.join(this.rootDir, '_layouts', stripped)
      );
    } else {
      candidates.push(path.join(this.rootDir, 'templates', withExt));
    }

    if (clean === 'feed.xml' || file === 'feed.xml') {
      candidates.push(
        path.join(this.rootDir, 'feed.xml.liquid'),
        path.join(this.rootDir, '_includes', 'feed.xml.liquid'),
        path.join(this.rootDir, 'templates', 'feed.xml.liquid')
      );
    }

    for (const candidate of candidates) {
      try {
        if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
          return candidate;
        }
      } catch {
        // continue
      }
    }

    return undefined;
  }
}
