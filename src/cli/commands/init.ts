import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { bundledTemplates } from '../../templates.bundle';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export interface InitOptions {
  dir?: string;
  force?: boolean;
}

export async function initCommand(targetDirArg?: string, options: InitOptions = {}): Promise<string> {
  const targetDir = path.resolve(targetDirArg || options.dir || process.cwd());

  if (!fs.existsSync(targetDir)) {
    fs.mkdirSync(targetDir, { recursive: true });
  }

  // Find starter templates directory
  const candidateDirs = [
    path.resolve(targetDir, 'templates/starter'),
    path.resolve(process.cwd(), 'templates/starter'),
    path.resolve(__dirname, '../../../templates/starter'),
    path.resolve(__dirname, '../../templates/starter'),
    path.resolve(__dirname, '../templates/starter'),
  ];

  let starterDir: string | undefined;
  for (const dir of candidateDirs) {
    if (fs.existsSync(dir) && fs.existsSync(path.join(dir, '_layouts'))) {
      starterDir = dir;
      break;
    }
  }

  if (starterDir && starterDir !== targetDir) {
    copyRecursive(starterDir, targetDir, options.force);
  } else {
    // Scaffold complete structure using bundled templates and starter assets
    scaffoldComplete(targetDir, options.force);
  }

  console.log(`\n  \x1b[32m✔\x1b[0m Publication initialized successfully!`);
  console.log(`\n  Next steps:`);
  const rel = path.relative(process.cwd(), targetDir);
  if (rel) {
    console.log(`    cd ${rel}`);
  }
  console.log(`    chalkstudio dev\n`);

  return targetDir;
}

function copyRecursive(src: string, dest: string, force = false) {
  if (!fs.existsSync(dest)) {
    fs.mkdirSync(dest, { recursive: true });
  }
  const entries = fs.readdirSync(src, { withFileTypes: true });
  for (const entry of entries) {
    const srcPath = path.join(src, entry.name);
    const destPath = path.join(dest, entry.name);

    if (entry.isDirectory()) {
      copyRecursive(srcPath, destPath, force);
    } else {
      if (!fs.existsSync(destPath) || force) {
        fs.copyFileSync(srcPath, destPath);
      }
    }
  }
}

