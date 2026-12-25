// test/cli/eval-needs-db.test.ts: a needs_db golden task must never pass on text checks alone.
//
// eval/eval.py opens no database, so with DATABASE_URL set a needs_db task may only skip (text check ok) or
// fail (text check broken). The text checks are stubbed here: no build, no database and no network needed.

import { describe, it, expect } from "vitest";
import { spawnSync } from "node:child_process";

const SCRIPT = `
import json, sys
sys.path.insert(0, "eval")
import eval as e
tasks = [t for t in e.load_tasks() if t["needs_db"]]
out = {}
for name, ok in (("ok", True), ("broken", False)):
    e._structural_ok = lambda task, ok=ok: (ok, "stub")
    out[name] = [e.run_task(t, True, "postgresql://u:not-a-real-pw@127.0.0.1:1/db") for t in tasks]
print(json.dumps(out))
`;

interface Row {
  id: string;
  status: string;
  detail: string;
}

describe("eval.py needs_db golden tasks with DATABASE_URL set", () => {
  it("report skip when the text check passes and fail when it does not, never pass", () => {
    const res = spawnSync(process.env.PYTHON || "python3", ["-B", "-c", SCRIPT], { encoding: "utf8" });
    expect(res.status, res.stderr).toBe(0);
    const out = JSON.parse(res.stdout) as { ok: Row[]; broken: Row[] };
    expect(out.ok.length).toBeGreaterThan(0);
    for (const r of out.ok) {
      expect(r.status, r.id).toBe("skip");
      expect(r.detail, r.id).not.toContain("not-a-real-pw");
    }
    for (const r of out.broken) expect(r.status, r.id).toBe("fail");
  });
});
