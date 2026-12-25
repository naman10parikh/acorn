// test/cli/eval-two-runs.test.ts: two eval.py runs at once must not delete each other's temp file.
//
// The CLI is stubbed: it answers CONCURRENTLY only when the file it was given is there. A whole second run
// happens between the first run writing its file and the CLI reading it, so the overlap is not left to chance.

import { describe, it, expect } from "vitest";
import { spawnSync } from "node:child_process";

const SCRIPT = `
import os, subprocess, sys
sys.path.insert(0, "eval")
import eval as e

def cli(args, stdin=None):
    return subprocess.CompletedProcess(args, 0, "CONCURRENTLY" if os.path.exists(args[-1]) else "", "")

def cli_with_second_run(args, stdin=None):
    subprocess.run([sys.executable, "-B", "-c", sys.argv[1], "second"], check=True, stdout=subprocess.DEVNULL)
    return cli(args)

e._run_cli = cli if sys.argv[1] == "second" else cli_with_second_run
ok, detail = e.hr_concurrently_index()
print(detail)
sys.exit(0 if ok else 1)
`;

describe("eval.py, two runs at once", () => {
  it("keeps the first run's temp file while a second run starts and finishes", () => {
    const res = spawnSync(process.env.PYTHON || "python3", ["-B", "-c", SCRIPT, SCRIPT], { encoding: "utf8" });
    expect(res.status, res.stdout + res.stderr).toBe(0);
  });
});
