import net from 'net';

export const DEFAULT_LOCAL_PORT = 3040;

export function isPortAvailable(port: number, host = '127.0.0.1'): Promise<boolean> {
  return new Promise((resolve) => {
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      resolve(false);
      return;
    }

    const server = net.createServer();
    server.unref();

    server.once('error', () => {
      resolve(false);
    });

    server.once('listening', () => {
      server.close(() => {
        resolve(true);
      });
    });

    server.listen(port, host);
  });
}

export async function findAvailablePort(
  preferredPort = DEFAULT_LOCAL_PORT,
  host = '127.0.0.1',
  maxOffset = 60,
): Promise<{ port: number; conflicted: boolean }> {
  const startPort = Number.isInteger(preferredPort) && preferredPort >= 1024 ? preferredPort : DEFAULT_LOCAL_PORT;

  for (let offset = 0; offset <= maxOffset; offset++) {
    const candidate = startPort + offset;
    if (candidate > 65535) break;
    const free = await isPortAvailable(candidate, host);
    if (free) {
      return { port: candidate, conflicted: offset > 0 };
    }
  }

  throw new Error(`Nenhuma porta disponível encontrada entre ${startPort} e ${Math.min(65535, startPort + maxOffset)}.`);
}
