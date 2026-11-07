import fs from 'node:fs';
import path from 'node:path';
import yaml from 'js-yaml';
import {
  ChalkStudioConfig,
  LoadConfigOptions,
  StorageConfig,
  CacheConfig,
  AuthConfig,
  CollectionConfig,
} from './types';

export * from './types';

/**
 * Returns default configuration fallback settings.
 */
export function getDefaultConfig(): ChalkStudioConfig {
  return {
    title: 'The Chalkboard',
    tagline: 'Dispatches, Deep Dives & Engineering Field Notes',
    url: 'https://chalkboard.usechalkos.com',
    description: 'Edge-native publication platform and CMS',
    storage: {
      provider: 'r2',
      binding: 'BUCKET',
      directory: './content',
    },
    cache: {
      provider: 'cloudflare',
      ttl: 3600,
      s_maxage: 604800,
      stale_while_revalidate: 86400,
    },
    auth: {
      provider: 'cloudflare_access',
      default_user: {
        email: 'editor@chalkstudio.local',
        name: 'Local Editor',
      },
    },
    comments: {
      disqus: {
        shortname: 'thechalkboard',
      },
      echothread: {
        shortname: 'thechalkboard',
        api_key: undefined,
      },
    },
    git_mirror: {
      enabled: true,
      repo: 'Chalk-Labs-dev/chalkboard-archive',
      token: undefined,
    },
    pagination: {
      home_feed_limit: 6,
      archive_page_limit: 20,
    },
  };
}

/**
 * Interpolates environment variables matching ${VAR_NAME} or ${VAR_NAME:-default}.
 */
export function interpolateEnv(
  content: string,
  env?: Record<string, string | undefined>
): string {
  return content.replace(/\$\{([A-Za-z0-9_]+)(?::?-([^}]*))?\}/g, (match, varName, defaultVal) => {
    const val = env?.[varName] ?? (typeof process !== 'undefined' ? process.env?.[varName] : undefined);
    if (val !== undefined && val !== '') {
      return val;
    }
    if (defaultVal !== undefined) {
      return defaultVal;
    }
    return '';
  });
}

/**
 * Parses raw YAML text with environment variable interpolation and standard validation.
 */
