import { defineConfig } from 'vitest/config';
import fs from 'node:fs';

export default defineConfig({
  plugins: [
    {
      name: 'text-asset-loader',
      enforce: 'pre',
      load(id) {
        const filePath = id.split('?')[0];
        if (filePath.endsWith('.liquid') || filePath.endsWith('.html') || filePath.endsWith('.svg')) {
          const content = fs.readFileSync(filePath, 'utf-8');
          return `export default ${JSON.stringify(content)};`;
        }
      },
    },
  ],
  test: {
    globals: true,
    environment: 'node',
  },
});

