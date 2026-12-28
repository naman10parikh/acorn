// test/cockpit/outside-text.test.ts: text from a note, a run or an eval is shown in the cockpit, never run.
//
// Runs the real cockpit/app.js in a vm with a tiny stand-in DOM and Markdown renderer: no browser, no server, no network.

import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createContext, runInContext } from "node:vm";

const APP = readFileSync(fileURLToPath(new URL("../../cockpit/app.js", import.meta.url)), "utf8");

const PIECES = ["<", ">", '"', "'", "&", "`", "\\", "/", " ", "\n", "=", ":", ";", "x", "é", "表", "🦔", "run()", "');run();//", " onclick=run() ", "&lt;", "&#58;", "&colon;",
  "<img src=x onerror=", "<svg onload=", "<script>", "</script>", "<a href=", '<a href="', '<img src="', "javascript:", "java\tscript:", "data:text/html,", "https://x.y/", "</td>", "<p>", "</a>", "<!--", "-->", "<style>"];
let seed = 20261228; // fixed, so a failure repeats (mulberry32)
function int(n: number): number {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return Math.floor((((t ^ (t >>> 14)) >>> 0) / 2 ** 32) * n);
}
const TEXTS = Array.from({ length: 1500 }, () => Array.from({ length: 1 + int(9) }, () => PIECES[int(PIECES.length)]).join(""));

let written: string[] = []; // every HTML string the page wrote
let typed = "x"; // what is in the page's text boxes
class FakeNode {
  children: FakeNode[] = [];
  found: Record<string, FakeNode> = {};
  dataset: Record<string, string> = {};
  style: Record<string, string> = {};
  classList = { add() {}, remove() {}, toggle() {} };
  value = typed;
  onclick?: () => unknown;
  set innerHTML(html: string) { written.push(html); }
  appendChild(n: FakeNode): FakeNode { this.children.push(n); return n; }
  insertBefore(n: FakeNode): FakeNode { return this.appendChild(n); }
  replaceChildren(...n: FakeNode[]): void { this.children = n; }
  querySelector(sel: string): FakeNode { return (this.found[sel] ??= new FakeNode()); }
  querySelectorAll(): FakeNode[] { return []; }
  click(): unknown { return this.onclick?.(); }
}
interface Page { go(id: string): Promise<void>; openBrain(file: string, view: FakeNode): Promise<void>; body: FakeNode }

/** The page, with these API answers. Its renderer keeps the HTML in a note, as marked does. */
function open(answers: Record<string, unknown>, marked: { parse(md: string): string } | null = { parse: (md) => md }): Page {
  const body = new FakeNode();
  const context = createContext({
    document: { querySelector: (sel: string) => body.querySelector(sel), querySelectorAll: () => [], createElement: () => new FakeNode() },
    window: { addEventListener() {}, marked },
    location: { hash: "#ask" }, // the one view that asks the server nothing by itself
    history: { replaceState() {} },
    setTimeout: () => 0,
    clearTimeout() {},
    fetch: async (path: string) => ({ ok: true, status: 200, text: async () => JSON.stringify(answers[path.split("?")[0]!] ?? {}) }),
  });
  runInContext(APP, context);
  return Object.assign(context as unknown as Page, { body });
}

const answers: Record<string, unknown> = {};
const cockpit = open(answers);
/** The HTML the page writes for one note. */
async function note(markdown: string, page = cockpit): Promise<string> {
  answers["/api/brain/file"] = { markdown };
  written = [];
  await page.openBrain("note.md", page.body);
  return written.at(-1)!;
}

