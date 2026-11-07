# Agent Directive: Phase 3 — Packaging, CLI Tooling & Jekyll-Style Project Decoupling

> **Context**: You are continuing work on the **ChalkStudio CMS** codebase. Phases 1 & 2 (Core Architectural Abstraction, Storage & Cache Decoupling, and Jekyll-style `_config.yml`) are certified and 100% complete (235 tests passing).
>
> **Your Mission in Phase 3**:
> 1. **Complete Jekyll-Style Project & Layout Decoupling**: Decouple all theming, CSS, templating, and layout files from the core engine. Like Jekyll, the publication project directly owns `_layouts/`, `_includes/`, and `assets/`. The core app compiles Markdown, decodes frontmatter, executes Liquid templates, and injects data contexts, but **contains ZERO `.liquid` templates or stylesheets** in its core codebase.
> 2. **NPM Package Architecture (`@chalklabs/chalkstudio`)**: Package the engine as a standalone, consumable NPM package with a clean exports boundary.
> 3. **Standalone CLI Tooling (`chalkstudio` / alias `chlk`)**: Implement the full CLI suite (`init`, `dev`, `serve`, `clean`, `new`, `build`, `archive`) enabling zero-cloud local writing, development, scaffolding, and deployment bundling.
>
> **Core Identity & Constraints**:
> - Package name: `@chalklabs/chalkstudio`
> - CLI commands: `chalkstudio` and alias `chlk`
> - Strictly **NO** AI or heavyweight real-time collaboration in the core engine. Base functionality, extreme lightweight efficiency, and platform portability are paramount.
> - **Zero Regression**: All existing 235 unit and integration tests must continue to pass, with new tests added for template resolution, CLI commands, and project scaffolding.

---

## 1. The Core Architectural Philosophy: The Jekyll Model

### What Exists Now (Phases 1 & 2 Completed)
- `_config.yml` is parsed via `src/config/index.ts` with environment variable interpolation.
- `StorageAdapter` abstracts storage (`R2StorageAdapter`, `FsStorageAdapter`, `S3StorageAdapter`).
- `CacheAdapter` abstracts edge and memory caching (`CloudflareCacheAdapter`, `MemoryCacheAdapter`, `NoopCacheAdapter`).
- `AuthAdapter` provides pluggable auth (`cloudflare_access`, `local`, `bearer`).
- `createChalkStudioApp(options)` in `src/app.ts` provides a decoupled Hono app factory.

### The Problem to Eliminate
Right now, `src/templating.ts` has **25+ hardcoded static imports of Liquid templates**:
```typescript
import defaultLayout from './templates/_layouts/default.liquid';
import homeLayout from './templates/_layouts/home.liquid';
// ...
```
And `src/app.ts` calls `renderTemplate('_layouts/home.liquid', ...)` against this fixed internal registry.

**This couples "The Chalkboard" publication theme directly into the core engine!**

### How It Works in Jekyll (And How ChalkStudio Must Work)
In Jekyll, a site is simply a directory containing:
- `_config.yml`
- `_layouts/`
- `_includes/`
- `assets/`
- `_posts/` (or `content/posts/`)

There is no forced "theme bundle" layer. The user's project folder directly owns its layouts and includes.

1. **The Core Engine (`@chalklabs/chalkstudio`)**:
   - Contains **ZERO `.liquid` files** and **ZERO stylesheets** in its core source.
   - Purely the brain:
     - Sets up LiquidJS and custom filters (`formatDate`, `readingTime`, `truncateWords`, initials avatar generator, markdown converter).
     - Resolves templates from `./_layouts/` and `./_includes/` in the project directory.
     - Routes HTTP requests (`/`, `/stories`, `/posts/:slug`, `/authors/:username`, `/tags/:tag`, `/feed.xml`).
     - Passes standard data contexts (`post`, `feed_posts`, `hero_post`, `author`, `site`, `config`) to the layout templates.
     - Serves the Administrative Studio (`/admin`) and REST API (`/api/*`).