function scaffoldComplete(targetDir: string, force = false) {
  // Ensure directories
  fs.mkdirSync(path.join(targetDir, '_layouts'), { recursive: true });
  fs.mkdirSync(path.join(targetDir, '_includes'), { recursive: true });
  fs.mkdirSync(path.join(targetDir, 'assets', 'css'), { recursive: true });
  fs.mkdirSync(path.join(targetDir, 'content', 'posts'), { recursive: true });
  fs.mkdirSync(path.join(targetDir, 'content', 'notes'), { recursive: true });
  fs.mkdirSync(path.join(targetDir, 'content', 'authors'), { recursive: true });
  fs.mkdirSync(path.join(targetDir, 'content', 'images'), { recursive: true });

  const configPath = path.join(targetDir, '_config.yml');
  if (!fs.existsSync(configPath) || force) {
    fs.writeFileSync(
      configPath,
      `title: "My Publication"
url: "http://localhost:8787"
description: "Edge-native publication platform and CMS"

storage:
  provider: "fs"
  directory: "./content"

cache:
  provider: "memory"
  ttl: 3600

auth:
  provider: "local"
  default_user:
    email: "editor@chalkstudio.local"
    name: "Editor"
`,
      'utf-8'
    );
  }

  // Populate all bundled templates
  for (const [relPath, content] of Object.entries(bundledTemplates)) {
    const destPath = path.join(targetDir, relPath);
    if (!fs.existsSync(destPath) || force) {
      fs.mkdirSync(path.dirname(destPath), { recursive: true });
      fs.writeFileSync(destPath, content, 'utf-8');
    }
  }

  // Assets
  const cssPath = path.join(targetDir, 'assets', 'css', 'style.css');
  if (!fs.existsSync(cssPath) || force) {
    fs.writeFileSync(
      cssPath,
      `/* ChalkStudio Publication Stylesheet */
:root {
  --cb-font-sans: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
  --cb-font-serif: "Newsreader", Georgia, Cambria, "Times New Roman", Times, serif;
  --cb-font-mono: ui-monospace, SFMono-Regular, "SF Mono", Menlo, Consolas, monospace;
}
`,
      'utf-8'
    );
  }

  const logoPath = path.join(targetDir, 'assets', 'logo.svg');
  if (!fs.existsSync(logoPath) || force) {
    fs.writeFileSync(
      logoPath,
      `<svg width="320" height="320" viewBox="0 0 320 320" fill="none" xmlns="http://www.w3.org/2000/svg">
<rect width="320" height="320" fill="#6C29B9"/>
<path d="M286.396 70.6963C285.788 70.4996 285.18 70.3031 284.572 70.1064C283.948 72.215 283.327 74.3251 282.702 76.4336L248.97 190.305C248.345 192.413 247.719 194.521 247.095 196.63C251.284 197.986 255.473 199.342 259.662 200.698C260.391 198.624 261.12 196.548 261.85 194.474C270.032 171.2 278.213 147.925 286.396 124.651V286.393H33.6084V33.6064H286.396V70.6963ZM154.957 93.3086C136.586 90.2469 114.842 96.7717 98.335 110.075C81.5519 123.601 69.4198 144.766 71.752 171.419C76.2202 222.482 116.17 252.542 154.006 250.44C165.775 249.787 174.616 246.796 181.443 242.561C188.229 238.351 192.496 233.229 195.467 229.255C196.797 227.476 197.514 226.431 198.268 225.424C198.303 225.455 198.341 225.485 198.377 225.518C208.624 234.667 222.611 238.015 234.498 236.395C246.205 234.798 258.751 227.632 260.622 213.129L243.292 210.894C242.833 214.446 239.651 218.056 232.138 219.081C224.804 220.081 216.076 217.896 210.015 212.484C207.603 210.331 204.805 208.311 201.58 207.337C197.845 206.209 194.176 206.677 190.997 208.473C188.324 209.983 186.42 212.211 185.199 213.755C184.064 215.19 182.472 217.453 181.471 218.793C179.054 222.027 176.33 225.169 172.231 227.712C168.174 230.229 162.236 232.482 153.037 232.993C125.079 234.546 92.8456 212.025 89.1592 169.896C87.4141 149.952 96.2912 134.163 109.299 123.68C122.582 112.974 139.41 108.433 152.085 110.545C165.582 112.794 174.43 119.115 179.782 127.61C185.271 136.323 187.619 148.204 186.185 162.193C184.252 181.038 169.517 194.537 153.521 194.537C143.796 194.537 137.337 191.537 133.149 187.454C128.872 183.282 126.196 177.225 125.527 169.866C124.763 161.458 131.971 149.105 146.531 149.105V131.632C120.321 131.632 106.56 154.228 108.125 171.448C109.091 182.072 113.114 192.322 120.95 199.964C128.877 207.694 139.949 212.011 153.521 212.011C179.608 212.011 200.841 190.563 203.567 163.977C205.282 147.252 202.679 131.174 194.566 118.297C186.317 105.203 172.913 96.3013 154.957 93.3086Z" fill="white"/>
</svg>
`,
      'utf-8'
    );
  }

  // Seed Content
  const postPath = path.join(targetDir, 'content', 'posts', 'welcome-to-chalkstudio.md');
  if (!fs.existsSync(postPath) || force) {
    fs.writeFileSync(
      postPath,
      `---
title: "Welcome to ChalkStudio"
slug: "welcome-to-chalkstudio"
layout: "post"
author: "admin"
kicker: "ANNOUNCEMENT"
excerpt: "Welcome to your new ChalkStudio publication. A database-less, edge-portable publication platform."
draft: false
featured: true
uploaded_at: "2026-10-15T12:00:00.000Z"
updated_at: "2026-10-15T12:00:00.000Z"
tags: ["welcome", "chalkstudio"]
---

# Welcome to ChalkStudio

This is your first article published with **ChalkStudio**.

ChalkStudio is an ultra-lightweight, database-less, edge-portable publication engine and CMS.

## Getting Started

1. Edit templates directly in \`_layouts/\` and \`_includes/\`.
2. Write content in \`content/posts/\` as standard Markdown files with YAML frontmatter.
3. Access the editorial studio at \`/admin\`.
`,
      'utf-8'
    );
  }

  const authorPath = path.join(targetDir, 'content', 'authors', 'admin.md');
  if (!fs.existsSync(authorPath) || force) {
    fs.writeFileSync(
      authorPath,
      `---
name: "Publication Editor"
username: "admin"
role: "Lead Editor"
bio: "Editor-in-chief and contributor to ChalkStudio."
avatar: ""
updated_at: "2026-10-15T12:00:00.000Z"
---

Editor-in-chief profile and biographical notes.
`,
      'utf-8'
    );
  }

  const notePath = path.join(targetDir, 'content', 'notes', 'sample-note.md');
  if (!fs.existsSync(notePath) || force) {
    fs.writeFileSync(
      notePath,
      `---
title: "Sample Scratchpad Note"
author: "admin"
pinned: true
tags: ["ideas", "drafts"]
created_at: "2026-10-15T12:00:00.000Z"
updated_at: "2026-10-15T12:00:00.000Z"
---

Ideas for future dispatches and technical deep dives.
`,
      'utf-8'
    );
  }
}
