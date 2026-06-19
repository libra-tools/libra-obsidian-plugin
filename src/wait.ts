import * as net from "net";

/** Resolve once a TCP connection to host:port succeeds, or reject on timeout. */
export function waitForPort(host: string, port: number, timeoutMs = 20_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;

  return new Promise((resolve, reject) => {
    const attempt = () => {
      const socket = new net.Socket();
      let settled = false;

      const cleanup = () => {
        socket.removeAllListeners();
        socket.destroy();
      };

      socket.setTimeout(1500);
      socket.once("connect", () => {
        settled = true;
        cleanup();
        resolve();
      });
      const retry = () => {
        if (settled) return;
        cleanup();
        if (Date.now() >= deadline) {
          reject(new Error(`Timed out waiting for ${host}:${port} to accept connections.`));
        } else {
          window.setTimeout(attempt, 300);
        }
      };
      socket.once("error", retry);
      socket.once("timeout", retry);
      socket.connect(port, host);
    };
    attempt();
  });
}
