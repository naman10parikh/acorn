// test/lint/migration.test.ts — unit tests for acorn's deterministic migration lint (P10-P15)
// and the `acorn migration safe` rewrite transform.
//
// Each test pins a brain pitfall (brain/KNOWN-PITFALLS.md) + its Postgres lock class to a concrete
// detection or rewrite: the lint must FLAG the outage-makers and pass the correctly-hardened fixture
// clean; the transform must rewrite a bare AccessExclusive op into the NOT VALID / VALIDATE two-step
// (SCENARIO #4 — the 84M-row CHECK that locked prod for 4h12m). Pure SQL-text, no DB, no LLM
// (HARNESS-OVERRIDES §4).

import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { lintMigration, migrationOutageRisks } from "../../src/lint/migration.js";
import { safeMigration } from "../../src/transform/safe-migration.js";

const fixture = (name: string): string => readFileSync(join("test/fixtures", name), "utf8");
const rules = (sql: string): string[] => lintMigration(sql).violations.map((v) => v.rule);

describe("lintMigration — P12: a constraint that builds an index under AccessExclusive", () => {
  const on = "SET lock_timeout = '3s';\n";
  it.each([
    "ALTER TABLE users ADD CONSTRAINT users_email UNIQUE (email);", "ALTER TABLE users ADD UNIQUE (email);", 'ALTER TABLE "users" ADD PRIMARY KEY (id);',
    "ALTER TABLE rooms ADD CONSTRAINT no_overlap EXCLUDE USING gist (room WITH =, during WITH &&);",
    "ALTER TABLE users ADD COLUMN x int, ADD CONSTRAINT u UNIQUE (x) USING INDEX TABLESPACE fast;",
    "DO $$ BEGIN ALTER TABLE users ADD CONSTRAINT u UNIQUE (email); END $$;",
  ])("flags %s", (sql) => {
    expect(rules(on + sql)).toEqual(["P12"]);
    expect(safeMigration(on + sql).notes.join()).toMatch(/P12/);
  });

  it.each([
    "ALTER TABLE users ADD CONSTRAINT users_email UNIQUE USING INDEX users_email_idx;", "ALTER TABLE users ADD CONSTRAINT users_pkey PRIMARY KEY USING INDEX users_pkey_idx;",
    "CREATE TABLE users (id int);\nALTER TABLE ONLY users ADD CONSTRAINT users_pkey PRIMARY KEY (id);", // as pg_dump writes it: the table is empty
    "ALTER TABLE users ADD COLUMN unique_id int;", "ALTER TABLE users DROP CONSTRAINT users_email;", "-- ADD UNIQUE (email)\nSELECT 1;",
  ])("passes %s", (sql) => {
    expect(rules(on + sql)).toEqual([]);
  });
});

describe("lintMigration — P10: bare ADD CONSTRAINT CHECK validates under AccessExclusive (SCENARIO #4)", () => {
  it("flags a bare ADD CONSTRAINT CHECK as an error", () => {
    const result = lintMigration(fixture("bare-check.sql"));
    expect(result.failed).toBe(true);
    const p10 = result.violations.find((v) => v.rule === "P10");
    expect(p10).toBeDefined();
    expect(p10?.severity).toBe("error");
    expect(p10?.message).toMatch(/NOT VALID/i);
  });

  it("flags a bare SET NOT NULL as a P10 error", () => {
    const sql = `ALTER TABLE public.users ALTER COLUMN phone SET NOT NULL;`;
    expect(rules(sql)).toContain("P10");
  });

  it("flags a bare ADD FOREIGN KEY as a P10 error", () => {
    const sql = `ALTER TABLE public.orders ADD CONSTRAINT orders_user_fk FOREIGN KEY (user_id) REFERENCES public.users(id);`;
    expect(rules(sql)).toContain("P10");
  });

  it("flags a bare ADD FOREIGN KEY with a quoted constraint name", () => {
    const sql = `ALTER TABLE "orders" ADD CONSTRAINT "orders_user_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id");`;
    expect(rules(sql)).toEqual(["P10", "P14"]);
  });

  it("flags a CHECK added without a constraint name", () => {
    const sql = `SET lock_timeout = '3s';\nALTER TABLE public.orders ADD CHECK (amount > 0);`;
    expect(rules(sql)).toEqual(["P10"]);
  });

  it("flags a bare constraint that shares its ALTER TABLE with a NOT VALID one", () => {
    const first = `SET lock_timeout = '3s';\nALTER TABLE public.orders ADD CONSTRAINT a CHECK (x > 0) NOT VALID,`;
    expect(rules(`${first} ADD CONSTRAINT b CHECK (y > 0);`)).toEqual(["P10"]);
    expect(rules(`${first} ADD CONSTRAINT f FOREIGN KEY (user_id) REFERENCES public.users(id);`)).toEqual(["P10"]);
    expect(rules(`${first} ADD CONSTRAINT b CHECK (y > 0) NOT VALID;`)).toEqual([]);
  });

  it("does NOT flag P10 when the constraint is added NOT VALID", () => {
    const sql = `SET lock_timeout = '3s';\nALTER TABLE public.orders ADD CONSTRAINT c CHECK (amount > 0) NOT VALID;`;
    expect(rules(sql)).not.toContain("P10");
  });
});

