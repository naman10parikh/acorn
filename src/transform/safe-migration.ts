// src/transform/safe-migration.ts — `acorn migration safe`: rewrite unsafe DDL into the safe form.
//
// The load-bearing transform (golden task G5, SCENARIO #4 — the 84M-row CHECK that locked for 4h12m;
// the NOT VALID/VALIDATE two-step did it in 42min/$0). Deterministic text rewrite, NO LLM. Applies:
//   • inject `SET lock_timeout = '3s';` at the top (P14, OPINIONS §Migrations)
//   • bare ADD CONSTRAINT CHECK / ADD FK          → `... NOT VALID;` + a follow-up `VALIDATE CONSTRAINT`
//   • SET NOT NULL                                → a `CHECK (col IS NOT NULL) NOT VALID` → `VALIDATE` → `SET NOT NULL`
//   • CREATE INDEX                                → `CREATE INDEX CONCURRENTLY`
//   • bare RENAME COLUMN                          → an expand→backfill→contract scaffold (commented)
//
// [EXPERTISE-MAP §3d, SCENARIO #4/#5]

import { ADD_FOREIGN_KEY, ADD_INDEXED, CHANGE_TYPE, CREATE_INDEX, RENAME_COLUMN, SETS_LOCK_TIMEOUT, SET_NOT_NULL, followLockTimeout, lintMigration } from "../lint/migration.js";
import { DO_BODY, NAME, splitStatements, stripNoise, type Statement } from "../lint/sql-util.js";

const LOCK_TIMEOUT_STMT = "SET lock_timeout = '3s';";
const ADD_CHECK = new RegExp(String.raw`\badd\s+(?:constraint\s+${NAME}\s+)?check\b`, "i");

export interface SafeRewrite {
  /** the rewritten SQL script (ready to review → apply on a branch) */
  readonly sql: string;
  /** human-readable notes on what was changed and why (one line per change) */
  readonly notes: readonly string[];
}

export function safeMigration(input: string): SafeRewrite {
  const statements = splitStatements(input);
  const notes: string[] = [];
  const out: string[] = [];

  const timeoutAfter = followLockTimeout();
  const turnOn = (): void => {
    out.push(`${LOCK_TIMEOUT_STMT}  -- acorn: fail fast, never queue behind a long query (P14)`);
    notes.push("Injected SET lock_timeout='3s' (P14 — a waiting AccessExclusive lock freezes the whole table).");
    timeoutAfter(splitStatements(LOCK_TIMEOUT_STMT)[0]);
  };
  if (!statements.some((st) => SETS_LOCK_TIMEOUT.test(st.sql))) turnOn();

  for (const st of statements) {
    // The script's own setting can come too late, or turn the timeout off: pg_dump writes `SET lock_timeout = 0` at the top.
    if (!timeoutAfter(st) && /^(?:alter|create|do|drop|truncate|reindex|cluster|lock)\b/i.test(st.sql)) turnOn();
    // A DO block is a program: its statements stay as they are, so say which of them the lint still flags.
    const held = DO_BODY.test(st.source) ? lintMigration(st.raw).violations.filter((v) => v.rule === "EXECUTE" || (v.severity === "error" && v.rule !== "P14")) : [];
    if (held.length > 0) {
      const flagged = [...new Set(held.map((v) => v.rule))].join(", ");
      out.push(`-- acorn: NOT rewritten, because it is in a DO block (${flagged}). Move the flagged statement out of the block, then run this again.`);
      notes.push(`A DO block was left as it is, and it still holds what the lint flags (${flagged}). Move that statement out of the block.`);
    }
    out.push(rewriteStatement(st, notes));
  }

  return { sql: out.join("\n"), notes };
}

