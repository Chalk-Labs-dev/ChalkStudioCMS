import { describe, it, expect, beforeEach, vi } from 'vitest';
import app from '../src/index';
import { Env } from '../src/types';
import {
  listMedia,
  getMedia,
  deleteMedia,
  saveMedia,
  createStorageEngine,
} from '../src/storage';
import {
  sanitizeSafeName,
  getContentTypeFromExtension,
  ALLOWED_IMAGE_MIMES,
  ALLOWED_EXTENSIONS,
} from '../src/routes/media';

// In-Memory R2 Bucket supporting full binary data streams for Gate 4 deep verification
class BinaryInMemoryR2Bucket implements Partial<R2Bucket> {
  private store = new Map<
    string,
    {
      data: Uint8Array;
      httpMetadata?: R2HTTPMetadata;
      customMetadata?: Record<string, string>;
      uploaded: Date;
    }
  >();

  async get(key: string): Promise<R2ObjectBody | null> {
    const item = this.store.get(key);
    if (!item) return null;

    const dataCopy = new Uint8Array(item.data);
    const etag = `"etag-${key.replace(/[^a-zA-Z0-9]/g, '')}"`;

    // Construct standard web ReadableStream for binary streaming verification
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(dataCopy);
        controller.close();
      },
    });

    return {
      key,
      size: item.data.byteLength,
      uploaded: item.uploaded,
      httpMetadata: item.httpMetadata,
      customMetadata: item.customMetadata,
      httpEtag: etag,
      etag,
      version: 'v1',
      body: stream,
      arrayBuffer: async () => dataCopy.buffer.slice(dataCopy.byteOffset, dataCopy.byteOffset + dataCopy.byteLength),
      text: async () => new TextDecoder().decode(dataCopy),
      json: async () => JSON.parse(new TextDecoder().decode(dataCopy)),
      writeHttpMetadata: (headers: Headers) => {
        if (item.httpMetadata?.contentType) {
          headers.set('Content-Type', item.httpMetadata.contentType);
        }
      },
    } as unknown as R2ObjectBody;
  }

  async head(key: string): Promise<R2Object | null> {
    const item = this.store.get(key);
    if (!item) return null;

    const etag = `"etag-${key.replace(/[^a-zA-Z0-9]/g, '')}"`;
    return {
      key,
      size: item.data.byteLength,
      uploaded: item.uploaded,
      httpMetadata: item.httpMetadata,
      customMetadata: item.customMetadata,
      httpEtag: etag,
      etag,
      version: 'v1',
      writeHttpMetadata: (headers: Headers) => {
        if (item.httpMetadata?.contentType) {
          headers.set('Content-Type', item.httpMetadata.contentType);
        }
      },
    } as unknown as R2Object;
  }

  async put(key: string, value: any, options?: R2PutOptions): Promise<R2Object> {
    let bytes: Uint8Array;

    if (value instanceof Uint8Array) {
      bytes = value;
    } else if (value instanceof ArrayBuffer) {
      bytes = new Uint8Array(value);
    } else if (typeof value === 'string') {
      bytes = new TextEncoder().encode(value);
    } else if (value && typeof value.getReader === 'function') {
      // Consume ReadableStream
      const reader = value.getReader();
      const chunks: Uint8Array[] = [];
      while (true) {
        const { done, value: chunk } = await reader.read();
        if (done) break;
        if (chunk) chunks.push(chunk);
      }
      const totalLen = chunks.reduce((acc, c) => acc + c.byteLength, 0);
      bytes = new Uint8Array(totalLen);
      let offset = 0;
      for (const chunk of chunks) {
        bytes.set(chunk, offset);
        offset += chunk.byteLength;
      }
    } else if (value && typeof value.arrayBuffer === 'function') {
      const ab = await value.arrayBuffer();
      bytes = new Uint8Array(ab);
    } else {
      bytes = new Uint8Array(0);
    }

    const uploaded = new Date();
    let normalizedHttpMetadata: R2HTTPMetadata | undefined;
    if (options?.httpMetadata instanceof Headers) {
      normalizedHttpMetadata = {
        contentType: options.httpMetadata.get('content-type') || undefined,
      };
    } else {
      normalizedHttpMetadata = options?.httpMetadata;
    }

    this.store.set(key, {
      data: bytes,
      httpMetadata: normalizedHttpMetadata,
      customMetadata: options?.customMetadata,
      uploaded,
    });

    const etag = `"etag-${key.replace(/[^a-zA-Z0-9]/g, '')}"`;
    return {
      key,
      size: bytes.byteLength,
      uploaded,
      httpMetadata: normalizedHttpMetadata,
      customMetadata: options?.customMetadata,
      httpEtag: etag,
      etag,
      version: 'v1',
    } as unknown as R2Object;
  }

  async delete(keys: string | string[]): Promise<void> {
    const list = Array.isArray(keys) ? keys : [keys];
    for (const k of list) {
      this.store.delete(k);
    }
  }

  async list(options?: R2ListOptions): Promise<R2Objects> {
    const prefix = options?.prefix || '';
    const matching: R2Object[] = [];

    for (const [k, v] of this.store.entries()) {
      if (k.startsWith(prefix)) {
        const etag = `"etag-${k.replace(/[^a-zA-Z0-9]/g, '')}"`;
        matching.push({
          key: k,
          size: v.data.byteLength,
          uploaded: v.uploaded,
          httpMetadata: v.httpMetadata,
          customMetadata: v.customMetadata,
          httpEtag: etag,
          etag,
          version: 'v1',
        } as unknown as R2Object);
      }
    }

    return {
      objects: matching,
      truncated: false,
      delimitedPrefixes: [],
    } as unknown as R2Objects;
  }

  has(key: string): boolean {
    return this.store.has(key);
  }

  getRaw(key: string): Uint8Array | undefined {
    return this.store.get(key)?.data;
  }
}

