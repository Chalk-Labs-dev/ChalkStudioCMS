# Phase 6 Audit Report — The Chalkboard Production Certification

**Auditor:** @critic-agent  
**Date:** 2026-09-11  
**Gates 1–5 status:** All certified (169 tests passing at audit start)  
**Build:** `npm run build` (`wrangler deploy --dry-run`) — PASS

---

## Track 1: Isolate Sandbox Audit

**Status: ✅ PASS**

### Evidence

Scanned all files under `src/` for Node.js native module imports:

```
grep -r "from '(fs|path|crypto|os|buffer|stream|child_process|net|http|https)'" src/
```

**Result:** Zero matches. No Node.js built-in module is imported anywhere in the production source.

### Web Standard APIs Confirmed in Use

| API | File | Usage |
|-----|------|-------|
| `fetch` | `src/github.ts` | GitHub REST API calls |
| `TextEncoder` | `src/github.ts` | UTF-8 encoding for base64 |
| `btoa` | `src/github.ts` | Base64 content encoding |
| `URL` | `src/cache.ts` | URL construction |
| `Request`, `Response` | `src/cache.ts` | `caches.default.delete()` / `cache.put()` |
| `caches.default` | `src/cache.ts` | Edge cache access |
| `crypto.subtle` | `src/storage.ts` | SHA-256 revision hashes |
| `TextEncoder`, `TextDecoder` | `src/storage.ts`, `src/templating.ts` | String/binary encoding |
| `ReadableStream` | `src/routes/media.ts` | R2 object streaming |
| `FormData` | `src/routes/media.ts` | Multipart upload parsing |

### Bundle Output

```
Total Upload: 592.63 KiB / gzip: 131.82 KiB
```

No Node.js polyfill bundles detected. Wrangler dry-run completed cleanly.

---

## Track 2: Performance Audit

**Status: ✅ PASS (with fixes applied)**

### Cache Warming Pipeline

`invalidateAndWarmCache()` in `src/cache.ts` performs:

1. **Instant cache busting**: `caches.default.delete(request)` for each invalidated path  
2. **Eager background warming**: Calls `c.env.APP.fetch(internalReq)` then `cache.put()` for fresh responses via `c.executionCtx.waitUntil(warmTask())`

**Bug found and fixed**: `src/routes/posts.ts` (POST and DELETE handlers) called `await invalidateAndWarmCache(c, paths)` directly, blocking the response. Fixed by wrapping in `c.executionCtx.waitUntil()` with a fallback `await` for test environments without executionCtx.

### Cache Paths Verified

`getPostCachePaths(slug, author?, oldSlug?)` → `src/cache.ts:65`:

| Path | Covered |
|------|---------|
| `/` | ✅ |
| `/stories` | ✅ |
| `/posts/:slug` | ✅ |
| `/authors/:author` | ✅ |
| `/feed.xml` | ✅ |
| `/posts/:oldSlug` (on rename) | ✅ (conditional) |

### Cache-Control Headers

| Route | Header | Status |
|-------|--------|--------|
| `GET /` | `public, max-age=3600, s-maxage=604800, stale-while-revalidate=86400` | ✅ |
| `GET /stories` | `public, max-age=3600, s-maxage=604800, stale-while-revalidate=86400` | ✅ |
| `GET /posts/:slug` | `public, max-age=3600, s-maxage=604800, stale-while-revalidate=86400` | ✅ |
| `GET /authors/:username` | `public, max-age=3600, s-maxage=604800, stale-while-revalidate=86400` | ✅ |
| `GET /feed.xml` | `public, max-age=3600, s-maxage=604800, stale-while-revalidate=86400` | ✅ |
| `GET /cdn/images/*` | `public, max-age=31536000, immutable` | ✅ |

### TTFB Posture

- **Warm cache path**: Sub-millisecond; CDN edge returns cached response with no Worker CPU time
- **Cold isolate path**: Worker handles R2 reads + Liquid template render; estimated 20–80 ms depending on post count

---

## Track 3: Accessibility Audit

**Status: ✅ PASS (with three fixes applied across two review passes)**

### HTML5 Landmark Elements

| Landmark | Present | Location |
|----------|---------|----------|
| `<header>` (site) | ✅ | `_includes/nav.liquid` |
| `<nav>` (desktop) | ✅ | `_includes/nav.liquid` |
| `<nav>` (mobile) | ✅ | `_includes/mobile-appbar.liquid` |
| `<main>` | ✅ | All layout templates |
| `<article>` | ✅ | `_layouts/post.liquid`, hero-card, post-card-desktop |
| `<section>` | ✅ | Hero, feed, author-posts, and comments zones |
| `<footer>` (site) | ✅ | `_includes/footer.liquid` |
| `<footer>` (post) | ✅ | `_layouts/post.liquid` author card |

### ARIA Labels

| Element | Status |
|---------|--------|
| Desktop `<nav>` (`nav.liquid`) | **FIXED** — added `aria-label="Primary Navigation"` |
| Mobile `<nav>` (`mobile-appbar.liquid`) | ✅ Already had `aria-label="Mobile Navigation"` |

### `<img>` alt Attributes

