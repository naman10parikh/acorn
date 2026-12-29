// src/lint/rls.ts — acorn's deterministic RLS lint (pitfalls P1-P9).
//
// Pure SQL-text analysis, NO LLM (HARNESS-OVERRIDES §4). Every rule is a brain pitfall:
//   P1  every public.* table must `ENABLE ROW LEVEL SECURITY`        [KNOWN-PITFALLS P1, SCENARIO #1, CVE-2025-48757]
//   P2  unwrapped `auth.uid()` (want `(select auth.uid())`)          [P3, OPINIONS §RLS]   (numbered P2 in PLAN's P1-P9 lint band)
//   P3  a policy with `USING` but no `WITH CHECK` on a write path    [P5]
//   P4  recursive-policy risk: a policy body that SELECTs a table    [P6, SCENARIO #3]  → suggest SECURITY DEFINER helper
//   P5  missing index on the RLS predicate column                   [P4]
//   P7  Clerk auth compared without `::text` cast                    [P7, SCENARIO B2]
//   P9  `using (true)` with no role gate = RLS-off for anon          [P9, energy 001_user_memories.sql footgun]
//
// PLAN §4: `acorn rls lint` flags "every public.* table without RLS; unwrapped auth.uid(); missing
// WITH CHECK; recursive-policy risk; missing predicate index (P1-P9)". exit non-zero on violation.

import { NAME, TABLE, asPostgresReads, executedStatements, lineAt, nameAt, writtenAt, type Statement } from "./sql-util.js";
import { toResult, type LintResult, type Violation } from "./types.js";

interface Mut {
  push(v: Violation): void;
}

/** Every table there is, by name: how SQL can write it and the line that left it without RLS, or null when RLS is on. */
type Tables = Map<string, { readonly name: string; readonly line: number } | null>;

/** Lint a SQL script for the 9 RLS pitfalls, or several that run one after the other, such as a folder of migrations. */
export function lintRls(scripts: string | readonly (string | { readonly undo: string })[]): LintResult {
  const tables: Tables = new Map();
  const found = [scripts].flat().flatMap((script) => (typeof script === "string" ? lintScript(script, tables) : lintScript(script.undo, tables, true)));
  // P1 — every table the scripts leave behind must have RLS enabled.
  const open = [...tables].flatMap(([table, left]) => (left ? [withoutRls(table, left)] : []));
  return toResult([...open, ...found]);
}

function withoutRls(table: string, { name, line }: { readonly name: string; readonly line: number }): Violation {
  const why = /^(?:public|"public")\./i.test(name)
    ? "migration-created tables are NOT covered by Supabase's secure-by-default; the anon key reads everything (CVE-2025-48757, 170 apps)."
    : "the anon key can read a table outside public as soon as the API exposes its schema.";
  return {
    rule: "P1",
    table,
    line,
    severity: "error",
    message: `RLS not enabled on ${name}. Add 'ALTER TABLE ${name} ENABLE ROW LEVEL SECURITY;' — ${why}`,
  };
}

