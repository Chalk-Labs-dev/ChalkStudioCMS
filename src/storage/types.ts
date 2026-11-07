export interface StorageObjectMeta {
  key: string;
  size: number;
  etag?: string;
  contentType?: string;
  uploaded_at?: string;
  customMetadata?: Record<string, string>;
}

export interface StorageObject extends StorageObjectMeta {
  text(): Promise<string>;
  arrayBuffer(): Promise<ArrayBuffer>;
  stream(): ReadableStream;
  readonly body?: ReadableStream | null;
}

export interface PutOptions {
  contentType?: string;
  customMetadata?: Record<string, string>;
}

export interface ListOptions {
  prefix?: string;
  limit?: number;
  cursor?: string;
}

export interface ListResult {
  objects: StorageObjectMeta[];
  truncated: boolean;
  cursor?: string;
}

export interface StorageAdapter {
  readonly __isStorageAdapter?: true;
  get(key: string): Promise<StorageObject | null>;
  put(
    key: string,
    data: string | ArrayBuffer | Uint8Array | ReadableStream,
    options?: PutOptions
  ): Promise<StorageObjectMeta>;
  delete(key: string): Promise<boolean>;
  list(options?: ListOptions): Promise<ListResult>;
  head?(key: string): Promise<StorageObjectMeta | null>;
}
