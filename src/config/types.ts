export type StorageProviderType = 'r2' | 'fs' | 's3';
export type CacheProviderType = 'cloudflare' | 'memory' | 'noop' | 'none';
export type AuthProviderType = 'cloudflare_access' | 'local' | 'bearer';

export interface StorageConfig {
  provider: StorageProviderType;
  binding?: string;
  directory?: string;
  bucket?: string;
  region?: string;
  endpoint?: string;
  access_key_id?: string;
  secret_access_key?: string;
}

export interface CacheConfig {
  provider: CacheProviderType;
  ttl?: number;
  s_maxage?: number;
  stale_while_revalidate?: number;
}

export interface AuthDefaultUser {
  email: string;
  name?: string;
}

export interface AuthConfig {
  provider: AuthProviderType;
  default_user?: AuthDefaultUser;
  token?: string;
}

export interface DisqusCommentsConfig {
  shortname?: string;
}

export interface EchoThreadCommentsConfig {
  shortname?: string;
  api_key?: string;
}

export interface CommentsConfig {
  disqus?: DisqusCommentsConfig;
  echothread?: EchoThreadCommentsConfig;
}

export interface GitMirrorConfig {
  enabled?: boolean;
  repo?: string;
  token?: string;
}

export interface PaginationConfig {
  home_feed_limit?: number;
  archive_page_limit?: number;
}

export interface CollectionConfig {
  output?: boolean;
  permalink?: string;
  layout?: string;
  sort_by?: string;
  title?: string;
  sub_patterns?: Record<string, string>;
  collections?: Record<string, CollectionConfig>;
  parent_collection?: string;
}

export interface ChalkStudioConfig {
  title: string;
  tagline?: string;
  url: string;
  description?: string;
  permalink?: string;
  collections?: Record<string, CollectionConfig>;
  storage: StorageConfig;
  cache: CacheConfig;
  auth: AuthConfig;
  comments?: CommentsConfig;
  git_mirror?: GitMirrorConfig;
  pagination?: PaginationConfig;
}

export interface LoadConfigOptions {
  configPath?: string;
  rawYaml?: string;
  env?: Record<string, string | undefined>;
  overrides?: Partial<ChalkStudioConfig>;
}
