import { startServer, type ChalkStudioServer, type StartServerOptions } from '../../node';

export interface DevCommandOptions extends StartServerOptions {}

export async function devCommand(options: DevCommandOptions = {}): Promise<ChalkStudioServer> {
  return await startServer({
    ...options,
    prod: false,
  });
}
