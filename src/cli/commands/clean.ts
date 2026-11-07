import fs from 'node:fs';
import path from 'node:path';

export interface CleanOptions {
  dir?: string;
}

export async function cleanCommand(options: CleanOptions = {}): Promise<string[]> {
  const rootDir = path.resolve(options.dir || process.cwd());
  const cleanDirs = ['.chalkstudio', '.wrangler', 'dist', '.cache'];
  const removed: string[] = [];

  for (const dirName of cleanDirs) {
    const fullPath = path.join(rootDir, dirName);
    if (fs.existsSync(fullPath)) {
      try {
        fs.rmSync(fullPath, { recursive: true, force: true });
        removed.push(dirName);
      } catch (err: any) {
        console.warn(`Warning: Could not remove ${dirName}: ${err?.message}`);
      }
    }
  }

  console.log(`\n  \x1b[32m✔\x1b[0m Cleaned ${removed.length} directory(s): ${removed.join(', ') || 'none'}\n`);
  return removed;
}
