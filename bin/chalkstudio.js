#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

async function main() {
  const distPath = path.resolve(__dirname, '../dist/cli/index.js');
  const srcPath = path.resolve(__dirname, '../src/cli/index.js');

  let cliModule;
  if (fs.existsSync(distPath)) {
    cliModule = await import(distPath);
  } else if (fs.existsSync(srcPath)) {
    cliModule = await import(srcPath);
  } else {
    cliModule = await import('../src/cli/index.ts');
  }

  return await cliModule.runCli(process.argv.slice(2));
}

main().catch((err) => {
  console.error(err.message || err);
  process.exit(1);
});