describe('Phase 4 Verification Gate 4: Media Asset Pipeline & CDN Streaming', () => {
  let bucket: BinaryInMemoryR2Bucket;
  let env: Env;

  const authHeaders = {
    'Cf-Access-Authenticated-User-Email': 'isaac@chalklabs.io',
  };

  // Generate deterministic binary test bytes
  function createTestBytes(length: number, seed: number = 42): Uint8Array {
    const arr = new Uint8Array(length);
    for (let i = 0; i < length; i++) {
      arr[i] = (i * seed + 17) % 256;
    }
    return arr;
  }

  beforeEach(() => {
    bucket = new BinaryInMemoryR2Bucket();
    env = {
      BUCKET: bucket as unknown as R2Bucket,
      APP: {
        fetch: vi.fn().mockResolvedValue(new Response('OK', { status: 200 })),
      } as unknown as Fetcher,
      BLOG_TITLE: 'The Chalkboard',
      BLOG_URL: 'https://thechalkboard.io',
      DISQUS_SHORTNAME: 'thechalkboard',
      GITHUB_REPO: 'chalklabs/the-chalkboard',
      GITHUB_TOKEN: 'ghp_secret_token_123',
    };
  });

  // =========================================================================
  // 1. Gate 4 Core Requirements
  // =========================================================================
  describe('1. Gate 4 Core Automated Verification', () => {
    it('Verification Gate 4: Binary asset upload via POST /api/upload succeeds and returns public CDN URL', async () => {
      const binaryPayload = createTestBytes(1024, 7);
      const file = new File([binaryPayload], 'edge-workers-diagram.webp', { type: 'image/webp' });
      const formData = new FormData();
      formData.append('file', file);

      const res = await app.request('/api/upload', {
        method: 'POST',
        headers: authHeaders,
        body: formData,
      }, env);

      expect(res.status).toBe(201);
      const body = await res.json() as any;

      expect(body.success).toBe(true);
      expect(body.url).toMatch(/^\/cdn\/images\/\d+-edge-workers-diagram\.webp$/);
      expect(body.key).toMatch(/^images\/\d+-edge-workers-diagram\.webp$/);
      expect(body.filename).toMatch(/^\d+-edge-workers-diagram\.webp$/);
      expect(body.size).toBe(1024);

      // Verify object exists in R2
      expect(bucket.has(body.key)).toBe(true);
      const stored = bucket.getRaw(body.key);
      expect(stored).toEqual(binaryPayload);
    });

    it('Verification Gate 4: Uploaded asset appears in GET /api/media list', async () => {
      const binaryPayload = createTestBytes(512, 13);
      const file = new File([binaryPayload], 'r2-storage-pipeline.png', { type: 'image/png' });
      const formData = new FormData();
      formData.append('file', file);

      const uploadRes = await app.request('/api/upload', {
        method: 'POST',
        headers: authHeaders,
        body: formData,
      }, env);
      expect(uploadRes.status).toBe(201);
      const uploadJson = await uploadRes.json() as any;

      // Query media list
      const mediaRes = await app.request('/api/media', {
        method: 'GET',
        headers: authHeaders,
      }, env);

      expect(mediaRes.status).toBe(200);
      const items = await mediaRes.json() as any[];

      expect(Array.isArray(items)).toBe(true);
      expect(items.length).toBe(1);

      const item = items[0];
      expect(item.key).toBe(uploadJson.key);
      expect(item.url).toBe(uploadJson.url);
      expect(item.filename).toBe(uploadJson.filename);
      expect(item.size).toBe(512);
      expect(item.uploaded_at).toBeDefined();
      expect(new Date(item.uploaded_at).getTime()).toBeGreaterThan(0);
    });

    it('Verification Gate 4: Streaming delivery via GET /cdn/images/* returns exact binary payload with Cache-Control: public, max-age=31536000, immutable and proper Content-Type', async () => {
      const originalBinary = createTestBytes(2048, 99);
      const file = new File([originalBinary], 'hero-banner.png', { type: 'image/png' });
      const formData = new FormData();
      formData.append('file', file);

      const uploadRes = await app.request('/api/upload', {
        method: 'POST',
        headers: authHeaders,
        body: formData,
      }, env);
      const uploadJson = await uploadRes.json() as any;

      // Fetch via public CDN URL without auth headers
      const cdnRes = await app.request(uploadJson.url, { method: 'GET' }, env);

      expect(cdnRes.status).toBe(200);
      expect(cdnRes.headers.get('Cache-Control')).toBe('public, max-age=31536000, immutable');
      expect(cdnRes.headers.get('Content-Type')).toBe('image/png');
      expect(cdnRes.headers.get('ETag')).toBeDefined();
      expect(cdnRes.headers.get('Content-Length')).toBe('2048');

      // Verify exact byte-for-byte binary streaming delivery
      const deliveredBytes = new Uint8Array(await cdnRes.arrayBuffer());
      expect(deliveredBytes.byteLength).toBe(2048);
      expect(deliveredBytes).toEqual(originalBinary);
    });

    it('Verification Gate 4: Asset deletion via DELETE /api/media/:key removes object from R2', async () => {
      const binaryPayload = createTestBytes(256);
      const file = new File([binaryPayload], 'chalk-lockup.svg', { type: 'image/svg+xml' });
      const formData = new FormData();
      formData.append('file', file);

      const uploadRes = await app.request('/api/upload', {
        method: 'POST',
        headers: authHeaders,
        body: formData,
      }, env);
      const uploadJson = await uploadRes.json() as any;

      expect(bucket.has(uploadJson.key)).toBe(true);

      // Delete by key
      const delRes = await app.request(`/api/media/${uploadJson.filename}`, {
        method: 'DELETE',
        headers: authHeaders,
      }, env);

      expect(delRes.status).toBe(200);
      const delJson = await delRes.json() as any;
      expect(delJson.success).toBe(true);

      // Verify object removed from R2
      expect(bucket.has(uploadJson.key)).toBe(false);

      // Verify no longer appears in GET /api/media
      const mediaRes = await app.request('/api/media', { method: 'GET', headers: authHeaders }, env);
      const mediaList = await mediaRes.json() as any[];
      expect(mediaList.find((m) => m.key === uploadJson.key)).toBeUndefined();

      // Verify CDN streaming now returns 404
      const cdnRes = await app.request(uploadJson.url, { method: 'GET' }, env);
      expect(cdnRes.status).toBe(404);
    });

    it('Verification Gate 4: Rejection of invalid file types and missing file payloads with HTTP 400', async () => {
      // 1. Rejection of invalid MIME types (text/plain)
      const textFile = new File(['plain text script'], 'notes.txt', { type: 'text/plain' });
      const fdText = new FormData();
      fdText.append('file', textFile);

      const resText = await app.request('/api/upload', {
        method: 'POST',
        headers: authHeaders,
        body: fdText,
      }, env);
      expect(resText.status).toBe(400);
      const errText = await resText.json() as any;
      expect(errText.error).toBe('BAD_REQUEST');
      expect(errText.message).toContain('Allowed image formats');

      // 2. Rejection of application/pdf
      const pdfFile = new File(['%PDF-1.4'], 'document.pdf', { type: 'application/pdf' });
      const fdPdf = new FormData();
      fdPdf.append('file', pdfFile);

      const resPdf = await app.request('/api/upload', {
        method: 'POST',
        headers: authHeaders,
        body: fdPdf,
      }, env);
      expect(resPdf.status).toBe(400);

      // 3. Rejection of missing file payload in FormData
      const emptyFd = new FormData();
      emptyFd.append('title', 'missing file');

      const resMissing = await app.request('/api/upload', {
        method: 'POST',
        headers: authHeaders,
        body: emptyFd,
      }, env);
      expect(resMissing.status).toBe(400);
      const errMissing = await resMissing.json() as any;
      expect(errMissing.error).toBe('BAD_REQUEST');
      expect(errMissing.message).toContain('No file provided');

      // 4. Rejection of empty file (0 bytes)
      const zeroFile = new File([], 'empty.png', { type: 'image/png' });
      const fdZero = new FormData();
      fdZero.append('file', zeroFile);

      const resZero = await app.request('/api/upload', {
        method: 'POST',
        headers: authHeaders,
        body: fdZero,
      }, env);
      expect(resZero.status).toBe(400);
      const errZero = await resZero.json() as any;
      expect(errZero.message).toContain('empty');

      // 5. Rejection of non-form payload (JSON sent to /api/upload)
      const resJson = await app.request('/api/upload', {
        method: 'POST',
        headers: {
          ...authHeaders,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ filename: 'test.png' }),
      }, env);
      expect(resJson.status).toBe(400);
    });
  });

  // =========================================================================
  // 2. Comprehensive MIME Type Coverage
  // =========================================================================
  describe('2. All Supported Image MIME Types (webp, png, jpeg, gif, svg, avif)', () => {
    const mimeCases = [
      { ext: 'webp', mime: 'image/webp', expectedCt: 'image/webp' },
      { ext: 'png', mime: 'image/png', expectedCt: 'image/png' },
      { ext: 'jpeg', mime: 'image/jpeg', expectedCt: 'image/jpeg' },
      { ext: 'jpg', mime: 'image/jpg', expectedCt: 'image/jpeg' }, // canonicalized
      { ext: 'gif', mime: 'image/gif', expectedCt: 'image/gif' },
      { ext: 'svg', mime: 'image/svg+xml', expectedCt: 'image/svg+xml' },
      { ext: 'avif', mime: 'image/avif', expectedCt: 'image/avif' },
    ];

    for (const testCase of mimeCases) {
      it(`accepts and delivers image format: ${testCase.ext} (${testCase.mime})`, async () => {
        const payload = createTestBytes(128, testCase.ext.charCodeAt(0));
        const file = new File([payload], `sample.${testCase.ext}`, { type: testCase.mime });
        const formData = new FormData();
        formData.append('file', file);

        const uploadRes = await app.request('/api/upload', {
          method: 'POST',
          headers: authHeaders,
          body: formData,
        }, env);

        expect(uploadRes.status).toBe(201);
        const json = await uploadRes.json() as any;
        expect(json.success).toBe(true);

        const cdnRes = await app.request(json.url, { method: 'GET' }, env);
        expect(cdnRes.status).toBe(200);
        expect(cdnRes.headers.get('Content-Type')).toBe(testCase.expectedCt);
        expect(cdnRes.headers.get('Cache-Control')).toBe('public, max-age=31536000, immutable');

        const downloaded = new Uint8Array(await cdnRes.arrayBuffer());
        expect(downloaded).toEqual(payload);
      });
    }

    it('rejects unsupported image format like BMP or TIFF', async () => {
      const file = new File([createTestBytes(64)], 'legacy.bmp', { type: 'image/bmp' });
      const formData = new FormData();
      formData.append('file', file);

      const res = await app.request('/api/upload', {
        method: 'POST',
        headers: authHeaders,
        body: formData,
      }, env);
      expect(res.status).toBe(400);
    });

    it('rejects spoofed extension (e.g. malware.exe with image/png MIME type)', async () => {
      const file = new File([createTestBytes(64)], 'malware.exe', { type: 'image/png' });
      const formData = new FormData();
      formData.append('file', file);

      const res = await app.request('/api/upload', {
        method: 'POST',
        headers: authHeaders,
        body: formData,
      }, env);
      expect(res.status).toBe(400);
      const json = await res.json() as any;
      expect(json.message).toContain('File extension ".exe" is not permitted');
    });

    it('infers content-type from valid file extension when MIME type is application/octet-stream', async () => {
      const file = new File([createTestBytes(100)], 'graphic.webp', { type: 'application/octet-stream' });
      const formData = new FormData();
      formData.append('file', file);

      const uploadRes = await app.request('/api/upload', {
        method: 'POST',
        headers: authHeaders,
        body: formData,
      }, env);

      expect(uploadRes.status).toBe(201);
      const json = await uploadRes.json() as any;
      expect(json.success).toBe(true);

      const cdnRes = await app.request(json.url, { method: 'GET' }, env);
      expect(cdnRes.status).toBe(200);
      expect(cdnRes.headers.get('Content-Type')).toBe('image/webp');
    });
  });

  // =========================================================================
  // 3. Filename & Key Sanitization
  // =========================================================================
  describe('3. Filename & Key Sanitization', () => {
    it('sanitizes special characters, spaces, and capital letters in filename', async () => {
      const file = new File([createTestBytes(50)], 'Chalkboard Architecture (Final #1)!.PNG', {
        type: 'image/png',
      });
      const formData = new FormData();
      formData.append('file', file);

      const res = await app.request('/api/upload', {
        method: 'POST',
        headers: authHeaders,
        body: formData,
      }, env);

      expect(res.status).toBe(201);
      const json = await res.json() as any;
      expect(json.filename).toMatch(/^\d+-chalkboard-architecture-final-1-\.png$/);
      expect(json.key).toBe(`images/${json.filename}`);
      expect(json.url).toBe(`/cdn/images/${json.filename}`);
    });

    it('sanitizes directory traversal attempts in filename', async () => {
      const file = new File([createTestBytes(50)], '../../../../etc/passwd.png', {
        type: 'image/png',
      });
      const formData = new FormData();
      formData.append('file', file);

      const res = await app.request('/api/upload', {
        method: 'POST',
        headers: authHeaders,
        body: formData,
      }, env);

      expect(res.status).toBe(201);
      const json = await res.json() as any;
      // Should strip ../ and keep only passwd.png
      expect(json.filename).toMatch(/^\d+-passwd\.png$/);
      expect(json.key).toMatch(/^images\/\d+-passwd\.png$/);
    });

    it('supports alternative form field names such as "image" and generic keys', async () => {
      const file = new File([createTestBytes(64)], 'avatar.avif', { type: 'image/avif' });
      const formData = new FormData();
      formData.append('image', file); // using 'image' instead of 'file'

      const res = await app.request('/api/upload', {
        method: 'POST',
        headers: authHeaders,
        body: formData,
      }, env);

      expect(res.status).toBe(201);
      const json = await res.json() as any;
      expect(json.success).toBe(true);
      expect(json.filename).toMatch(/^\d+-avatar\.avif$/);
    });
  });

  // =========================================================================
  // 4. Zero Trust Protection
  // =========================================================================
  describe('4. Zero Trust Protection Enforcement', () => {
    it('blocks unauthenticated access to POST /api/upload with 401', async () => {
      const file = new File([createTestBytes(10)], 'test.png', { type: 'image/png' });
      const fd = new FormData();
      fd.append('file', file);

      const res = await app.request('/api/upload', { method: 'POST', body: fd }, env);
      expect(res.status).toBe(401);
      const json = await res.json() as any;
      expect(json.error).toBe('UNAUTHORIZED');
    });

    it('blocks unauthenticated access to GET /api/media with 401', async () => {
      const res = await app.request('/api/media', { method: 'GET' }, env);
      expect(res.status).toBe(401);
      const json = await res.json() as any;
      expect(json.error).toBe('UNAUTHORIZED');
    });

    it('blocks unauthenticated access to DELETE /api/media/:key with 401', async () => {
      const res = await app.request('/api/media/any-image.png', { method: 'DELETE' }, env);
      expect(res.status).toBe(401);
      const json = await res.json() as any;
      expect(json.error).toBe('UNAUTHORIZED');
    });

    it('allows access with user email verified by Cloudflare Access', async () => {
      const res = await app.request('/api/media', {
        method: 'GET',
        headers: {
          'Cf-Access-Authenticated-User-Email': 'ogoinjasamuel@gmail.com',
        },
      }, env);

      expect(res.status).toBe(200);
      const json = await res.json() as any;
      expect(Array.isArray(json)).toBe(true);
    });

    it('allows access with Bearer token matching GITHUB_TOKEN', async () => {
      const res = await app.request('/api/media', {
        method: 'GET',
        headers: {
          Authorization: 'Bearer ghp_secret_token_123',
        },
      }, env);

      expect(res.status).toBe(200);
    });

    it('ensures GET /cdn/images/* remains completely public without requiring auth headers', async () => {
      // Seed an image directly into R2
      await bucket.put('images/public-test.webp', createTestBytes(80), {
        httpMetadata: { contentType: 'image/webp' },
      });

      // Public reader request: zero auth headers
      const res = await app.request('/cdn/images/public-test.webp', { method: 'GET' }, env);
      expect(res.status).toBe(200);
      expect(res.headers.get('Content-Type')).toBe('image/webp');
      expect(res.headers.get('Cache-Control')).toBe('public, max-age=31536000, immutable');
    });
  });

  // =========================================================================
  // 5. CDN Streaming & Cache Header Mechanics
  // =========================================================================
  describe('5. CDN Streaming & Cache Header Mechanics', () => {
    it('returns HTTP 404 for missing asset', async () => {
      const res = await app.request('/cdn/images/does-not-exist.png', { method: 'GET' }, env);
      expect(res.status).toBe(404);
    });

    it('returns HTTP 400 for path-traversal attempts in /cdn/images/', async () => {
      const res = await app.request('/cdn/images/%2E%2E%2F%2E%2E%2Fsecret.png', { method: 'GET' }, env);
      expect(res.status).toBe(400);
    });

    it('returns HTTP 404 for root /cdn/images and /cdn/images/', async () => {
      const res1 = await app.request('/cdn/images', { method: 'GET' }, env);
      expect(res1.status).toBe(404);

      const res2 = await app.request('/cdn/images/', { method: 'GET' }, env);
      expect(res2.status).toBe(404);
    });

    it('handles conditional requests with If-None-Match returning 304 Not Modified', async () => {
      await bucket.put('images/etag-test.png', createTestBytes(100), {
        httpMetadata: { contentType: 'image/png' },
      });

      // Initial request to get ETag
      const initialRes = await app.request('/cdn/images/etag-test.png', { method: 'GET' }, env);
      expect(initialRes.status).toBe(200);
      const etag = initialRes.headers.get('ETag');
      expect(etag).toBeDefined();

      // Conditional request
      const condRes = await app.request('/cdn/images/etag-test.png', {
        method: 'GET',
        headers: {
          'If-None-Match': etag!,
        },
      }, env);

      expect(condRes.status).toBe(304);
      expect(condRes.headers.get('Cache-Control')).toBe('public, max-age=31536000, immutable');
      expect(condRes.headers.get('ETag')).toBe(etag);
      const text = await condRes.text();
      expect(text).toBe('');
    });

    it('supports URL-encoded filename parameters in /cdn/images/*', async () => {
      await bucket.put('images/white space.png', createTestBytes(32), {
        httpMetadata: { contentType: 'image/png' },
      });

      const res = await app.request('/cdn/images/white%20space.png', { method: 'GET' }, env);
      expect(res.status).toBe(200);
      expect(res.headers.get('Content-Type')).toBe('image/png');
    });

    it('handles requests where path parameter redundantly includes images/ prefix', async () => {
      await bucket.put('images/nested.png', createTestBytes(48), {
        httpMetadata: { contentType: 'image/png' },
      });

      const res = await app.request('/cdn/images/images/nested.png', { method: 'GET' }, env);
      expect(res.status).toBe(200);
    });
  });

  // =========================================================================
  // 6. DELETE API Variations & Edge Cases
  // =========================================================================
  describe('6. DELETE API Variations & Edge Cases', () => {
    it('deletes asset via full key (images/...)', async () => {
      await bucket.put('images/item-1.png', createTestBytes(20));
      expect(bucket.has('images/item-1.png')).toBe(true);

      const res = await app.request('/api/media/images/item-1.png', {
        method: 'DELETE',
        headers: authHeaders,
      }, env);

      expect(res.status).toBe(200);
      const json = await res.json() as any;
      expect(json.success).toBe(true);
      expect(bucket.has('images/item-1.png')).toBe(false);
    });

    it('deletes asset via URL-encoded key (images%2F...)', async () => {
      await bucket.put('images/item-2.png', createTestBytes(20));
      expect(bucket.has('images/item-2.png')).toBe(true);

      const res = await app.request('/api/media/images%2Fitem-2.png', {
        method: 'DELETE',
        headers: authHeaders,
      }, env);

      expect(res.status).toBe(200);
      const json = await res.json() as any;
      expect(json.success).toBe(true);
      expect(bucket.has('images/item-2.png')).toBe(false);
    });

    it('deletes asset via query parameter (?key=...)', async () => {
      await bucket.put('images/item-3.png', createTestBytes(20));
      expect(bucket.has('images/item-3.png')).toBe(true);

      const res = await app.request('/api/media?key=item-3.png', {
        method: 'DELETE',
        headers: authHeaders,
      }, env);

      expect(res.status).toBe(200);
      expect(bucket.has('images/item-3.png')).toBe(false);
    });

    it('returns 404 when attempting to delete non-existent media asset', async () => {
      const res = await app.request('/api/media/ghost-asset.png', {
        method: 'DELETE',
        headers: authHeaders,
      }, env);

      expect(res.status).toBe(404);
      const json = await res.json() as any;
      expect(json.error).toBe('NOT_FOUND');
    });

    it('returns 400 when attempting to delete invalid path with path traversal', async () => {
      const res1 = await app.request('/api/media/%2E%2E%2Fsneaky.png', {
        method: 'DELETE',
        headers: authHeaders,
      }, env);
      expect(res1.status).toBe(400);

      const res2 = await app.request('/api/media?key=../../sneaky.png', {
        method: 'DELETE',
        headers: authHeaders,
      }, env);
      expect(res2.status).toBe(400);
    });

    it('returns 400 when attempting to delete root images/ prefix directly', async () => {
      const res = await app.request('/api/media/images/', {
        method: 'DELETE',
        headers: authHeaders,
      }, env);

      expect(res.status).toBe(400);
    });
  });

  // =========================================================================
  // 7. Media Listing & Sorting
  // =========================================================================
  describe('7. Media Listing & Sorting', () => {
    it('returns empty array when no images exist in R2', async () => {
      const res = await app.request('/api/media', { method: 'GET', headers: authHeaders }, env);
      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json).toEqual([]);
    });

    it('sorts media items by uploaded_at descending (newest first)', async () => {
      // Seed 3 items with distinct timestamps
      const d1 = new Date('2026-09-01T10:00:00.000Z');
      const d2 = new Date('2026-09-05T12:00:00.000Z');
      const d3 = new Date('2026-09-10T14:00:00.000Z');

      await bucket.put('images/old.png', createTestBytes(10), {
        httpMetadata: { contentType: 'image/png' },
        customMetadata: { uploaded_at: d1.toISOString() },
      });
      // Override internal upload date to simulate time difference
      const oldObj = (bucket as any).store.get('images/old.png');
      if (oldObj) oldObj.uploaded = d1;

      await bucket.put('images/mid.png', createTestBytes(20), {
        httpMetadata: { contentType: 'image/png' },
        customMetadata: { uploaded_at: d2.toISOString() },
      });
      const midObj = (bucket as any).store.get('images/mid.png');
      if (midObj) midObj.uploaded = d2;

      await bucket.put('images/new.png', createTestBytes(30), {
        httpMetadata: { contentType: 'image/png' },
        customMetadata: { uploaded_at: d3.toISOString() },
      });
      const newObj = (bucket as any).store.get('images/new.png');
      if (newObj) newObj.uploaded = d3;

      const res = await app.request('/api/media', { method: 'GET', headers: authHeaders }, env);
      expect(res.status).toBe(200);
      const items = await res.json() as any[];

      expect(items.length).toBe(3);
      expect(items[0].filename).toBe('new.png');
      expect(items[1].filename).toBe('mid.png');
      expect(items[2].filename).toBe('old.png');
    });

    it('ignores non-image objects stored under other prefixes (posts/, notes/, authors/)', async () => {
      await bucket.put('posts/my-post.md', '# Post');
      await bucket.put('notes/my-note.md', '# Note');
      await bucket.put('authors/isaac.md', '# Author');
      await bucket.put('images/only-image.webp', createTestBytes(16));

      const res = await app.request('/api/media', { method: 'GET', headers: authHeaders }, env);
      expect(res.status).toBe(200);
      const items = await res.json() as any[];

      expect(items.length).toBe(1);
      expect(items[0].filename).toBe('only-image.webp');
    });
  });

  // =========================================================================
  // 8. Storage Engine Factory & Unit Tests
  // =========================================================================
  describe('8. Storage Engine Factory & Media Functions', () => {
    it('listMedia helper correctly lists and formats media items from bucket', async () => {
      await bucket.put('images/test-asset.png', createTestBytes(64), {
        httpMetadata: { contentType: 'image/png' },
      });

      const items = await listMedia(bucket as unknown as R2Bucket);
      expect(items.length).toBe(1);
      expect(items[0].key).toBe('images/test-asset.png');
      expect(items[0].url).toBe('/cdn/images/test-asset.png');
      expect(items[0].filename).toBe('test-asset.png');
      expect(items[0].size).toBe(64);
      expect(items[0].contentType).toBe('image/png');
    });

    it('getMedia helper retrieves object body from bucket', async () => {
      const data = createTestBytes(128);
      await bucket.put('images/diagram.webp', data);

      const obj = await getMedia(bucket as unknown as R2Bucket, 'diagram.webp');
      expect(obj).not.toBeNull();
      expect(obj?.key).toBe('images/diagram.webp');
      expect(obj?.size).toBe(128);
    });

    it('deleteMedia helper removes object from bucket', async () => {
      await bucket.put('images/delete-me.gif', createTestBytes(32));
      expect(bucket.has('images/delete-me.gif')).toBe(true);

      const success = await deleteMedia(bucket as unknown as R2Bucket, 'delete-me.gif');
      expect(success).toBe(true);
      expect(bucket.has('images/delete-me.gif')).toBe(false);
    });

    it('saveMedia helper saves binary data to bucket and returns media item', async () => {
      const data = createTestBytes(256);
      const item = await saveMedia(
        bucket as unknown as R2Bucket,
        'saved-file.avif',
        data,
        'image/avif'
      );

      expect(item.key).toBe('images/saved-file.avif');
      expect(item.url).toBe('/cdn/images/saved-file.avif');
      expect(item.filename).toBe('saved-file.avif');
      expect(item.size).toBe(256);
      expect(item.contentType).toBe('image/avif');
      expect(bucket.has('images/saved-file.avif')).toBe(true);
    });

    it('createStorageEngine includes media methods', async () => {
      const storage = createStorageEngine(bucket as unknown as R2Bucket);
      expect(typeof storage.listMedia).toBe('function');
      expect(typeof storage.getMedia).toBe('function');
      expect(typeof storage.deleteMedia).toBe('function');
      expect(typeof storage.saveMedia).toBe('function');

      await storage.saveMedia('via-factory.png', createTestBytes(40), 'image/png');
      const list = await storage.listMedia();
      expect(list.some((i) => i.filename === 'via-factory.png')).toBe(true);
    });
  });

  // =========================================================================
  // 9. Pure Utility Functions
  // =========================================================================
  describe('9. Media Utilities (sanitizeSafeName, getContentTypeFromExtension)', () => {
    it('sanitizeSafeName produces lowercase alphanumeric hyphenated names', () => {
      expect(sanitizeSafeName('My Graph (v2) [Final].PNG')).toBe('my-graph-v2-final-.png');
      expect(sanitizeSafeName('Simple-Name.webp')).toBe('simple-name.webp');
      expect(sanitizeSafeName('---leading-dashes.jpeg')).toBe('leading-dashes.jpeg');
      expect(sanitizeSafeName('no_extension', 'image/png')).toBe('no_extension.png');
      expect(sanitizeSafeName('', 'image/webp')).toBe('image.webp');
    });

    it('getContentTypeFromExtension maps extensions to standard MIME types', () => {
      expect(getContentTypeFromExtension('photo.webp')).toBe('image/webp');
      expect(getContentTypeFromExtension('photo.png')).toBe('image/png');
      expect(getContentTypeFromExtension('photo.jpg')).toBe('image/jpeg');
      expect(getContentTypeFromExtension('photo.jpeg')).toBe('image/jpeg');
      expect(getContentTypeFromExtension('photo.gif')).toBe('image/gif');
      expect(getContentTypeFromExtension('vector.svg')).toBe('image/svg+xml');
      expect(getContentTypeFromExtension('modern.avif')).toBe('image/avif');
      expect(getContentTypeFromExtension('unknown.xyz')).toBe('application/octet-stream');
    });

    it('ALLOWED_IMAGE_MIMES contains all required formats', () => {
      expect(ALLOWED_IMAGE_MIMES.has('image/webp')).toBe(true);
      expect(ALLOWED_IMAGE_MIMES.has('image/png')).toBe(true);
      expect(ALLOWED_IMAGE_MIMES.has('image/jpeg')).toBe(true);
      expect(ALLOWED_IMAGE_MIMES.has('image/jpg')).toBe(true);
      expect(ALLOWED_IMAGE_MIMES.has('image/gif')).toBe(true);
      expect(ALLOWED_IMAGE_MIMES.has('image/svg+xml')).toBe(true);
      expect(ALLOWED_IMAGE_MIMES.has('image/svg')).toBe(true);
      expect(ALLOWED_IMAGE_MIMES.has('image/avif')).toBe(true);
    });
  });

  // =========================================================================
  // 10. Missing BUCKET Binding Fault Tolerance
  // =========================================================================
  describe('10. Fault Tolerance on Missing BUCKET', () => {
    it('POST /api/upload returns 500 if c.env.BUCKET is missing', async () => {
      const file = new File([createTestBytes(10)], 'test.png', { type: 'image/png' });
      const fd = new FormData();
      fd.append('file', file);

      const res = await app.request('/api/upload', {
        method: 'POST',
        headers: authHeaders,
        body: fd,
      }, { ...env, BUCKET: undefined as unknown as R2Bucket });

      expect(res.status).toBe(500);
      const json = await res.json() as any;
      expect(json.error).toBe('R2_ERROR');
    });

    it('GET /api/media returns 500 if c.env.BUCKET is missing', async () => {
      const res = await app.request('/api/media', {
        method: 'GET',
        headers: authHeaders,
      }, { ...env, BUCKET: undefined as unknown as R2Bucket });

      expect(res.status).toBe(500);
    });

    it('DELETE /api/media/:key returns 500 if c.env.BUCKET is missing', async () => {
      const res = await app.request('/api/media/test.png', {
        method: 'DELETE',
        headers: authHeaders,
      }, { ...env, BUCKET: undefined as unknown as R2Bucket });

      expect(res.status).toBe(500);
    });

    it('GET /cdn/images/* returns 500 if c.env.BUCKET is missing', async () => {
      const res = await app.request('/cdn/images/test.png', {
        method: 'GET',
      }, { ...env, BUCKET: undefined as unknown as R2Bucket });

      expect(res.status).toBe(500);
    });
  });

  // =========================================================================
  // 11. Deep Edge Cases & Robustness Verification
  // =========================================================================
  describe('11. Deep Edge Cases & Robustness Verification', () => {
    it('accepts extensionless upload (e.g. camera capture or blob) with valid MIME type and appends canonical extension', async () => {
      const bytes = createTestBytes(128, 55);
      const file = new File([bytes], 'screenshot', { type: 'image/png' });
      const formData = new FormData();
      formData.append('file', file);

      const res = await app.request('/api/upload', {
        method: 'POST',
        headers: authHeaders,
        body: formData,
      }, env);

      expect(res.status).toBe(201);
      const json = await res.json() as any;
      expect(json.success).toBe(true);
      expect(json.filename).toMatch(/^\d+-screenshot\.png$/);
      expect(json.key).toMatch(/^images\/\d+-screenshot\.png$/);

      // Verify CDN streaming retrieves the exact binary payload
      const cdnRes = await app.request(json.url, { method: 'GET' }, env);
      expect(cdnRes.status).toBe(200);
      expect(cdnRes.headers.get('Content-Type')).toBe('image/png');
      const downloaded = new Uint8Array(await cdnRes.arrayBuffer());
      expect(downloaded).toEqual(bytes);
    });

    it('collapses multiple consecutive dots in filename and ensures asset is fetchable and deletable', async () => {
      const bytes = createTestBytes(64, 77);
      const file = new File([bytes], 'diagram..v2...png', { type: 'image/png' });
      const formData = new FormData();
      formData.append('file', file);

      const res = await app.request('/api/upload', {
        method: 'POST',
        headers: authHeaders,
        body: formData,
      }, env);

      expect(res.status).toBe(201);
      const json = await res.json() as any;
      expect(json.success).toBe(true);
      // Consecutive dots should be collapsed, and never contain ".."
      expect(json.filename).not.toContain('..');
      expect(json.filename).toMatch(/^\d+-diagram\.v2\.png$/);

      // Verify asset is fetchable via CDN without 400 path-traversal error
      const cdnRes = await app.request(json.url, { method: 'GET' }, env);
      expect(cdnRes.status).toBe(200);

      // Verify asset is deletable via API without 400 error
      const delRes = await app.request(`/api/media/${json.filename}`, {
        method: 'DELETE',
        headers: authHeaders,
      }, env);
      expect(delRes.status).toBe(200);
    });

    it('returns HTTP 400 Bad Request on malformed URI percent-encoding in GET /cdn/images/*', async () => {
      const res = await app.request('/cdn/images/%zz', { method: 'GET' }, env);
      expect(res.status).toBe(400);
      const text = await res.text();
      expect(text).toContain('Invalid URI encoding');
    });

    it('returns HTTP 400 Bad Request on malformed URI percent-encoding in DELETE /api/media/:key', async () => {
      const res = await app.request('/api/media/%zz', {
        method: 'DELETE',
        headers: authHeaders,
      }, env);
      expect(res.status).toBe(400);
      const json = await res.json() as any;
      expect(json.error).toBe('BAD_REQUEST');
      expect(json.message).toContain('Invalid URI encoding');
    });

    it('handles HEAD requests to /cdn/images/* returning 200 with headers and empty body', async () => {
      const bytes = createTestBytes(500, 31);
      await bucket.put('images/head-test.webp', bytes, {
        httpMetadata: { contentType: 'image/webp' },
      });

      const headRes = await app.request('/cdn/images/head-test.webp', { method: 'HEAD' }, env);
      expect(headRes.status).toBe(200);
      expect(headRes.headers.get('Content-Type')).toBe('image/webp');
      expect(headRes.headers.get('Cache-Control')).toBe('public, max-age=31536000, immutable');
      expect(headRes.headers.get('Content-Length')).toBe('500');
      expect(headRes.headers.get('ETag')).toBeDefined();

      const bodyText = await headRes.text();
      expect(bodyText).toBe('');
    });

    it('handles comma-separated and weak ETags in If-None-Match header according to RFC 7232', async () => {
      await bucket.put('images/rfc-etag.png', createTestBytes(80), {
        httpMetadata: { contentType: 'image/png' },
      });

      // Fetch ETag
      const initial = await app.request('/cdn/images/rfc-etag.png', { method: 'GET' }, env);
      const etag = initial.headers.get('ETag')!;
      expect(etag).toBeDefined();

      // Multi-ETag comma-separated list
      const resMulti = await app.request('/cdn/images/rfc-etag.png', {
        method: 'GET',
        headers: {
          'If-None-Match': `"other-tag", ${etag}, "third-tag"`,
        },
      }, env);
      expect(resMulti.status).toBe(304);

      // Weak ETag representation (W/"...")
      const weakEtag = `W/${etag}`;
      const resWeak = await app.request('/cdn/images/rfc-etag.png', {
        method: 'GET',
        headers: {
          'If-None-Match': weakEtag,
        },
      }, env);
      expect(resWeak.status).toBe(304);
    });

    it('normalizes leading slashes in storage helper methods getMedia, deleteMedia, saveMedia', async () => {
      const bytes = createTestBytes(32);
      await saveMedia(bucket as unknown as R2Bucket, '/images/slash-test.png', bytes, 'image/png');
      expect(bucket.has('images/slash-test.png')).toBe(true);

      const obj = await getMedia(bucket as unknown as R2Bucket, '/images/slash-test.png');
      expect(obj).not.toBeNull();
      expect(obj?.key).toBe('images/slash-test.png');

      const deleted = await deleteMedia(bucket as unknown as R2Bucket, '/images/slash-test.png');
      expect(deleted).toBe(true);
      expect(bucket.has('images/slash-test.png')).toBe(false);
    });

    it('supports POST /api/upload/ with trailing slash', async () => {
      const file = new File([createTestBytes(20)], 'trailing.png', { type: 'image/png' });
      const fd = new FormData();
      fd.append('file', file);

      const res = await app.request('/api/upload/', {
        method: 'POST',
        headers: authHeaders,
        body: fd,
      }, env);

      expect(res.status).toBe(201);
      const json = await res.json() as any;
      expect(json.success).toBe(true);
    });

    it('returns HTTP 404 when requesting bare directory marker /cdn/images/images', async () => {
      const res = await app.request('/cdn/images/images', { method: 'GET' }, env);
      expect(res.status).toBe(404);
    });
  });
});
