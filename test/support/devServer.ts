// Starts the app's dev server (`vite`, as `bun run dev` does) in a child process
// with the environment given, and stops it again.

import { type ChildProcess, spawn } from "node:child_process";
import path from "node:path";

export const projectRoot = path.resolve(import.meta.dirname, "../..");

export interface DevServer {
  url: string;
  /** Everything the server printed. */
  output: () => string;
  stop: () => Promise<void>;
}

async function stopProcess(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) {
    return;
  }
  const exited = new Promise((resolve) => child.once("exit", resolve));
  child.kill("SIGTERM");
  await Promise.race([exited, new Promise((resolve) => setTimeout(resolve, 5000))]);
  if (child.exitCode === null && child.signalCode === null) {
    child.kill("SIGKILL");
    await exited;
  }
}

export async function startDevServer(
  env: Record<string, string>,
  timeoutMs = 60_000,
  options: { port?: number; args?: string[] } = {},
): Promise<DevServer> {
  const child = spawn(
    path.join(projectRoot, "node_modules/.bin/vite"),
    ["--port", String(options.port ?? 5390), "--clearScreen", "false", ...(options.args ?? [])],
    {
      cwd: projectRoot,
      env: { ...process.env, ...env, NO_COLOR: "1", FORCE_COLOR: "0" },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  let output = "";
  const url = await new Promise<string>((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`The dev server did not start:\n${output}`)),
      timeoutMs,
    );
    const onData = (chunk: Buffer) => {
      output += chunk.toString();
      // NO_COLOR keeps terminal colour codes out of the line.
      const match = /Local:\s+(http:\/\/\S+?)\/?\s/u.exec(output);
      if (match) {
        clearTimeout(timer);
        resolve(match[1]);
      }
    };
    child.stdout?.on("data", onData);
    child.stderr?.on("data", onData);
    child.once("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`The dev server exited (${code}):\n${output}`));
    });
  });
  return { url, output: () => output, stop: () => stopProcess(child) };
}
