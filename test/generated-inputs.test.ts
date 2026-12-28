// test/generated-inputs.test.ts: rules that must hold for every input, each tried on 1000 generated ones or more. The seeds
// are fixed, so a failure repeats and prints its input: fix the code, then keep that input as a plain example test.

import { it, expect, vi } from "vitest";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { rlsCommand } from "../src/commands/rls.js";
import { prodGuard } from "../src/sandbox/provision.js";
import { lintRls } from "../src/lint/rls.js";
import { lintMigration } from "../src/lint/migration.js";
import { safeMigration } from "../src/transform/safe-migration.js";

/** A small seeded random generator (mulberry32). */
function seeded(seed: number): { int: (n: number) => number; pick: <T>(list: readonly T[]) => T } {
  const int = (n: number): number => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return Math.floor((((t ^ (t >>> 14)) >>> 0) / 2 ** 32) * n);
  };
  return { int, pick: (list) => list[int(list.length)] };
}

/** Try a rule on 1000 inputs. It returns the input that broke it, or null. The first five are printed. */
function always(rule: () => string | null): void {
  expect(Array.from({ length: 1000 }, rule).filter((input) => input !== null).slice(0, 5)).toEqual([]);
}

it("prodGuard lets acorn write only when every host psql would open is this machine or a branch, and never to production", () => {
  const { int, pick } = seeded(1);
  // A user, password or database name says nothing about the host, even when it looks local or like a branch.
  const word = () => pick(["", "app", "données", "база", "🦔", "x".repeat(999), "localhost", "my-branch", "preview", "app-dev", "br-1", "neon.tech", "%40%2F"]);
  const near = () => pick(["localhost", "127.0.0.1", "[::1]", `ep-${int(1e6)}-branch-${int(9)}.us-east-2.aws.neon.tech`, `db.preview-${int(1e6)}.supabase.co`]);
  const far = () => pick([`10.0.0.${int(255)}`, "ep-cool-bird-123456.us-east-2.aws.neon.tech", "db.abcdefgh.supabase.co", "aws-0-us-east-1.pooler.supabase.com",
    `${pick(["db", "branch", "br-1", "preview", "localhost"])}.${pick(["acme.com", "neon.tech.acme.com", "supabase.co.acme.com", "mysupabase.com"])}`]);
  always(() => {
    const login = `${pick(["postgres", "postgresql"])}://${word()}${pick(["", ".abcdefgh"])}:${word()}@`;
    const rest = `/${word()}?application_name=${word()}`;
    const [ok, other] = [near(), far()];
    const allowed = [
      login + other + pick(["", ":5432", ":0", ":-1", ":5.5", ":1e99", ":NaN"]) + rest,
      login + (int(2) ? [ok, other] : [other, ok]).join(pick([",", "%2C"])) + rest, // psql tries both hosts
      `${login}${ok}:5432${rest}&${pick(["host=", " host=", "host =", "h%6Fst=", "hostaddr=", "service="])}${other}`, // replaces the host
      `application_name=${login}${ok}:5432/ host=${other} dbname=app`, // not a URL: psql reads key=value pairs
      `${login}${ok}:5432/${word()}${pick(["-", "_", ".", "%2D", "1"])}${pick(["prod", "PRD", "Production", "p%72od"])}${pick(["", "2", "-eu", "db"])}`, // names production
    ].find((address) => prodGuard(address, { devOverride: false }).allowed);
    if (allowed) return `allowed: ${allowed}`;
    return prodGuard(`${login}${ok}:5432${rest}`, { devOverride: false }).allowed ? null : `refused: ${login}${ok}:5432${rest}`;
  });
});