/** Follow one script's tables in `schema`, and return what its policies break (P2-P9). */
function lintScript(sql: string, schema: Tables, undo = false): Violation[] {
  const statements = executedStatements(sql);
  const violations: Violation[] = [];
  const sink: Mut = { push: (v) => violations.push(v) };

  // ---- pass 1: catalog the schema ----
  // The part of a goose or dbmate file that undoes it does not run with the rest: a DROP TABLE there drops nothing.
  const parts = [{ line: 0, down: undo }, ...[...sql.matchAll(PART)].map((m) => ({ line: lineAt(sql, m.index), down: /down|undo|drop below/i.test(m[0]) }))];
  const undone: Tables = new Map(); // the tables that a down part brings back
  const policiesByTable = new Map<string, Statement[]>();
  const indexedColsByTable = new Map<string, Set<string>>();

  for (const st of statements) {
    const s = st.sql;
    const tables = parts.filter((part) => part.line <= st.line).at(-1)?.down ? undone : schema;
    const into = st.inDo ? null : SELECT_INTO.exec(s); // in PL/pgSQL, SELECT INTO sets a variable
    if (into || /\bcreate\s+(?:unlogged\s+)?table\b/i.test(s)) {
      const name = writtenAt(st, into ?? TABLE.exec(s));
      const t = asPostgresReads(name);
      if (t && !tables.has(t)) tables.set(t, { name, line: st.line }); // IF NOT EXISTS leaves a table that is there as it was
    } else if (/\balter\s+table\b/i.test(s) && /\b(?:enable|disable)\s+row\s+level\s+security\b/i.test(s)) {
      const name = writtenAt(st, TABLE.exec(s));
      const t = asPostgresReads(name);
      if (t && (tables === schema || undone.has(t))) tables.set(t, /\bdisable\s+row\b/i.test(s) ? { name, line: st.line } : null);
    } else if (/\balter\s+table\b/i.test(s) && MOVED.test(s)) {
      // A table keeps its RLS, on or off, under its new name, and another table can take the old one.
      const from = writtenAt(st, TABLE.exec(s));
      const left = tables.get(asPostgresReads(from));
      const name = movedTo(st, from);
      tables.delete(asPostgresReads(from));
      if (left !== undefined) tables.set(asPostgresReads(name), left && { name, line: left.line });
    } else if (/\bdrop\s+table\b/i.test(s)) {
      for (const m of s.matchAll(DROPPED)) tables.delete(nameAt(st, m));
    } else if (/\bdrop\s+schema\b[\s\S]*\bcascade\b/i.test(s)) {
      // Every table in the schema goes too. A table in public is kept under its bare name.
      const gone = new Set([...s.matchAll(DROPPED_SCHEMA)].map((m) => nameAt(st, m)));
      for (const t of [...tables.keys()]) if (gone.has(t.includes(".") ? t.slice(0, t.indexOf(".")) : "public")) tables.delete(t);
    } else if (/\bcreate\s+policy\b/i.test(s)) {
      const t = nameAt(st, POLICY_ON.exec(s));
      if (t) {
        const arr = policiesByTable.get(t) ?? [];
        arr.push(st);
        policiesByTable.set(t, arr);
      }
    } else if (/\bcreate\b.*\bindex\b/i.test(s)) {
      const { table, cols } = indexTarget(st);
      if (table) {
        const set = indexedColsByTable.get(table) ?? new Set<string>();
        for (const c of cols) set.add(c);
        indexedColsByTable.set(table, set);
      }
    }
  }

  // ---- pass 2: the rules ----
  for (const [table, left] of undone) if (left) sink.push(withoutRls(table, left));
  // Per-policy rules (P2 wrapping, P3 WITH CHECK, P4 recursion, P7 Clerk cast, P9 using(true)).
  for (const [table, policies] of policiesByTable) {
    const name = writtenAt(policies[0], POLICY_ON.exec(policies[0].sql));
    for (const st of policies) {
      const s = st.sql;

      // P2 — unwrapped auth.uid()/auth.jwt()/current_setting re-evaluates per row.
      if (hasUnwrappedAuth(s)) {
        sink.push({
          rule: "P2",
          table,
          line: st.line,
          severity: "error",
          message: `Unwrapped auth function in the policy on ${name}. Wrap as '(select auth.uid())' so the planner caches it once as an initPlan — bare auth.uid() re-evaluates per row (a 5ms policy becomes 5s on 100K rows).`,
        });
      }

      // P9 — `using (true)` with no role gate is RLS-off for anon too. An auth.role() or auth.jwt() test can
      // only sit in WITH CHECK here, which limits writes and not reads, so it is not a gate. Nor is a policy that is
      // only called service_role, or that names another role beside it.
      if (/\busing\s*\(\s*true\s*\)/i.test(s) && !/\bto\s+"?service_role"?\s+using\b/i.test(s)) {
        sink.push({
          rule: "P9",
          table,
          line: st.line,
          severity: "error",
          message: `Policy on ${name} uses 'using (true)' with no role gate — that is effectively RLS-off for everyone including anon (energy's 001_user_memories.sql footgun). Gate on service_role AND add a per-tenant '(select auth.uid())::text = user_id' policy.`,
        });
      }

      // P7 — Clerk text id compared to auth.uid() (uuid) without ::text → silently denies all.
      if (looksLikeClerkCast(s)) {
        sink.push({
          rule: "P7",
          table,
          line: st.line,
          severity: "warning",
          message: `Policy on ${name} compares auth.uid() (uuid) to a text id without a '::text' cast — Clerk ids are non-uuid text, so the type mismatch silently denies every row. Use '(select auth.uid())::text = user_id'.`,
        });
      }

      // P4 — a policy whose body SELECTs another table risks runtime recursion (a 500, not a migrate error).
      if (/\busing\b/i.test(s) && /\bselect\b/i.test(afterUsing(s)) && /\bfrom\b/i.test(afterUsing(s))) {
        sink.push({
          rule: "P4",
          table,
          line: st.line,
          severity: "warning",
          message: `Policy on ${name} queries another table in its body — if that table's own policy references back, Postgres raises 'infinite recursion detected in policy' at runtime (a user-facing 500, never caught at migrate time). Move the lookup into a SECURITY DEFINER helper in a private schema.`,
        });
      }
    }

    // P3 — a tenant table whose policies cover writes (ALL/INSERT/UPDATE) must carry WITH CHECK somewhere.
    const coversWrite = policies.some((p) => /\bfor\s+(all|insert|update)\b/i.test(p.sql));
    const hasWithCheck = policies.some((p) => /\bwith\s+check\b/i.test(p.sql));
    if (coversWrite && !hasWithCheck) {
      const first = policies[0];
      sink.push({
        rule: "P3",
        table,
        line: first.line,
        severity: "error",
        message: `Write policy on ${name} has no WITH CHECK clause — USING filters reads, WITH CHECK validates writes. Without it a user can INSERT/UPDATE a row under another tenant's id. Add WITH CHECK and test INSERT/UPDATE/DELETE as 'authenticated'.`,
      });
    }

    // P5 — the RLS predicate column should be indexed (seq scan under the policy on large tables otherwise).
    const predicateCols = predicateColumns(policies);
    const indexed = indexedColsByTable.get(table) ?? new Set<string>();
    for (const col of predicateCols) {
      if (!indexed.has(col)) {
        sink.push({
          rule: "P5",
          table,
          line: (policiesByTable.get(table)?.[0] ?? statements[0]).line,
          severity: "warning",
          message: `RLS predicate column ${name}.${col} is not indexed — a policy filtering on it falls back to a seq scan (>100x slower on large tables). Add an index on ${col} (tenant_id first in any composite index).`,
        });
      }
    }
  }

  return violations;
}