const ESCAPES: Record<string, string> = { "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&#39;": "'" };
/** The text a browser shows for escaped text. */
const read = (html: string): string => html.replace(/&(amp|lt|gt|quot|#39);/g, (e) => ESCAPES[e]!);

/** Does this tag have a name, an attribute or an address that a rendered note may not hold? */
function unsafe(tag: string): boolean {
  const [, name = "", attributes = ""] = /^<\/?([a-z0-9]+)((?: [a-z]+="[^"]*")*)>$/i.exec(tag) ?? [];
  if (!/^(h[1-6]|p|ul|ol|li|blockquote|pre|code|strong|em|del|table|thead|tbody|tr|th|td|a|br|hr|img|input)$/.test(name)) return true;
  return [...attributes.matchAll(/ ([a-z]+)="([^"]*)"/gi)].some(([, key = "", value = ""]) => {
    if (!/^(href|src)$/.test(key)) return !/^(alt|title|class|align|start|checked|disabled|type)$/.test(key);
    const address = value.replace(/&#58;|&colon;/g, ":").replace(/[\x00-\x20]/g, ""); // as a browser reads it
    return /^[a-z][a-z0-9+.-]*:/i.test(address) && !/^(https?|mailto):/i.test(address);
  });
}

describe("cockpit: text from outside", () => {
  it("esc leaves nothing that HTML reads as markup, and the text still reads the same", () => {
    const esc = runInContext("esc", cockpit) as (text: string) => string;
    expect(TEXTS.filter((t) => /[<>"']|&(?!(amp|lt|gt|quot|#39);)/.test(esc(t)) || read(esc(t)) !== t).slice(0, 5)).toEqual([]);
  });

  it("no view turns a value into markup, for 1500 values", async () => {
    /** The markup characters in all that the four views write, when every value comes from next(). */
    const marks = async (next: () => string, state: string): Promise<string> => {
      const hit = () => ({ file: next(), title: next(), size: 1, path: next(), score: 1 });
      const run = () => ({ ts: next(), tool: next(), branch: next(), detail: next(), verdict: { safety_class: next(), lock_class: next(), rls_coverage_pct: next() } });
      const answers: Record<string, unknown> = {
        "/api/brain": { items: [hit(), hit()] },
        "/api/brain/file": { error: next() }, // the tests below read notes
        "/api/brain/search": { hits: [hit(), hit()] },
        "/api/runs": { summary: { total: next(), by_safety_class: { [next()]: next() }, by_lock_class: { [next()]: next() }, state_mutating_runs: next(), avg_rls_coverage_pct: next() }, tail: [run(), run()] },
        "/api/evals": { tasks: [{ id: next(), title: next(), hamel: next(), ci_blocking: true, needs_db: true }], l1: { passed: 1, total: next() } },
        "/api/ask": { ok: false, output: next() },
      };
      if (state === "nothing found") answers["/api/brain/search"] = { hits: [] };
      if (state.endsWith("fails")) for (const path in answers) if (state === "all fails" || path !== "/api/brain") answers[path] = { error: next() };
      typed = "x" + next();
      const page = open(answers);
      written = [];
      for (const [id, button] of [["brain", "#brain-go"], ["runs", ""], ["evals", ""], ["ask", "#ask-run"]] as const) {
        await page.go(id);
        if (button) await page.body.querySelector("#app-view").children[0]!.querySelector(button).click();
      }
      typed = "x";
      return written.join("").replace(/[^<>"']/g, "");
    };
    for (const state of ["all found", "nothing found", "a request fails", "all fails"]) {
      const plain = await marks(() => "x", state);
      expect(plain.length).toBeGreaterThan(50);
      for (let used = 0; used < TEXTS.length; ) expect(await marks(() => TEXTS[used++ % TEXTS.length]!, state), `${state}, a value before ${used}`).toBe(plain);
    }
  });

  it("a rendered note keeps only a renderer's tags and web, mail or own addresses, for 1500 notes", async () => {
    const broken: string[] = [];
    for (const t of TEXTS) {
      const html = await note(t);
      const lost = !t.includes("&") && read(html) !== t; // all of the note is still there to read
      if (lost || (html.match(/<[^<>]*>?/g) ?? []).some(unsafe)) broken.push(t);
    }
    expect(broken.slice(0, 5)).toEqual([]);
  });

  it("prints a tag that could run, or that opens another kind of address, as text", async () => {
    for (const tag of [`<img src="x" onerror="run()">`, `<p onclick="run()">`, "<svg onload=run()>", "<script>", "<iframe srcdoc=x>", "<a href='javascript:run()'>", `<a href="javascript:run()">`,
      `<a href="java\tscript:run()">`, `<a href="javascript&#58;run()">`, `<a href="&#106;avascript:run()">`, `<a href="data:text/html,x">`, `<a href="#" onclick="run()">`, `<img src="https://x.y/z.png" onload="run()">`]) {
      const html = await note(tag);
      expect(html, tag).not.toContain("<");
      expect(read(html)).toBe(tag);
    }
  });

  it("leaves what a renderer writes as it is", async () => {
    const html = `<h1>A</h1>\n<p><strong>b</strong> <em>c</em> <del>d</del> <code>a &lt; b</code><br><a href="https://x.y/?a=1&b=2" title="t">e</a> <a href="mailto:a@b.c">f</a> <a href="#wiki:OPINIONS">g</a> <a href="./OPINIONS.md#8">h</a></p>
<ol start="3">\n<li><input checked="" disabled="" type="checkbox"> i</li>\n</ol>\n<ul>\n<li>j</li>\n</ul>\n<blockquote>\n<p>k</p>\n</blockquote>\n<hr>\n<pre><code class="language-sql">select 1;\n</code></pre>
<table>\n<thead>\n<tr>\n<th align="right">l</th>\n<th>m</th>\n</tr>\n</thead>\n<tbody><tr>\n<td align="right">1</td>\n<td><img src="https://x.y/z.png" alt="n" title="o"></td>\n</tr>\n</tbody></table>\n`;
    expect(await note(html)).toBe(html);
  });

  it("shows the note's own text when the renderer did not load", async () => {
    expect(await note("# A <b>\n[[OPINIONS]]", open(answers, null))).toBe("<pre># A &lt;b&gt;\n[[OPINIONS]]</pre>");
  });
});

describe("scripts from the web", () => {
  it("run only as the exact file we chose", () => {
    const page = readFileSync(fileURLToPath(new URL("../../cockpit/index.html", import.meta.url)), "utf8");
    const fromWeb = page.match(/<script[^>]*https:[^>]*>/g) ?? [];
    expect(fromWeb).toHaveLength(1);
    for (const tag of fromWeb) expect(tag).toMatch(/@\d+\.\d+\.\d+\/\S+ integrity="sha256-[^"]{44}" crossorigin="anonymous"/);
  });
});
