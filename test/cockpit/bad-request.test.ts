// test/cockpit/bad-request.test.ts — a malformed request gets a 400; it never stops the cockpit.

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { spawn, type ChildProcess } from "node:child_process";
import { createServer, type AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";

const SERVER = fileURLToPath(new URL("../../cockpit/server.mjs", import.meta.url));
let child: ChildProcess;
let base: string;

function freePort(): Promise<number> {
  return new Promise((done) => {
    const s = createServer().listen(0, "127.0.0.1", () => {
      const { port } = s.address() as AddressInfo;
      s.close(() => done(port));
    });
  });
}

beforeEach(async () => {
  const port = await freePort();
  base = `http://127.0.0.1:${port}`;
  child = spawn(process.execPath, [SERVER], { env: { ...process.env, ACORN_WEB_PORT: String(port) } });
  await new Promise<void>((ready, fail) => {
    child.stdout!.once("data", () => ready());
    child.once("exit", () => fail(new Error("cockpit did not start")));
  });
});
afterEach(() => {
  child.kill();
});

describe("cockpit — malformed requests", () => {
  it("answers 400 to a // path and stays up", async () => {
    expect((await fetch(`${base}//`)).status).toBe(400);
    expect((await fetch(`${base}/healthz`)).status).toBe(200);
  });

  it("answers 400 to a null JSON body and stays up", async () => {
    expect((await fetch(`${base}/api/ask`, { method: "POST", body: "null" })).status).toBe(400);
    expect((await fetch(`${base}/healthz`)).status).toBe(200);
  });
});
