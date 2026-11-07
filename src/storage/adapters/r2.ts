import {
  StorageAdapter,
  StorageObject,
  StorageObjectMeta,
  PutOptions,
  ListOptions,
  ListResult,
} from '../types';

export class R2StorageObject implements StorageObject {
  readonly key: string;
  readonly size: number;
  readonly etag?: string;
  readonly contentType?: string;
  readonly uploaded_at?: string;
  readonly customMetadata?: Record<string, string>;
  private readonly raw: R2ObjectBody;

  constructor(raw: R2ObjectBody) {
    this.raw = raw;
    this.key = raw.key;
    this.size = raw.size;
    this.etag = raw.httpEtag || raw.etag;
    this.contentType = raw.httpMetadata?.contentType;
    this.uploaded_at = raw.uploaded
      ? new Date(raw.uploaded).toISOString()
      : raw.customMetadata?.uploaded_at;
    this.customMetadata = raw.customMetadata;
  }

  async text(): Promise<string> {
    return this.raw.text();
  }

  async arrayBuffer(): Promise<ArrayBuffer> {
    return this.raw.arrayBuffer();
  }

  stream(): ReadableStream {
    if (this.raw.body) {
      return this.raw.body;
    }
    return new ReadableStream({
      start: async (controller) => {
        try {
          const buf = await this.raw.arrayBuffer();
          controller.enqueue(new Uint8Array(buf));
          controller.close();
        } catch (err) {
          controller.error(err);
        }
      },
    });
  }

  get body(): ReadableStream | null {
    return this.raw.body || null;
  }

  get httpMetadata(): R2HTTPMetadata | undefined {
    return this.raw.httpMetadata;
  }

  get httpEtag(): string | undefined {
    return this.raw.httpEtag;
  }

  writeHttpMetadata(headers: Headers): void {
    if (typeof (this.raw as any).writeHttpMetadata === 'function') {
      (this.raw as any).writeHttpMetadata(headers);
    } else if (this.contentType) {
      headers.set('Content-Type', this.contentType);
    }
  }
}

export class R2StorageAdapter implements StorageAdapter {
  readonly __isStorageAdapter = true;
  private readonly bucket: R2Bucket;

  constructor(bucket: R2Bucket) {
    this.bucket = bucket;
  }

  getBucket(): R2Bucket {
    return this.bucket;
  }

  async get(key: string): Promise<StorageObject | null> {
    const raw = await this.bucket.get(key);
    if (!raw) {
      return null;
    }
    return new R2StorageObject(raw);
  }

  async put(
    key: string,
    data: string | ArrayBuffer | Uint8Array | ReadableStream,
    options?: PutOptions
  ): Promise<StorageObjectMeta> {
    const r2PutOptions: R2PutOptions = {};
    if (options?.contentType) {
      r2PutOptions.httpMetadata = { contentType: options.contentType };
    }
    if (options?.customMetadata) {
      r2PutOptions.customMetadata = options.customMetadata;
    }

    const res = await this.bucket.put(key, data as any, r2PutOptions);

    let size = res?.size ?? 0;
    if (size === 0) {
      if (typeof data === 'string') {
        size = new TextEncoder().encode(data).length;
      } else if (data instanceof ArrayBuffer) {
        size = data.byteLength;
      } else if (data instanceof Uint8Array) {
        size = data.byteLength;
      }
    }

    const now = new Date().toISOString();
    return {
      key,
      size,
      etag: res?.httpEtag || res?.etag,
      contentType: options?.contentType,
      uploaded_at: res?.uploaded ? new Date(res.uploaded).toISOString() : now,
      customMetadata: options?.customMetadata,
    };
  }

  async delete(key: string): Promise<boolean> {
    await this.bucket.delete(key);
    return true;
  }

  async list(options?: ListOptions): Promise<ListResult> {
    const r2ListOptions: R2ListOptions = {
      prefix: options?.prefix,
      limit: options?.limit,
      cursor: options?.cursor,
    };

    const res = await this.bucket.list(r2ListOptions);
    const objects: StorageObjectMeta[] = (res.objects || []).map((obj) => ({
      key: obj.key,
      size: obj.size,
      etag: obj.httpEtag || obj.etag,
      contentType: obj.httpMetadata?.contentType,
      uploaded_at: obj.uploaded
        ? new Date(obj.uploaded).toISOString()
        : obj.customMetadata?.uploaded_at,
      customMetadata: obj.customMetadata,
    }));

    return {
      objects,
      truncated: res.truncated,
      cursor: res.truncated ? res.cursor : undefined,
    };
  }

  async head(key: string): Promise<StorageObjectMeta | null> {
    if (typeof this.bucket.head === 'function') {
      const res = await this.bucket.head(key);
      if (!res) return null;
      return {
        key: res.key,
        size: res.size,
        etag: res.httpEtag || res.etag,
        contentType: res.httpMetadata?.contentType,
        uploaded_at: res.uploaded
          ? new Date(res.uploaded).toISOString()
          : res.customMetadata?.uploaded_at,
        customMetadata: res.customMetadata,
      };
    }

    // Fallback: use get if head is not implemented on mock
    const obj = await this.get(key);
    if (!obj) return null;
    return {
      key: obj.key,
      size: obj.size,
      etag: obj.etag,
      contentType: obj.contentType,
      uploaded_at: obj.uploaded_at,
      customMetadata: obj.customMetadata,
    };
  }
}