export function parseConfigYaml(
  yamlContent: string,
  env?: Record<string, string | undefined>
): ChalkStudioConfig {
  const interpolated = interpolateEnv(yamlContent, env);
  const loaded = (yaml.load(interpolated) as Partial<ChalkStudioConfig>) || {};
  const defaults = getDefaultConfig();

  // Normalize storage provider
  const storageInput = loaded.storage || ({} as Partial<StorageConfig>);
  const storageProvider = storageInput.provider || defaults.storage.provider;
  const storage: StorageConfig = {
    provider: storageProvider,
    binding: storageInput.binding || defaults.storage.binding,
    directory: storageInput.directory || defaults.storage.directory,
    bucket: storageInput.bucket || undefined,
    region: storageInput.region || undefined,
    endpoint: storageInput.endpoint || undefined,
    access_key_id: storageInput.access_key_id || undefined,
    secret_access_key: storageInput.secret_access_key || undefined,
  };

  // Normalize cache provider
  const cacheInput = loaded.cache || ({} as Partial<CacheConfig>);
  let cacheProvider = cacheInput.provider || defaults.cache.provider;
  if ((cacheProvider as string) === 'none') {
    cacheProvider = 'noop';
  }
  const cache: CacheConfig = {
    provider: cacheProvider,
    ttl: cacheInput.ttl !== undefined ? cacheInput.ttl : defaults.cache.ttl,
    s_maxage: cacheInput.s_maxage !== undefined ? cacheInput.s_maxage : defaults.cache.s_maxage,
    stale_while_revalidate:
      cacheInput.stale_while_revalidate !== undefined
        ? cacheInput.stale_while_revalidate
        : defaults.cache.stale_while_revalidate,
  };

  // Normalize auth provider
  const authInput = loaded.auth || ({} as Partial<AuthConfig>);
  const authProvider = authInput.provider || defaults.auth.provider;
  const auth: AuthConfig = {
    provider: authProvider,
    default_user: {
      email: authInput.default_user?.email || defaults.auth.default_user?.email || 'editor@chalkstudio.local',
      name: authInput.default_user?.name || defaults.auth.default_user?.name || 'Local Editor',
    },
    token: authInput.token || undefined,
  };

  // Comments
  const comments = {
    disqus: {
      shortname: loaded.comments?.disqus?.shortname || defaults.comments?.disqus?.shortname,
    },
    echothread: {
      shortname: loaded.comments?.echothread?.shortname || defaults.comments?.echothread?.shortname,
      api_key: loaded.comments?.echothread?.api_key || undefined,
    },
  };

  // Git mirror
  const git_mirror = {
    enabled:
      loaded.git_mirror?.enabled !== undefined
        ? loaded.git_mirror.enabled
        : defaults.git_mirror?.enabled,
    repo: loaded.git_mirror?.repo || defaults.git_mirror?.repo,
    token: loaded.git_mirror?.token || undefined,
  };

  // Pagination
  const pagination = {
    home_feed_limit:
      loaded.pagination?.home_feed_limit !== undefined
        ? loaded.pagination.home_feed_limit
        : defaults.pagination?.home_feed_limit,
    archive_page_limit:
      loaded.pagination?.archive_page_limit !== undefined
        ? loaded.pagination.archive_page_limit
        : defaults.pagination?.archive_page_limit,
  };

  // Optional config-driven collections (supports nested collections via `collections:` or `parent/child` keys)
  let collections: Record<string, CollectionConfig> | undefined = undefined;
  if (loaded.collections && typeof loaded.collections === 'object') {
    collections = {};
    const registerCollection = (
      rawKey: string,
      val: CollectionConfig,
      parentKey?: string,
      parentConfig?: CollectionConfig
    ) => {
      const fullKey = parentKey ? `${parentKey}/${rawKey}` : rawKey;
      const defaultTitle = rawKey
        .split('/')
        .map((s) => s.charAt(0).toUpperCase() + s.slice(1))
        .join(' / ');
      const colEntry: CollectionConfig = {
        output: val.output !== undefined ? Boolean(val.output) : (parentConfig?.output ?? true),
        permalink:
          typeof val.permalink === 'string'
            ? val.permalink
            : `/${fullKey}/:slug`,
        layout:
          typeof val.layout === 'string'
            ? val.layout
            : (parentConfig?.layout || 'post'),
        sort_by:
          typeof val.sort_by === 'string'
            ? val.sort_by
            : (parentConfig?.sort_by || 'uploaded_at'),
        title: typeof val.title === 'string' ? val.title : defaultTitle,
        sub_patterns:
          typeof val.sub_patterns === 'object' && val.sub_patterns
            ? val.sub_patterns
            : parentConfig?.sub_patterns,
        parent_collection: parentKey || (fullKey.includes('/') ? fullKey.split('/').slice(0, -1).join('/') : undefined),
      };
      collections![fullKey] = colEntry;

      if (val.collections && typeof val.collections === 'object') {
        for (const [childKey, childVal] of Object.entries(val.collections)) {
          if (childVal && typeof childVal === 'object') {
            registerCollection(childKey, childVal as CollectionConfig, fullKey, colEntry);
          }
        }
      }
    };

    for (const [key, val] of Object.entries(loaded.collections)) {
      if (val && typeof val === 'object') {
        registerCollection(key, val as CollectionConfig);
      }
    }
  }

  const permalink = typeof loaded.permalink === 'string' ? loaded.permalink : undefined;

  return {
    title: loaded.title || defaults.title,
    tagline: loaded.tagline ?? defaults.tagline,
    url: (loaded.url || defaults.url).replace(/\/+$/, ''),
    description: loaded.description ?? defaults.description,
    permalink,
    collections,
    storage,
    cache,
    auth,
    comments,
    git_mirror,
    pagination,
  };
}

/**
 * Resolves effective collections for the publication.
 * Always includes the built-in 'posts' collection and merges any custom collections declared in config.collections,
 * plus any runtime permalink overrides saved from the Admin Studio.
 */
