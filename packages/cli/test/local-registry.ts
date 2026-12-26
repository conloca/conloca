export interface LocalRegistry {
  url: string;
  /** The path of every request so far. */
  asked: string[];
  stop(): Promise<void>;
}

/** A local npm registry, set through `npm_config_registry` so that no test asks the real one, until `stop`. */
export function startRegistry(answer: () => Response | Promise<Response>): LocalRegistry {
  const before = process.env.npm_config_registry;
  const asked: string[] = [];
  const server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    fetch(request) {
      asked.push(new URL(request.url).pathname);
      return answer();
    },
  });
  process.env.npm_config_registry = server.url.href;
  return {
    url: server.url.href,
    asked,
    async stop() {
      if (before === undefined) delete process.env.npm_config_registry;
      else process.env.npm_config_registry = before;
      await server.stop(true);
    },
  };
}