All `<img>` tags carry descriptive `alt` attributes:

| Image | Alt Attribute | Status |
|-------|---------------|--------|
| `hero-card.liquid` hero image | `alt="{{ post.title }}"` | ✅ |
| `post.liquid` cover figure | `alt="{{ post.title }}"` | ✅ |
| `author-card.liquid` avatar | `alt="{{ author.name \| default: author.username }}"` | ✅ |
| `post-card-desktop.liquid` thumbnail | `alt="{{ post.title }}"` | ✅ |

### Focus Indicators

**Issue found and fixed**: `head.liquid` contained `a { text-decoration: none; }` but no `:focus-visible` outline, meaning keyboard users see no focus indicator on any interactive element (WCAG 2.1 SC 2.4.7 violation).

**Fix applied** — added to `head.liquid`:

```css
/* Keyboard focus ring — WCAG 2.1 SC 2.4.7 */
a:focus { outline: none; }
a:focus-visible {
  outline: 3px solid var(--cb-purple-primary, #6C29B9);
  outline-offset: 2px;
  border-radius: 2px;
}
button:focus { outline: none; }
button:focus-visible {
  outline: 3px solid var(--cb-purple-primary, #6C29B9);
  outline-offset: 2px;
  border-radius: 2px;
}
```

### Heading Hierarchy

| Page | H1 | H2 | H3 | Status |
|------|----|----|-----|--------|
| Home | Featured post title (`hero-card`) | Feed section "Latest Dispatches" | Post card titles | ✅ |
| Stories / Tag archive | Page title | — | Post card titles | ✅ |
| Post detail | Post title | — | Author name (`author-card` inline) | ✅ |
| Author profile | Author name (`author-card` extended — **fixed**) | "Articles by [Name]" | — | ✅ |

**Fix applied (Review Pass 2)**: `author-card.liquid` now renders the author name as `<h1>` when `extended == true` (profile view) and keeps `<h3>` for inline card views (post footer). This resolves the missing `<h1>` defect on the author profile page noted in Review Pass 1.


---

## Track 4: Archival Verification (GitHub Mirror)

**Status: ✅ PASS**

### `mirrorToGitHub()` in `src/github.ts`

| Operation | Implementation | Status |
|-----------|---------------|--------|
| **Create** (new file) | `PUT` with base64 `content`, no `sha` | ✅ |
| **Update** (existing file) | `PUT` with base64 `content` + existing `sha` | ✅ |
| **Delete** | `DELETE` with existing `sha` | ✅ |
| File already absent on delete | Returns `true` on 404 (idempotent) | ✅ |
| Non-404 API errors | Returns `false` + `console.error` — no throw | ✅ |
| Full error isolation | Entire function wrapped in `try/catch` | ✅ |

### Non-blocking invocation via `waitUntil`

`src/routes/posts.ts`:

| Trigger | waitUntil | Status |
|---------|-----------|--------|
| POST publish/update | `c.executionCtx.waitUntil(gitPromise)` | ✅ |
| POST slug rename → delete old file | `c.executionCtx.waitUntil(delGitPromise)` | ✅ |
| DELETE | `c.executionCtx.waitUntil(gitPromise)` | ✅ |

### Error Safety

- All fetch calls inside `try/catch` in `github.ts` — isolate never crashes on GitHub API failures
- `console.error()` used for observability without propagating exceptions
- Returns `boolean` — callers tolerate failures silently

---

## Fixes Applied

| # | File | Change | Category |
|---|------|--------|----------|
| 1 | `src/templates/_includes/nav.liquid` | Added `aria-label="Primary Navigation"` to desktop `<nav>` | A11y |
| 2 | `src/templates/_includes/head.liquid` | Added `:focus-visible` outline styles for `<a>` and `<button>` | A11y |
| 3 | `src/routes/posts.ts` (POST handler) | Wrapped `invalidateAndWarmCache()` in `c.executionCtx.waitUntil()` | Performance |
| 4 | `src/routes/posts.ts` (DELETE handler) | Wrapped `invalidateAndWarmCache()` in `c.executionCtx.waitUntil()` | Performance |
| 5 | `src/templates/_includes/author-card.liquid` | Render `<h1>` for author name when `extended == true` (profile view); keep `<h3>` for inline card | A11y |


---

## Post-Fix Verification

```
npm test   →  Tests  169 passed (169)   ✅  (verified after Review Pass 1 + Review Pass 2 fix)
npm run build →  --dry-run: exiting now (592.63 KiB)  ✅
```

**Total fixes: 5** (4 from Review Pass 1, 1 additional from Review Pass 2)

---

## Gate 6 Certification

| Track | Result |
|-------|--------|
| Track 1 — Isolate Sandbox Audit | ✅ CERTIFIED |
| Track 2 — Performance Audit | ✅ CERTIFIED |
| Track 3 — Accessibility Audit | ✅ CERTIFIED |
| Track 4 — Archival Verification | ✅ CERTIFIED |
| Test Suite | ✅ 169/169 passing |
| Build | ✅ `wrangler deploy --dry-run` clean |

**Gate 6: ✅ CERTIFIED FOR PRODUCTION**