export function getEffectiveCollections(
  config?: ChalkStudioConfig,
  overrides?: Record<string, Partial<CollectionConfig>>
): Record<string, CollectionConfig> {
  const effective: Record<string, CollectionConfig> = {
    posts: {
      output: true,
      permalink: config?.permalink || '/posts/:slug',
      layout: 'post',
      title: 'Posts',
    },
  };

  if (config?.collections) {
    const addEffectiveCollection = (
      rawKey: string,
      val: CollectionConfig,
      parentKey?: string,
      parentCfg?: CollectionConfig
    ) => {
      const fullKey = parentKey ? `${parentKey}/${rawKey}` : rawKey;
      const colEntry: CollectionConfig = {
        output: val.output !== undefined ? val.output : (parentCfg?.output ?? true),
        permalink: val.permalink || (fullKey === 'posts' ? '/posts/:slug' : `/${fullKey}/:slug`),
        layout: val.layout || parentCfg?.layout || 'post',
        sort_by: val.sort_by || parentCfg?.sort_by || 'uploaded_at',
        title:
          val.title ||
          fullKey
            .split('/')
            .map((s) => s.charAt(0).toUpperCase() + s.slice(1))
            .join(' / '),
        sub_patterns: val.sub_patterns || parentCfg?.sub_patterns,
        parent_collection:
          val.parent_collection ||
          parentKey ||
          (fullKey.includes('/') ? fullKey.split('/').slice(0, -1).join('/') : undefined),
      };
      effective[fullKey] = colEntry;

      if (val.collections && typeof val.collections === 'object') {
        for (const [childKey, childVal] of Object.entries(val.collections)) {
          if (childVal && typeof childVal === 'object') {
            addEffectiveCollection(childKey, childVal, fullKey, colEntry);
          }
        }
      }
    };

    for (const [key, val] of Object.entries(config.collections)) {
      if (val && typeof val === 'object') {
        addEffectiveCollection(key, val);
      }
    }
  }

  if (overrides && typeof overrides === 'object') {
    for (const [key, over] of Object.entries(overrides)) {
      if (!over || typeof over !== 'object') continue;
      if (effective[key]) {
        effective[key] = {
          ...effective[key],
          ...(over.permalink ? { permalink: over.permalink } : {}),
          ...(over.sub_patterns ? { sub_patterns: over.sub_patterns } : {}),
          ...(over.title ? { title: over.title } : {}),
          ...(over.layout ? { layout: over.layout } : {}),
        };
      } else if (isValidCollection(key, config)) {
        const rootKey = key.split('/')[0];
        const parentCfg = effective[rootKey];
        effective[key] = {
          output: over.output !== undefined ? over.output : (parentCfg?.output ?? true),
          permalink: over.permalink || `/${key}/:slug`,
          layout: over.layout || parentCfg?.layout || 'post',
          sort_by: over.sort_by || parentCfg?.sort_by || 'uploaded_at',
          title:
            over.title ||
            key
              .split('/')
              .map((s) => s.charAt(0).toUpperCase() + s.slice(1))
              .join(' / '),
          sub_patterns: over.sub_patterns || parentCfg?.sub_patterns,
          parent_collection: key.includes('/') ? key.split('/').slice(0, -1).join('/') : undefined,
        };
      }
    }
  }

  return effective;
}

/**
 * Checks if a given collection name is valid according to the configuration.
 * By default, only 'posts' is valid unless declared in config.collections.
 * Nested collections (e.g. 'novels/shadow-chronicles') are valid if their root collection ('novels' or 'posts') is valid.
 */
export function isValidCollection(collectionName: string, config?: ChalkStudioConfig): boolean {
  if (!collectionName) return false;
  const clean = collectionName.replace(/^\/+|\/+$/g, '').toLowerCase();
  if (!clean) return false;

  const segments = clean.split('/');
  if (segments.some((s) => !s || s.startsWith('.') || s.startsWith('_'))) {
    return false;
  }

  if (clean === 'posts') return true;
  if (config?.collections && Object.prototype.hasOwnProperty.call(config.collections, clean)) {
    return true;
  }

  // Support nested sub-collections under a declared root collection in _config.yml (or under 'posts')
  if (segments.length > 1) {
    const root = segments[0];
    if (root === 'posts') return true;
    if (config?.collections && Object.prototype.hasOwnProperty.call(config.collections, root)) {
      return true;
    }
  }

  return false;
}

/**
 * Loads ChalkStudio configuration from raw yaml, context env, or filesystem (_config.yml).
 */
export function loadConfig(options?: LoadConfigOptions): ChalkStudioConfig {
  let yamlContent: string | null = options?.rawYaml || null;

  if (!yamlContent && options?.env?.CONFIG_YAML) {
    yamlContent = options.env.CONFIG_YAML;
  }

  if (!yamlContent) {
    // Attempt reading from filesystem if fs is available
    try {
      const candidates = options?.configPath
        ? [options.configPath]
        : ['_config.yml', 'chalkstudio.config.yml'];

      const cwd = typeof process !== 'undefined' && typeof process.cwd === 'function' ? process.cwd() : '.';
      for (const candidate of candidates) {
        const resolved = path.isAbsolute(candidate)
          ? candidate
          : path.resolve(cwd, candidate);
        if (fs.existsSync(resolved)) {
          yamlContent = fs.readFileSync(resolved, 'utf-8');
          break;
        }
      }
    } catch {
      // In non-Node runtime or if file read failed, fallback gracefully
      yamlContent = null;
    }
  }

  let config: ChalkStudioConfig;
  if (yamlContent) {
    config = parseConfigYaml(yamlContent, options?.env);
  } else {
    config = getDefaultConfig();
  }

  // Apply overrides if provided
  if (options?.overrides) {
    config = {
      ...config,
      ...options.overrides,
      storage: {
        ...config.storage,
        ...(options.overrides.storage || {}),
      },
      cache: {
        ...config.cache,
        ...(options.overrides.cache || {}),
      },
      auth: {
        ...config.auth,
        ...(options.overrides.auth || {}),
      },
    };
  }

  return config;
}
