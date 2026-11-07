import * as fs from 'node:fs';
import { initCommand } from './commands/init';
import { devCommand } from './commands/dev';
import { serveCommand } from './commands/serve';
import { cleanCommand } from './commands/clean';
import { newCommand } from './commands/new';
import { buildCommand } from './commands/build';
import { archiveCommand } from './commands/archive';

function resolvePackageVersion(): string {
  const candidates = [
    new URL('../../package.json', import.meta.url),
    new URL('../package.json', import.meta.url),
  ];
  for (const url of candidates) {
    try {
      const raw = fs.readFileSync(url, 'utf-8');
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed.version === 'string') {
        return parsed.version;
      }
    } catch {
      // try next candidate
    }
  }
  return '1.0.0';
}

export const CLI_VERSION = resolvePackageVersion();

export * from './commands/init';
export * from './commands/dev';
export * from './commands/serve';
export * from './commands/clean';
export * from './commands/new';
export * from './commands/build';
export * from './commands/archive';

export interface CliFlags {
  port?: number;
  host?: string;
  dir?: string;
  title?: string;
  author?: string;
  draft?: boolean;
  target?: string;
  out?: string;
  force?: boolean;
  help?: boolean;
  version?: boolean;
}

export function parseArgs(rawArgs: string[]): {
  command: string;
  positionals: string[];
  flags: CliFlags;
} {
  const positionals: string[] = [];
  const flags: CliFlags = {};

  for (let i = 0; i < rawArgs.length; i++) {
    const arg = rawArgs[i];

    if (arg === '--help') {
      flags.help = true;
    } else if (arg === '-h' || arg === '--host') {
      if (i + 1 < rawArgs.length && !rawArgs[i + 1].startsWith('-')) {
        flags.host = rawArgs[++i];
      } else {
        flags.help = true;
      }
    } else if (arg === '--version' || arg === '-v') {
      flags.version = true;
    } else if (arg === '-p' || arg === '--port') {
      flags.port = Number(rawArgs[++i]);
    } else if (arg === '-d' || arg === '--dir') {
      flags.dir = rawArgs[++i];
    } else if (arg === '--title') {
      flags.title = rawArgs[++i];
    } else if (arg === '--author') {
      flags.author = rawArgs[++i];
    } else if (arg === '--draft') {
      flags.draft = true;
    } else if (arg === '--no-draft') {
      flags.draft = false;
    } else if (arg === '-t' || arg === '--target') {
      flags.target = rawArgs[++i];
    } else if (arg === '-o' || arg === '--out') {
      flags.out = rawArgs[++i];
    } else if (arg === '--force' || arg === '-f') {
      flags.force = true;
    } else if (arg.startsWith('--')) {
      const [key, val] = arg.slice(2).split('=');
      (flags as any)[key] = val !== undefined ? val : true;
    } else {
      positionals.push(arg);
    }
  }

  const command = positionals[0] || (flags.help ? 'help' : flags.version ? 'version' : '');
  return { command, positionals: positionals.slice(1), flags };
}

export function printHelp() {
  console.log(`
  \x1b[35m\x1b[1mchalkstudio\x1b[0m \x1b[2m(alias: chlk)\x1b[0m — Ultra-lightweight publication engine & CMS

  \x1b[1mUSAGE\x1b[0m
    $ chalkstudio <command> [options]
    $ chlk <command> [options]

  \x1b[1mCOMMANDS\x1b[0m
    init [dir]               Scaffold a new Jekyll-style publication project
    dev [options]            Start local dev server with instant template & content reload
    serve [options]          Start production mode server with caching headers
    clean [options]          Wipe local temp directories (.chalkstudio, .wrangler, dist)
    new <type> <slug>        Create new post, author, or note with YAML frontmatter
    build [options]          Compile deployment bundle (--target cloudflare|node|bun)
    archive <export|import>  Export/import content as a portable .zip backup
    help                     Display this help message

  \x1b[1mOPTIONS\x1b[0m
    -p, --port <number>      Port to listen on (default: 8787)
    --host <string>          Host to bind to (default: localhost)
    -d, --dir <path>         Project root directory (default: current directory)
    --title <title>          Post or author display title
    --author <author>        Post author username
    --draft                  Flag post as draft
    -t, --target <runtime>   Target runtime for build (cloudflare, node, bun)
    -o, --out <path>         Output path or file
    -f, --force              Force overwrite existing files
    -v, --version            Display version
    -h, --help               Show help
`);
}

export async function runCli(argv: string[] = process.argv.slice(2)): Promise<any> {
  const { command, positionals, flags } = parseArgs(argv);

  if (flags.help || command === 'help') {
    printHelp();
    return;
  }

  if (flags.version || command === 'version') {
    console.log(`chalkstudio v${CLI_VERSION}`);
    return CLI_VERSION;
  }

  switch (command) {
    case 'init': {
      const targetDir = positionals[0];
      return await initCommand(targetDir, { dir: flags.dir, force: flags.force });
    }

    case 'dev': {
      return await devCommand({
        port: flags.port,
        host: flags.host,
        dir: flags.dir || positionals[0],
      });
    }

    case 'serve': {
      return await serveCommand({
        port: flags.port,
        host: flags.host,
        dir: flags.dir || positionals[0],
      });
    }

    case 'clean': {
      return await cleanCommand({ dir: flags.dir });
    }

    case 'new': {
      const type = positionals[0];
      const slug = positionals[1];
      return await newCommand(type, slug, {
        title: flags.title,
        author: flags.author,
        draft: flags.draft,
        dir: flags.dir,
      });
    }

    case 'build': {
      return await buildCommand({
        target: flags.target,
        out: flags.out,
        dir: flags.dir,
      });
    }

    case 'archive': {
      const action = positionals[0];
      const target = positionals[1];
      return await archiveCommand(action, target, {
        out: flags.out,
        force: flags.force,
        dir: flags.dir,
      });
    }

    case '':
      printHelp();
      return;

    default:
      console.error(`\x1b[31mUnknown command:\x1b[0m "${command}". Run "chalkstudio --help" for available commands.`);
      throw new Error(`Unknown command: ${command}`);
  }
}