it("lintRls names every public table a script leaves without RLS or shows in full to users, and no other", () => {
  const { int, pick } = seeded(2);
  const text = (parts: string[]) => Array.from({ length: 1 + int(9) }, () => pick(parts)).join("");
  // A table: the name Postgres gives it, and a way to write it. Without quotes, upper and lower case are the same.
  const table = (): { name: string; sql: () => string } => {
    const plain = pick(["t", "_", "é", "ю", "表"]) + text(["a", "z", "_", "7", "$", "é", "ю", "表"]);
    if (int(2)) return { name: plain, sql: () => pick([plain, plain.replace(/[a-z]/g, (c) => c.toUpperCase())]) };
    const name = text(["a", "Z", " ", "-", ".", ";", "'", '"', "(", ",", "é", "表", "🦔", "create table ", "public"]);
    return { name, sql: () => `"${name.replace(/"/g, '""')}"` };
  };
  // SQL that Postgres does not run: comments (one can hold another), strings and the body of a function that nobody calls.
  const unread = (sql: string) => pick([`-- ${sql}\n`, `/* ${sql} */`, `/* off /* for now */ ${sql} */`, `CREATE FUNCTION f() RETURNS void LANGUAGE plpgsql AS $x$ BEGIN ${sql} END $x$;`,
    `SELECT '${sql.replace(/'/g, "''")}';`, `SELECT E'it\\'s ${sql.replace(/'/g, "''")}';`]);
  always(() => {
    const rlsOn = new Map<string, boolean>(); // the tables there are, and whether RLS is on
    const tables = [table(), table()];
    let sql = "";
    for (let steps = int(int(50) ? 7 : 40); steps > 0; steps--) {
      const { name, sql: write } = pick(tables);
      const at = pick(["", "public.", '"public".', "PUBLIC."]) + write();
      const turn = pick(["ENABLE", "disable"]);
      const alter = `ALTER TABLE ${pick(["", "ONLY ", "if exists "])}${at} ${turn} ROW LEVEL SECURITY;`;
      const create = rlsOn.has(name) ? "create table if not exists" : pick(["CREATE TABLE", "create\nunlogged table"]);
      const step = int(4);
      sql += [unread(`${alter} CREATE TABLE ghost (id int);`), alter, `DROP TABLE ${pick(["", "IF EXISTS "])}${at};`, `${create} ${at} (id uuid);`][step];
      if (step === 1) rlsOn.set(name, turn === "ENABLE");
      if (step === 2) rlsOn.delete(name);
      if (step === 3) rlsOn.set(name, rlsOn.get(name) ?? false);
    }
    const shown = [...rlsOn.keys()].filter((name) => {
      const to = pick(["", "TO public ", "TO authenticated, service_role ", "TO service_role, anon ", "TO service_role ", 'TO "service_role" ']);
      sql += `CREATE POLICY ${pick(["service_role", '"for service_role"'])} ON ${tables.find((t) => t.name === name)?.sql()} ${to}USING (true);`;
      return !/^TO "?service_role"? $/.test(to);
    });
    if (int(4) === 0) sql = sql.replace(/;$/, ""); // the last statement needs no semicolon
    const found = lintRls(sql).violations;
    const named = (rule: string) => [...new Set(found.filter((v) => v.rule === rule).map((v) => v.table))].sort();
    const expected = JSON.stringify({ P1: [...rlsOn.keys()].filter((name) => !rlsOn.get(name)).sort(), P9: shown.sort() });
    return JSON.stringify({ P1: named("P1"), P9: named("P9") }) === expected ? null : `${expected} expected for: ${sql}`;
  });
});

