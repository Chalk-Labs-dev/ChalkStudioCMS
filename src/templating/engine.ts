import { Liquid } from 'liquidjs';
import { Marked, type Tokens } from 'marked';
import yaml from 'js-yaml';
import { TemplateResolver } from './types';

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const markedInstance = new Marked({
  gfm: true,
  breaks: true,
});

markedInstance.use({
  renderer: {
    table(token: Tokens.Table): string {
      let header = '';
      for (let i = 0; i < token.header.length; i++) {
        header += this.tablecell(token.header[i]);
      }
      const headerRow = this.tablerow({ text: header });
      let body = '';
      for (let i = 0; i < token.rows.length; i++) {
        let row = '';
        for (let j = 0; j < token.rows[i].length; j++) {
          row += this.tablecell(token.rows[i][j]);
        }
        body += this.tablerow({ text: row });
      }
      if (body) {
        body = `<tbody>${body}</tbody>`;
      }
      return `<table class="cb-preview-table"><thead>${headerRow}</thead>${body}</table>\n`;
    },

    image({ href, title, text }: Tokens.Image): string {
      const src = href || '';
      const alt = text ? escapeHtml(text) : '';
      const titleAttr = title ? ` title="${escapeHtml(title)}"` : '';
      return `<img src="${src}" alt="${alt}" class="cb-post-img" style="max-width: 100%; height: auto; margin: 16px 0; border: 2px solid var(--cb-border, #D8CDE5);" loading="lazy"${titleAttr}>`;
    },

    code({ text, lang, escaped }: Tokens.Code): string {
      const language = (lang || '').match(/^\S*/)?.[0] || '';
      const langClass = language ? ` class="language-${escapeHtml(language)}"` : '';
      const content = escaped ? text : escapeHtml(text);
      return `<pre><code${langClass}>${content}</code></pre>\n`;
    },

    blockquote({ tokens }: Tokens.Blockquote): string {
      const body = this.parser.parse(tokens).trim();
      return `<blockquote>${body}</blockquote>\n`;
    },

    text(token: Tokens.Text | Tokens.Escape): string {
      if ('tokens' in token && token.tokens) {
        return this.parser.parseInline(token.tokens);
      }
      if ('escaped' in token && token.escaped) {
        return token.text;
      }
      return token.text
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');
    },
  },
});

/**
 * Battle-tested CommonMark / GFM Markdown to HTML parser for reader presentation.
 */
export function markdownToHtml(md: string): string {
  if (!md) return '';
  return (markedInstance.parse(md, { async: false }) as string).trim();
}

/**
 * Reading time estimation helper.
 */
