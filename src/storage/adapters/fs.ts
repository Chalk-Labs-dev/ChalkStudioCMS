import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {
  StorageAdapter,
  StorageObject,
  StorageObjectMeta,
  PutOptions,
  ListOptions,
  ListResult,
} from '../types';

const MIME_MAP: Record<string, string> = {
  md: 'text/markdown; charset=utf-8',
  json: 'application/json; charset=utf-8',
  html: 'text/html; charset=utf-8',
  xml: 'application/xml; charset=utf-8',
  txt: 'text/plain; charset=utf-8',
  webp: 'image/webp',
  png: 'image/png',
  jpeg: 'image/jpeg',
  jpg: 'image/jpeg',
  gif: 'image/gif',
  svg: 'image/svg+xml',
  avif: 'image/avif',
};

function getMimeFromPath(filePath: string): string {
  const ext = filePath.split('.').pop()?.toLowerCase() || '';
  return MIME_MAP[ext] || 'application/octet-stream';
}

function computeEtag(buffer: Buffer): string {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

export class FsStorageObject implements StorageObject {
  readonly key: string;
  readonly size: number;
  readonly etag?: string;
  readonly contentType?: string;
  readonly uploaded_at?: string;
  readonly customMetadata?: Record<string, string>;
  private readonly filePath: string;
  private cachedBuffer?: Buffer;

  constructor(
    key: string,
    filePath: string,
    meta: {
      size: number;
      etag?: string;
      contentType?: string;
      uploaded_at?: string;
      customMetadata?: Record<string, string>;
    },
    buffer?: Buffer
  ) {
    this.key = key;
    this.filePath = filePath;
    this.size = meta.size;
    this.etag = meta.etag;
    this.contentType = meta.contentType;
    this.uploaded_at = meta.uploaded_at;
    this.customMetadata = meta.customMetadata;
    this.cachedBuffer = buffer;
  }

  private async getBuffer(): Promise<Buffer> {
    if (this.cachedBuffer) {
      return this.cachedBuffer;
    }
    this.cachedBuffer = await fs.promises.readFile(this.filePath);
    return this.cachedBuffer;
  }

  async text(): Promise<string> {
    const buf = await this.getBuffer();
    return buf.toString('utf-8');
  }

  async arrayBuffer(): Promise<ArrayBuffer> {
    const buf = await this.getBuffer();
    const ab = new ArrayBuffer(buf.byteLength);
    new Uint8Array(ab).set(new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength));
    return ab;
  }

  stream(): ReadableStream {
    const self = this;
    return new ReadableStream({
      async start(controller) {
        try {
          const buf = await self.getBuffer();
          controller.enqueue(new Uint8Array(buf));
          controller.close();
        } catch (err) {
          controller.error(err);
        }
      },
    });
  }

  get body(): ReadableStream | null {
    return this.stream();
  }

  get httpEtag(): string | undefined {
    return this.etag ? (this.etag.startsWith('"') ? this.etag : `"${this.etag}"`) : undefined;
  }

  get httpMetadata(): { contentType?: string } | undefined {
    return this.contentType ? { contentType: this.contentType } : undefined;
  }

  writeHttpMetadata(headers: Headers): void {
    if (this.contentType) {
      headers.set('Content-Type', this.contentType);
    }
  }
}

export class FsStorageAdapter implements StorageAdapter {
  readonly __isStorageAdapter = true;
  private readonly baseDir: string;

  constructor(baseDir = './content') {
    this.baseDir = path.resolve(baseDir);
  }

  getBaseDir(): string {
    return this.baseDir;
  }

  private resolveKey(key: string): string {
    if (!key || typeof key !== 'string') {
      throw new Error(`Access Denied: Path "${key}" cannot be empty`);
    }
    if (key.includes('\0')) {
      throw new Error(`Access Denied: Path "${key}" contains null bytes`);
    }
    const normalizedKey = key.replace(/\\/g, '/').trim().replace(/^\/+/, '');
    if (!normalizedKey || normalizedKey === '.' || normalizedKey === '..') {
      throw new Error(`Access Denied: Path "${key}" traverses outside storage root`);
    }
    const resolved = path.resolve(this.baseDir, normalizedKey);
    // Path traversal check
    const rel = path.relative(this.baseDir, resolved);
    if (rel.startsWith('..') || path.isAbsolute(rel)) {
      throw new Error(`Access Denied: Path "${key}" traverses outside storage root`);
    }
    return resolved;
  }

