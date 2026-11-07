import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { FsStorageAdapter } from '../src/storage/adapters/fs';
import {
  getPost,
  savePost,
  deletePost,
  listPosts,
  getNote,
  saveNote,
  deleteNote,
  listNotes,
  getAuthor,
  saveAuthor,
  deleteAuthor,
  listAuthors,
  getMedia,
  saveMedia,
  deleteMedia,
  listMedia,
  createStorageEngine,
  computeHash,
} from '../src/storage';
import { PostPayload, NotePayload, AuthorPayload } from '../src/types';

describe('FsStorageAdapter & Storage Engine on Local Filesystem', () => {
  let tempDir: string;
  let adapter: FsStorageAdapter;

  beforeEach(async () => {
    tempDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'chalkstudio-test-'));
    adapter = new FsStorageAdapter(tempDir);
  });

  afterEach(async () => {
    if (fs.existsSync(tempDir)) {
      await fs.promises.rm(tempDir, { recursive: true, force: true });
    }
  });

  it('preserves directory hierarchy and performs post CRUD', async () => {
    const payload: PostPayload = {
      frontmatter: {
        title: 'Filesystem Architecture',
        slug: 'fs-arch',
        author: 'Isaac',
        draft: false,
        uploaded_at: '2026-01-01T00:00:00.000Z',
      },
      content: '# Running on Local Filesystem\n\nNo Cloudflare or R2 required.',
    };

    // Save post
    const saveRes = await savePost(adapter, 'fs-arch', payload);
    expect(saveRes.success).toBe(true);
    expect(saveRes.post.frontmatter.title).toBe('Filesystem Architecture');
    expect(saveRes.post.revision_hash).toBeDefined();

    // Verify file created in content/posts/fs-arch.md
    const postFilePath = path.join(tempDir, 'posts', 'fs-arch.md');
    expect(fs.existsSync(postFilePath)).toBe(true);

    // Get post
    const fetched = await getPost(adapter, 'fs-arch');
    expect(fetched).not.toBeNull();
    expect(fetched?.frontmatter.title).toBe('Filesystem Architecture');
    expect(fetched?.content).toContain('No Cloudflare or R2 required.');
    expect(fetched?.revision_hash).toBe(saveRes.post.revision_hash);

    // List posts
    const allPosts = await listPosts(adapter);
    expect(allPosts.length).toBe(1);
    expect(allPosts[0].frontmatter.slug).toBe('fs-arch');

    // Delete post
    const deleted = await deletePost(adapter, 'fs-arch');
    expect(deleted).toBe(true);
    expect(fs.existsSync(postFilePath)).toBe(false);

    const afterDelete = await getPost(adapter, 'fs-arch');
    expect(afterDelete).toBeNull();
  });

  it('enforces Optimistic Concurrency Control (OCC) and creates revisions snapshot', async () => {
    const initialPayload: PostPayload = {
      frontmatter: {
        title: 'Initial Post Version',
        slug: 'occ-post',
        author: 'Isaac',
        draft: false,
      },
      content: 'Original content version 1.',
    };

    const initialRes = await savePost(adapter, 'occ-post', initialPayload);
    expect(initialRes.success).toBe(true);
    const initialHash = initialRes.post.revision_hash!;

    // Concurrent conflicting write with wrong or outdated base_hash
    const conflictingPayload: PostPayload = {
      frontmatter: {
        title: 'Conflicting Edit',
        slug: 'occ-post',
        author: 'Alice',
      },
      content: 'Concurrent edit content.',
      base_hash: 'outdated_stale_hash_value',
    };

    const conflictRes = await savePost(adapter, 'occ-post', conflictingPayload);
    expect(conflictRes.success).toBe(false);
    expect(conflictRes.conflict).toBeDefined();
    expect(conflictRes.conflict?.error).toBe('CONFLICT_DETECTED');
    expect(conflictRes.conflict?.remote_author).toBe('Isaac');
    expect(conflictRes.conflict?.remote_content).toBe('Original content version 1.');

    // Force overwrite resolution creates revision snapshot in posts/.revisions/
    const forcePayload: PostPayload = {
      frontmatter: {
        title: 'Force Overwritten Post',
        slug: 'occ-post',
        author: 'Alice',
      },
      content: 'Force overwritten content.',
    };

    const forceRes = await savePost(adapter, 'occ-post', forcePayload, { force: true });
    expect(forceRes.success).toBe(true);
    expect(forceRes.post.frontmatter.title).toBe('Force Overwritten Post');

    // Verify .revisions directory has archived previous version
    const revisionsDir = path.join(tempDir, 'posts', '.revisions');
    expect(fs.existsSync(revisionsDir)).toBe(true);
    const revisionFiles = await fs.promises.readdir(revisionsDir);
    expect(revisionFiles.length).toBeGreaterThan(0);
    expect(revisionFiles[0]).toContain('occ-post');
  });

  it('manages private scratchpad notes in notes/ directory', async () => {
    const payload: NotePayload = {
      title: 'Local Note',
      author: 'Isaac',
      pinned: true,
      tags: ['arch', 'ideas'],
      content: 'Important idea for local offline CMS.',
    };

    const saved = await saveNote(adapter, 'note-1', payload);
    expect(saved.frontmatter.title).toBe('Local Note');
    expect(saved.frontmatter.pinned).toBe(true);

    const noteFilePath = path.join(tempDir, 'notes', 'note-1.md');
    expect(fs.existsSync(noteFilePath)).toBe(true);

    const fetched = await getNote(adapter, 'note-1');
    expect(fetched).not.toBeNull();
    expect(fetched?.frontmatter.id).toBe('note-1');
    expect(fetched?.content).toBe('Important idea for local offline CMS.');

    const notes = await listNotes(adapter);
    expect(notes.length).toBe(1);
    expect(notes[0].frontmatter.id).toBe('note-1');

    const deleted = await deleteNote(adapter, 'note-1');
    expect(deleted).toBe(true);
    expect(fs.existsSync(noteFilePath)).toBe(false);
  });

  it('manages authors in authors/ directory', async () => {
    const payload: AuthorPayload = {
      name: 'Isaac Editor',
      role: 'Core Architect',
      email: 'isaac@chalkstudio.local',
      bio: 'Building lightweight decentralized publishing.',
    };

    const saved = await saveAuthor(adapter, 'isaac', payload);
    expect(saved.frontmatter.username).toBe('isaac');
    expect(saved.frontmatter.role).toBe('Core Architect');

    const authorFilePath = path.join(tempDir, 'authors', 'isaac.md');
    expect(fs.existsSync(authorFilePath)).toBe(true);

    const fetched = await getAuthor(adapter, 'isaac');
    expect(fetched).not.toBeNull();
    expect(fetched?.frontmatter.name).toBe('Isaac Editor');

    const authors = await listAuthors(adapter);
    expect(authors.length).toBe(1);
    expect(authors[0].frontmatter.username).toBe('isaac');

    const deleted = await deleteAuthor(adapter, 'isaac');
    expect(deleted).toBe(true);
    expect(fs.existsSync(authorFilePath)).toBe(false);
  });

  it('handles binary media storage, MIME detection, and streaming in images/', async () => {
    const testBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x01]);
    const mediaItem = await saveMedia(adapter, 'banner.png', testBytes, 'image/png');

    expect(mediaItem.key).toBe('images/banner.png');
    expect(mediaItem.filename).toBe('banner.png');
    expect(mediaItem.size).toBe(10);
    expect(mediaItem.contentType).toBe('image/png');
    expect(mediaItem.etag).toBeDefined();

    const imageFilePath = path.join(tempDir, 'images', 'banner.png');
    expect(fs.existsSync(imageFilePath)).toBe(true);

    const fetched = await getMedia(adapter, 'banner.png');
    expect(fetched).not.toBeNull();
    expect(fetched?.key).toBe('images/banner.png');
    expect(fetched?.size).toBe(10);

    const arrayBuffer = await fetched!.arrayBuffer();
    expect(new Uint8Array(arrayBuffer)).toEqual(testBytes);

    const mediaList = await listMedia(adapter);
    expect(mediaList.length).toBe(1);
    expect(mediaList[0].key).toBe('images/banner.png');

    const deleted = await deleteMedia(adapter, 'banner.png');
    expect(deleted).toBe(true);
    expect(fs.existsSync(imageFilePath)).toBe(false);
  });

  it('works seamlessly through createStorageEngine factory', async () => {
    const engine = createStorageEngine(adapter);
    const postPayload: PostPayload = {
      frontmatter: {
        title: 'Factory Post',
        slug: 'factory-post',
        author: 'Isaac',
        draft: false,
      },
      content: 'Saved via storage engine factory.',
    };

    const res = await engine.savePost('factory-post', postPayload);
    expect(res.success).toBe(true);

    const retrieved = await engine.getPost('factory-post');
    expect(retrieved?.frontmatter.title).toBe('Factory Post');

    const all = await engine.listPosts();
    expect(all.length).toBe(1);
  });

  it('rejects path traversal attempts strictly', async () => {
    await expect(adapter.get('../outside.txt')).rejects.toThrow('Access Denied');
    await expect(adapter.put('../../etc/passwd', 'malicious')).rejects.toThrow('Access Denied');
    await expect(adapter.delete('../sibling-folder/file.txt')).rejects.toThrow('Access Denied');
    await expect(adapter.head('....//outside')).rejects.toThrow('Access Denied');
  });

  it('handles lexicographical cursor pagination and limit 0 correctly', async () => {
    await adapter.put('posts/doc-1.md', 'One');
    await adapter.put('posts/doc-2.md', 'Two');
    await adapter.put('posts/doc-3.md', 'Three');
    await adapter.put('posts/doc-4.md', 'Four');

    // Page 1: limit 2
    const page1 = await adapter.list({ prefix: 'posts/', limit: 2 });
    expect(page1.objects.length).toBe(2);
    expect(page1.objects.map((o) => o.key)).toEqual(['posts/doc-1.md', 'posts/doc-2.md']);
    expect(page1.truncated).toBe(true);
    expect(page1.cursor).toBe('posts/doc-2.md');

    // Delete cursor item to simulate concurrent deletion during pagination
    await adapter.delete('posts/doc-2.md');

    // Page 2 using deleted cursor: should advance to doc-3 and doc-4
    const page2 = await adapter.list({ prefix: 'posts/', cursor: 'posts/doc-2.md' });
    expect(page2.objects.map((o) => o.key)).toEqual(['posts/doc-3.md', 'posts/doc-4.md']);

    // Limit 0 returns empty array with truncated flag
    const pageZero = await adapter.list({ prefix: 'posts/', limit: 0 });
    expect(pageZero.objects.length).toBe(0);
    expect(pageZero.truncated).toBe(true);
  });

  it('supports deleteAuthor with reverse parameter order (username, storage)', async () => {
    const authorPayload: AuthorPayload = {
      frontmatter: {
        username: 'ada',
        name: 'Ada Lovelace',
        role: 'Pioneer',
      },
      content: 'Computing pioneer.',
    };

    await saveAuthor(adapter, 'ada', authorPayload);
    expect(await getAuthor(adapter, 'ada')).not.toBeNull();

    // Call deleteAuthor with (username, adapter)
    const deleted = await deleteAuthor('ada', adapter);
    expect(deleted).toBe(true);
    expect(await getAuthor(adapter, 'ada')).toBeNull();
  });

  it('safely rejects deleting a directory path without throwing', async () => {
    // Ensure directory exists
    await adapter.put('notes/note-1.md', 'Note content');
    const dirDeleted = await adapter.delete('notes');
    expect(dirDeleted).toBe(false);
  });

  it('rejects empty keys, whitespace keys, and null bytes strictly', async () => {
    await expect(adapter.get('')).rejects.toThrow('Access Denied');
    await expect(adapter.put('   ', 'data')).rejects.toThrow('Access Denied');
    await expect(adapter.delete('.')).rejects.toThrow('Access Denied');
    await expect(adapter.head('posts/bad\0file.md')).rejects.toThrow('Access Denied');
  });

  it('prevents overwriting an existing directory with a file', async () => {
    await adapter.put('notes/nested/note.md', 'some content');
    await expect(adapter.put('notes/nested', 'overwriting directory')).rejects.toThrow('Cannot overwrite directory');
  });

  it('stores empty buffer instead of "null" string when data is null or undefined', async () => {
    const meta = await adapter.put('empty.txt', null as any);
    expect(meta.size).toBe(0);
    const obj = await adapter.get('empty.txt');
    expect(obj?.size).toBe(0);
    expect(await obj?.text()).toBe('');
  });

  it('computes etag on head() even when sidecar metadata is absent', async () => {
    const manualFilePath = path.join(tempDir, 'posts', 'manual-post.md');
    await fs.promises.mkdir(path.dirname(manualFilePath), { recursive: true });
    await fs.promises.writeFile(manualFilePath, '# Created directly without sidecar', 'utf-8');

    const meta = await adapter.head('posts/manual-post.md');
    expect(meta).not.toBeNull();
    expect(meta?.etag).toBeDefined();
    expect(meta?.size).toBeGreaterThan(0);
  });

  it('supports media helpers with reversed parameter orders (key, storage)', async () => {
    const testBytes = new Uint8Array([0x01, 0x02, 0x03]);
    const saved = await saveMedia('reversed-img.png', testBytes, 'image/png', adapter);
    expect(saved.filename).toBe('reversed-img.png');

    const fetched = await getMedia('reversed-img.png', adapter);
    expect(fetched).not.toBeNull();
    expect(fetched?.size).toBe(3);

    const deleted = await deleteMedia('reversed-img.png', adapter);
    expect(deleted).toBe(true);
    expect(await getMedia('reversed-img.png', adapter)).toBeNull();
  });

  it('normalizes Windows backslashes in storage keys', async () => {
    const meta = await adapter.put('posts\\windows-style.md', '# Windows Path');
    expect(meta.key).toBe('posts/windows-style.md');
    const fetched = await adapter.get('posts\\windows-style.md');
    expect(fetched).not.toBeNull();
    expect(fetched?.key).toBe('posts/windows-style.md');
  });
});