it("rls lint on a folder names every table that its files, run in order, leave without RLS, and no other", () => {
  const { int, pick } = seeded(4);
  const NAMES = ["a", "b", "Order Items"];
  type Table = { schema: string; name: string };
  const key = ({ schema, name }: Table) => (schema === "public" ? name : `${schema}.${name}`);
  const quoted = (name: string) => (/^\w+$/.test(name) ? pick([name, name.toUpperCase(), `"${name}"`]) : `"${name}"`);
  const written = ({ schema, name }: Table) => pick(schema === "public" ? ["", "public.", '"public".'] : ["private.", "PRIVATE."]) + quoted(name);
  // One statement that Postgres accepts now. It keeps `rls`, the tables there are and whether RLS is on, in step.
  const step = (rls: Map<string, boolean>): string => {
    const table = { schema: pick(["public", "public", "private"]), name: pick(NAMES) };
    const [at, on, other] = [written(table), rls.get(key(table)), { schema: table.schema, name: pick(NAMES) }];
    if (on === undefined) {
      if (int(4) === 0) return `DROP TABLE IF EXISTS ${at}`;
      rls.set(key(table), false);
      return pick([`CREATE TABLE ${at} (id int)`, `create table if not exists ${at} (id int)`, `CREATE UNLOGGED TABLE ${at} AS SELECT 1 AS id`,
        `SELECT 1 AS id INTO ${at}`, `WITH s AS (INSERT INTO log VALUES (1) RETURNING id) SELECT id INTO TABLE ${at} FROM s`]);
    }
    const turn = (): string => {
      const to = int(3) > 0;
      rls.set(key(table), to);
      return `ALTER TABLE ${pick(["", "IF EXISTS ", "ONLY "])}${at} ${to ? "ENABLE" : "disable"} ROW LEVEL SECURITY`;
    };
    const drop = (): string => {
      rls.delete(key(table));
      rls.delete(key(other));
      return `DROP TABLE IF EXISTS ${(int(2) ? [at, written(other)] : [written(other), at]).join(", ")}${pick(["", " CASCADE"])}`;
    };
    const move = (): string => {
      const to = int(2) ? other : { schema: table.schema === "public" ? "private" : "public", name: table.name };
      if (rls.has(key(to))) return `create table if not exists ${at} (id int)`;
      rls.set(key(to), on);
      rls.delete(key(table));
      return `ALTER TABLE ${at} ${to === other ? `RENAME TO ${quoted(to.name)}` : `SET SCHEMA ${to.schema}`}`;
    };
    return pick([turn, turn, drop, move])();
  };
  const block = (sql: string) => pick([`DO $$ BEGIN ${sql}; END $$`,
    `DO $do$\nDECLARE n int;\nBEGIN\n  SELECT count(*) INTO n FROM log;\n  IF n >= 0 THEN\n    ${sql};\n  END IF;\nEND $do$ LANGUAGE plpgsql`]);
  const undo = () => `${pick(["DROP TABLE", "drop table if exists"])} ${NAMES.map((name) => `"${name}"`).join(", ")};\nALTER TABLE a ${pick(["ENABLE", "DISABLE"])} ROW LEVEL SECURITY`;

  const dir = mkdtempSync(join(tmpdir(), "acorn-folder-"));
  const savedExit = process.exitCode;
  let out = "";
  vi.spyOn(process.stdout, "write").mockImplementation((chunk) => Boolean((out += String(chunk))));
  try {
    always(() => {
      const rls = new Map<string, boolean>();
      const files = Array.from({ length: 1 + int(4) }, () => {
        const up = Array.from({ length: int(4) }, () => step(rls)).map((sql) => (int(3) || /\binto\b/i.test(sql) ? sql : block(sql))).join(";\n") + pick(["", ";\n"]);
        const [head, foot] = pick([["-- +goose Up", "-- +goose Down"], ["-- migrate:up", "-- migrate:down"]]);
        return int(3) ? up : `${head}\n${up};\n\n${foot}\n${undo()};\n`;
      });
      for (const old of readdirSync(dir)) rmSync(join(dir, old));
      files.forEach((sql, i) => writeFileSync(join(dir, `000${i}.sql`), sql));
      out = "";
      rlsCommand().parse(["lint", dir, "--json"], { from: "user" });
      const named = (JSON.parse(out) as { violations: { rule: string; table: string }[] }).violations.filter((v) => v.rule === "P1").map((v) => v.table);
      const open = [...rls.keys()].filter((table) => !rls.get(table));
      return JSON.stringify(named.sort()) === JSON.stringify(open.sort()) ? null : `${JSON.stringify(open)} expected, not ${JSON.stringify(named)}, for:\n${files.join("\n-- next file\n")}`;
    });
  } finally {
    vi.restoreAllMocks();
    process.exitCode = savedExit;
    rmSync(dir, { recursive: true, force: true });
  }
});