describe("lintMigration — P11: ALTER COLUMN TYPE rewrites the table under AccessExclusive", () => {
  it("flags an in-place type change as an error", () => {
    const sql = `SET lock_timeout = '3s';\nALTER TABLE public.orders ALTER COLUMN amount TYPE numeric(12,2);`;
    const p11 = lintMigration(sql).violations.find((v) => v.rule === "P11");
    expect(p11).toBeDefined();
    expect(p11?.severity).toBe("error");
    expect(p11?.message).toMatch(/expand\/contract|rewrite/i);
  });
});

describe("lintMigration — P12: CREATE INDEX without CONCURRENTLY blocks writes", () => {
  it("flags a plain CREATE INDEX", () => {
    const sql = `SET lock_timeout = '3s';\nCREATE INDEX orders_customer_idx ON public.orders (customer_id);`;
    const p12 = lintMigration(sql).violations.find((v) => v.rule === "P12");
    expect(p12).toBeDefined();
    expect(p12?.message).toMatch(/CONCURRENTLY/i);
  });

  it("does NOT flag P12 when CONCURRENTLY is present", () => {
    const sql = `CREATE INDEX CONCURRENTLY orders_customer_idx ON public.orders (customer_id);`;
    expect(rules(sql)).not.toContain("P12");
  });
});

describe("lintMigration — P13: bare RENAME / DROP breaks the running old app version", () => {
  it("warns on a bare RENAME COLUMN", () => {
    const sql = `ALTER TABLE public.users RENAME COLUMN full_name TO display_name;`;
    const p13 = lintMigration(sql).violations.find((v) => v.rule === "P13");
    expect(p13).toBeDefined();
    expect(p13?.severity).toBe("warning");
  });

  it("warns on a bare DROP COLUMN", () => {
    const sql = `ALTER TABLE public.users DROP COLUMN legacy_flag;`;
    expect(rules(sql)).toContain("P13");
  });

  it("warns without the word COLUMN too, and not on a constraint, a default or an enum value", () => {
    const on = "SET lock_timeout = '3s';\n";
    for (const ddl of [
      "ALTER TABLE users RENAME full_name TO display_name;",
      `ALTER TABLE ONLY users RENAME "Full Name" TO full_name;`,
      "ALTER TABLE users DROP legacy_flag;",
      "ALTER TABLE IF EXISTS users DROP IF EXISTS legacy_flag CASCADE;",
      "ALTER TABLE users ALTER COLUMN a DROP DEFAULT, DROP b;",
    ]) expect(rules(on + ddl), ddl).toEqual(["P13"]);
    for (const ddl of [
      "ALTER TABLE users RENAME CONSTRAINT a TO b;",
      "ALTER TABLE users DROP CONSTRAINT a;",
      "ALTER TABLE users DROP CONSTRAINT IF EXISTS a;",
      "ALTER TABLE users ALTER COLUMN a DROP DEFAULT;",
      "ALTER TABLE users ALTER a DROP NOT NULL;",
      "ALTER TYPE mood RENAME VALUE 'sad' TO 'blue';",
    ]) expect(rules(on + ddl), ddl).toEqual([]);
  });

  it("rewrites a rename without the word COLUMN, and leaves the rename of a constraint", () => {
    expect(safeMigration("ALTER TABLE users RENAME full_name TO display_name;").sql).toContain("UPDATE users SET display_name = full_name;");
    expect(safeMigration("ALTER TABLE users RENAME CONSTRAINT a TO b;").sql).toContain("\nALTER TABLE users RENAME CONSTRAINT a TO b;");
  });
});

