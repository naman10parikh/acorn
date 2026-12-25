// test/cockpit/view-switch.test.ts: a slow view must not draw into the view the user moved on to.
//
// Runs the real cockpit/app.js in a vm with a tiny stand-in DOM: no browser, no server, no build.

import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createContext, runInContext } from "node:vm";

const APP = readFileSync(fileURLToPath(new URL("../../cockpit/app.js", import.meta.url)), "utf8");

class FakeNode {
  children: FakeNode[] = [];
  dataset: Record<string, string> = {};
  style: Record<string, string> = {};
  classList = { add() {}, remove() {}, toggle() {} };
  private html = "";
  get innerHTML(): string { return this.html; }
  set innerHTML(h: string) { this.html = h; this.children = []; }
  appendChild(n: FakeNode): FakeNode { this.children.push(n); return n; }
  insertBefore(n: FakeNode): FakeNode { return this.appendChild(n); }
  replaceChildren(...n: FakeNode[]): void { this.html = ""; this.children = n; }
  querySelector(): FakeNode { return new FakeNode(); }
  querySelectorAll(): FakeNode[] { return []; }
  text(): string { return this.html + this.children.map((c) => c.text()).join(""); }
}

describe("cockpit view switching", () => {
  it("keeps a late Evals render out of the Run log", async () => {
    const nodes: Record<string, FakeNode> = {};
    const answer = (body: unknown) => ({ ok: true, status: 200, text: async () => JSON.stringify(body) });
    let releaseEvals = () => {};
    const evals = new Promise((done) => { releaseEvals = () => done(answer({ tasks: [], l1: null })); });
    const ctx = createContext({
      document: {
        querySelector: (sel: string) => (nodes[sel] ??= new FakeNode()),
        querySelectorAll: () => [],
        createElement: () => new FakeNode(),
      },
      window: { addEventListener() {} },
      location: { hash: "" },
      history: { replaceState() {} },
      setTimeout,
      clearTimeout,
      fetch: (path: string) => {
        if (path === "/api/evals") return evals;
        if (path === "/api/runs") return Promise.resolve(answer({ summary: { total: 0 }, tail: [] }));
        return new Promise(() => {}); // the Brain view opened at boot never finishes loading
      },
    });
    runInContext(APP, ctx);
    const go = (ctx as unknown as { go: (id: string) => Promise<void> }).go;

    const slow = go("evals");
    await go("runs");
    releaseEvals();
    await slow;

    const shown = nodes["#app-view"].text();
    expect(shown).toContain("Recent runs");
    expect(shown).not.toContain("Acceptance test (G1)");
    expect(shown).not.toContain("golden-task manifest");
  });
});
