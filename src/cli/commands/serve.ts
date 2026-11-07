import { startServer, type ChalkStudioServer, type StartServerOptions } from '../../node';

export interface ServeCommandOptions extends StartServerOptions {}

export async function serveCommand(options: ServeCommandOptions = {}): Promise<ChalkStudioServer> {
  return await startServer({
    ...options,
    prod: true,
  });
}
