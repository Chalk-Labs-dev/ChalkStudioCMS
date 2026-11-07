import esbuild from 'esbuild';
import { execSync } from 'node:child_process';

async function build() {
  console.log('Bundling @chalklabs/chalkstudio with esbuild...');
  await esbuild.build({
    entryPoints: [
      'src/index.ts',
      'src/storage/index.ts',
      'src/cache/index.ts',
      'src/templating/index.ts',
      'src/config/index.ts',
      'src/node.ts',
      'src/cli/index.ts',
    ],
    bundle: true,
    format: 'esm',
    platform: 'node',
    target: 'node20',
    outdir: 'dist',
    packages: 'external',
    loader: {
      '.html': 'text',
      '.svg': 'text',
      '.css': 'text',
    },
    sourcemap: true,
  });

  console.log('Emitting TypeScript declaration files...');
  execSync('npx tsc -p tsconfig.build.json', { stdio: 'inherit' });
  console.log('Build completed successfully.');
}

build().catch((err) => {
  console.error('Build failed:', err);
  process.exit(1);
});