describe("lintMigration — P14: a lock-taking migration with no SET lock_timeout", () => {
  it("flags the missing lock_timeout once when the migration does hot DDL", () => {
    const p14 = lintMigration(fixture("bare-check.sql")).violations.filter((v) => v.rule === "P14");
    expect(p14.length).toBe(1);
    expect(p14[0].severity).toBe("error");
    expect(p14[0].message).toMatch(/lock_timeout/i);
  });

  it("flags a lock_timeout that is 0 (off) or set after the DDL", () => {
    const ddl = `ALTER TABLE public.users DROP COLUMN legacy_flag;`;
    expect(rules(`SET lock_timeout = 0;\n${ddl}`)).toContain("P14");
    expect(rules(`SET lock_timeout TO '0s';\n${ddl}`)).toContain("P14");
    expect(rules(`${ddl}\nSET lock_timeout = '3s';`)).toContain("P14");
    expect(rules(`SET lock_timeout = '3s';\n${ddl}\nSET lock_timeout = 0;`)).not.toContain("P14");
  });

  it("does NOT flag P14 when SET lock_timeout is present", () => {
    expect(rules(fixture("safe-migration.sql"))).not.toContain("P14");
  });

  it("counts SET LOCAL and SET SESSION for as long as Postgres keeps them", () => {
    const ddl = "ALTER TABLE public.users DROP COLUMN legacy_flag;";
    const on = "SET LOCAL lock_timeout = '3s';";
    for (const script of [
      `BEGIN; ${on} ${ddl} COMMIT;`,
      `start transaction; set local lock_timeout to '500ms'; ${ddl} END;`,
      `SET SESSION lock_timeout = '3s'; ${ddl}`,
      `SET lock_timeout = '3s'; BEGIN; SET LOCAL lock_timeout = 0; COMMIT; ${ddl}`,
      `BEGIN; ${on} SAVEPOINT a; ROLLBACK TO SAVEPOINT a; ${ddl} COMMIT;`,
      `DO $$ BEGIN ${on} ${ddl} END $$;`,
    ]) {
      expect(rules(script), script).toEqual(["P13"]);
      expect(rules(safeMigration(script).sql), script).toEqual(["P13"]);
    }
    for (const script of [
      `${on} ${ddl}`, // outside a transaction, SET LOCAL does nothing
      `BEGIN; ${on} COMMIT; ${ddl}`,
      `BEGIN; SET LOCAL lock_timeout = 0; ${ddl} COMMIT;`,
      `SET lock_timeout = '3s'; RESET lock_timeout; ${ddl}`,
      `DO $$ BEGIN ${on} END $$; ${ddl}`,
    ]) {
      expect(rules(script), script).toEqual(["P13", "P14"]);
      expect(rules(safeMigration(script).sql), script).toEqual(["P13"]);
    }
  });
});

