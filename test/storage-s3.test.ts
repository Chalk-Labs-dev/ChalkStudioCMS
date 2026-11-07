import { describe, it, expect, vi, afterEach } from 'vitest';
import { S3StorageAdapter } from '../src/storage/adapters/s3';

describe('S3StorageAdapter Scaffolding & Public S3 Operations', () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it('validates required bucket configuration in constructor', () => {
    expect(() => new S3StorageAdapter({} as any)).toThrow('S3StorageAdapter: "bucket" name is required');
  });

  it('applies default configuration settings', () => {
    const adapter = new S3StorageAdapter({ bucket: 'my-content-bucket' });
    const config = adapter.getConfig();
    expect(config.bucket).toBe('my-content-bucket');
    expect(config.region).toBe('us-east-1');
    expect(config.forcePathStyle).toBe(false);
  });

  it('preserves custom endpoint and region', () => {
    const adapter = new S3StorageAdapter({
      bucket: 'custom-bucket',
      region: 'eu-west-1',
      endpoint: 'https://minio.local:9000',
    });
    const config = adapter.getConfig();
    expect(config.region).toBe('eu-west-1');
    expect(config.endpoint).toBe('https://minio.local:9000');
  });

  it('fetches public object via unauthenticated GET', async () => {
    const mockResponseText = '# Markdown from Public S3';
    globalThis.fetch = vi.fn().mockResolvedValue(
      new Response(mockResponseText, {
        status: 200,
        headers: {
          'content-length': String(mockResponseText.length),
          'content-type': 'text/markdown; charset=utf-8',
          etag: '"etag-123"',
          'last-modified': '2026-02-01T12:00:00.000Z',
        },
      })
    );

    const adapter = new S3StorageAdapter({ bucket: 'public-bucket' });
    const obj = await adapter.get('posts/hello.md');

    expect(obj).not.toBeNull();
    expect(obj?.key).toBe('posts/hello.md');
    expect(obj?.size).toBe(mockResponseText.length);
    expect(obj?.contentType).toBe('text/markdown; charset=utf-8');
    expect(obj?.etag).toBe('"etag-123"');
    expect(await obj?.text()).toBe(mockResponseText);

    const ab = await obj!.arrayBuffer();
    expect(new TextDecoder().decode(ab)).toBe(mockResponseText);

    const reader = obj!.stream().getReader();
    const { value } = await reader.read();
    expect(new TextDecoder().decode(value)).toBe(mockResponseText);
  });

  it('returns null on 404 for unauthenticated GET', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(
      new Response('Not Found', { status: 404 })
    );

    const adapter = new S3StorageAdapter({ bucket: 'public-bucket' });
    const obj = await adapter.get('missing.md');
    expect(obj).toBeNull();
  });

  it('fetches metadata via unauthenticated HEAD', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(
      new Response(null, {
        status: 200,
        headers: {
          'content-length': '42',
          'content-type': 'image/png',
          etag: '"etag-head"',
          'last-modified': '2026-03-01T00:00:00.000Z',
        },
      })
    );

    const adapter = new S3StorageAdapter({ bucket: 'public-bucket' });
    const meta = await adapter.head('images/photo.png');

    expect(meta).not.toBeNull();
    expect(meta?.size).toBe(42);
    expect(meta?.contentType).toBe('image/png');
    expect(meta?.etag).toBe('"etag-head"');
  });

  it('scaffolds put, delete, and list methods cleanly', async () => {
    const adapter = new S3StorageAdapter({ bucket: 'my-bucket' });

    const putRes = await adapter.put('posts/new.md', '# New Post', {
      contentType: 'text/markdown',
      customMetadata: { author: 'ChalkBot' },
    });
    expect(putRes.key).toBe('posts/new.md');
    expect(putRes.contentType).toBe('text/markdown');
    expect(putRes.customMetadata?.author).toBe('ChalkBot');

    const deleteRes = await adapter.delete('posts/new.md');
    expect(deleteRes).toBe(true);

    const listRes = await adapter.list();
    expect(listRes.objects).toEqual([]);
    expect(listRes.truncated).toBe(false);
  });

  it('throws descriptive error on authenticated S3 operation without SDK client', async () => {
    const adapter = new S3StorageAdapter({
      bucket: 'private-bucket',
      accessKeyId: 'AKIA123',
      secretAccessKey: 'SECRET123',
    });

    await expect(adapter.get('private-doc.md')).rejects.toThrow(
      'S3StorageAdapter: Authenticated operations against bucket "private-bucket" require AWS SDK client integration.'
    );
    await expect(adapter.head('private-doc.md')).rejects.toThrow(
      'S3StorageAdapter: Authenticated operations against bucket "private-bucket" require AWS SDK client integration.'
    );
  });
});