export function estimateReadingTime(content: any): string {
  if (!content) return '1 min read';
  const str = String(content)
    .replace(/<[^>]*>/g, ' ')
    .replace(/[#*_~`>-]/g, ' ');
  const words = str.trim().split(/\s+/).filter(Boolean).length;
  const minutes = Math.max(1, Math.ceil(words / 200));
  return `${minutes} min read`;
}

/**
 * Initials extraction helper.
 */
export function extractInitials(name?: string): string {
  if (!name) return 'CB';
  const parts = String(name).trim().split(/\s+/);
  if (parts.length >= 2) {
    return (parts[0][0] + parts[1][0]).toUpperCase();
  }
  return String(name).slice(0, 2).toUpperCase();
}

/**
 * Parses markdown body and YAML frontmatter.
 */
export function parseMarkdownWithFrontmatter<T extends object = Record<string, any>>(
  raw: string
): { frontmatter: T; content: string } {
  if (!raw) {
    return { frontmatter: {} as T, content: '' };
  }

  const normalizedRaw = raw.replace(/\r\n/g, '\n');
  if (normalizedRaw.startsWith('---\n') || normalizedRaw === '---') {
    const lines = normalizedRaw.split('\n');
    let closingIndex = -1;
    for (let i = 1; i < lines.length; i++) {
      if (lines[i].trim() === '---') {
        closingIndex = i;
        break;
      }
    }

    if (closingIndex !== -1) {
      const yamlStr = lines.slice(1, closingIndex).join('\n');
      const content = lines.slice(closingIndex + 1).join('\n');

      let frontmatter = {} as T;
      if (yamlStr.trim()) {
        const loaded = yaml.load(yamlStr) as any;
        if (loaded && typeof loaded === 'object') {
          frontmatter = loaded;
          for (const key of Object.keys(frontmatter)) {
            const val = (frontmatter as any)[key];
            if (val instanceof Date) {
              (frontmatter as any)[key] = val.toISOString();
            }
          }
        }
      }

      return { frontmatter, content: content.startsWith('\n') ? content.slice(1) : content };
    }
  }

  return { frontmatter: {} as T, content: normalizedRaw };
}

/**
 * Serializes frontmatter and content into a markdown document with YAML frontmatter.
 */
export function serializeMarkdownWithFrontmatter<T extends object>(
  frontmatter: T,
  content: string
): string {
  const yamlStr = yaml.dump(frontmatter, {
    lineWidth: -1,
    noRefs: true,
    quotingType: '"',
  });
  return `---\n${yamlStr}---\n\n${content.trim()}\n`;
}

/**
 * Resolve template path for LiquidJS loader using the active resolver.
 */
export function resolveTemplatePath(
  _dir: string,
  file: string,
  ext?: string,
  resolver?: TemplateResolver
): string {
  const clean = file.replace(/^\.?\//, '');
  if (resolver && resolver.hasTemplate(clean)) return clean;

  if (
    _dir &&
    !file.startsWith('/') &&
    !file.startsWith('_layouts/') &&
    !file.startsWith('_includes/') &&
    !file.startsWith('templates/')
  ) {
    const cleanDir = _dir.replace(/^\.?\//, '').replace(/\/$/, '');
    const joined = `${cleanDir}/${clean}`;
    if (resolver && resolver.hasTemplate(joined)) {
      return joined.endsWith('.liquid') ? joined : `${joined}.liquid`;
    }
  }

  const withExt = clean.endsWith('.liquid')
    ? clean
    : `${clean}${ext ? (ext.startsWith('.') ? ext : `.${ext}`) : '.liquid'}`;

  if (resolver && resolver.hasTemplate(withExt)) return withExt;
  if (withExt.startsWith('templates/')) {
    const stripped = withExt.replace(/^templates\//, '');
    if (resolver && resolver.hasTemplate(stripped)) return stripped;
  }
  if (resolver && resolver.hasTemplate(`_layouts/${withExt}`)) return `_layouts/${withExt}`;
  if (resolver && resolver.hasTemplate(`_includes/${withExt}`)) return `_includes/${withExt}`;
  return withExt;
}

/**
 * Factory for configured Liquid engine backed by a TemplateResolver.
 */
export function createLiquidEngine(
  resolver: TemplateResolver,
  options?: { cache?: boolean }
): Liquid {
  const customFs = {
    readFileSync: (file: string) => {
      const content = resolver.getTemplate(file);
      if (content === undefined || typeof content !== 'string') {
        throw new Error(`Virtual template not found: ${file}`);
      }
      return content;
    },
    readFile: async (file: string) => {
      const content = await resolver.getTemplate(file);
      if (content === undefined) {
        throw new Error(`Virtual template not found: ${file}`);
      }
      return content;
    },
    existsSync: (file: string) => {
      const exists = resolver.hasTemplate(file);
      return typeof exists === 'boolean' ? exists : true;
    },
    exists: async (file: string) => {
      return await resolver.hasTemplate(file);
    },
    resolve: (_root: string, file: string, ext?: string) => {
      return resolveTemplatePath(_root, file, ext, resolver);
    },
    dirname: (file: string) => {
      const lastSlash = file.lastIndexOf('/');
      return lastSlash === -1 ? '' : file.slice(0, lastSlash);
    },
    containsSync: () => true,
    contains: async () => true,
    sep: '/',
  };

  const engine = new Liquid({
    cache: options?.cache ?? false,
    fs: customFs,
  });

  // 1. Reading time filter
  engine.registerFilter('reading_time', estimateReadingTime);
  engine.registerFilter('readingTime', estimateReadingTime);

  // 2. Initials avatar fallback filter
  engine.registerFilter('initials', extractInitials);

  // 3. Markdown filter
  engine.registerFilter('markdown', (v: any) => markdownToHtml(String(v || '')));

  // 4. Custom date formatting filters
  engine.registerFilter('formatDate', function (this: any, dateVal: any, format = '%B %d, %Y') {
    const dateFilter = (engine as any).filters?.date;
    if (typeof dateFilter === 'function') {
      return dateFilter.call(this, dateVal, format);
    }
    return dateVal;
  });
  engine.registerFilter('format_date', function (this: any, dateVal: any, format = '%B %d, %Y') {
    const dateFilter = (engine as any).filters?.date;
    if (typeof dateFilter === 'function') {
      return dateFilter.call(this, dateVal, format);
    }
    return dateVal;
  });

  // 5. Truncate words filter aliases
  engine.registerFilter('truncateWords', function (this: any, val: any, count: number, ellipsis?: string) {
    const truncFilter = (engine as any).filters?.truncatewords;
    if (typeof truncFilter === 'function') {
      return truncFilter.call(this, val, count, ellipsis);
    }
    return val;
  });
  engine.registerFilter('truncate_words', function (this: any, val: any, count: number, ellipsis?: string) {
    const truncFilter = (engine as any).filters?.truncatewords;
    if (typeof truncFilter === 'function') {
      return truncFilter.call(this, val, count, ellipsis);
    }
    return val;
  });

  // 6. Jekyll-compatible filters: to_integer, group_by, group_by_exp, sort_exp, where_exp, relative_url, absolute_url
  engine.registerFilter('to_integer', (val: any) => {
    if (typeof val === 'number' && !Number.isNaN(val)) {
      return Math.trunc(val);
    }
    const str = String(val ?? '');
    const match = str.match(/^\s*([+-]?\d+)/);
    return match ? parseInt(match[1], 10) : '';
  });

  engine.registerFilter('group_by', (arr: any, prop: string) => {
    if (!Array.isArray(arr)) return [];
    const map = new Map<any, any[]>();
    for (const item of arr) {
      const key = item && typeof item === 'object' ? (item[prop] ?? '') : '';
      if (!map.has(key)) map.set(key, []);
      map.get(key)!.push(item);
    }
    return Array.from(map.entries()).map(([name, items]) => ({
      name,
      items,
      size: items.length,
    }));
  });

  engine.registerFilter('group_by_exp', function (this: any, arr: any, varName: string, exp: string) {
    if (!Array.isArray(arr) || !varName || !exp) return [];
    const baseScope =
      this && this.context && typeof this.context.getAll === 'function'
        ? this.context.getAll()
        : {};
    const map = new Map<any, any[]>();
    for (const item of arr) {
      let key: any = '';
      try {
        key = (engine as any).evalValueSync(String(exp), { ...baseScope, [varName]: item });
      } catch {
        key = '';
      }
      const normKey = key === undefined || key === null ? '' : key;
      if (!map.has(normKey)) map.set(normKey, []);
      map.get(normKey)!.push(item);
    }
    return Array.from(map.entries()).map(([name, items]) => ({
      name,
      items,
      size: items.length,
    }));
  });

  engine.registerFilter('sort_exp', function (this: any, arr: any, varName: string, exp: string) {
    if (!Array.isArray(arr) || !varName || !exp) return Array.isArray(arr) ? arr : [];
    const baseScope =
      this && this.context && typeof this.context.getAll === 'function'
        ? this.context.getAll()
        : {};
    const decorated = arr.map((item, idx) => {
      let val: any = '';
      try {
        val = (engine as any).evalValueSync(String(exp), { ...baseScope, [varName]: item });
      } catch {
        val = '';
      }
      return { item, idx, val };
    });
    decorated.sort((a, b) => {
      if (typeof a.val === 'number' && typeof b.val === 'number') {
        return a.val - b.val || a.idx - b.idx;
      }
      const sa = String(a.val ?? '');
      const sb = String(b.val ?? '');
      return sa.localeCompare(sb, undefined, { numeric: true }) || a.idx - b.idx;
    });
    return decorated.map((d) => d.item);
  });

  engine.registerFilter('where_exp', function (this: any, arr: any, varName: string, exp: string) {
    if (!Array.isArray(arr) || !varName || !exp) return [];
    const baseScope =
      this && this.context && typeof this.context.getAll === 'function'
        ? this.context.getAll()
        : {};
    return arr.filter((item) => {
      try {
        const out = engine.parseAndRenderSync(
          `{% if ${exp} %}true{% endif %}`,
          { ...baseScope, [varName]: item }
        );
        return out.trim() === 'true';
      } catch {
        try {
          const val = (engine as any).evalValueSync(String(exp), { ...baseScope, [varName]: item });
          return Boolean(val);
        } catch {
          return false;
        }
      }
    });
  });

  engine.registerFilter('relative_url', (val: any) => {
    const str = String(val ?? '').trim();
    if (!str) return '/';
    if (/^https?:\/\//i.test(str)) return str;
    return str.startsWith('/') ? str : `/${str}`;
  });

  engine.registerFilter('absolute_url', function (this: any, val: any) {
    const str = String(val ?? '').trim();
    if (/^https?:\/\//i.test(str)) return str;
    const baseScope =
      this && this.context && typeof this.context.getAll === 'function'
        ? this.context.getAll()
        : {};
    const siteUrl = String(baseScope?.site?.url || '').replace(/\/+$/, '');
    const rel = !str ? '/' : str.startsWith('/') ? str : `/${str}`;
    return siteUrl ? `${siteUrl}${rel}` : rel;
  });

  return engine;
}
