# ChalkStudio CMS — Technical Architecture & Reference Documentation

**Product:** ChalkStudio CMS  
**Reference Deployment:** The Chalkboard (`chalkboard.usechalkos.com`)  
**Target Platform:** Cloudflare Workers, Cloudflare R2, Cloudflare Cache API, Cloudflare Zero Trust  

---

## 1. Architectural Philosophy

ChalkStudio CMS is conceived from first principles for modern serverless edge compute:
1. **Database-less Persistence**: Relational and document databases require connection pooling, maintenance windows, migration scripts, and geographic replication management. ChalkStudio treats Cloudflare R2 as a strongly consistent, globally available, key-value document store.
2. **Zero-Egress Economics**: Utilizing Cloudflare Workers and R2 removes bandwidth egress fees entirely, allowing high-traffic content and high-resolution assets to scale cost-effectively.
3. **Decoupled Architecture**: 
   - **Engine & CMS**: ChalkStudio CMS provides the administrative studio, REST API, storage abstraction, and caching layer.
   - **Publication Site**: The reader-facing application (such as "The Chalkboard") consumes the engine's LiquidJS templates and data pipelines.
4. **Git-Backed Durability**: To protect against disaster scenarios or platform lock-in, R2 writes trigger asynchronous, non-blocking commits to a linked GitHub repository.

---

## 2. Component Architecture