  private getMetaPath(filePath: string): string {
    return `${filePath}.meta.json`;
  }

  private async readSidecarMeta(filePath: string): Promise<{
    contentType?: string;
    uploaded_at?: string;
    etag?: string;
    customMetadata?: Record<string, string>;
  } | null> {
    const metaPath = this.getMetaPath(filePath);
    try {
      if (fs.existsSync(metaPath)) {
        const raw = await fs.promises.readFile(metaPath, 'utf-8');
        return JSON.parse(raw);
      }
    } catch {
      // Ignore corrupted or missing sidecar
    }
    return null;
  }

  async get(key: string): Promise<StorageObject | null> {
    const filePath = this.resolveKey(key);
    if (!fs.existsSync(filePath)) {
      return null;
    }

    try {
      const stat = await fs.promises.stat(filePath);
      if (stat.isDirectory()) {
        return null;
      }

      const sidecar = await this.readSidecarMeta(filePath);
      const birthMs = stat.birthtime ? stat.birthtime.getTime() : 0;
      const uploaded_at = sidecar?.uploaded_at || (birthMs > 0 ? stat.birthtime.toISOString() : stat.mtime.toISOString());
      const contentType = sidecar?.contentType || getMimeFromPath(filePath);

      let etag = sidecar?.etag;
      if (!etag) {
        const buffer = await fs.promises.readFile(filePath);
        etag = computeEtag(buffer);
        return new FsStorageObject(
          key.replace(/\\/g, '/').trim().replace(/^\/+/, ''),
          filePath,
          {
            size: stat.size,
            etag,
            contentType,
            uploaded_at,
            customMetadata: sidecar?.customMetadata,
          },
          buffer
        );
      }

      return new FsStorageObject(key.replace(/\\/g, '/').trim().replace(/^\/+/, ''), filePath, {
        size: stat.size,
        etag,
        contentType,
        uploaded_at,
        customMetadata: sidecar?.customMetadata,
      });
    } catch {
      return null;
    }
  }

