import { TemplateResolver } from './types';
import { MemoryTemplateResolver } from './resolvers/memory';
import { FsTemplateResolver } from './resolvers/fs';
import {
  createLiquidEngine,
  markdownToHtml,
  estimateReadingTime,
  extractInitials,
  parseMarkdownWithFrontmatter,
  serializeMarkdownWithFrontmatter,
  resolveTemplatePath,
} from './engine';
import { bundledTemplates } from '../templates.bundle';

export * from './types';
export * from './resolvers/memory';
export * from './resolvers/fs';
export * from './engine';

/**
 * Global Virtual Template Registry
 * Pre-populated with bundled starter templates.
 * Contains ZERO .liquid files in the core src/ codebase.
 */
export const templateRegistry: Record<string, string> = {
  ...bundledTemplates,
};

/**
 * Default memory resolver backed by the template registry.
 */
export const defaultTemplateResolver = new MemoryTemplateResolver(templateRegistry);

/**
 * Lookup a template string from the virtual registry.
 */
export function lookupTemplate(file: string): string | undefined {
  if (templateRegistry[file] !== undefined) {
    return templateRegistry[file];
  }
  return defaultTemplateResolver.lookup(file);
}

/**
 * Virtual Filesystem adapter for LiquidJS without Node.js fs dependencies.
 */
export const virtualFS = {
  readFileSync: (file: string) => {
    const content = lookupTemplate(file);
    if (content === undefined) {
      throw new Error(`Virtual template not found: ${file}`);
    }
    return content;
  },
  readFile: async (file: string) => {
    const content = lookupTemplate(file);
    if (content === undefined) {
      throw new Error(`Virtual template not found: ${file}`);
    }
    return content;
  },
  existsSync: (file: string) => {
    return lookupTemplate(file) !== undefined;
  },
  exists: async (file: string) => {
    return lookupTemplate(file) !== undefined;
  },
  resolve: (_root: string, file: string, ext?: string) => {
    return resolveTemplatePath(_root, file, ext, defaultTemplateResolver);
  },
  dirname: (file: string) => {
    const lastSlash = file.lastIndexOf('/');
    return lastSlash === -1 ? '' : file.slice(0, lastSlash);
  },
  containsSync: () => true,
  contains: async () => true,
  sep: '/',
};

/**
 * Global Liquid engine backed by the default resolver.
 */
export const liquidEngine = createLiquidEngine(defaultTemplateResolver, { cache: true });

/**
 * Render a template by path or name with context and optional custom resolver.
 */
export async function renderTemplate(
  templateName: string,
  context: Record<string, any> = {},
  resolver?: TemplateResolver
): Promise<string> {
  const activeResolver = resolver || defaultTemplateResolver;
  const engine =
    activeResolver === defaultTemplateResolver
      ? liquidEngine
      : createLiquidEngine(activeResolver, { cache: false });

  const resolved = resolveTemplatePath('', templateName, undefined, activeResolver);
  return await engine.renderFile(resolved, context);
}

/**
 * Evaluate inline Liquid tags ({% ... %} and {{ ... }}) inside a document's markdown content
 * while shielding fenced markdown code blocks from accidental evaluation.
 */
export async function renderInlineLiquid(
  rawContent: string,
  context: Record<string, any> = {},
  resolver?: TemplateResolver
): Promise<string> {
  if (!rawContent || (!rawContent.includes('{%') && !rawContent.includes('{{'))) {
    return rawContent;
  }

  const codeBlocks: string[] = [];
  const shielded = rawContent.replace(/```[\s\S]*?```/g, (match) => {
    const idx = codeBlocks.length;
    codeBlocks.push(match);
    return `__CHALKSTUDIO_CODE_BLOCK_${idx}__`;
  });

  if (!shielded.includes('{%') && !shielded.includes('{{')) {
    return rawContent;
  }

  const activeResolver = resolver || defaultTemplateResolver;
  const engine =
    activeResolver === defaultTemplateResolver
      ? liquidEngine
      : createLiquidEngine(activeResolver, { cache: false });

  try {
    const rendered = await engine.parseAndRender(shielded, context);
    return String(rendered).replace(
      /__CHALKSTUDIO_CODE_BLOCK_(\d+)__/g,
      (_m: string, i: string) => codeBlocks[Number(i)] ?? ''
    );
  } catch {
    return rawContent;
  }
}