describe("lintMigration and safeMigration — inputs that broke the rule in test/generated-inputs.test.ts", () => {
  const ON = "SET lock_timeout = '3s';\n";

  it("flags a type change and SET NOT NULL without the word COLUMN", () => {
    expect(rules(`${ON}ALTER TABLE orders ALTER amount TYPE bigint;`)).toEqual(["P11"]);
    expect(rules(`${ON}ALTER TABLE orders ALTER amount SET NOT NULL;`)).toEqual(["P10"]);
  });

  it("flags a foreign key whose constraint name is in another alphabet", () => {
    expect(rules(`${ON}ALTER TABLE orders ADD CONSTRAINT правило FOREIGN KEY (user_id) REFERENCES users (id);`)).toEqual(["P10"]);
  });

  it("does NOT flag a column that is named index or type", () => {
    expect(rules("CREATE TABLE questions (id uuid, index int);")).toEqual([]);
    expect(rules(`${ON}ALTER TABLE orders ALTER COLUMN type SET DEFAULT 'x';`)).toEqual([]);
  });

  it("passes the three safe steps to SET NOT NULL, for the validated column only", () => {
    const { sql } = safeMigration(`ALTER TABLE users ALTER COLUMN "Email Address" SET NOT NULL;`);
    expect(sql).toContain(`VALIDATE CONSTRAINT "users_Email Address_not_null";`);
    expect(rules(sql)).toEqual([]);
    expect(rules(`${sql}\nALTER TABLE users ALTER COLUMN "Phone Numbers" SET NOT NULL;`)).toEqual(["P10"]);
  });

  it("turns the lock timeout on when the script sets it to 0, as pg_dump does, or sets it too late", () => {
    const ddl = "ALTER TABLE users DROP COLUMN legacy_flag;";
    for (const script of [`SET statement_timeout = 0;\nSET lock_timeout = 0;\n${ddl}`, `SET lock_timeout TO DEFAULT;\n${ddl}`, `${ddl}\n${ON}`]) {
      expect(rules(safeMigration(script).sql), script).toEqual(["P13"]);
    }
  });

  it("keeps the names in a rewrite when they need quotes or are in another alphabet", () => {
    expect(safeMigration("ALTER TABLE заказы ADD CONSTRAINT c CHECK (a > 0);").sql).toContain("ALTER TABLE заказы VALIDATE CONSTRAINT c;");
    expect(safeMigration(`ALTER TABLE users RENAME COLUMN "Full Name" TO full_name;`).sql).toContain(`UPDATE users SET full_name = "Full Name";`);
  });
});

describe("lintMigration and safeMigration — a DO block, which Postgres runs like any other statement", () => {
  const body = (sql: string): string => `DO $$ BEGIN\n ${sql}\nEXCEPTION\n WHEN duplicate_object THEN null;\nEND $$;`;
  const foreignKey = `ALTER TABLE "posts" ADD CONSTRAINT "posts_user_fk" FOREIGN KEY ("user_id") REFERENCES "users"("id");`;

  it("flags a bare foreign key in one, on its own line", () => {
    const { violations, failed } = lintMigration(body(foreignKey));
    expect(failed).toBe(true);
    expect(violations.map((v) => [v.rule, v.line])).toEqual([["P10", 2], ["P14", 2]]);
    expect(rules(body(`SET LOCAL lock_timeout = '3s';\n ${foreignKey.replace(";", " NOT VALID;")}`))).toEqual([]);
  });

  it.each([
    ["a psql line above it", (sql: string) => `\\set ON_ERROR_STOP on\n${body(sql)}`],
    ["the language in quotes", (sql: string) => body(sql).replace("DO $$", "DO LANGUAGE 'plpgsql' $$")],
    ["a comment with a quote in it", (sql: string) => body(sql).replace("DO $$", "DO -- only if it isn't there\n$$")],
  ])("reads the block with %s too", (_what, make) => {
    expect(rules(make(foreignKey))).toContain("P10");
  });

  it("says that it did not read SQL that the block builds as text", () => {
    const built = body(`EXECUTE 'ALTER TABLE posts ADD CONSTRAINT posts_user_fk FOREIGN KEY (user_id) REFERENCES users(id)';`);
    expect(rules(built)).toContain("EXECUTE");
    expect(safeMigration(built).notes.join("\n")).toMatch(/EXECUTE/);
    expect(rules(body("CREATE TRIGGER t BEFORE UPDATE ON posts FOR EACH ROW EXECUTE FUNCTION touch();"))).not.toContain("EXECUTE");
  });

  it("does not hang on a line of dashes below a psql line", () => {
    expect(rules(`\\set ON_ERROR_STOP on\n${"-".repeat(200)}\n/* a */ /* b */\nCREATE TABLE t (id int);`)).not.toContain("P10");
  });

  it("migration safe leaves the block as it is, turns the timeout on, and says that the statement is still in it", () => {
    const { sql, notes } = safeMigration(`SET lock_timeout = 0;\n${body(foreignKey)}`);
    expect(sql).toContain(body(foreignKey));
    expect(sql).toMatch(/SET lock_timeout = '3s';.*\n-- acorn: NOT rewritten, because it is in a DO block \(P10\)/);
    expect(notes.join("\n")).toMatch(/still holds what the lint flags \(P10\)/);
    expect(rules(sql)).toEqual(["P10"]);
    expect(safeMigration(body("CREATE TYPE mood AS ENUM ('ok');")).sql).not.toContain("NOT rewritten");
  });

  it("does not take a timeout that is set for a role as one for this script", () => {
    const ddl = "ALTER TABLE public.users DROP COLUMN legacy_flag;";
    expect(rules(`ALTER ROLE app SET lock_timeout = '3s';\n${ddl}`)).toEqual(["P13", "P14"]);
    expect(rules(`\\set ON_ERROR_STOP on\nSET lock_timeout = '3s';\n${ddl}`)).toEqual(["P13"]);
  });
});