2. **The Project Directory**:
   - The user opens their project folder, edits `_layouts/post.liquid` or `assets/css/style.css`, and refreshes the browser.
   - During local development (`chalkstudio dev` on Node/Bun), the engine reads directly from `./_layouts/` and `./_includes/` on disk on every request. **No bundler, no compile step, instant refresh.**
3. **Cloudflare Workers (Deployment Only)**:
   - Cloudflare Workers have no runtime filesystem (`node:fs`).
   - Therefore, bundling is solely a **build-time deployment artifact**: when running `chalkstudio build --target cloudflare` (or `wrangler deploy`), the CLI scans `./_layouts/`, `./_includes/`, and `feed.xml.liquid` and inlines them into an in-memory template dictionary for the Worker isolate.

---

## 2. Technical Specifications

### 2.1 The Project Directory Structure

When a user initializes a publication using `chalkstudio init [dir]`, it produces this clean, Jekyll-style layout:

```
my-chalk-publication/
├── _config.yml                   # Site identity, storage, cache, auth, and pagination settings
├── _layouts/                     # Top-level page layouts
│   ├── default.liquid            # HTML shell (doctype, head, nav, footer)
│   ├── home.liquid               # Home page (hero_post + feed_posts)
│   ├── post.liquid               # Single article view
│   ├── stories.liquid            # Catalog archive view
│   ├── author.liquid             # Author bio & post list
│   └── page.liquid               # Generic standalone page
├── _includes/                    # Reusable partials
│   ├── head.liquid
│   ├── nav.liquid
│   ├── footer.liquid
│   ├── hero-card.liquid
│   ├── post-card-desktop.liquid
│   ├── post-card-mobile.liquid
│   ├── author-card.liquid
│   ├── post-meta.liquid
│   ├── seo-meta.liquid
│   ├── comments.liquid
│   ├── disqus.liquid
│   └── echothread.liquid
├── assets/                       # Public CSS, JS, fonts, and icons
│   ├── css/
│   │   └── style.css
│   └── logo.svg
├── feed.xml.liquid               # RSS 2.0 syndication template
└── content/                      # Content repository (managed by FsStorageAdapter or R2)
    ├── posts/                    # Articles with YAML frontmatter
    │   ├── welcome-to-chalk.md
    │   └── .revisions/           # Automatic OCC revision snapshots
    ├── notes/                    # Private scratchpad notes
    ├── authors/                  # Author profiles ([username].md)
    └── images/                   # Uploaded media assets
```

---

### 2.2 Template Resolver & Engine Abstraction (`src/templating/`)

Replace the hardcoded template imports in `src/templating.ts` with a clean, decoupled `TemplateResolver`.

#### 1. Template Resolver Contract (`src/templating/types.ts`)
```typescript
export interface TemplateResolver {
  /**
   * Resolves a template string by its relative path or include name:
   * e.g. '_layouts/home.liquid', 'hero-card', '_includes/nav.liquid', 'feed.xml.liquid'
   */
  getTemplate(path: string): Promise<string | undefined> | string | undefined;

  /**
   * Checks if a template exists
   */
  hasTemplate(path: string): Promise<boolean> | boolean;

  /**
   * Lists all available template paths
   */
  listTemplates(): Promise<string[]> | string[];
}
```

#### 2. Implementations
- **`FsTemplateResolver` (`src/templating/resolvers/fs.ts`)**:
  - Used in Node.js, Bun, and `chalkstudio dev`.
  - Searches `./_layouts/`, `./_includes/`, and the project root on disk.
  - Handles flexible key lookup:
    - `'hero-card'` -> `./_includes/hero-card.liquid`
    - `'_layouts/home.liquid'` -> `./_layouts/home.liquid`
    - `'feed.xml'` -> `./feed.xml.liquid` or `./_includes/feed.xml.liquid`
  - Reads files fresh from disk so theme/layout edits show up **instantly on reload with zero rebuilds**.
