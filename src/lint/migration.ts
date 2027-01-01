// src/lint/migration.ts — acorn's deterministic migration lint (the 5 outage-makers, P10-P15).
//
// Pure SQL-text analysis, NO LLM (HARNESS-OVERRIDES §4). Each rule is a brain pitfall + its lock class:
//   P10  bare ADD CONSTRAINT CHECK / SET NOT NULL / ADD FK  → AccessExclusive full scan   [SCENARIO #4, 84M rows/4h12m]
//   P11  ALTER COLUMN TYPE on a table                       → table rewrite under AccessExclusive
//   P12  CREATE INDEX without CONCURRENTLY, or a UNIQUE, PRIMARY KEY or EXCLUDE added to a table that is already there
//        → AccessExclusive for the build duration
//   P13  bare RENAME / DROP COLUMN                           → breaks the still-running old app version
//   P14  no `SET lock_timeout` in the migration             → a waiting lock freezes the whole table
//
// (P15 staging-scale mismatch is a process rule, not statically detectable from one .sql — surfaced in
//  the skill, not the lint.) `acorn migration lint` flags these; exit non-zero on an error-severity hit.

import { NAME, executedStatements, nameAt, tableNameFrom, type Statement } from "./sql-util.js";
import { toResult, type LintResult, type Violation } from "./types.js";

// The locking changes in every spelling Postgres accepts: the word COLUMN and the constraint name are optional, and a name
// can be quoted or in any alphabet. `migration safe` uses these patterns too, so it rewrites what the lint flags.
const ALTER_COLUMN = String.raw`\balter\s+(?:column\s+)?(?!column\b)${NAME}\s+`;
export const SET_NOT_NULL = new RegExp(String.raw`${ALTER_COLUMN}set\s+not\s+null\b`, "id");
export const CHANGE_TYPE = new RegExp(String.raw`\balter\s+table\b[\s\S]*${ALTER_COLUMN}(?:set\s+data\s+)?type\b`, "i");
export const ADD_FOREIGN_KEY = new RegExp(String.raw`\badd\s+(?:constraint\s+${NAME}\s+)?foreign\s+key\b`, "i");
export const CREATE_INDEX = /\bcreate\s+(?:unique\s+)?index\b(?!\s+concurrently\b)/i;
export const RENAME_COLUMN = new RegExp(String.raw`\brename\s+(?:column\s+)?(?!(?:column|constraint|to)\b)${NAME}\s+to\b`, "i");
// An action of its own, so that `ALTER COLUMN a DROP DEFAULT` is not one.
const DROP_COLUMN = new RegExp(String.raw`(?:\balter\s+table\s+(?:if\s+exists\s+)?(?:only\s+)?${NAME}(?:\s*\*)?|,)\s*drop\s+(?!constraint\b)${NAME}`, "i");

/** A constraint that builds an index while it holds the lock. With USING INDEX the index is there already. */
export const ADD_INDEXED = new RegExp(String.raw`\badd\s+(?:constraint\s+${NAME}\s+)?(?:unique|primary\s+key|exclude)\b(?![\s\S]*\busing\s+index\b(?!\s+tablespace\b))`, "i");

const NOT_NULL_CHECK = new RegExp(String.raw`\badd\s+constraint\s+${NAME}\s+check\s*\(\s*${NAME}\s+is\s+not\s+null\s*\)`, "gid");
const VALIDATE = new RegExp(String.raw`\bvalidate\s+constraint\s+${NAME}`, "gid");

/**
 * SET, SET SESSION and SET LOCAL (group 1) of lock_timeout, and RESET (group 2), which gives it back its default. Only at
 * the start (psql's own lines, such as \set, can stand before it): `ALTER ROLE ... SET` does not change this session.
 */
export const SETS_LOCK_TIMEOUT = /^(?:\\.*\n\s*)*(?:set\s+(?:session\s+|(local)\s+)?lock_timeout|(reset)\s+(?:lock_timeout|all))\b/i;

/**
 * Follows lock_timeout through a script: call it on each statement in order, and it says whether a timeout is on after it.
 * As in Postgres, SET LOCAL does nothing outside a transaction and ends with it. A DO block always runs inside one.
 */
