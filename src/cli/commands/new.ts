import fs from 'node:fs';
import path from 'node:path';
import yaml from 'js-yaml';

export interface NewOptions {
  title?: string;
  author?: string;
  draft?: boolean;
  dir?: string;
}

export async function newCommand(
  type: string,
  slug: string,
  options: NewOptions = {}
): Promise<string> {
  if (!type || !slug) {
    throw new Error('Usage: chalkstudio new <post|author|note> <slug> [options]');
  }

  const normalizedType = type.toLowerCase();
  const rootDir = path.resolve(options.dir || process.cwd());
  const now = new Date().toISOString();

  let targetSubdir = '';
  let filename = `${slug}.md`;
  let frontmatter: Record<string, any> = {};
  let content = '';

  switch (normalizedType) {
    case 'post': {
      targetSubdir = path.join('content', 'posts');
      const title = options.title || slug.replace(/[-_]/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
      const author = options.author || 'Contributor';
      const isDraft = options.draft !== undefined ? Boolean(options.draft) : true;

      frontmatter = {
        title,
        slug,
        author,
        draft: isDraft,
        uploaded_at: isDraft ? null : now,
        updated_at: now,
        tags: [],
      };
      content = 'Write your content here...\n';
      break;
    }

    case 'author': {
      targetSubdir = path.join('content', 'authors');
      const name = options.title || slug.replace(/[-_]/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());

      frontmatter = {
        name,
        username: slug,
        role: 'Contributor',
        avatar: '',
        updated_at: now,
      };
      content = 'Author bio and background narrative...\n';
      break;
    }

    case 'note': {
      targetSubdir = path.join('content', 'notes');
      const title = options.title || slug.replace(/[-_]/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
      const author = options.author || 'Contributor';

      frontmatter = {
        title,
        author,
        pinned: false,
        tags: [],
        created_at: now,
        updated_at: now,
      };
      content = 'Scratchpad notes and architectural musings...\n';
      break;
    }

    default:
      throw new Error(`Unknown content type: "${type}". Must be "post", "author", or "note".`);
  }

  const outDir = path.join(rootDir, targetSubdir);
  if (!fs.existsSync(outDir)) {
    fs.mkdirSync(outDir, { recursive: true });
  }

  const filePath = path.join(outDir, filename);
  if (fs.existsSync(filePath)) {
    throw new Error(`File already exists at ${path.relative(process.cwd(), filePath)}`);
  }

  const yamlStr = yaml.dump(frontmatter, { lineWidth: -1, quotingType: '"' });
  const fileContent = `---\n${yamlStr}---\n\n${content}`;

  fs.writeFileSync(filePath, fileContent, 'utf-8');

  console.log(`\n  \x1b[32m✔\x1b[0m Created new ${normalizedType}: \x1b[36m${path.relative(process.cwd(), filePath)}\x1b[0m\n`);
  return filePath;
}