// ── helpers ──────────────────────────────────────────────────────────────────

/** the table that `SELECT ... INTO <table>` makes. INSERT and MERGE write to one that is there; a TEMP one is not kept. */
const SELECT_INTO = new RegExp(
  String.raw`^[\s(]*(?:select|with)\b[\s\S]*?(?<!\b(?:insert|merge)\s+)\binto\s+(?!(?:(?:local|global)\s+)?temp(?:orary)?\s)(?:unlogged\s+)?(?:table\s+)?${NAME}`,
  "id",
);
/** each table that a `DROP TABLE a, b` names. */
const DROPPED = new RegExp(String.raw`(?:\bdrop\s+table\s+(?:if\s+exists\s+)?|(?<=\bdrop\s+table\b[\s\S]*),\s*)${NAME}`, "gid");
/** each schema that a `DROP SCHEMA a, b CASCADE` names. */
const DROPPED_SCHEMA = new RegExp(String.raw`(?:\bdrop\s+schema\s+(?:if\s+exists\s+)?|(?<=\bdrop\s+schema\b[\s\S]*),\s*)${NAME}`, "gid");
/** the new name of a table, or its new schema. */
const MOVED = new RegExp(String.raw`\b(?:rename\s+to|(set\s+schema))\s+${NAME}`, "id");
/** where the up part or the down part of a file starts, as goose, sql-migrate, dbmate, node-pg-migrate, tern, Play, MyBatis, shmig and rambler mark it. */
const PART =
  /^[ \t]*(?:--|#)[ \t=/-]*(?:\+\w+[ \t]+(?:up|down)\b|migrate:(?:up|down)\b|(?:rambler[ \t]+)?(?:up|down)(?:[ \t]+migration\b|[ \t=-]*$)|!(?:ups|downs)\b|create above \/ drop below\b|@undo\b)/gim;
/** the table a `CREATE POLICY ... ON <table>` targets, and the one a `CREATE INDEX` does, with its columns. */
const ON = new RegExp(String.raw`\bon\s+(?:only\s+)?${NAME}`, "id");
const POLICY_ON = new RegExp(String.raw`\bcreate\s+policy\b[\s\S]*?${ON.source}`, "id");
const ON_COLUMNS = new RegExp(String.raw`${ON.source}\s*(?:using\s+\w+\s*)?\(([^)]*)\)`, "id");

/** the name that a table has after `ALTER TABLE <from> RENAME TO` or `SET SCHEMA`, as SQL can write it. */
function movedTo(st: Statement, from: string): string {
  const m = MOVED.exec(st.sql);
  const [start, end] = m?.indices?.[2] ?? [0, 0];
  const word = st.source.slice(start, end);
  const dot = from.replace(/"[^"]*"/g, (quoted) => "x".repeat(quoted.length)).lastIndexOf(".");
  return m?.[1] ? `${word}.${from.slice(dot + 1)}` : `${from.slice(0, dot)}.${word}`;
}

/** detect a bare auth.uid()/auth.jwt()/auth.role() or current_setting() NOT wrapped in a subselect. */
function hasUnwrappedAuth(sql: string): boolean {
  // strip every `( select ... auth.uid() ... )` wrapped occurrence, then see if any bare call remains.
  // A call after FROM is a condition of a table lookup, not a wrapped call, so it stays.
  const withoutWrapped = sql.replace(/\(\s*select\b(?:(?!\bfrom\b)[^)])*?auth\.\w+\s*\([^)]*\)[^)]*\)/gi, " ");
  const withoutWrappedSetting = withoutWrapped.replace(
    /\(\s*select\b(?:(?!\bfrom\b)[^)])*?current_setting\s*\([^)]*\)[^)]*\)/gi,
    " ",
  );
  return /\bauth\.(uid|jwt|role)\s*\(/i.test(withoutWrappedSetting) ||
    /\bcurrent_setting\s*\(/i.test(withoutWrappedSetting);
}

/** does the policy compare auth.uid() to a column without a ::text cast (Clerk footgun)? */
function looksLikeClerkCast(sql: string): boolean {
  // an auth.uid() (or wrapped) compared with `=` to an identifier, with no ::text on either side.
  if (!/auth\.uid\s*\(\s*\)/i.test(sql)) return false;
  if (/::\s*text/i.test(sql)) return false; // already cast → fine
  // a comparison `auth.uid() = something` or `something = auth.uid()`
  return /auth\.uid\s*\(\s*\)\s*=\s*[a-z_]/i.test(sql) || /[a-z_]\w*\s*=\s*\(?\s*select?[^=]*auth\.uid/i.test(sql);
}

/** text after the first USING in a policy (where a recursive subquery would live). */
function afterUsing(sql: string): string {
  const m = /\busing\b/i.exec(sql);
  return m ? sql.slice(m.index) : "";
}

/** best-effort: pull column names that appear as RLS predicate filters (`<col> = ...`). */
function predicateColumns(policies: readonly Statement[]): Set<string> {
  const cols = new Set<string>();
  for (const p of policies) {
    const body = afterUsing(p.sql);
    // patterns like `tenant_id = (select auth.uid())` or `org_id = ...`
    const re = /\b([a-z_][a-z0-9_]*)\s*=\s*\(?\s*select|\b([a-z_][a-z0-9_]*)\s*=\s*auth\./gi;
    let m: RegExpExecArray | null;
    while ((m = re.exec(body)) !== null) {
      const col = m[1] ?? m[2];
      if (col && !["select", "auth"].includes(col.toLowerCase())) cols.add(col.toLowerCase());
    }
  }
  return cols;
}

/** {table, cols} from a CREATE INDEX ... ON <table> (col, col). */
function indexTarget(st: Statement): { table: string; cols: string[] } {
  const m = ON_COLUMNS.exec(st.sql);
  if (!m) return { table: "", cols: [] };
  const table = nameAt(st, m);
  const cols = m[2]
    .split(",")
    .map((c) => c.trim().replace(/"/g, "").split(/\s+/)[0].toLowerCase())
    .filter((c) => c.length > 0);
  return { table, cols };
}
