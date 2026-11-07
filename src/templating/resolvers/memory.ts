import { TemplateResolver } from '../types';

/**
 * MemoryTemplateResolver
 * Used in Cloudflare Workers and unit test environments.
 * Resolves templates from an in-memory dictionary with zero Node.js fs dependencies.
 */
export class MemoryTemplateResolver implements TemplateResolver {
  private templates: Map<string, string>;

  constructor(initialTemplates: Record<string, string> | Map<string, string> = {}) {
    this.templates =
      initialTemplates instanceof Map
        ? new Map(initialTemplates)
        : new Map(Object.entries(initialTemplates));
  }

  setTemplate(key: string, content: string): void {
    this.templates.set(key, content);
  }

  getTemplate(path: string): string | undefined {
    return this.lookup(path);
  }

  hasTemplate(path: string): boolean {
    return this.lookup(path) !== undefined;
  }

  listTemplates(): string[] {
    return Array.from(this.templates.keys());
  }

  toRecord(): Record<string, string> {
    const record: Record<string, string> = {};
    for (const [k, v] of this.templates.entries()) {
      record[k] = v;
    }
    return record;
  }

  lookup(file: string): string | undefined {
    if (!file) return undefined;

    // 1. Exact match
    if (this.templates.has(file)) {
      return this.templates.get(file);
    }

    // 2. Clean leading slashes / dots
    const clean = file.replace(/^\.?\//, '');
    if (this.templates.has(clean)) {
      return this.templates.get(clean);
    }

    // 3. Ensure .liquid extension
    const withExt = clean.endsWith('.liquid') ? clean : `${clean}.liquid`;
    if (this.templates.has(withExt)) {
      return this.templates.get(withExt);
    }

    // 4. Handle templates/ prefix
    if (withExt.startsWith('templates/')) {
      const stripped = withExt.replace(/^templates\//, '');
      if (this.templates.has(stripped)) {
        return this.templates.get(stripped);
      }
    } else {
      const prefixed = `templates/${withExt}`;
      if (this.templates.has(prefixed)) {
        return this.templates.get(prefixed);
      }
    }

    // 5. Check _layouts/ and _includes/
    if (this.templates.has(`_layouts/${withExt}`)) {
      return this.templates.get(`_layouts/${withExt}`);
    }
    if (this.templates.has(`_includes/${withExt}`)) {
      return this.templates.get(`_includes/${withExt}`);
    }

    // 6. Handle reverse: if path has _includes/ or _layouts/ prefix
    if (clean.startsWith('_includes/')) {
      const bare = clean.replace(/^_includes\//, '');
      const bareWithExt = bare.endsWith('.liquid') ? bare : `${bare}.liquid`;
      if (this.templates.has(bare)) return this.templates.get(bare);
      if (this.templates.has(bareWithExt)) return this.templates.get(bareWithExt);
    }
    if (clean.startsWith('_layouts/')) {
      const bare = clean.replace(/^_layouts\//, '');
      const bareWithExt = bare.endsWith('.liquid') ? bare : `${bare}.liquid`;
      if (this.templates.has(bare)) return this.templates.get(bare);
      if (this.templates.has(bareWithExt)) return this.templates.get(bareWithExt);
    }

    // 7. Special case for feed.xml
    if (clean === 'feed.xml' || file === 'feed.xml') {
      if (this.templates.has('feed.xml.liquid')) return this.templates.get('feed.xml.liquid');
      if (this.templates.has('templates/feed.xml.liquid')) return this.templates.get('templates/feed.xml.liquid');
      if (this.templates.has('_includes/feed.xml.liquid')) return this.templates.get('_includes/feed.xml.liquid');
    }

    return undefined;
  }
}
