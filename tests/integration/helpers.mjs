import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = fileURLToPath(new URL("../../", import.meta.url));
const nextBin = path.join(repoRoot, "node_modules", "next", "dist", "bin", "next");

async function freePort() {
  const server = net.createServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("no port");
  const { port } = address;
  server.close();
  await once(server, "close");
  return port;
}

export async function resetDirectory(directory) {
  for (const name of await readdir(directory)) {
    await rm(path.join(directory, name), { recursive: true, force: true });
  }
}

export async function fetchReadiness(baseUrl, deadline, fetcher = fetch) {
  const remaining = deadline - Date.now();
  if (remaining <= 0) throw new Error("readiness deadline exceeded");

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), remaining);
  try {
    const response = await fetcher(`${baseUrl}/signup`, {
      signal: controller.signal,
    });
    // La señal sigue activa durante el body: no solo hasta recibir cabeceras.
    await response.text();
    if (Date.now() >= deadline) throw new Error("readiness deadline exceeded");
    return response;
  } finally {
    clearTimeout(timer);
  }
}

export async function startDevServer(envOverrides = {}) {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), "dfa-solicitudes-"));
  const port = await freePort();
  const child = spawn(
    process.execPath,
    [nextBin, "dev", "--hostname", "127.0.0.1", "--port", String(port)],
    {
      cwd: repoRoot,
      env: {
        ...process.env,
        DFA_DATA_DIR: dataDir,
        TRUST_PROXY_HEADERS: "1",
        NEXT_TELEMETRY_DISABLED: "1",
        // Next también carga .env.local: estos valores hacen el test hermético.
        DFA_API_USER: "ci-user",
        DFA_API_PASSWORD: "ci-password",
        DFA_API_REFRESH_TOKEN: "ci-token",
        VERCEL: "",
        ...envOverrides,
      },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );

  let output = "";
  const capture = (chunk) => {
    output = `${output}${chunk.toString()}`.slice(-20_000);
  };
  child.stdout.on("data", capture);
  child.stderr.on("data", capture);

  let stopped = false;
  const stop = async () => {
    if (stopped) return;
    stopped = true;
    if (child.exitCode === null && child.signalCode === null) {
      await new Promise((resolve) => {
        const timer = setTimeout(() => {
          child.kill("SIGKILL");
          resolve();
        }, 5_000);
        child.once("exit", () => {
          clearTimeout(timer);
          resolve();
        });
        child.kill("SIGTERM");
      });
    }
    await rm(dataDir, { recursive: true, force: true });
  };

  const baseUrl = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null || child.signalCode !== null) {
      await stop();
      throw new Error(`Next terminó durante el arranque:\n${output}`);
    }
    try {
      const response = await fetchReadiness(baseUrl, deadline);
      if (response.ok) {
        return { baseUrl, dataDir, output: () => output, stop };
      }
    } catch {
      // Todavía no está escuchando; se reintenta hasta el deadline.
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }

  await stop();
  throw new Error(`Next no estuvo listo en 60 s:\n${output}`);
}