it("the migration lint fails every change that locks a table for long, in a DO block too, and passes what migration safe makes of it", () => {
  const { int, pick } = seeded(3);
  const column = () => pick(["amount", "type", "index", '"Email Address"', '"userId"', "été", "数量", "check_in"]);
  const table = () => pick(["orders", "public.orders", '"Order Details"', 'public."user-profiles"', "заказы", "type"]);
  const name = () => pick(["", "CONSTRAINT c1 ", 'CONSTRAINT "not valid" ', "constraint правило "]);
  const long = () => pick([`ADD ${name()}CHECK (${column()} > 0)`, `add ${name()}foreign key (${column()}) references users (id)`,
    `ALTER ${pick(["", "COLUMN "])}${column()} SET NOT NULL`, `alter ${pick(["", "column\n"])}${column()} ${pick(["", "set data "])}type bigint`]);
  const quick = () => pick([`ADD COLUMN ${column()} int`, `ALTER ${pick(["", "COLUMN "])}${column()} SET DEFAULT 0`, "ADD CONSTRAINT c2 CHECK (a > 0) NOT VALID", "VALIDATE CONSTRAINT c2"]);
  const other = () => pick(["SET lock_timeout = 0", "SET lock_timeout TO '0ms'", "SET lock_timeout TO DEFAULT", "SET lock_timeout = '3s'", "SET client_encoding = 'UTF8'",
    "RESET lock_timeout", "SET LOCAL lock_timeout = '3s'", "ALTER ROLE app SET lock_timeout = '3s'",
    "CREATE TABLE q (id int, index int, type text)", "INSERT INTO log VALUES ('create index i on t (c)')", "CREATE INDEX CONCURRENTLY i2 ON orders (amount)"]);
  const block = (sql: string) => pick([`DO $$ BEGIN ${sql}; EXCEPTION WHEN duplicate_object THEN NULL; END $$`,
    `DO $do$\nBEGIN\n  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'c1') THEN\n    ${sql};\n  END IF;\nEND $do$`]);
  const rules = (statements: string[]) => lintMigration(statements.join(";\n")).violations.map((v) => v.rule).join(" ");
  always(() => {
    let locks = false;
    const script = Array.from({ length: int(int(50) ? 5 : 25) }, () => {
      const isLong = int(3) === 0;
      locks ||= isLong;
      if (isLong && int(3) === 0) return `CREATE ${pick(["", "UNIQUE "])}INDEX ${pick(["", "i1 ", "if not exists i1 "])}ON ${table()} (${column()})`;
      const actions = [isLong ? long() : quick(), quick(), quick()].slice(0, 1 + int(3));
      return `ALTER TABLE ${pick(["", "ONLY ", "IF EXISTS "])}${table()} ${(int(2) ? actions : actions.reverse()).join(",\n  ")}`;
    }).flatMap((statement) => (int(2) ? [other(), statement] : [statement]));
    const safe = safeMigration(script.join(";\n")).sql;
    let timeoutOn = false;
    const unguarded = safe.split("\n").find((line) => {
      timeoutOn = /^SET lock_timeout/.test(line) ? line.includes("3s") : timeoutOn;
      return !timeoutOn && /^(alter table|create (unique )?index)/i.test(line);
    });
    const inBlocks = script.map((statement) => (/^(alter table|create (unique )?index (?!concurrently))/i.test(statement) && int(2) ? block(statement) : statement));
    if (rules(inBlocks) !== rules(script)) return `${rules(script)} expected, not ${rules(inBlocks)}, for: ${inBlocks.join(";\n")}`;
    const held = lintMigration(script.join(";\n")).failed === locks && !lintMigration(safe).failed && !unguarded && !/^(?!--).*<(table|constraint|col)>/m.test(safe);
    return held ? null : `locks: ${locks}, no timeout at: ${unguarded}, for: ${script.join(";\n")}\n=> ${safe}`;
  });
});