### 2.1 The Edge Worker (`src/index.ts`)
The core router is built on [Hono](https://hono.dev/). It is divided into:
- **Public Reader Engine**:
  - `GET /` — Renders the home layout with a featured hero article and chronological feed.
  - `GET /stories` — Renders the complete archive catalog with tag-based filtering.
  - `GET /posts/:slug` — Full article rendering with markdown conversion, author attribution, and comments.
  - `GET /authors/:username` — Author profile, biography, and published works.
  - `GET /tags/:tag` — Tag-filtered archive.
  - `GET /feed.xml` — RSS 2.0 XML syndication feed.
  - `GET /cdn/images/*` — Binary streaming for media assets.
  - `GET /api/me` — Current authenticated user identity.
- **Administrative API Engine (`src/routes/*`)**:
  - `/api/posts/*` — Post lifecycle management with Optimistic Concurrency Control.
  - `/api/notes/*` — Private scratchpad CRUD and promotion pipeline.
  - `/api/authors/*` — Author profile management.
  - `/api/media/*` and `/api/upload` — Media ingestion, metadata inspection, and reference-checked deletion.

### 2.2 Storage Model (`src/storage.ts`)
The R2 bucket is organized into isolated namespaces:
```
the-chalkboard-content/
├── posts/
│   ├── [slug].md
│   └── .revisions/
│       └── [slug]-[timestamp]-[hash].md
├── notes/
│   └── [id].md
├── authors/
│   └── [username].md
└── images/
    └── [timestamp]-[filename].[ext]
```

### 2.3 Optimistic Concurrency Control (OCC)
To avoid race conditions and overwriting concurrent changes:
1. Every read operation on an existing post calculates a SHA-256 digest of the post's contents (`base_hash`).
2. When submitting updates (`POST /api/posts/:slug`), the client sends the `base_hash` it started editing with.
3. The server compares `base_hash` against the current R2 object hash.
4. If a mismatch is detected, an `HTTP 409 Conflict` is returned containing both the local payload and the updated remote payload.
5. The CMS Studio provides three resolution strategies:
   - **Rescue to Notes**: Saves the author's pending draft to a private note in `notes/` and fetches the remote version.
   - **Accept Remote**: Discards local changes and reloads the remote document.
   - **Force Overwrite**: Writes the local version while automatically taking a snapshot of the overwritten version in `posts/.revisions/`.

### 2.4 Cache Management (`src/cache.ts`)
- Utilizes the Cloudflare Worker Cache API (`caches.default`).
- **Cache-Control Headers**:
  - Public reader pages: `public, max-age=3600, s-maxage=604800, stale-while-revalidate=86400`
  - Media assets: `public, max-age=31536000, immutable`
  - Admin/API routes: `no-store, no-cache, must-revalidate`
- **Invalidation and Eager Warming**: On any publication or modification, the Worker purges cache entries for `/`, `/stories`, `/feed.xml`, `/posts/:slug`, and `/authors/:author`, then dispatches non-blocking sub-requests via `c.executionCtx.waitUntil()` to warm the cache instantly.

---

## 3. ChalkStudio CMS Capabilities

### 3.1 Split-Pane Story Editor
- Markdown textarea with syntax assistance and instant preview.
- Bidirectional synchronization between YAML frontmatter and GUI input elements.
- SEO & Social metadata inspector with live OpenGraph card previews.

### 3.2 Notes / Ideas Scratchpad
- Dedicated workspace designed for rapid drafting, note-taking, and research aggregation.
- Pinned notes hierarchy for prioritizing work-in-progress.
- One-click promotion to convert any note into a full publication draft.
- Note deletion with immediate R2 storage synchronization.

### 3.3 Author Profiles
- Author directory with full CRUD operations for all authenticated staff.
- Profile fields include name, username/slug, role, bio, social handles, and avatar.
- Fail-safe avatar fallback: displays a branded purple block with capital initials if an avatar image is omitted or fails to load.

### 3.4 Media Management
- Upload pipeline supporting standard web image formats (PNG, JPEG, WebP, AVIF, GIF, SVG).
- Real-time thumbnail rendering in the asset drawer.
- Pre-deletion dependency verification checking posts, notes, and author avatars to prevent broken media links.

### 3.5 Authentication & Access
- Integrated with Cloudflare Zero Trust.
- Authenticated user email extracted from headers (`cf-access-authenticated-user-email`).
- Dynamic user profile rendering in the admin interface via `/api/me`.

---

## 4. Development Roadmap & Future Evolution

The evolution of ChalkStudio CMS is centered on maintaining an **ultra-lightweight core**, achieving **broad platform compatibility**, and providing an **extensible plugin architecture** rather than bundling heavy built-in features.

### Phase 1: Core Architectural Abstraction
- **Abstract Storage Provider**: Define `StorageAdapter` interface (`get`, `put`, `delete`, `list`, `head`) to decouple the storage engine from Cloudflare R2 specific APIs (`R2Bucket`).
- **Abstract Cache Provider**: Define `CacheAdapter` interface (`get`, `put`, `delete`, `purge`) to allow swapping between Cloudflare's Cache API, in-memory LRU caching, or Redis/Upstash.
- **Abstract Identity & Auth Provider**: Define `AuthAdapter` middleware interface supporting Cloudflare Zero Trust headers, Bearer tokens, HTTP Basic, or custom session handlers.
- **Abstract Runtime Context**: Ensure request handling leverages standard Web Fetch APIs so Hono runs identically across edge and server runtimes.

### Phase 2: Cross-Platform Runtimes & Storage Backends
- **Runtime Adapters**:
  - Node.js runtime support via `@hono/node-server`.
  - First-class support for Bun and Deno runtimes.
  - Containerization support (minimal Alpine/Distroless Docker images).
- **Storage Adapters**:
  - `S3StorageAdapter`: AWS S3, MinIO, Wasabi, Backblaze B2, and Tigris support.
  - `FsStorageAdapter`: Local filesystem storage for zero-dependency local runs, self-hosted servers, or portable archives.
- **Cache Adapters**:
  - `MemoryCacheAdapter`: Fast in-memory cache for standalone single-instance setups.
  - `RedisCacheAdapter`: For distributed non-Cloudflare architectures.

### Phase 3: Packaging & CLI Tooling (`@chalklabs/chalkstudio`)
- **NPM Package**: Publish core engine as `@chalklabs/chalkstudio`.
- **Command Line Tool (`chalkstudio` / `chlk`)**:
  - `chalkstudio init [dir]` — Scaffold a new publication with pre-configured templates, config, and storage schema.
  - `chalkstudio dev` — Spin up a local development server using the `FsStorageAdapter` for local-first testing and writing.
  - `chalkstudio serve` — Boot a local server running the compiled production build to verify routing and caching behavior before deployment.
  - `chalkstudio clean` — Wipe local cache directories and generated output folders to ensure a pristine build state.
  - `chalkstudio new <type> <slug>` — Scaffold new local files (`post`, `author`, `note`) with the correct YAML frontmatter structure and baseline OCC hashes.
  - `chalkstudio build` — Bundle the application engine and assets for deployment to target platforms (Cloudflare Workers, Node, Bun).
  - `chalkstudio archive` — Generate or unpack a clean, portable ZIP of your entire local content directory for backups or platform migrations.
- **Pluggable Theme System**:
  - Decouple the reader templates from the core engine.
  - Allow developers to provide custom Liquid template bundles or swap themes without touching CMS logic.

### Phase 4: Core Polish & Tooling
- **Migration Utilities**: Native importers and exporters for Markdown-based SSGs (Jekyll, Hugo), Ghost, Substack, and WordPress.
- **Publishing Ergonomics**: Draft scheduling and extended tag/category taxonomy.
- **Syndication Enhancements**: Advanced RSS 2.0 / Dublin Core and atom feed utilities.