- **`MemoryTemplateResolver` (`src/templating/resolvers/memory.ts`)**:
  - Used in Cloudflare Workers and unit test environments.
  - Accepts a `Record<string, string>` map of templates.
  - Provides the identical lookup resolution without requiring filesystem access.

#### 3. Liquid Engine & Custom Filters (`src/templating/engine.ts`)
- Configures LiquidJS with custom file system backed by the active `TemplateResolver`.
- Registers standard Jekyll-compatible and ChalkStudio filters:
  - `date: "%B %d, %Y"`: Date formatting.
  - `reading_time`: Estimates reading time from word count.
  - `markdown`: Parses inline or block markdown.
  - `initials`: Extracts uppercase initials for avatar fallbacks (e.g. "Samuel O." -> "SO").
  - `truncatewords`: Truncates excerpts cleanly.
- Marked Markdown Parser:
  - Table rendering, code blocks, blockquotes, task lists.
- Frontmatter parser (`js-yaml`):
  - Parses frontmatter and markdown body cleanly.

#### 4. Reference Templates
- Move the current templates from `src/templates/` into `templates/starter/` (or a starter directory).
- In test environments or when a project has missing includes, the engine can use these starter templates as fallbacks so that all 235 existing tests pass seamlessly.

---

### 2.3 CLI Tooling Specification (`chalkstudio` / `chlk`)

Create the CLI at `bin/chalkstudio.js` (or `src/cli/index.ts` compiled to executable binary).

#### Binary Configuration
In `package.json`:
```json
{
  "name": "@chalklabs/chalkstudio",
  "bin": {
    "chalkstudio": "bin/chalkstudio.js",
    "chlk": "bin/chalkstudio.js"
  }
}
```

#### Commands to Implement:

#### 1. `chalkstudio init [directory]`
- Scaffolds a new publication project in the specified folder (or current directory if omitted).
- Creates the Jekyll-style layout:
  - `_config.yml` with sensible defaults.
  - `_layouts/` containing `default.liquid`, `home.liquid`, `post.liquid`, `stories.liquid`, `author.liquid`, `page.liquid`.
  - `_includes/` containing `hero-card.liquid`, `post-card-desktop.liquid`, `post-card-mobile.liquid`, `author-card.liquid`, `post-meta.liquid`, `seo-meta.liquid`, `comments.liquid`, `nav.liquid`, `footer.liquid`, `head.liquid`.
  - `assets/css/style.css` and `assets/logo.svg`.
  - `feed.xml.liquid` RSS template.
  - `content/` with subdirectories `posts/`, `notes/`, `authors/`, `images/`.
  - Starter seed content: a welcome post (`welcome-to-chalkstudio.md`), a default author profile (`author/admin.md`), and a sample scratchpad note.
- Outputs clear next steps:
  ```bash
  Publication initialized!
  cd <dir>
  chalkstudio dev
  ```

#### 2. `chalkstudio dev [options]`
- Options:
  - `-p, --port <number>`: Port to listen on (default: `8787` or `PORT` env).
  - `-h, --host <string>`: Host to bind to (default: `localhost` or `0.0.0.0`).
  - `-d, --dir <path>`: Project root directory (default: current working directory).
- Execution:
  - Loads `_config.yml` from project directory.
  - Instantiates `FsStorageAdapter` targeting `./content`.
  - Instantiates `FsTemplateResolver` targeting `./_layouts`, `./_includes`, and project root.
  - Instantiates `MemoryCacheAdapter`.
  - Instantiates `createAuthMiddleware({ provider: 'local' })` so `/admin` is immediately accessible without Cloudflare Access credentials.
  - Serves static assets from `./assets/` under `/assets/*`.
  - Boots local HTTP server using `@hono/node-server`.
  - Prints clean startup banner with URLs for:
    - Public reader: `http://localhost:8787/`
    - Editorial studio: `http://localhost:8787/admin`
    - Health check: `http://localhost:8787/health`
  - Re-reads templates and content on the fly from the filesystem on every request.