  async put(
    key: string,
    data: string | ArrayBuffer | Uint8Array | ReadableStream,
    options?: PutOptions
  ): Promise<StorageObjectMeta> {
    const filePath = this.resolveKey(key);
    if (fs.existsSync(filePath)) {
      const stat = await fs.promises.stat(filePath);
      if (stat.isDirectory()) {
        throw new Error(`Access Denied: Cannot overwrite directory "${key}" with file`);
      }
    }
    const dir = path.dirname(filePath);
    await fs.promises.mkdir(dir, { recursive: true });

    let buffer: Buffer;
    if (data === null || data === undefined) {
      buffer = Buffer.alloc(0);
    } else if (typeof data === 'string') {
      buffer = Buffer.from(data, 'utf-8');
    } else if (data instanceof ArrayBuffer) {
      buffer = Buffer.from(data);
    } else if (data instanceof Uint8Array) {
      buffer = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
    } else if (data && typeof (data as any).getReader === 'function') {
      // ReadableStream
      const reader = (data as ReadableStream).getReader();
      const chunks: Uint8Array[] = [];
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) chunks.push(value);
      }
      buffer = Buffer.concat(chunks);
    } else if (data && typeof (data as any)[Symbol.asyncIterator] === 'function') {
      // AsyncIterable (e.g. Node stream, fetch body)
      const chunks: Uint8Array[] = [];
      for await (const chunk of data as any) {
        chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
      }
      buffer = Buffer.concat(chunks);
    } else {
      buffer = Buffer.from(String(data));
    }

    const existingSidecar = await this.readSidecarMeta(filePath);
    await fs.promises.writeFile(filePath, buffer);

    const etag = computeEtag(buffer);
    const contentType = options?.contentType || getMimeFromPath(filePath);
    const now = new Date().toISOString();
    const uploaded_at = options?.customMetadata?.uploaded_at || existingSidecar?.uploaded_at || now;

    // Save sidecar meta
    const sidecarData = {
      contentType,
      uploaded_at,
      etag,
      customMetadata: options?.customMetadata,
      size: buffer.byteLength,
    };
    await fs.promises.writeFile(this.getMetaPath(filePath), JSON.stringify(sidecarData, null, 2));

    const cleanKey = key.replace(/\\/g, '/').trim().replace(/^\/+/, '');
    return {
      key: cleanKey,
      size: buffer.byteLength,
      etag,
      contentType,
      uploaded_at,
      customMetadata: options?.customMetadata,
    };
  }

  async delete(key: string): Promise<boolean> {
    const filePath = this.resolveKey(key);
    if (!fs.existsSync(filePath)) {
      return false;
    }

    try {
      const stat = await fs.promises.stat(filePath);
      if (stat.isDirectory()) {
        return false;
      }
      await fs.promises.unlink(filePath);
      const metaPath = this.getMetaPath(filePath);
      if (fs.existsSync(metaPath)) {
        await fs.promises.unlink(metaPath).catch(() => {});
      }
      return true;
    } catch {
      return false;
    }
  }

  async list(options?: ListOptions): Promise<ListResult> {
    const prefix = options?.prefix ? options.prefix.replace(/^\/+/, '') : '';
    const objects: StorageObjectMeta[] = [];

    if (!fs.existsSync(this.baseDir)) {
      return { objects: [], truncated: false };
    }

    const walk = async (currentDir: string) => {
      const entries = await fs.promises.readdir(currentDir, { withFileTypes: true });
      for (const entry of entries) {
        const fullPath = path.join(currentDir, entry.name);
        if (entry.isDirectory()) {
          await walk(fullPath);
        } else if (entry.isFile()) {
          // Ignore sidecar files and system files
          if (entry.name.endsWith('.meta.json') || entry.name.startsWith('.DS_Store')) {
            continue;
          }

          const relativeKey = path.relative(this.baseDir, fullPath).replace(/\\/g, '/');
          if (!prefix || relativeKey.startsWith(prefix)) {
            const sidecar = await this.readSidecarMeta(fullPath);
            const stat = await fs.promises.stat(fullPath);
            const birthMs = stat.birthtime ? stat.birthtime.getTime() : 0;
            objects.push({
              key: relativeKey,
              size: stat.size,
              etag: sidecar?.etag,
              contentType: sidecar?.contentType || getMimeFromPath(fullPath),
              uploaded_at:
                sidecar?.uploaded_at || (birthMs > 0 ? stat.birthtime.toISOString() : stat.mtime.toISOString()),
              customMetadata: sidecar?.customMetadata,
            });
          }
        }
      }
    };

    await walk(this.baseDir);

    // Deterministic sort by key
    objects.sort((a, b) => a.key.localeCompare(b.key));

    const limit = options?.limit !== undefined ? Math.max(0, options.limit) : objects.length;
    let startIndex = 0;
    if (options?.cursor) {
      const idx = objects.findIndex((o) => o.key > options.cursor!);
      startIndex = idx === -1 ? objects.length : idx;
    }

    const sliced = objects.slice(startIndex, startIndex + limit);
    const truncated = startIndex + limit < objects.length;
    const nextCursor = truncated && sliced.length > 0 ? sliced[sliced.length - 1].key : undefined;

    return {
      objects: sliced,
      truncated,
      cursor: nextCursor,
    };
  }

  async head(key: string): Promise<StorageObjectMeta | null> {
    const filePath = this.resolveKey(key);
    if (!fs.existsSync(filePath)) {
      return null;
    }

    try {
      const stat = await fs.promises.stat(filePath);
      if (stat.isDirectory()) {
        return null;
      }

      const sidecar = await this.readSidecarMeta(filePath);
      const birthMs = stat.birthtime ? stat.birthtime.getTime() : 0;
      let etag = sidecar?.etag;
      if (!etag) {
        const buffer = await fs.promises.readFile(filePath);
        etag = computeEtag(buffer);
      }

      return {
        key: key.replace(/\\/g, '/').trim().replace(/^\/+/, ''),
        size: stat.size,
        etag,
        contentType: sidecar?.contentType || getMimeFromPath(filePath),
        uploaded_at:
          sidecar?.uploaded_at || (birthMs > 0 ? stat.birthtime.toISOString() : stat.mtime.toISOString()),
        customMetadata: sidecar?.customMetadata,
      };
    } catch {
      return null;
    }
  }
}