function rewriteStatement(st: Statement, notes: string[]): string {
  // Strip leading full-line `--` comments and the trailing `;` from the raw slice. A statement's raw text
  // can carry preceding comment lines (splitStatements anchors on the `;`), and a stray `ADD CONSTRAINT
  // CHECK …` inside such a comment would otherwise hijack the name/target regexes below (parsing the
  // comment instead of the DDL) AND fold the comment into the emitted `… NOT VALID;` as malformed SQL.
  const body = stripLeadingComments(st.raw).replace(/;?\s*$/, "");
  // A closing `-- note` would swallow whatever is appended below, so end its line first.
  const raw = stripNoise(`${body};`).endsWith(";") ? body : `${body}\n`;
  const s = st.sql;

  // Several actions in one ALTER TABLE → one statement per action: the rewrites below handle one action each.
  if (ADD_CHECK.test(s) || ADD_FOREIGN_KEY.test(s) || SET_NOT_NULL.test(s)) {
    const actions = alterActions(raw);
    if (actions.length > 1) {
      return actions.map((a) => rewriteStatement({ sql: stripNoise(a), source: a, raw: a, line: st.line }, notes)).join("\n");
    }
  }

  // CREATE INDEX → CREATE INDEX CONCURRENTLY (P12)
  if (CREATE_INDEX.test(s)) {
    const fixed = raw.replace(/\bcreate\s+(unique\s+)?index\b/i, (_m, uniq) =>
      `CREATE ${uniq ? "UNIQUE " : ""}INDEX CONCURRENTLY`,
    );
    notes.push("CREATE INDEX → CONCURRENTLY (P12). Note: cannot run inside a txn block; on failure DROP the INVALID index and retry.");
    return `${fixed};`;
  }

  // ADD ... UNIQUE, PRIMARY KEY or EXCLUDE: the index needs a name and a check that the values are unique, so only say it (P12)
  if (ADD_INDEXED.test(s)) {
    notes.push("ADD UNIQUE, PRIMARY KEY or EXCLUDE left as it is (P12): on a table that holds rows, CREATE UNIQUE INDEX CONCURRENTLY first, then ADD CONSTRAINT ... USING INDEX. An EXCLUDE has no such way.");
    return `${raw};  -- acorn (P12): builds its index under AccessExclusive; see the note`;
  }

  // ADD CONSTRAINT ... CHECK (not already NOT VALID) → NOT VALID + VALIDATE (P10)
  if (/\badd\s+constraint\b/i.test(s) && /\bcheck\b/i.test(s) && !/\bnot\s+valid\b/i.test(s)) {
    const name = constraintName(raw);
    const table = alterTarget(raw);
    notes.push(`ADD CONSTRAINT CHECK split into NOT VALID + VALIDATE (P10/G5 — the 84M-row outage maker).`);
    return `${raw} NOT VALID;\nALTER TABLE ${table} VALIDATE CONSTRAINT ${name};  -- acorn: weaker ShareUpdateExclusive, reads/writes continue`;
  }

  // ADD CHECK with no name → NOT VALID; Postgres picks the name, so the VALIDATE is left to the reader (P10)
  if (/\badd\s+check\s*\(/i.test(s) && !/\bnot\s+valid\b/i.test(s)) {
    notes.push("ADD CHECK made NOT VALID (P10). It has no name: look it up, then VALIDATE CONSTRAINT <name> in a separate statement.");
    return `${raw} NOT VALID;  -- acorn: then VALIDATE CONSTRAINT <name> in a separate statement`;
  }

  // ADD FOREIGN KEY → NOT VALID + VALIDATE (P10)
  if (ADD_FOREIGN_KEY.test(s) && !/\bnot\s+valid\b/i.test(s)) {
    const name = /\badd\s+constraint\b/i.test(s) ? constraintName(raw) : "";
    const table = alterTarget(raw);
    notes.push("ADD FOREIGN KEY split into NOT VALID + VALIDATE (P10).");
    if (name) {
      return `${raw} NOT VALID;\nALTER TABLE ${table} VALIDATE CONSTRAINT ${name};  -- acorn: validate without the AccessExclusive scan`;
    }
    return `${raw} NOT VALID;  -- acorn: then VALIDATE CONSTRAINT <name> in a separate statement`;
  }

  // SET NOT NULL → CHECK NOT VALID → VALIDATE → SET NOT NULL (P10, PG12+ skips the scan)
  if (SET_NOT_NULL.test(s)) {
    const table = alterTarget(raw);
    const col = columnFromSetNotNull(raw);
    const name = `${stripSchema(table)}_${col.replace(/"/g, "")}_not_null`;
    const cname = /^\w+$/.test(name) ? name : `"${name}"`;
    notes.push(`SET NOT NULL rewritten as CHECK NOT VALID → VALIDATE → SET NOT NULL (P10 — PG12+ then skips the table scan).`);
    return [
      `ALTER TABLE ${table} ADD CONSTRAINT ${cname} CHECK (${col} IS NOT NULL) NOT VALID;`,
      `ALTER TABLE ${table} VALIDATE CONSTRAINT ${cname};`,
      `${raw};  -- acorn: PG12+ uses the validated CHECK, skips the AccessExclusive scan`,
    ].join("\n");
  }

  // ALTER COLUMN TYPE → an expand/contract scaffold (cannot be auto-rewritten safely; emit the plan) (P11)
  // TYPE must follow the column name: a column that is itself named `type` is not a type change.
  if (CHANGE_TYPE.test(s)) {
    const table = alterTarget(raw);
    notes.push("ALTER COLUMN TYPE replaced with an expand/contract scaffold (P11 — a bare type change rewrites the table under AccessExclusive).");
    return [
      `-- acorn (P11): a bare 'ALTER COLUMN ... TYPE' rewrites ${table} under AccessExclusive. Do this instead:`,
      `--   1. ADD COLUMN <new> <newtype>;`,
      `--   2. backfill in batches: UPDATE ${table} SET <new> = <old>::<newtype> WHERE id BETWEEN ...;`,
      `--   3. dual-write <new> from the app; switch reads to <new>;`,
      `--   4. DROP COLUMN <old>; rename <new> → <old> a release later.`,
      `-- original (do NOT ship as-is): ${raw.replace(/\n/g, "\n-- ")};`,
    ].join("\n");
  }

  // RENAME COLUMN → expand→backfill→contract scaffold (P13)
  if (RENAME_COLUMN.test(s)) {
    const { table, from, to } = renameParts(raw);
    notes.push("RENAME COLUMN replaced with an expand→backfill→contract scaffold (P13 — a bare rename breaks the running old app version).");
    return [
      `-- acorn (P13): a bare RENAME breaks the still-running old app version. Expand→backfill→contract:`,
      `ALTER TABLE ${table} ADD COLUMN ${to} <type>;  -- step 1: expand (new column)`,
      `UPDATE ${table} SET ${to} = ${from};            -- step 2: backfill`,
      `-- step 3: dual-write ${to} from the app, switch reads to ${to}`,
      `-- step 4 (a release LATER): ALTER TABLE ${table} DROP COLUMN ${from};`,
      `-- original (do NOT ship as-is): ${raw.replace(/\n/g, "\n-- ")};`,
    ].join("\n");
  }

  // nothing to rewrite — pass through verbatim.
  return `${raw};`;
}

// ── parse helpers (best-effort, deterministic) ────────────────────────────────

/** Drop leading whitespace-only and full-line `-- …` comment lines from a raw statement slice. */
function stripLeadingComments(raw: string): string {
  const lines = raw.split("\n");
  let i = 0;
  while (i < lines.length) {
    const t = lines[i].trim();
    if (t.length === 0 || t.startsWith("--")) i++;
    else break;
  }
  return lines.slice(i).join("\n");
}

/** Split `ALTER TABLE t a, b` into `ALTER TABLE t a` and `ALTER TABLE t b` (top-level commas only). */
function alterActions(raw: string): string[] {
  const head = new RegExp(String.raw`^\s*${ALTER_TABLE}`, "i").exec(raw)?.[0];
  if (!head) return [raw];
  const code = stripNoise(raw); // same length as raw, with comments and strings blanked
  const actions: string[] = [];
  let depth = 0;
  let from = head.length;
  for (let i = from; i <= code.length; i++) {
    const c = code[i];
    if (c === "(" || c === "[") depth++;
    else if (c === ")" || c === "]") depth--;
    else if (i === code.length || (c === "," && depth === 0)) {
      actions.push(`${head.trim()} ${raw.slice(from, i).trim()}`);
      from = i + 1;
    }
  }
  return actions;
}

const ALTER_TABLE = String.raw`\balter\s+table\s+(?:if\s+exists\s+)?(?:only\s+)?${NAME}`;

function alterTarget(sql: string): string {
  const m = new RegExp(ALTER_TABLE, "i").exec(sql);
  return m ? m[1] : "<table>";
}

function stripSchema(t: string): string {
  return t.replace(/"/g, "").replace(/^[a-z0-9_]+\./i, "");
}

function constraintName(sql: string): string {
  const m = new RegExp(String.raw`\badd\s+constraint\s+${NAME}`, "i").exec(sql);
  return m ? m[1] : "<constraint>";
}

function columnFromSetNotNull(sql: string): string {
  const m = SET_NOT_NULL.exec(sql);
  return m ? m[1] : "<col>"; // keep the quotes: Postgres folds an unquoted name to lower case
}

function renameParts(sql: string): { table: string; from: string; to: string } {
  const table = alterTarget(sql);
  const m = new RegExp(String.raw`\brename\s+(?:column\s+)?${NAME}\s+to\s+${NAME}`, "i").exec(sql);
  return {
    table,
    from: m ? m[1] : "<old>", // keep the quotes, as in columnFromSetNotNull
    to: m ? m[2] : "<new>",
  };
}