export function followLockTimeout(): (st: Statement) => boolean {
  let session = false;
  let local: boolean | null = null; // what SET LOCAL says, null when nothing overrides the session
  let inTransaction = false;
  return (st) => {
    if (!st.inDo) {
      if (/^(?:begin|start\s+transaction)\b/i.test(st.sql)) inTransaction = true;
      if (/^(?:commit|end|abort|rollback)\b(?![\s\S]*\bto\b)/i.test(st.sql)) inTransaction = false;
      if (!inTransaction) local = null;
    }
    const set = SETS_LOCK_TIMEOUT.exec(st.sql);
    if (!set) return local ?? session;
    // 0 is off, and so is the default. Read the value from the raw text, because a quoted value is blanked in `sql`.
    const on = !set[2] && !/\block_timeout\s*(?:=|to)\s*(?:'?\s*0+\s*(?:[a-z]+\s*)?'?|default)\s*;?$/i.test(st.raw);
    if (!set[1]) [session, local] = [on, null];
    else if (inTransaction || st.inDo) local = on;
    return local ?? session;
  };
}

/** The Postgres lock class a flagged op takes (carried in the message + the MCP `lock_class`). */
export type LockClass = "AccessExclusive" | "ShareUpdateExclusive" | "none";

export function lintMigration(sql: string): LintResult {
  const statements = executedStatements(sql);
  const violations: Violation[] = [];

  const timeoutAfter = followLockTimeout();
  let sawHotDdl = false; // this statement takes a lock
  let unguardedDdl = false; // some statement took a lock with no lock_timeout in force
  const checks = new Map<string, string>(); // table and constraint → the column that its CHECK (... IS NOT NULL) covers
  const proven = new Set<string | undefined>(); // the columns whose CHECK an earlier statement validated
  const created = new Set<string>(); // the tables that this script makes: empty, so an index on one takes no time

  for (const st of statements) {
    const s = st.sql;
    sawHotDdl = false;

    const lockTimeoutOn = timeoutAfter(st);

    // P10 — bare ADD CONSTRAINT CHECK / ADD FK validated immediately.
    // NOT VALID covers only its own ADD action, so drop just those actions and test what is left.
    const bare = s.split(/,(?=\s*add\b)/i).filter((action) => !/\bnot\s+valid\b/i.test(action)).join(",");
    if (/\badd\s+check\b/i.test(bare) || (/\badd\s+constraint\b/i.test(bare) && /\bcheck\b/i.test(bare))) {
      sawHotDdl = true;
      violations.push(mk("P10", st.line, "error", "AccessExclusive",
        `Bare 'ADD CONSTRAINT ... CHECK' validates against every existing row under AccessExclusive (a full scan you can't cancel — 84M rows = 4h12m/$52,400). Use 'ADD CONSTRAINT ... CHECK (...) NOT VALID;' then a separate 'VALIDATE CONSTRAINT' (run 'acorn migration safe' to rewrite).`));
    }
    if (ADD_FOREIGN_KEY.test(bare)) {
      sawHotDdl = true;
      violations.push(mk("P10", st.line, "error", "AccessExclusive",
        `Bare 'ADD ... FOREIGN KEY' validates immediately under AccessExclusive. Add it 'NOT VALID' then 'VALIDATE CONSTRAINT' separately (weaker ShareUpdateExclusive, reads/writes continue).`));
    }
    // P10 — SET NOT NULL scans the whole table under AccessExclusive, unless an earlier validated CHECK proves it (PG12+).
    const key = (m: RegExpExecArray, group = 1): string => `${tableNameFrom(st)}\n${nameAt(st, m, group)}`;
    const unproven = [...s.matchAll(new RegExp(SET_NOT_NULL, "gid"))].some((m) => !proven.has(key(m)));
    for (const m of s.matchAll(NOT_NULL_CHECK)) checks.set(key(m), key(m, 2));
    for (const m of s.matchAll(VALIDATE)) proven.add(checks.get(key(m)));
    if (unproven) {
      sawHotDdl = true;
      violations.push(mk("P10", st.line, "error", "AccessExclusive",
        `'SET NOT NULL' scans the whole table under AccessExclusive. On PG12+ add a 'CHECK (col IS NOT NULL) NOT VALID' → 'VALIDATE' first, then 'SET NOT NULL' skips the scan (run 'acorn migration safe').`));
    }

    // P11 — ALTER COLUMN ... TYPE rewrites the table under AccessExclusive.
    if (CHANGE_TYPE.test(s)) {
      sawHotDdl = true;
      violations.push(mk("P11", st.line, "error", "AccessExclusive",
        `'ALTER COLUMN ... TYPE' rewrites the entire table under AccessExclusive — the classic outage maker. Use expand/contract: add a new column of the new type, dual-write, backfill in batches, swap, drop the old. Never a bare in-place type change on a hot table.`));
    }

    // P12 — CREATE INDEX without CONCURRENTLY.
    if (CREATE_INDEX.test(s)) {
      sawHotDdl = true;
      violations.push(mk("P12", st.line, "error", "AccessExclusive",
        `'CREATE INDEX' without CONCURRENTLY holds AccessExclusive for the whole build, blocking writes. Use 'CREATE INDEX CONCURRENTLY' (caveat: can't run in a txn block; on failure leaves an INVALID index to DROP + retry).`));
    }

    if (/\bcreate\s+(?:unlogged\s+)?table\b/i.test(s)) created.add(tableNameFrom(st));
    if (s.split(/,(?=\s*add\b)/i).some((action) => ADD_INDEXED.test(action)) && !created.has(tableNameFrom(st))) {
      sawHotDdl = true;
      violations.push(mk("P12", st.line, "error", "AccessExclusive",
        `'ADD ... UNIQUE', 'ADD PRIMARY KEY' and 'ADD ... EXCLUDE' build an index under AccessExclusive, which stops every read and write until it is done. Run 'CREATE UNIQUE INDEX CONCURRENTLY' first, then 'ADD CONSTRAINT ... UNIQUE USING INDEX' (or PRIMARY KEY USING INDEX). An EXCLUDE has no such way: add it in a quiet hour.`));
    }

    // P13 — bare RENAME / DROP COLUMN breaks the old app version mid rolling-deploy.
    if (/\brename\s+(column|to)\b/i.test(s) || RENAME_COLUMN.test(s)) {
      sawHotDdl = true;
      violations.push(mk("P13", st.line, "warning", "AccessExclusive",
        `A bare RENAME breaks the still-running old app version during a rolling deploy. Expand→dual-write→backfill→contract: add the new name, backfill, switch reads, drop the old a release later.`));
    }
    if (/\bdrop\s+column\b/i.test(s) || (/\balter\s+table\b/i.test(s) && DROP_COLUMN.test(s))) {
      sawHotDdl = true;
      violations.push(mk("P13", st.line, "warning", "AccessExclusive",
        `A bare DROP COLUMN 500s old app instances that still reference it mid-deploy. Drop the old column a release AFTER the code stops using it (the contract phase).`));
    }

    // P20 (related ORM bite-zone) — drizzle-kit push is never lintable here but a literal `DROP TABLE` warns.
    if (/\bdrop\s+table\b/i.test(s) && !/\bif\s+exists\b/i.test(s)) {
      violations.push(mk("P13", st.line, "warning", "AccessExclusive",
        `'DROP TABLE' (no IF EXISTS) is destructive and breaks any still-running consumer. Confirm no app version references it; prefer a deprecation window.`));
    }

    // SQL that a DO block builds as text is not read, so say so: a clean pass would be a guess.
    if (st.inDo && /\bexecute\b(?!\s+(?:function|procedure|on)\b)/i.test(s)) {
      violations.push(mk("EXECUTE", st.line, "warning", "none",
        `This DO block runs SQL that it builds as text (EXECUTE). The lint does not read that text: look in it for the changes above yourself, or write them as plain statements.`));
    }

    if (sawHotDdl && !lockTimeoutOn) unguardedDdl = true;
  }

  // P14 — if any hot DDL runs with no lock_timeout in force, flag it once.
  if (unguardedDdl) {
    violations.push(mk("P14", statements[0]?.line ?? 1, "error", "none",
      `This migration runs lock-taking DDL with no 'SET lock_timeout' in force (never set, set too late, set to 0, which turns it off, or SET LOCAL outside BEGIN ... COMMIT, which does nothing). A waiting AccessExclusive lock freezes every query behind it. Add 'SET lock_timeout = '3s';' at the top — better to fail and retry than queue behind a long query and cascade into an outage.`));
  }

  return toResult(violations);
}

function mk(
  rule: string,
  line: number,
  severity: Violation["severity"],
  _lockClass: LockClass,
  message: string,
): Violation & { lockClass: LockClass } {
  return { rule, table: "", line, severity, message, lockClass: _lockClass };
}

/** Convenience for the MCP layer: lint and surface lock classes alongside violations. */
export interface OutageRisk {
  readonly rule: string;
  readonly lockClass: LockClass;
  readonly line: number;
  readonly severity: Violation["severity"];
  readonly message: string;
}

export function migrationOutageRisks(sql: string): OutageRisk[] {
  const result = lintMigration(sql);
  return result.violations.map((v) => ({
    rule: v.rule,
    lockClass: (v as Violation & { lockClass?: LockClass }).lockClass ?? "none",
    line: v.line,
    severity: v.severity,
    message: v.message,
  }));
}
