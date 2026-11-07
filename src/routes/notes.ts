import { Hono } from 'hono';
import { Env, Variables, NotePayload, PostPayload } from '../types';
import {
  listNotes,
  getNote,
  saveNote,
  deleteNote,
  savePost,
  getStorageFromContext,
} from '../storage';

export const notesApp = new Hono<{ Bindings: Env; Variables: Variables }>();

// GET /api/notes - Lists notes sorted by pinned status, then updated_at descending
notesApp.get('/', async (c) => {
  const storage = getStorageFromContext(c);
  if (!storage) {
    return c.json({ error: 'R2_ERROR', message: 'BUCKET binding unavailable' }, 500);
  }

  const notes = await listNotes(storage);
  return c.json(notes, 200);
});

// GET /api/notes/:id - Fetches note markdown body and metadata
notesApp.get('/:id', async (c) => {
  const storage = getStorageFromContext(c);
  if (!storage) {
    return c.json({ error: 'R2_ERROR', message: 'BUCKET binding unavailable' }, 500);
  }

  const id = c.req.param('id');
  const note = await getNote(storage, id);

  if (!note) {
    return c.json({ error: 'NOT_FOUND', message: `Note "${id}" not found` }, 404);
  }

  return c.json(note, 200);
});

// POST /api/notes/:id - Creates or updates an internal scratchpad note (bypasses cache warming)
notesApp.post('/:id', async (c) => {
  const storage = getStorageFromContext(c);
  if (!storage) {
    return c.json({ error: 'R2_ERROR', message: 'BUCKET binding unavailable' }, 500);
  }

  const id = c.req.param('id');

  let body: any;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: 'BAD_REQUEST', message: 'Invalid JSON payload' }, 400);
  }

  const payload: NotePayload = {
    title: body.title || 'Untitled Note',
    author: body.author || c.get('userEmail') || 'Isaac',
    tags: body.tags || [],
    pinned: body.pinned !== undefined ? !!body.pinned : false,
    content: body.content ?? '',
  };

  const note = await saveNote(storage, id, payload);
  return c.json(note, 200);
});

// DELETE /api/notes/:id - Deletes a note from storage (bypasses cache warming)
notesApp.delete('/:id', async (c) => {
  const storage = getStorageFromContext(c);
  if (!storage) {
    return c.json({ error: 'R2_ERROR', message: 'BUCKET binding unavailable' }, 500);
  }

  const id = c.req.param('id');
  const note = await getNote(storage, id);

  if (!note) {
    return c.json({ error: 'NOT_FOUND', message: `Note "${id}" not found` }, 404);
  }

  await deleteNote(storage, id);
  return c.json({ status: 'ok', deleted: id }, 200);
});

// POST /api/notes/:id/promote - Converts a note into a new story draft under posts/${slug}.md
notesApp.post('/:id/promote', async (c) => {
  const storage = getStorageFromContext(c);
  if (!storage) {
    return c.json({ error: 'R2_ERROR', message: 'BUCKET binding unavailable' }, 500);
  }

  const id = c.req.param('id');
  const note = await getNote(storage, id);

  if (!note) {
    return c.json({ error: 'NOT_FOUND', message: `Note "${id}" not found` }, 404);
  }

  let body: any = {};
  try {
    body = await c.req.json();
  } catch {
    // Body is optional on promote
  }

  // Generate URL-friendly slug from custom input or note title
  let slug = body?.slug;
  if (!slug) {
    slug = note.frontmatter.title
      .toLowerCase()
      .trim()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/(^-|-$)/g, '');
  }
  if (!slug) {
    slug = `draft-${Date.now()}`;
  }

  const postPayload: PostPayload = {
    frontmatter: {
      title: note.frontmatter.title,
      slug,
      layout: 'post',
      author: note.frontmatter.author,
      uploaded_at: null, // Draft!
      draft: true,
      tags: note.frontmatter.tags || [],
      enable_comments: true,
    },
    content: note.content,
  };

  const result = await savePost(storage, slug, postPayload, { force: true });
  return c.json(result.post, 200);
});
