import fs from 'node:fs';
import path from 'node:path';
import { createZipArchive, extractZipArchive } from '../zip';

export interface ArchiveOptions {
  out?: string;
  force?: boolean;
  dir?: string;
}

export async function archiveCommand(
  action: string,
  targetOrZip?: string,
  options: ArchiveOptions = {}
): Promise<string | string[]> {
  const rootDir = path.resolve(options.dir || process.cwd());
  const contentDir = path.join(rootDir, 'content');

  const normalizedAction = (action || '').toLowerCase();

  if (normalizedAction === 'export') {
    if (!fs.existsSync(contentDir)) {
      throw new Error(`Content directory not found at: ${contentDir}`);
    }

    const dateStr = new Date().toISOString().split('T')[0];
    const defaultZipName = `chalkstudio-backup-${dateStr}.zip`;
    const outPath = options.out
      ? path.resolve(options.out)
      : path.join(rootDir, defaultZipName);

    createZipArchive(contentDir, outPath);

    console.log(`\n  \x1b[32m✔\x1b[0m Content archive exported to: \x1b[36m${path.relative(process.cwd(), outPath)}\x1b[0m\n`);
    return outPath;
  }

  if (normalizedAction === 'import') {
    const zipFile = targetOrZip;
    if (!zipFile) {
      throw new Error('Usage: chalkstudio archive import <zipfile> [options]');
    }

    const resolvedZip = path.resolve(zipFile);
    if (!fs.existsSync(resolvedZip)) {
      throw new Error(`Zip archive not found at: ${resolvedZip}`);
    }

    if (!fs.existsSync(contentDir)) {
      fs.mkdirSync(contentDir, { recursive: true });
    }

    const extracted = extractZipArchive(resolvedZip, contentDir, { force: options.force });

    console.log(`\n  \x1b[32m✔\x1b[0m Successfully imported ${extracted.length} item(s) into: \x1b[36m${path.relative(process.cwd(), contentDir)}\x1b[0m\n`);
    return extracted;
  }

  throw new Error(`Unknown archive action: "${action}". Must be "export" or "import".`);
}
