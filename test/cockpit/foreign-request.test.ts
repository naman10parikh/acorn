// test/cockpit/foreign-request.test.ts: the cockpit answers its own page and the tools on this computer, never a website.

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { spawn, type ChildProcess } from "node:child_process";
import { request } from "node:http";
import { createServer, type AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";

const SERVER = fileURLToPath(new URL("../../cockpit/server.mjs", import.meta.url));
let child: ChildProcess;
let port = 0;

function freePort(): Promise<number> {
  return new Promise((done) => {
    const s = createServer().listen(0, "127.0.0.1", () => {
      const found = (s.address() as AddressInfo).port;
      s.close(() => done(found));
    });
  });
}

/** The status of one raw request: fetch would not send another Host. Unless a test says so, Host is the server's own. */
function status(path: string, headers: Record<string, string> = {}, method = "GET"): Promise<number> {
  return new Promise((done, fail) => {
    const req = request({ host: "127.0.0.1", port, path, method, headers: { host: `localhost:${port}`, ...headers }, agent: false }, (res) => {
      res.resume();
      done(res.statusCode ?? 0);
    });
    req.once("error", fail);
    req.end(method === "POST" ? '{"mode":"none","input":"x"}' : undefined);
  });
}

beforeAll(async () => {
  port = await freePort();
  child = spawn(process.execPath, [SERVER], { env: { ...process.env, ACORN_WEB_PORT: String(port) } });
  await new Promise<void>((ready, fail) => {
    child.stdout!.once("data", () => ready());
    child.once("exit", () => fail(new Error("cockpit did not start")));
  });
});
afterAll(() => {
  child.kill();
});

describe("cockpit: who may ask", () => {
  it("refuses every path when Host is not a name of this computer", async () => {
    for (const host of ["evil.example", `evil.example:${port}`, `localhost.evil.example:${port}`, "127.0.0.1.evil.example", "localhost@evil.example", "192.168.1.7"])
      for (const path of ["/", "/app.js", "/healthz", "/api/brain"]) expect(await status(path, { host }), `${host} ${path}`).toBe(403);
    for (const host of [`localhost:${port}`, `127.0.0.1:${port}`, `[::1]:${port}`, "localhost"]) expect(await status("/api/brain", { host }), host).toBe(200);
  });

  it("refuses /api and every write that a browser sends for another page", async () => {
    const foreign = [{ origin: "https://evil.example" }, { origin: "null" }, { origin: `http://localhost:${port + 1}` }, { origin: `https://localhost:${port}` },
      { origin: `http://127.0.0.1:${port}` }, { "sec-fetch-site": "cross-site" }, { "sec-fetch-site": "same-site" }];
    for (const headers of foreign) {
      const from = JSON.stringify(headers);
      expect(await status("/api/brain", headers), from).toBe(403);
      expect(await status("//x/api/brain", headers), `${from} by an odd path`).toBe(403);
      expect(await status("/api/ask", headers, "POST"), from).toBe(403);
      expect(await status("/", headers, "DELETE"), from).toBe(403);
    }
  });

  it("still answers its own page, tools without these headers, and a link to the page from elsewhere", async () => {
    for (const headers of [{}, { origin: `http://localhost:${port}`, "sec-fetch-site": "same-origin" }, { "sec-fetch-site": "none" }]) {
      expect(await status("/api/brain", headers)).toBe(200);
      expect(await status("/api/ask", headers, "POST")).toBe(400); // it reached the handler, which knows no mode "none"
    }
    for (const path of ["/", "/app.js"]) expect(await status(path, { "sec-fetch-site": "cross-site" })).toBe(200);
  });
});