describe("lintMigration — the hardened fixture is clean", () => {
  it("finds ZERO error-severity violations on safe-migration.sql", () => {
    const result = lintMigration(fixture("safe-migration.sql"));
    expect(result.violations.filter((v) => v.severity === "error")).toEqual([]);
    expect(result.failed).toBe(false);
  });
});

describe("migrationOutageRisks — surfaces the Postgres lock class for the MCP layer (C1)", () => {
  it("tags the bare CHECK with AccessExclusive", () => {
    const risks = migrationOutageRisks(fixture("bare-check.sql"));
    const p10 = risks.find((r) => r.rule === "P10");
    expect(p10?.lockClass).toBe("AccessExclusive");
  });
});

describe("safeMigration — rewrites a bare CHECK into NOT VALID + VALIDATE (G5, SCENARIO #4)", () => {
  it("injects lock_timeout and splits the constraint into the two-step", () => {
    const { sql } = safeMigration(fixture("bare-check.sql"));
    expect(sql).toMatch(/SET lock_timeout = '3s'/);
    expect(sql).toMatch(/NOT VALID/);
    expect(sql).toMatch(/VALIDATE CONSTRAINT/);
  });

  it("VALIDATEs the REAL constraint name, not a keyword from a preceding comment (regression)", () => {
    // bare-check.sql opens with a comment containing the words "ADD CONSTRAINT CHECK". The parse must
    // skip the comment and pick the actual constraint `orders_amount_positive`, never `CHECK`.
    const { sql } = safeMigration(fixture("bare-check.sql"));
    expect(sql).toContain("VALIDATE CONSTRAINT orders_amount_positive");
    expect(sql).not.toContain("VALIDATE CONSTRAINT CHECK");
  });

  it("rewrites a SET NOT NULL into CHECK NOT VALID → VALIDATE → SET NOT NULL", () => {
    const { sql } = safeMigration(`ALTER TABLE public.users ALTER COLUMN phone SET NOT NULL;`);
    expect(sql).toMatch(/ADD CONSTRAINT \w+ CHECK \(phone IS NOT NULL\) NOT VALID/i);
    expect(sql).toMatch(/VALIDATE CONSTRAINT/i);
    expect(sql).toMatch(/SET NOT NULL/i);
  });

  it("rewrites CREATE INDEX into CREATE INDEX CONCURRENTLY", () => {
    const { sql } = safeMigration(`CREATE INDEX orders_customer_idx ON public.orders (customer_id);`);
    expect(sql).toMatch(/CREATE INDEX CONCURRENTLY/i);
  });

  it("is idempotent on lock_timeout — does not double-inject when one already exists", () => {
    const occurrences = (safeMigration(fixture("safe-migration.sql")).sql.match(/SET lock_timeout/gi) ?? []).length;
    expect(occurrences).toBe(1);
  });
});
