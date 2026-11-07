# ChalkStudio CMS

> **ChalkStudio CMS** (`@chalklabs/chalkstudio`) is an ultra-lightweight, database-less, edge-portable Content Management System, publication engine, and editorial studio.
>
> Built around a **Jekyll-style directory model**, ChalkStudio provides zero-database flat-file Markdown publishing, an in-browser split-pane editorial studio at `/admin`, cryptographic Optimistic Concurrency Control (OCC), and complete runtime portability across **Cloudflare Workers**, **Node.js**, **Bun**, **Deno**, and **local zero-cloud development**.
>
> CLI Command: `chalkstudio` (alias: `chlk`) • Package: `@chalklabs/chalkstudio`

---

## Table of Contents
- [Philosophy & Core Principles](#philosophy--core-principles)
- [Architecture & The Jekyll Model](#architecture--the-jekyll-model)
  - [The Core Engine vs. The Publication Project](#the-core-engine-vs-the-publication-project)
  - [Project Directory Structure](#project-directory-structure)
- [Quick Start & Installation](#quick-start--installation)
  - [1. Instant Project Scaffolding via npx](#1-instant-project-scaffolding-via-npx)
  - [2. Global CLI Installation](#2-global-cli-installation)
  - [3. Local Development Link (From This Repository)](#3-local-development-link-from-this-repository)
  - [4. Installing as a Library Dependency](#4-installing-as-a-library-dependency)
- [CLI Reference (`chalkstudio` / `chlk`)](#cli-reference-chalkstudio--chlk)
  - [`chalkstudio init [directory]`](#chalkstudio-init-directory)
  - [`chalkstudio dev [options]`](#chalkstudio-dev-options)
  - [`chalkstudio serve [options]`](#chalkstudio-serve-options)
  - [`chalkstudio clean [options]`](#chalkstudio-clean-options)
  - [`chalkstudio new <type> <slug> [options]`](#chalkstudio-new-type-slug-options)
  - [`chalkstudio build [options]`](#chalkstudio-build-options)
  - [`chalkstudio archive <export|import> [options]`](#chalkstudio-archive-exportimport-options)
- [Configuration Specification (`_config.yml`)](#configuration-specification-_configyml)
  - [Sample `_config.yml`](#sample-_configyml)
  - [Environment Variable Interpolation](#environment-variable-interpolation)
- [Core Architectural Abstractions](#core-architectural-abstractions)
  - [1. Storage Abstraction (`StorageAdapter`)](#1-storage-abstraction-storageadapter)
  - [2. Cache Abstraction (`CacheAdapter`)](#2-cache-abstraction-cacheadapter)
  - [3. Template Resolver (`TemplateResolver`)](#3-template-resolver-templateresolver)
  - [4. Authentication & Identity (`createAuthMiddleware`)](#4-authentication--identity-createauthmiddleware)
  - [5. Application Factory (`createChalkStudioApp`)](#5-application-factory-createchalkstudioapp)
- [Editorial Studio & Admin Suite (`/admin`)](#editorial-studio--admin-suite-admin)
  - [1. Split-Pane Live Studio](#1-split-pane-live-studio)
  - [2. Notes Scratchpad & One-Click Story Promotion](#2-notes-scratchpad--one-click-story-promotion)
  - [3. Author Directory & Fallback Avatars](#3-author-directory--fallback-avatars)
  - [4. Media Drawer & Reference-Protected Deletion](#4-media-drawer--reference-protected-deletion)
  - [5. Optimistic Concurrency Control (OCC)](#5-optimistic-concurrency-control-occ)
- [Data Model & Storage Schema](#data-model--storage-schema)
- [HTTP API Reference](#http-api-reference)
- [Verification & Testing](#verification--testing)
- [Roadmap](#roadmap)
- [License](#license)

---

## Philosophy & Core Principles

ChalkStudio CMS is engineered under strict principles of simplicity and portability:

1. **Lightweight Over Bloat**: No SQL/NoSQL databases, no heavy microservices, no Redis dependency required for basic operation. Base functionality is lean, blazing fast, and radically simple to run.
2. **Flat-File Portability**: Content belongs to human-readable Markdown files with YAML frontmatter. Your content is never trapped inside a database schema; it can be edited with your favorite editor, versioned with Git, and moved between cloud hosts effortlessly.
3. **The Jekyll Model**: The core engine compiles Markdown, decodes frontmatter, executes Liquid templates, and routes requests, but contains **ZERO hardcoded `.liquid` templates or stylesheets** in its core codebase. The publication project directly owns its `_layouts/`, `_includes/`, `assets/`, and `_config.yml`.
4. **Universal Portability**: Runs natively across **Cloudflare Workers** (with R2 and Cache API), **Node.js** (via `@hono/node-server`), **Bun**, **Deno**, and local offline filesystems.
5. **Deterministic Edge Performance**: Edge-cached responses with sub-50ms TTFB. Publishing or editing an article automatically purges stale caches and eagerly warms new routes.
6. **Robust Concurrency Without a Database**: Multi-author teams collaborate safely through cryptographic SHA-256 Optimistic Concurrency Control (OCC) with automatic historical revision snapshots.
7. **Strictly NO Core AI Bloat**: The core engine is dedicated purely to rock-solid content creation, templating, and publishing. Base functionality, extreme lightweight efficiency, and platform portability are paramount.

---

## Architecture & The Jekyll Model

### The Core Engine vs. The Publication Project

```
┌─────────────────────────────────────────────────────────────────────────────┐
│                 CORE ENGINE PACKAGE: @chalklabs/chalkstudio                 │
│                                                                             │
│  - Universal Hono Router & Safe Request Dispatcher                          │
│  - Storage Adapters: FsStorageAdapter, R2StorageAdapter, S3StorageAdapter   │
│  - Cache Adapters: MemoryCacheAdapter, CloudflareCacheAdapter, NoopAdapter  │
│  - LiquidJS Template Engine & Custom Filters (formatDate, readingTime, etc) │
│  - Markdown Parser (marked) & YAML Frontmatter Parser (js-yaml)             │
│  - In-Browser Single-Page Editorial Studio (/admin)                         │
│  - REST API Engine (/api/posts, /api/notes, /api/authors, /api/media)       │
│  - Cryptographic Optimistic Concurrency Control (OCC) Engine                │
└──────────────────────────────────────┬──────────────────────────────────────┘
                                       │ Reads project templates & content
                                       ▼
┌─────────────────────────────────────────────────────────────────────────────┐
│                    YOUR PUBLICATION PROJECT DIRECTORY                       │
│                                                                             │
│  ├── _config.yml               # Site identity, storage, cache, and auth    │
│  ├── _layouts/                 # HTML templates (default, home, post, etc.) │
│  ├── _includes/                # Partials (nav, footer, cards, comments)    │
│  ├── assets/                   # CSS stylesheets, client scripts, images    │
│  ├── feed.xml.liquid           # RSS 2.0 syndication template               │
│  └── content/                  # Flat-file content repository               │
│      ├── posts/                # Markdown articles (.md) + .revisions/      │
│      ├── notes/                # Private scratchpad notes (.md)             │
│      ├── authors/              # Author bio profiles (.md)                  │
│      └── images/               # Binary media assets                        │
└─────────────────────────────────────────────────────────────────────────────┘
```

1. **In Local Development (`chalkstudio dev`)**:
   - The engine uses `FsTemplateResolver` and `FsStorageAdapter`.
   - Any edits to `_layouts/post.liquid`, `_includes/nav.liquid`, or `assets/css/style.css` are re-read directly from disk on the next browser refresh. **No bundler, no compile step, instant refresh.**
2. **In Cloudflare Workers (`chalkstudio build --target cloudflare`)**:
   - Because Cloudflare Worker isolates have no runtime `node:fs`, the build step scans `./_layouts`, `./_includes`, and `feed.xml.liquid` and inlines them into an in-memory dictionary for sub-millisecond edge execution.

---

### Project Directory Structure

Running `chalkstudio init my-publication` generates this layout:

```
my-publication/
├── _config.yml                   # Site identity, storage, cache, auth, and pagination settings
├── _layouts/                     # Top-level page layouts
│   ├── default.liquid            # HTML shell (doctype, head, nav, footer)
│   ├── home.liquid               # Home page (hero_post + feed_posts)
│   ├── post.liquid               # Single article view
│   ├── stories.liquid            # Catalog archive view
│   ├── author.liquid             # Author bio & post list
│   └── page.liquid               # Standalone generic page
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
└── content/                      # Content repository
    ├── posts/                    # Markdown articles with YAML frontmatter
    │   ├── welcome-to-chalkstudio.md
    │   └── .revisions/           # Automatic OCC revision snapshots
    ├── notes/                    # Private scratchpad notes
    ├── authors/                  # Author profiles ([username].md)
    └── images/                   # Uploaded media assets
```

---

## Quick Start & Installation

### 1. Instant Project Scaffolding via npx

No installation required. Run directly with `npx`:

```bash
# Scaffold a new publication
npx @chalklabs/chalkstudio init my-blog

# Navigate into the project
cd my-blog

# Start the local development server
npx @chalklabs/chalkstudio dev
```

Open your browser to:
- Public Reader: `http://localhost:8787/`
- Editorial Studio: `http://localhost:8787/admin`
- Health Check: `http://localhost:8787/health`

---

### 2. Global CLI Installation

Install the CLI globally on your machine:

```bash
npm install -g @chalklabs/chalkstudio

# Both commands are registered:
chalkstudio --version
chlk --version
```

---

### 3. Local Development Link (From This Repository)

If you are developing or contributing to the ChalkStudio core codebase:

```bash
# 1. Clone repository & install dependencies
git clone https://github.com/Chalk-Labs-dev/chalkstudio.git
cd chalkstudio
npm install

# 2. Build the package distribution
npm run build:package

# 3. Register global symlink
npm link
```

Now `chalkstudio` and `chlk` run your local development build globally across any terminal.

---

### 4. Installing as a Library Dependency

You can also use `@chalklabs/chalkstudio` programmatically inside an existing Node.js or Cloudflare Worker application:

```bash
npm install @chalklabs/chalkstudio
```

```typescript
import { createChalkStudioApp } from '@chalklabs/chalkstudio';
import { FsStorageAdapter } from '@chalklabs/chalkstudio/storage';
import { MemoryCacheAdapter } from '@chalklabs/chalkstudio/cache';
import { FsTemplateResolver } from '@chalklabs/chalkstudio/templating';
import { loadConfig } from '@chalklabs/chalkstudio/config';

const config = await loadConfig('./_config.yml');
const app = createChalkStudioApp({
  config,
  storage: new FsStorageAdapter('./content'),
  cache: new MemoryCacheAdapter(),
  templates: new FsTemplateResolver('.'),
});

export default app;
```

---

## CLI Reference (`chalkstudio` / `chlk`)

The CLI binary provides a complete developer workflow for zero-cloud local writing, project management, and deployment bundling.

```
USAGE
  $ chalkstudio <command> [options]
  $ chlk <command> [options]
```

### `chalkstudio init [directory]`
Scaffolds a new Jekyll-style publication project with all default layouts, includes, stylesheets, feed template, and starter content.
```bash
chalkstudio init my-new-blog
cd my-new-blog
chalkstudio dev
```

### `chalkstudio dev [options]`
Starts the local development server with instant template and content reloading directly from disk on every HTTP request.
- `-p, --port <number>`: Port to listen on (default: `8787` or `PORT` env).
- `--host <string>`: Host to bind to (default: `localhost`).
- `-d, --dir <path>`: Publication directory (default: current directory).

```bash
chalkstudio dev -p 3000 --host 0.0.0.0
```

### `chalkstudio serve [options]`
Starts a production-mode HTTP server emulating edge caching headers (`Cache-Control: public, max-age=3600, s-maxage=604800`) and cache pre-warming on writes.
- `-p, --port <number>`: Port to listen on (default: `8787`).
- `--host <string>`: Host to bind to.
- `-d, --dir <path>`: Publication directory.

```bash
chalkstudio serve -p 8080
```

### `chalkstudio clean [options]`
Safely wipes temporary build artifacts, `.chalkstudio/`, `.wrangler/`, and `dist/` directories.
- `-d, --dir <path>`: Publication directory.

```bash
chalkstudio clean
```

### `chalkstudio new <type> <slug> [options]`
Scaffolds a new content file with valid YAML frontmatter, default dates, and empty revision hash.
- `type`: `post` | `author` | `note`
- `slug`: Target filename slug
- `--title <title>`: Post title or author name
- `--author <author>`: Author username handle
- `--draft`: Flag post as draft (`draft: true`, default `true` for new posts)
- `-d, --dir <path>`: Publication directory

```bash
chalkstudio new post "distributed-systems" --title "Distributed Systems at the Edge" --author "samuel"
# Creates content/posts/distributed-systems.md
```

### `chalkstudio build [options]`
Compiles your publication for target deployment runtimes:
- `-t, --target <cloudflare|node|bun>`: Target runtime (default: `cloudflare`).
- `-o, --out <dir>`: Output directory (default: `dist/`).
- `-d, --dir <path>`: Publication directory.

```bash
# Build Cloudflare Worker deployment bundle
chalkstudio build --target cloudflare

# Build standalone containerized Node.js runner
chalkstudio build --target node -o ./dist
```

### `chalkstudio archive <export|import> [options]`
Creates or extracts portable, timestamped `.zip` backups of your `./content/` folder with path traversal guards and collision protection.
- `export`: Compresses `./content` into a zip archive (e.g. `chalkstudio-backup-2026-10-16.zip`).
- `import <zipfile>`: Safely unpacks a zip archive into `./content/`.
- `-o, --out <path>`: Output file path for export.
- `-d, --dir <path>`: Publication directory.

```bash
# Backup content
chalkstudio archive export -o ./backup.zip

# Restore content
chalkstudio archive import ./backup.zip
```

---

## Configuration Specification (`_config.yml`)

The root `_config.yml` file is the single source of truth for site identity, storage adapter selection, caching provider, auth mode, and integrations.

### Sample `_config.yml`

```yaml
# ==============================================================================
# ChalkStudio CMS Configuration (_config.yml)
# Single source of truth for publication metadata, adapters, and plugins.
# ==============================================================================

# Site Identity & Meta
title: "The Chalkboard"
tagline: "Dispatches, Deep Dives & Engineering Field Notes"
url: "https://chalkboard.usechalkos.com"
description: "Edge-native publication platform and CMS"

# Storage Configuration
storage:
  provider: "r2" # Options: "r2" | "fs" | "s3"
  # Options for "r2":
  binding: "BUCKET"
  # Options for "fs" (local dev / self-hosted):
  # directory: "./content"
  # Options for "s3":
  # bucket: "${S3_BUCKET_NAME}"
  # region: "${AWS_REGION:-us-east-1}"
  # endpoint: "${S3_ENDPOINT}"
  # access_key_id: "${AWS_ACCESS_KEY_ID}"
  # secret_access_key: "${AWS_SECRET_ACCESS_KEY}"

# Caching Configuration
cache:
  provider: "cloudflare" # Options: "cloudflare" | "memory" | "none"
  ttl: 3600
  s_maxage: 604800
  stale_while_revalidate: 86400

# Authentication & Admin Access
auth:
  provider: "cloudflare_access" # Options: "cloudflare_access" | "local" | "bearer"
  # Options for "local" (used during chalkstudio dev):
  default_user:
    email: "editor@chalkstudio.local"
    name: "Local Editor"
  # Options for "bearer":
  # token: "${CHALKSTUDIO_API_TOKEN}"

# Comments & Discussions
comments:
  disqus:
    shortname: "thechalkboard"
  echothread:
    shortname: "thechalkboard"
    api_key: "${ECHOTHREAD_API_KEY}"

# Git Backup & Mirroring (Optional background task)
git_mirror:
  enabled: true
  repo: "Chalk-Labs-dev/chalkboard-archive"
  token: "${GITHUB_TOKEN}"

# Pagination & Feed Limits
pagination:
  home_feed_limit: 6
  archive_page_limit: 20
```

### Environment Variable Interpolation
Values in `_config.yml` automatically interpolate environment variables:
- `${VARIABLE_NAME}`
- `${VARIABLE_NAME:-fallback_default}`

Example:
```yaml
storage:
  region: "${AWS_REGION:-us-east-1}"
auth:
  token: "${CHALKSTUDIO_API_TOKEN}"
```

---

## Core Architectural Abstractions

### 1. Storage Abstraction (`StorageAdapter`)
Defined in `@chalklabs/chalkstudio/storage` (`src/storage/types.ts`):
- `get(key: string): Promise<StorageObject | null>`
- `put(key: string, data: string | ArrayBuffer | Uint8Array | ReadableStream, options?: PutOptions): Promise<StorageObjectMeta>`
- `delete(key: string): Promise<boolean>`
- `list(options?: ListOptions): Promise<ListResult>`
- `head(key: string): Promise<StorageObjectMeta | null>`

**Concrete Implementations**:
- **`R2StorageAdapter`**: Direct Cloudflare Workers `R2Bucket` binding.
- **`FsStorageAdapter`**: Local filesystem storage engine. Preserves folder structure (`posts/`, `notes/`, `authors/`, `images/`, `.revisions/`), enforces path traversal protection (`path.relative`), computes SHA-256 ETags, and persists metadata sidecars (`.meta.json`).
- **`S3StorageAdapter`**: Ready scaffolding for AWS S3, MinIO, Wasabi, Tigris, and Backblaze B2.

> **Polymorphic Backward Compatibility**: All storage functions (`getPost`, `savePost`, `deletePost`, `listPosts`, `getNote`, `getAuthor`, `getMedia`, etc.) accept either a `StorageAdapter` or a native Cloudflare `R2Bucket` (automatically converted via `toStorageAdapter()`).

---

### 2. Cache Abstraction (`CacheAdapter`)
Defined in `@chalklabs/chalkstudio/cache` (`src/cache/types.ts`):
- `get(req: Request | string): Promise<Response | null>`
- `put(req: Request | string, res: Response): Promise<void>`
- `delete(req: Request | string): Promise<boolean>`
- `purge(paths: string[], baseUrl?: string): Promise<void>`

**Concrete Implementations**:
- **`CloudflareCacheAdapter`**: Wraps Cloudflare Workers `caches.default`.
- **`MemoryCacheAdapter`**: Fast in-memory Map with expiration timestamps and RFC 7234 `s-maxage` priority parsing.
- **`NoopCacheAdapter`**: Passthrough cache for reverse proxies (Nginx, Caddy, Varnish).

**Invalidation & Warming Engine**:
- `invalidateAndWarmCache(context, paths)` purges stale cache paths and dispatches background eager re-warming via `c.env.APP.fetch`, `appFetcher`, or the local application dispatcher.

---

### 3. Template Resolver (`TemplateResolver`)
Defined in `@chalklabs/chalkstudio/templating` (`src/templating/types.ts`):
- `getTemplate(path: string): Promise<string | undefined> | string | undefined`
- `hasTemplate(path: string): Promise<boolean> | boolean`
- `listTemplates(): Promise<string[]> | string[]`

**Concrete Implementations**:
- **`FsTemplateResolver`**: Live filesystem template resolver. Searches `./_layouts/`, `./_includes/`, and root on disk on every request.
- **`MemoryTemplateResolver`**: In-memory dictionary resolver for Cloudflare Worker isolates and unit tests.

---

### 4. Authentication & Identity (`createAuthMiddleware`)
Defined in `@chalklabs/chalkstudio` (`src/middleware/auth.ts`):
- **`cloudflare_access`**: Inspects `cf-access-authenticated-user-email` headers (preserves `zeroTrustAuth()` alias).
- **`local`**: Automatically injects a local editor identity (`dev@chalkstudio.local`) for frictionless offline development without Zero Trust tunnels.
- **`bearer`**: Validates `Authorization: Bearer <token>` against configured token for self-hosted instances.

---

### 5. Application Factory (`createChalkStudioApp`)
Defined in `@chalklabs/chalkstudio` (`src/app.ts`):
Decouples Hono router setup from runtime exports. Accepts custom configuration, storage adapters, cache adapters, and template resolvers:
```typescript
import { createChalkStudioApp } from '@chalklabs/chalkstudio';

const app = createChalkStudioApp({
  config: myConfig,
  storage: myStorageAdapter,
  cache: myCacheAdapter,
  templates: myTemplateResolver,
});
```

---

## Editorial Studio & Admin Suite (`/admin`)

The single-page editorial studio (`public/admin/index.html`) is embedded inside `@chalklabs/chalkstudio`. Every publication initialized with ChalkStudio automatically includes the administrative suite at `/admin`.

### 1. Split-Pane Live Studio
- **50/50 Split-Pane Editor**: Real-time Markdown writing on the left with instant reader-accurate rendered preview on the right.
- **Bidirectional YAML Synchronization**: Visual form fields (title, slug, author, kicker, excerpt, tags, featured flag, cover image, comments) synchronize seamlessly with the raw YAML frontmatter block.
- **Editorial Tools**: In-editor Markdown formatting bar, word and character counters, and live preview rendering for tables, blockquotes, code blocks, and media.

### 2. Notes Scratchpad & One-Click Story Promotion
- **Distraction-Free Scratchpad**: Capture fleeting thoughts, outlines, and research snippets.
- **Card Pinning & Search**: Pin priority ideas; filter instantly by tag or keyword.
- **1-Click Story Promotion**: `POST /api/notes/:id/promote` instantly converts any note into a full story draft, preserving title, tags, and body.

### 3. Author Directory & Fallback Avatars
- Complete author directory CRUD with bio, Twitter/X, GitHub, email, and manifesto markdown.
- **Fail-Safe Avatar Display**: If an avatar image is absent or broken, the system renders an on-brand purple square (`#6C29B9`) with bold capital initials (e.g. `SO` for Samuel Ogoinja).

### 4. Media Drawer & Reference-Protected Deletion
- Drag-and-drop multipart upload to storage via `POST /api/upload`.
- CDN streaming delivery at `GET /cdn/images/*` with immutable cache headers and ETag validation.
- **Dependency-Aware Deletion Protection**: Before deleting an image, the system scans all stories (published & drafts), notes, editor buffers, and author avatars. If references are found, it alerts the user with an explicit list of affected content before proceeding.

### 5. Optimistic Concurrency Control (OCC)
- Every post maintains a cryptographic SHA-256 content hash (`base_hash`).
- When a save is attempted against an outdated version, the API returns `HTTP 409 Conflict`.
- **Three-Way Conflict Resolution**:
  - *Rescue to Notes*: Saves your unsaved work safely into the private scratchpad and pulls the latest remote version.
  - *Accept Remote*: Overwrites your local editor with the remote version.
  - *Force Overwrite*: Overwrites the remote copy while automatically creating an audit snapshot in `content/posts/.revisions/`.

---

## Data Model & Storage Schema

ChalkStudio stores all content as plain files in `./content` (or R2/S3 bucket prefix):

```
content/
├── posts/
│   ├── [slug].md                 # Articles with YAML frontmatter
│   └── .revisions/               # OCC revision snapshots
│       └── [slug]-[timestamp]-[hash].md
├── notes/
│   └── [id].md                   # Private scratchpad notes
├── authors/
│   └── [username].md             # Author profile and manifesto
└── images/
    └── [timestamp]-[filename].[ext] # Uploaded binary media
```

### Sample Article Frontmatter (`content/posts/my-post.md`)
```yaml
---
title: "The Architecture of Modern Edge Applications"
slug: "the-architecture-of-modern-edge-applications"
layout: "post"
author: "samuel-ogoinja"
author_avatar: "/cdn/images/1726000000-avatar.png"
kicker: "SYSTEMS DESIGN • OCT 15, 2026"
excerpt: "A deep dive into distributed systems without traditional database servers."
uploaded_at: "2026-10-15T18:00:00.000Z"
updated_at: "2026-10-15T18:30:00.000Z"
featured: true
thumb_style: "thumb-bg-1"
tags:
  - Architecture
  - Cloudflare
  - WebDev
enable_comments: true
draft: false
meta_title: "The Architecture of Modern Edge Applications"
og_image: "/cdn/images/1726000000-cover.webp"
---

Content starts here in standard GitHub Flavored Markdown...
```

---

## HTTP API Reference

### Public Reader API

| Method | Route | Description | Caching |
|---|---|---|---|
| `GET` | `/` | Home page (1 Hero post + 6 Feed posts) | Edge-cached (1h max-age, 7d s-maxage) |
| `GET` | `/stories` | Full archive catalog with tag filtering | Edge-cached (1h max-age, 7d s-maxage) |
| `GET` | `/posts/:slug` | Server-rendered article with author card & comments | Edge-cached (1h max-age, 7d s-maxage) |
| `GET` | `/authors/:username` | Author profile, bio, manifesto & post list | Edge-cached (1h max-age, 7d s-maxage) |
| `GET` | `/tags/:tag` | Tag-filtered feed archive | Edge-cached (1h max-age, 7d s-maxage) |
| `GET` | `/feed.xml` | RSS 2.0 XML syndication feed | Edge-cached (1h max-age, 7d s-maxage) |
| `GET` | `/cdn/images/*` | Streaming binary media pass-through | Immutable CDN cache (1 year) |
| `GET` | `/health` | Diagnostic endpoint (storage, cache, and site status) | `no-store, private` |
| `GET` | `/api/me` | Current user identity from auth provider | `no-store, private` |

### Administrative & Content API
*(Protected by Cloudflare Zero Trust, Local Dev Mock, or Bearer Token)*

| Method | Route | Description |
|---|---|---|
| `GET` | `/admin` | Serves the ChalkStudio CMS editorial suite |
| `GET` | `/api/posts` | Lists all posts (including drafts and metadata) |
| `GET` | `/api/posts/:slug` | Returns post payload: `{ frontmatter, content, hash }` |
| `POST` | `/api/posts/:slug` | Saves/publishes a post with OCC verification |
| `DELETE`| `/api/posts/:slug` | Removes a post and purges edge caches |
| `GET` | `/api/notes` | Lists all notes (pinned sorted first) |
| `GET` | `/api/notes/:id` | Returns single note `{ frontmatter, content }` |
| `POST` | `/api/notes/:id` | Saves/updates a note |
| `DELETE`| `/api/notes/:id` | Removes a note |
| `POST` | `/api/notes/:id/promote` | Promotes a note to a draft post |
| `GET` | `/api/authors` | Lists all registered author profiles |
| `GET` | `/api/authors/:username` | Returns single author profile |
| `POST` | `/api/authors/:username` | Creates/updates author profile |
| `DELETE`| `/api/authors/:username` | Removes an author profile |
| `GET` | `/api/media` | Lists media assets with metadata and sizes |
| `POST` | `/api/upload` | Multipart file upload returning `{ url, key, size }` |
| `DELETE`| `/api/media/:key` | Deletes media asset (with reference safety check) |

---

## Verification & Testing

ChalkStudio maintains a rigorous automated test suite with **269 unit and integration tests**:

```bash
# Run all Vitest suites
npm test

# Run TypeScript compilation check
npm run typecheck

# Build standalone NPM distribution (dist/)
npm run build:package

# Verify Cloudflare Worker bundle & isolate safety
npm run build
```

---

## Roadmap

```
┌─────────────────────────────────────────────────────────────────────────────┐
│                    CHALKSTUDIO CMS DEVELOPMENT ROADMAP                      │
├──────────────────────────┬──────────────────────────┬───────────────────────┤
│ Phase 1: Core Decoupling │ Phase 2: Multi-Platform  │ Phase 3: Packaging    │
│ [✔ SHIPPED]              │ [✔ SHIPPED]              │ [✔ SHIPPED]           │
│ ├─ StorageAdapter API    │ ├─ Node.js (@hono/node)  │ ├─ @chalklabs/        │
│ ├─ CacheAdapter API      │ ├─ FsStorageAdapter      │ │  chalkstudio        │
│ ├─ AuthAdapter API       │ ├─ S3StorageAdapter      │ ├─ 'chalkstudio' CLI  │
│ └─ _config.yml Loader    │ └─ MemoryCacheAdapter    │ └─ Layout Decoupling  │
├──────────────────────────┴──────────────────────────┴───────────────────────┤
│ Phase 4: Core Polish & Tooling [PLANNED]                                    │
│ ├─ Native SSG Importers (WordPress, Ghost, Hugo, Jekyll)                    │
│ ├─ Draft Scheduling & Enhanced Tag Taxonomy                                 │
│ └─ Advanced RSS / Dublin Core Syndication Utilities                         │
└─────────────────────────────────────────────────────────────────────────────┘
```

---

## Contributing

We welcome contributions to **ChalkStudio CMS**!
1. Fork the repository.
2. Create a feature branch (`git checkout -b feature/my-feature`).
3. Ensure all tests pass (`npm test`) and type check succeeds (`npm run typecheck`).
4. Submit a Pull Request.

---

## License

MIT License © 2026 [Chalk Labs](https://usechalkos.com)
