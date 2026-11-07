import { Hono } from 'hono';
import { Env, Variables, AuthorPayload } from '../types';
import {
  listAuthors,
  getAuthor,
  saveAuthor,
  deleteAuthor,
  getStorageFromContext,
} from '../storage';

export const authorsApp = new Hono<{ Bindings: Env; Variables: Variables }>();

// GET /api/authors - Lists authors for dropdown assignment
authorsApp.get('/', async (c) => {
  const storage = getStorageFromContext(c);
  if (!storage) {
    return c.json({ error: 'R2_ERROR', message: 'BUCKET binding unavailable' }, 500);
  }

  const authors = await listAuthors(storage);
  return c.json(authors, 200);
});

// GET /api/authors/:username - Fetches author profile
authorsApp.get('/:username', async (c) => {
  const storage = getStorageFromContext(c);
  if (!storage) {
    return c.json({ error: 'R2_ERROR', message: 'BUCKET binding unavailable' }, 500);
  }

  const username = c.req.param('username');
  const author = await getAuthor(storage, username);

  if (!author) {
    return c.json({ error: 'NOT_FOUND', message: `Author "${username}" not found` }, 404);
  }

  return c.json(author, 200);
});

// POST /api/authors/:username - Updates or creates author profile in storage
authorsApp.post('/:username', async (c) => {
  const storage = getStorageFromContext(c);
  if (!storage) {
    return c.json({ error: 'R2_ERROR', message: 'BUCKET binding unavailable' }, 500);
  }

  const username = c.req.param('username');

  let body: any;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: 'BAD_REQUEST', message: 'Invalid JSON payload' }, 400);
  }

  const payload: AuthorPayload = {
    name: body.name || username,
    role: body.role || 'Contributor',
    avatar: body.avatar,
    bio: body.bio,
    twitter: body.twitter,
    github: body.github,
    email: body.email,
    content: body.content ?? '',
  };

  const author = await saveAuthor(storage, username, payload);
  return c.json(author, 200);
});

// DELETE /api/authors/:username - Deletes author profile from storage
authorsApp.delete('/:username', async (c) => {
  const storage = getStorageFromContext(c);
  if (!storage) {
    return c.json({ error: 'R2_ERROR', message: 'BUCKET binding unavailable' }, 500);
  }

  const username = c.req.param('username');
  const deleted = await deleteAuthor(storage, username);

  if (!deleted) {
    return c.json({ error: 'NOT_FOUND', message: `Author "${username}" not found` }, 404);
  }

  return c.json({ status: 'ok', deleted: username }, 200);
});
