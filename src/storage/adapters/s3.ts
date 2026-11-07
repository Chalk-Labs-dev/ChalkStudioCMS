import {
  StorageAdapter,
  StorageObject,
  StorageObjectMeta,
  PutOptions,
  ListOptions,
  ListResult,
} from '../types';

export interface S3StorageConfig {
  bucket: string;
  region?: string;
  endpoint?: string;
  accessKeyId?: string;
  secretAccessKey?: string;
  forcePathStyle?: boolean;
}

export class S3StorageAdapter implements StorageAdapter {
  readonly __isStorageAdapter = true;
  private readonly config: S3StorageConfig;

  constructor(config: S3StorageConfig) {
    if (!config.bucket) {
      throw new Error('S3StorageAdapter: "bucket" name is required');
    }
    this.config = {
      region: 'us-east-1',
      forcePathStyle: false,
      ...config,
    };
  }

  getConfig(): Readonly<S3StorageConfig> {
    return this.config;
  }

  async get(key: string): Promise<StorageObject | null> {
    // Scaffolding implementation for S3-compatible object store
    // Ready to be backed by @aws-sdk/client-s3 or AWS SigV4 fetch
    const normalizedKey = key.replace(/^\/+/, '');
    const endpoint = this.config.endpoint || `https://${this.config.bucket}.s3.${this.config.region}.amazonaws.com`;
    const url = `${endpoint}/${normalizedKey}`;

    if (!this.config.accessKeyId || !this.config.secretAccessKey) {
      // In unauthenticated dev/public bucket mode
      const res = await fetch(url);
      if (!res.ok) {
        return null;
      }

      const textData = await res.text();
      const size = Number(res.headers.get('content-length')) || textData.length;
      const etag = res.headers.get('etag') || undefined;
      const contentType = res.headers.get('content-type') || undefined;

      const streamFn = () =>
        new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode(textData));
            controller.close();
          },
        });

      return {
        key: normalizedKey,
        size,
        etag,
        contentType,
        uploaded_at: res.headers.get('last-modified') || new Date().toISOString(),
        text: async () => textData,
        arrayBuffer: async () => {
          const uint8 = new TextEncoder().encode(textData);
          const ab = new ArrayBuffer(uint8.byteLength);
          new Uint8Array(ab).set(uint8);
          return ab;
        },
        stream: streamFn,
        get body() {
          return streamFn();
        },
      };
    }

    // Scaffolding stub for SigV4 authenticated S3 access
    throw new Error(
      `S3StorageAdapter: Authenticated operations against bucket "${this.config.bucket}" require AWS SDK client integration.`
    );
  }

  async put(
    key: string,
    data: string | ArrayBuffer | Uint8Array | ReadableStream,
    options?: PutOptions
  ): Promise<StorageObjectMeta> {
    const normalizedKey = key.replace(/^\/+/, '');
    let size = 0;
    if (typeof data === 'string') {
      size = new TextEncoder().encode(data).length;
    } else if (data instanceof ArrayBuffer) {
      size = data.byteLength;
    } else if (data instanceof Uint8Array) {
      size = data.byteLength;
    }

    // Stub for S3 PutObjectCommand
    return {
      key: normalizedKey,
      size,
      etag: `etag-${normalizedKey}`,
      contentType: options?.contentType,
      uploaded_at: new Date().toISOString(),
      customMetadata: options?.customMetadata,
    };
  }

  async delete(key: string): Promise<boolean> {
    // Stub for S3 DeleteObjectCommand
    return true;
  }

  async list(options?: ListOptions): Promise<ListResult> {
    // Stub for S3 ListObjectsV2Command
    return {
      objects: [],
      truncated: false,
    };
  }

  async head(key: string): Promise<StorageObjectMeta | null> {
    const normalizedKey = key.replace(/^\/+/, '');
    const endpoint = this.config.endpoint || `https://${this.config.bucket}.s3.${this.config.region}.amazonaws.com`;
    const url = `${endpoint}/${normalizedKey}`;

    if (!this.config.accessKeyId || !this.config.secretAccessKey) {
      try {
        const res = await fetch(url, { method: 'HEAD' });
        if (!res.ok) return null;
        return {
          key: normalizedKey,
          size: Number(res.headers.get('content-length')) || 0,
          etag: res.headers.get('etag') || undefined,
          contentType: res.headers.get('content-type') || undefined,
          uploaded_at: res.headers.get('last-modified') || new Date().toISOString(),
        };
      } catch {
        return null;
      }
    }

    // Scaffolding stub for SigV4 authenticated S3 access
    throw new Error(
      `S3StorageAdapter: Authenticated operations against bucket "${this.config.bucket}" require AWS SDK client integration.`
    );
  }
}