#### 3. `chalkstudio serve [options]`
- Similar to `dev`, but runs in production mode (emulates edge cache headers, pre-warms routes on write, enforces production config validation).

#### 4. `chalkstudio clean [options]`
- Wipes local temporary directories: `.chalkstudio/`, `.wrangler/`, `dist/`, and local cache directories.

#### 5. `chalkstudio new <type> <slug> [options]`
- Scaffolds a new content file with valid YAML frontmatter, default dates, and empty revision hash.
- Arguments & options:
  - `type`: `post` | `author` | `note`
  - `slug`: Target slug or ID
  - `--title <title>`: Post title or author name
  - `--author <author>`: Author username
  - `--draft`: Set `draft: true` (default `true` for new posts)
- Example:
  ```bash
  chalkstudio new post "edge-computing-in-2026" --title "Edge Computing in 2026" --author "samuel"
  ```
  Creates `content/posts/edge-computing-in-2026.md` with:
  ```yaml
  ---
  title: "Edge Computing in 2026"
  slug: "edge-computing-in-2026"
  author: "samuel"
  draft: true
  uploaded_at: null
  updated_at: "2026-10-15T..."
  tags: []
  ---

  Write your content here...
  ```

#### 6. `chalkstudio build [options]`
- Options:
  - `-t, --target <cloudflare|node|bun>`: Target deployment runtime (default: `cloudflare`).
  - `-o, --out <dir>`: Output directory (default: `dist/`).
- Actions:
  - If target is `cloudflare`:
    - Reads all files from `./_layouts/`, `./_includes/`, and `feed.xml.liquid` on disk.
    - Compiles them into a static template map (`templates.bundle.ts` or virtual template registry).
    - Generates or updates the Cloudflare Worker entrypoint with the bundled templates and `_config.yml`.
    - Runs bundle check (`wrangler deploy --dry-run`).
  - If target is `node`:
    - Generates standalone Node server entrypoint ready for containerization / Docker.

#### 7. `chalkstudio archive [export|import] [options]`
- `export`: Compresses `./content` into a clean, timestamped `.zip` archive (e.g. `chalkstudio-backup-2026-10-15.zip`).
- `import <zipfile>`: Safely unpacks an archive into `./content/` with collision protection.

---

### 2.4 Packaging Structure (`@chalklabs/chalkstudio`)

Organize the package exports cleanly:
```json
{
  "name": "@chalklabs/chalkstudio",
  "version": "1.0.0",
  "description": "Ultra-lightweight, database-less, edge-portable publication engine and CMS",
  "type": "module",
  "bin": {
    "chalkstudio": "./bin/chalkstudio.js",
    "chlk": "./bin/chalkstudio.js"
  },
  "main": "./dist/index.js",
  "types": "./dist/index.d.ts",
  "exports": {
    ".": {
      "types": "./dist/index.d.ts",
      "import": "./dist/index.js"
    },
    "./storage": {
      "types": "./dist/storage/index.d.ts",
      "import": "./dist/storage/index.js"
    },
    "./cache": {
      "types": "./dist/cache/index.d.ts",
      "import": "./dist/cache/index.js"
    },
    "./templating": {
      "types": "./dist/templating/index.d.ts",
      "import": "./dist/templating/index.js"
    },
    "./config": {
      "types": "./dist/config/index.d.ts",
      "import": "./dist/config/index.js"
    },
    "./node": {
      "types": "./dist/node.d.ts",
      "import": "./dist/node.js"
    }
  }
}
```

The CMS Admin Studio (`public/admin/index.html`) remains embedded within the core engine package, so any publication using `@chalklabs/chalkstudio` gets the full single-page editorial studio at `/admin` automatically!

---

## 3. Step-by-Step Implementation Roadmap

