// A small driver for headless Chrome over the DevTools protocol: enough to open
// a page, wait for something on it, read values and take a screenshot. No
// browser download: it runs the Chrome already installed (CHROME_PATH, default
// /usr/bin/google-chrome).

import { type ChildProcess, spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import path from "node:path";

export const CHROME_PATH = process.env.CHROME_PATH ?? "/usr/bin/google-chrome";

interface Pending {
  resolve: (value: Record<string, unknown>) => void;
  reject: (error: Error) => void;
}

export class Page {
  /** The page's console messages and uncaught errors, for test failure reports. */
  readonly logs: string[] = [];
  /** The URL of every request the page made, in order. */
  readonly requests: string[] = [];
  #socket: WebSocket;
  #nextId = 1;
  #pending = new Map<number, Pending>();

  constructor(socket: WebSocket) {
    this.#socket = socket;
    socket.addEventListener("message", (event) => {
      const message = JSON.parse(String(event.data)) as {
        id?: number;
        method?: string;
        params?: Record<string, unknown>;
        result?: Record<string, unknown>;
        error?: { message: string };
      };
      this.#record(message.method, message.params);
      const pending = message.id === undefined ? undefined : this.#pending.get(message.id);
      if (pending && message.id !== undefined) {
        this.#pending.delete(message.id);
        if (message.error) {
          pending.reject(new Error(message.error.message));
        } else {
          pending.resolve(message.result ?? {});
        }
      }
    });
  }

  #record(method: string | undefined, params: Record<string, unknown> | undefined): void {
    if (method === "Network.requestWillBeSent") {
      this.requests.push((params as { request: { url: string } }).request.url);
    } else if (method === "Runtime.consoleAPICalled") {
      const { type, args } = params as {
        type: string;
        args: { value?: unknown; description?: string }[];
      };
      this.logs.push(
        `console.${type}: ${args.map((arg) => String(arg.value ?? arg.description)).join(" ")}`,
      );
    } else if (method === "Runtime.exceptionThrown") {
      const { exceptionDetails } = params as {
        exceptionDetails: { text: string; exception?: { description?: string } };
      };
      this.logs.push(
        `uncaught: ${exceptionDetails.exception?.description ?? exceptionDetails.text}`,
      );
    }
  }

  send(method: string, params: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
    const id = this.#nextId++;
    return new Promise((resolve, reject) => {
      this.#pending.set(id, { resolve, reject });
      this.#socket.send(JSON.stringify({ id, method, params }));
    });
  }

  /** Runs `expression` in the page and returns its value (promises are awaited). */
  async evaluate<T>(expression: string): Promise<T> {
    const result = (await this.send("Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true,
    })) as {
      result: { value: T };
      exceptionDetails?: { text: string; exception?: { description?: string } };
    };
    if (result.exceptionDetails) {
      const { text, exception } = result.exceptionDetails;
      throw new Error(`In the page: ${exception?.description ?? text}`);
    }
    return result.result.value;
  }

  /** Waits until `expression` is truthy in the page, and returns its value. It must be JSON: a DOM node comes back empty. */
  async waitFor<T>(expression: string, timeoutMs = 30_000): Promise<T> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      // oxlint-disable-next-line no-await-in-loop -- polling: each check depends on the last
      const value = await this.evaluate<T>(expression).catch(() => undefined);
      if (value) {
        return value;
      }
      if (Date.now() > deadline) {
        throw new Error(`Timed out after ${timeoutMs} ms waiting for: ${expression}`);
      }
      // oxlint-disable-next-line no-await-in-loop -- polling interval
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }

  async goto(url: string): Promise<void> {
    await this.send("Page.navigate", { url });
  }

  /** Reloads the page, bypassing the cache, as a hard reload does. */
  async reload(): Promise<void> {
    await this.send("Page.reload", { ignoreCache: true });
  }

  async setViewport(width: number, height: number, mobile = false): Promise<void> {
    await this.send("Emulation.setDeviceMetricsOverride", {
      width,
      height,
      deviceScaleFactor: 1,
      mobile,
    });
  }

  /** A mouse click at a point of the viewport, as a person's would arrive. */
  async click(x: number, y: number): Promise<void> {
    for (const type of ["mouseMoved", "mousePressed", "mouseReleased"]) {
      // oxlint-disable-next-line no-await-in-loop -- the events must arrive in order
      await this.send("Input.dispatchMouseEvent", { type, x, y, button: "left", clickCount: 1 });
    }
  }

  /** A PNG of the viewport. */
  async screenshot(): Promise<Buffer> {
    const { data } = (await this.send("Page.captureScreenshot", { format: "png" })) as {
      data: string;
    };
    return Buffer.from(data, "base64");
  }

  close(): void {
    this.#socket.close();
  }
}

export class Browser {
  readonly page: Page;
  #process: ChildProcess;
  #profile: string;

  constructor(page: Page, child: ChildProcess, profile: string) {
    this.page = page;
    this.#process = child;
    this.#profile = profile;
  }

  /** Starts headless Chrome with a throwaway profile under `scratchDir`, and any more switches. */
  static async launch(scratchDir: string, extraArgs: readonly string[] = []): Promise<Browser> {
    const profile = mkdtempSync(path.join(scratchDir, "chrome-"));
    // Headless Chrome draws WebGL in software (SwiftShader), but only when it
    // does not try an X display first: a DISPLAY it cannot reach turns WebGL off.
    const env = { ...process.env };
    delete env.DISPLAY;
    delete env.WAYLAND_DISPLAY;
    const child = spawn(
      CHROME_PATH,
      [
        "--headless=new",
        "--remote-debugging-port=0",
        `--user-data-dir=${profile}`,
        "--no-first-run",
        "--no-default-browser-check",
        // Software WebGL 2, which MapLibre needs, on machines with no GPU (CI).
        "--use-angle=swiftshader",
        "--enable-unsafe-swiftshader",
        ...extraArgs,
        "about:blank",
      ],
      { env, stdio: ["ignore", "ignore", "pipe"] },
    );
    const port = await new Promise<string>((resolve, reject) => {
      let stderr = "";
      const timer = setTimeout(() => reject(new Error(`Chrome did not start:\n${stderr}`)), 20_000);
      child.on("error", (error) => {
        clearTimeout(timer);
        reject(error);
      });
      child.stderr?.on("data", (chunk: Buffer) => {
        stderr += chunk.toString();
        const match = /DevTools listening on ws:\/\/[^:]+:(\d+)\//u.exec(stderr);
        if (match) {
          clearTimeout(timer);
          resolve(match[1]);
        }
      });
    });
    const targets = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()) as {
      type: string;
      webSocketDebuggerUrl: string;
    }[];
    const target = targets.find((t) => t.type === "page");
    if (!target) {
      throw new Error("Chrome opened no page");
    }
    const socket = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      socket.addEventListener("open", resolve, { once: true });
      socket.addEventListener("error", reject, { once: true });
    });
    const page = new Page(socket);
    await page.send("Page.enable");
    await page.send("Runtime.enable");
    await page.send("Network.enable");
    return new Browser(page, child, profile);
  }

  async close(): Promise<void> {
    this.page.close();
    const exited = new Promise((resolve) => this.#process.once("exit", resolve));
    this.#process.kill("SIGTERM");
    await Promise.race([exited, new Promise((resolve) => setTimeout(resolve, 5000))]);
    if (this.#process.exitCode === null && this.#process.signalCode === null) {
      this.#process.kill("SIGKILL");
    }
    rmSync(this.#profile, { recursive: true, force: true });
  }
}
