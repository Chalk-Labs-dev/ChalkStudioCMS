import type { StorageAdapter } from './storage/types';
import type { CacheAdapter } from './cache/types';
import type { ChalkStudioConfig } from './config/types';
import type { TemplateResolver } from './templating/types';

export interface Env {
  BUCKET?: R2Bucket;
  APP?: Fetcher;
  GITHUB_TOKEN?: string;
  GITHUB_REPO?: string;
  BLOG_TITLE?: string;
  BLOG_URL?: string;
  DISQUS_SHORTNAME?: string;
  ECHOTHREAD_SHORTNAME?: string;
  ECHOTHREAD_API_KEY?: string;
  CONFIG_YAML?: string;
  CHALKSTUDIO_API_TOKEN?: string;
}

export interface Variables {
  userEmail?: string;
  storage?: StorageAdapter;
  cache?: CacheAdapter;
  config?: ChalkStudioConfig;
  templates?: TemplateResolver;
  appFetcher?: { fetch: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response> };
  app?: any;
}

export interface PostFrontmatter {
  title: string;
  slug: string;
  collection?: string;
  permalink?: string;
  category?: string;
  layout?: string;
  author: string;
  kicker?: string;
  excerpt?: string;
  uploaded_at: string | null;
  updated_at: string;
  featured?: boolean;
  thumb_style?: string;
  tags?: string[];
  enable_comments?: boolean;
  disqus?: boolean;
  echothread?: boolean;
  draft?: boolean;
  meta_title?: string;
  og_image?: string;
  author_avatar?: string;
  author_initials?: string;
  [key: string]: any;
}

export interface Post {
  frontmatter: PostFrontmatter;
  content: string;
  revision_hash?: string;
}

export type CollectionItem = Post;

export interface PostPayload {
  frontmatter: Partial<PostFrontmatter> & { title: string; author: string };
  content: string;
  base_hash?: string;
}

export type CollectionItemPayload = PostPayload;

export interface NoteFrontmatter {
  id: string;
  title: string;
  author: string;
  tags?: string[];
  pinned?: boolean;
  updated_at: string;
}

export interface Note {
  frontmatter: NoteFrontmatter;
  content: string;
}

export interface NotePayload {
  title: string;
  author: string;
  tags?: string[];
  pinned?: boolean;
  content: string;
}

export interface AuthorFrontmatter {
  username: string;
  name: string;
  role: string;
  avatar?: string;
  bio?: string;
  twitter?: string;
  github?: string;
  email?: string;
}

export interface Author {
  frontmatter: AuthorFrontmatter;
  content: string;
}

export interface AuthorPayload {
  name?: string;
  role?: string;
  avatar?: string;
  bio?: string;
  twitter?: string;
  github?: string;
  email?: string;
  content?: string;
  frontmatter?: Partial<AuthorFrontmatter>;
}

export interface ConflictResponse {
  error: 'CONFLICT_DETECTED';
  remote_author: string;
  remote_updated_at: string;
  remote_content: string;
  remote_revision_hash?: string;
  remote_frontmatter?: PostFrontmatter;
}

export interface MediaItem {
  key: string;
  url: string;
  filename: string;
  size: number;
  uploaded_at: string;
  etag?: string;
  contentType?: string;
}

export interface UploadResponse {
  success: boolean;
  url: string;
  key: string;
  filename: string;
  size: number;
}