### Step 1: Template Resolver & Engine Abstraction
1. Create `src/templating/types.ts` defining `TemplateResolver`.
2. Create `src/templating/engine.ts` encapsulating LiquidJS, custom filters/tags, and markdown parsing without hardcoded imports.
3. Create `src/templating/resolvers/fs.ts` (filesystem reader for `./_layouts` and `./_includes`) and `src/templating/resolvers/memory.ts` (in-memory dictionary for tests/Workers).
4. Update `src/app.ts` so `createChalkStudioApp` accepts an optional `templates?: TemplateResolver | Record<string, string>`.
5. Move reference templates into `templates/starter/` (or default bundle) as fallbacks so all 235 existing tests pass with zero regression.

### Step 2: Filesystem Template Live-Loading (`FsTemplateResolver`)
1. Implement directory scanning and key normalization in `FsTemplateResolver`:
   - Checks `./_layouts/`, `./_includes/`, and root.
   - Live file reading without caching in dev mode so edits reflect instantly.
2. Write unit tests in `test/templating-fs.test.ts` verifying template resolution, includes, layout nesting, and missing template fallbacks.

### Step 3: Node.js Server Runner (`src/node.ts`)
1. Add `@hono/node-server` to dependencies.
2. Create `src/node.ts` exposing `startServer(options)`:
   - Sets up `FsStorageAdapter` (`./content`), `FsTemplateResolver` (`./_layouts`, `./_includes`), `MemoryCacheAdapter`, static file serving for `./assets/`, and `local` auth.
   - Starts Hono server on configured port.

### Step 4: Standalone CLI Tooling (`src/cli/`)
1. Implement the CLI entry point at `src/cli/index.ts` with executable shim at `bin/chalkstudio.js` (with `#!/usr/bin/env node`).
2. Implement commands:
   - `init` (scaffolds `_config.yml`, `_layouts/`, `_includes/`, `assets/`, `content/`, and starter files)
   - `dev` (runs `startServer` with live filesystem template & content reads)
   - `serve` (production mode server)
   - `clean` (wipes temp files)
   - `new` (scaffolds post, note, author)
   - `build` (compiles templates into bundle for Cloudflare or prepares Node runner)
   - `archive` (zips/unzips `./content/`)
3. Write unit and CLI tests in `test/cli.test.ts` testing `init`, `new`, `clean`, and `archive`.

### Step 5: Packaging & Build Scripts
1. Configure `tsconfig.build.json` or build bundler to emit clean ESM code to `dist/`.
2. Configure `package.json` scripts:
   - `build:package`: builds the core library and CLI.
   - `dev`: runs local dev CLI.
   - `test`: runs all tests via Vitest.
   - `typecheck`: `tsc --noEmit`.

### Step 6: Full Verification Gate
1. All 235 existing tests must pass without any modifications.
2. New test suites (`test/templating-fs.test.ts`, `test/templating-engine.test.ts`, `test/cli.test.ts`) must pass.
3. Run `chalkstudio init test-site && cd test-site && chalkstudio new post "hello-world"` in a temporary directory and verify clean scaffolding.
4. Verify `npm run typecheck` passes with 0 errors.
5. Verify `CI=true wrangler deploy --dry-run` still bundles the Cloudflare Worker target cleanly.

---

## 4. Key Constraints & Reminders
- **Keep Core Ultra-Lightweight**: Do NOT add heavy dependencies. Use native Node standard libraries (`node:fs`, `node:path`, `node:crypto`) where appropriate for CLI, and web standard APIs in the core engine.
- **Strictly NO AI in core**: Any AI features belong exclusively in Phase 5 as optional plugins (`@chalklabs/plugin-search`).
- **Strictly NO WebSockets / real-time CRDT in core**: ChalkStudio is a clean, OCC-protected file/document engine.
- **Preserve OCC**: Optimistic Concurrency Control must work identically across all storage adapters and CLI dev runs.
