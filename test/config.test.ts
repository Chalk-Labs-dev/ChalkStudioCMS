import { describe, it, expect } from 'vitest';
import {
  loadConfig,
  parseConfigYaml,
  interpolateEnv,
  getDefaultConfig,
} from '../src/config';

describe('ChalkStudio Configuration System (_config.yml)', () => {
  it('loads default configuration when no file or overrides given', () => {
    const config = getDefaultConfig();
    expect(config.title).toBe('The Chalkboard');
    expect(config.url).toBe('https://chalkboard.usechalkos.com');
    expect(config.storage.provider).toBe('r2');
    expect(config.storage.binding).toBe('BUCKET');
    expect(config.cache.provider).toBe('cloudflare');
    expect(config.auth.provider).toBe('cloudflare_access');
    expect(config.auth.default_user?.email).toBe('editor@chalkstudio.local');
  });

  it('interpolates environment variables with and without defaults', () => {
    const template = `
bucket: "\${S3_BUCKET:-my-default-bucket}"
region: "\${AWS_REGION:-us-east-1}"
token: "\${SECRET_TOKEN}"
missing_no_default: "\${MISSING_VAR}"
`;
    const env = {
      AWS_REGION: 'eu-central-1',
      SECRET_TOKEN: 'super-secret-123',
    };

    const result = interpolateEnv(template, env);
    expect(result).toContain('bucket: "my-default-bucket"');
    expect(result).toContain('region: "eu-central-1"');
    expect(result).toContain('token: "super-secret-123"');
    expect(result).toContain('missing_no_default: ""');
  });

  it('parses YAML configuration and maps typed sections properly', () => {
    const yaml = `
title: "Custom Dispatches"
url: "https://custom.example.com/"
storage:
  provider: "fs"
  directory: "./custom-content"
cache:
  provider: "memory"
  ttl: 7200
auth:
  provider: "local"
  default_user:
    email: "admin@test.local"
    name: "Test Admin"
pagination:
  home_feed_limit: 10
`;
    const config = parseConfigYaml(yaml);
    expect(config.title).toBe('Custom Dispatches');
    expect(config.url).toBe('https://custom.example.com'); // Stripped trailing slash
    expect(config.storage.provider).toBe('fs');
    expect(config.storage.directory).toBe('./custom-content');
    expect(config.cache.provider).toBe('memory');
    expect(config.cache.ttl).toBe(7200);
    expect(config.auth.provider).toBe('local');
    expect(config.auth.default_user?.email).toBe('admin@test.local');
    expect(config.pagination?.home_feed_limit).toBe(10);
    expect(config.pagination?.archive_page_limit).toBe(20); // Fallback
  });

  it('normalizes cache provider "none" to "noop"', () => {
    const yaml = `
cache:
  provider: "none"
`;
    const config = parseConfigYaml(yaml);
    expect(config.cache.provider).toBe('noop');
  });

  it('loads real _config.yml from project root', () => {
    const config = loadConfig();
    expect(config.title).toBe('The Chalkboard');
    expect(config.storage.provider).toBe('r2');
    expect(config.cache.provider).toBe('cloudflare');
    expect(config.auth.provider).toBe('cloudflare_access');
  });

  it('merges runtime config overrides cleanly', () => {
    const config = loadConfig({
      overrides: {
        title: 'Overridden Studio Title',
        storage: {
          provider: 'fs',
          directory: './tmp/test-storage',
        },
      },
    });

    expect(config.title).toBe('Overridden Studio Title');
    expect(config.storage.provider).toBe('fs');
    expect(config.storage.directory).toBe('./tmp/test-storage');
  });
  it('interpolates complex default values containing colons, dashes, and multiple variables per line', () => {
    const template = `
endpoint: "\${ENDPOINT:-https://s3.us-west-2.amazonaws.com:9000}"
no_colon_syntax: "\${PORT-8787}"
multi: "\${HOST:-127.0.0.1}:\${PORT:-3000}/\${ROUTE:-api}"
empty_env: "\${EMPTY_VAR:-fallback-when-empty}"
`;
    const env = {
      EMPTY_VAR: '',
      PORT: '5000',
    };

    const result = interpolateEnv(template, env);
    expect(result).toContain('endpoint: "https://s3.us-west-2.amazonaws.com:9000"');
    expect(result).toContain('no_colon_syntax: "5000"');
    expect(result).toContain('multi: "127.0.0.1:5000/api"');
    expect(result).toContain('empty_env: "fallback-when-empty"');
  });

  it('loads configuration from env.CONFIG_YAML binding', () => {
    const yamlStr = `
title: "Binding Title"
url: "https://binding.local"
storage:
  provider: "fs"
  directory: "./data"
cache:
  provider: "memory"
auth:
  provider: "bearer"
  token: "secret-token-xyz"
`;
    const config = loadConfig({ env: { CONFIG_YAML: yamlStr } });
    expect(config.title).toBe('Binding Title');
    expect(config.url).toBe('https://binding.local');
    expect(config.storage.provider).toBe('fs');
    expect(config.storage.directory).toBe('./data');
    expect(config.cache.provider).toBe('memory');
    expect(config.auth.provider).toBe('bearer');
    expect(config.auth.token).toBe('secret-token-xyz');
  });
});
