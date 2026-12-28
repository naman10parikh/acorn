// test/lint/rls.test.ts — unit tests for acorn's deterministic RLS lint (P1-P9).
//
// Each test pins a brain pitfall (brain/KNOWN-PITFALLS.md) to a concrete detection:
// the lint must FLAG the footgun fixtures and pass the correctly-hardened fixture clean.
// Pure SQL-text checks, no DB, no LLM (HARNESS-OVERRIDES §4).

import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { lintRls } from "../../src/lint/rls.js";

const fixture = (name: string): string => readFileSync(join("test/fixtures", name), "utf8");
const rules = (sql: string): string[] => lintRls(sql).violations.map((v) => v.rule);

describe("lintRls — P1: RLS not enabled on a migration-created table (CVE-2025-48757)", () => {
  it("flags a public table with no ENABLE ROW LEVEL SECURITY as an error", () => {
    const result = lintRls(fixture("no-rls.sql"));
    expect(result.failed).toBe(true);
    const p1 = result.violations.find((v) => v.rule === "P1");
    expect(p1).toBeDefined();
    expect(p1?.severity).toBe("error");
    expect(p1?.table).toBe("tickets");
    expect(p1?.message).toMatch(/ENABLE ROW LEVEL SECURITY/i);
  });

  it("does NOT flag P1 when RLS is enabled", () => {
    expect(rules(fixture("safe-rls.sql"))).not.toContain("P1");
  });
});

describe("lintRls — P2: unwrapped auth.uid() re-evaluates per row", () => {
  it("flags a bare auth.uid() in a policy as an error", () => {
    const result = lintRls(fixture("unwrapped-auth.sql"));
    const p2 = result.violations.find((v) => v.rule === "P2");
    expect(p2).toBeDefined();
    expect(p2?.severity).toBe("error");
    expect(p2?.message).toMatch(/\(select auth\.uid\(\)\)/i);
  });

  it("flags a bare auth.uid() inside a membership subquery, and accepts the wrapped form there", () => {
    const policy = (uid: string): string => `
      CREATE TABLE public.docs (id uuid PRIMARY KEY, org_id uuid);
      ALTER TABLE public.docs ENABLE ROW LEVEL SECURITY;
      CREATE POLICY "docs_member" ON public.docs FOR SELECT TO authenticated
        USING (EXISTS (SELECT 1 FROM public.members m WHERE m.org_id = docs.org_id AND m.user_id = ${uid}));
    `;
    expect(rules(policy("auth.uid()"))).toContain("P2");
    expect(rules(policy("(select auth.uid())"))).not.toContain("P2");
  });

  it("does NOT flag P2 when the auth call is wrapped in a subselect", () => {
    expect(rules(fixture("safe-rls.sql"))).not.toContain("P2");
  });
});

describe("lintRls — P3: a write policy with no WITH CHECK permits cross-tenant writes", () => {
  it("flags a FOR ALL policy missing WITH CHECK as an error", () => {
    // unwrapped-auth.sql has `FOR ALL ... USING (...)` with no WITH CHECK.
    const p3 = lintRls(fixture("unwrapped-auth.sql")).violations.find((v) => v.rule === "P3");
    expect(p3).toBeDefined();
    expect(p3?.severity).toBe("error");
    expect(p3?.message).toMatch(/WITH CHECK/i);
  });

  it("does NOT flag P3 when both USING and WITH CHECK are present", () => {
    expect(rules(fixture("safe-rls.sql"))).not.toContain("P3");
  });
});

describe("lintRls — P4: a policy body that queries another table risks runtime recursion", () => {
  it("warns and suggests a SECURITY DEFINER helper", () => {
    const sql = `
      CREATE TABLE public.docs (id uuid PRIMARY KEY, org_id uuid);
      ALTER TABLE public.docs ENABLE ROW LEVEL SECURITY;
      CREATE POLICY "docs_member" ON public.docs FOR SELECT TO authenticated
        USING (org_id IN (SELECT org_id FROM public.memberships WHERE user_id = (select auth.uid())));
    `;
    const p4 = lintRls(sql).violations.find((v) => v.rule === "P4");
    expect(p4).toBeDefined();
    expect(p4?.severity).toBe("warning");
    expect(p4?.message).toMatch(/SECURITY DEFINER/i);
  });
});

describe("lintRls — P5: the RLS predicate column should be indexed", () => {
  it("warns when the predicate column has no index", () => {
    // a hardened-looking policy but NO index on the user_id predicate column.
    const sql = `
      CREATE TABLE public.events (id uuid PRIMARY KEY, user_id uuid NOT NULL);
      ALTER TABLE public.events ENABLE ROW LEVEL SECURITY;
      CREATE POLICY "events_owner" ON public.events FOR ALL TO authenticated
        USING (user_id = (select auth.uid())) WITH CHECK (user_id = (select auth.uid()));
    `;
    const p5 = lintRls(sql).violations.find((v) => v.rule === "P5");
    expect(p5).toBeDefined();
    expect(p5?.severity).toBe("warning");
    expect(p5?.message).toMatch(/seq scan|index/i);
  });

  it("does NOT flag P5 when the predicate column is indexed", () => {
    expect(rules(fixture("safe-rls.sql"))).not.toContain("P5");
  });
});

describe("lintRls — P7: Clerk text id compared to auth.uid() without ::text silently denies all", () => {
  it("warns when a bare auth.uid() (uuid) is compared without a ::text cast", () => {
    const sql = `
      CREATE TABLE public.profiles (id uuid PRIMARY KEY, user_id text NOT NULL);
      ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
      CREATE INDEX profiles_user_id_idx ON public.profiles (user_id);
      CREATE POLICY "profiles_owner" ON public.profiles FOR ALL TO authenticated
        USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);
    `;
    const p7 = lintRls(sql).violations.find((v) => v.rule === "P7");
    expect(p7).toBeDefined();
    expect(p7?.message).toMatch(/::text/i);
  });

  it("does NOT flag P7 when a ::text cast is present", () => {
    const sql = `
      CREATE TABLE public.profiles (id uuid PRIMARY KEY, user_id text NOT NULL);
      ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
      CREATE INDEX profiles_user_id_idx ON public.profiles (user_id);
      CREATE POLICY "profiles_owner" ON public.profiles FOR ALL TO authenticated
        USING ((select auth.uid())::text = user_id) WITH CHECK ((select auth.uid())::text = user_id);
    `;
    expect(rules(sql)).not.toContain("P7");
  });
});

describe("lintRls — P9: using(true) with no role gate is RLS-off for anon too", () => {
  it("flags an ungated using(true) policy as an error (energy footgun)", () => {
    const sql = `
      CREATE TABLE public.user_memories (id uuid PRIMARY KEY, user_id uuid);
      ALTER TABLE public.user_memories ENABLE ROW LEVEL SECURITY;
      CREATE POLICY "full_access" ON public.user_memories FOR ALL USING (true) WITH CHECK (true);
    `;
    const p9 = lintRls(sql).violations.find((v) => v.rule === "P9");
    expect(p9).toBeDefined();
    expect(p9?.severity).toBe("error");
    expect(p9?.message).toMatch(/service_role/i);
  });

  it("flags using(true) when the role test is only in WITH CHECK, which does not limit reads", () => {
    const sql = `
      CREATE TABLE public.notes (id uuid PRIMARY KEY, body text);
      ALTER TABLE public.notes ENABLE ROW LEVEL SECURITY;
      CREATE POLICY "svc" ON public.notes FOR ALL USING (true) WITH CHECK ((select auth.role()) = 'service_role');
    `;
    expect(rules(sql)).toContain("P9");
    expect(lintRls(sql).failed).toBe(true);
  });

  it("does NOT flag P9 when using(true) is gated on service_role", () => {
    // the gated service_role policy in safe-rls.sql restricts to service_role → not RLS-off for anon.
    expect(rules(fixture("safe-rls.sql"))).not.toContain("P9");
  });
});

describe("lintRls — quoted table names are linted like plain ones", () => {
  it("flags a quoted table with no RLS (P1)", () => {
    const result = lintRls(`CREATE TABLE "public"."users" ("id" uuid PRIMARY KEY);`);
    expect(result.failed).toBe(true);
    expect(result.violations.find((v) => v.rule === "P1")?.table).toBe("users");
  });

  it("flags an open policy on a quoted table (P9) and sees that RLS is on", () => {
    const sql = `
      CREATE TABLE IF NOT EXISTS "public"."notes" ("id" uuid PRIMARY KEY);
      ALTER TABLE "public"."notes" ENABLE ROW LEVEL SECURITY;
      CREATE POLICY "open to all" ON "public"."notes" FOR ALL USING (true) WITH CHECK (true);
    `;
    expect(rules(sql)).toEqual(["P9"]);
  });

  it("does NOT flag P9 when the policy is gated on a quoted service_role", () => {
    const sql = `
      CREATE TABLE "public"."notes" ("id" uuid PRIMARY KEY);
      ALTER TABLE "public"."notes" ENABLE ROW LEVEL SECURITY;
      CREATE POLICY "service only" ON "public"."notes" FOR ALL TO "service_role" USING (true) WITH CHECK (true);
    `;
    expect(rules(sql)).toEqual([]);
  });
});

describe("lintRls — inputs that broke the rule in test/generated-inputs.test.ts", () => {
  const p1 = (sql: string): string[] => lintRls(sql).violations.filter((v) => v.rule === "P1").map((v) => v.table);

  it("flags a table whose name has a space or a dash, or is in another alphabet", () => {
    expect(p1(`CREATE TABLE "Order Details" (id uuid);`)).toEqual(["Order Details"]);
    expect(p1(`CREATE TABLE public."user-profiles" (id uuid);`)).toEqual(["user-profiles"]);
    expect(p1("CREATE TABLE пользователи (id uuid);")).toEqual(["пользователи"]);
  });

  it("flags a table whose RLS is turned off, or that is dropped and created again", () => {
    expect(p1("ALTER TABLE public.tickets DISABLE ROW LEVEL SECURITY;")).toEqual(["tickets"]);
    const on = "CREATE TABLE a (id int); ALTER TABLE a ENABLE ROW LEVEL SECURITY;";
    expect(p1(`${on} DROP TABLE a; CREATE TABLE a (id int);`)).toEqual(["a"]);
  });

  it("does not count RLS that is turned on only inside a comment that holds another comment", () => {
    expect(p1("CREATE TABLE a (id int);\n/* later: /* needs a policy */ ALTER TABLE a ENABLE ROW LEVEL SECURITY; */")).toEqual(["a"]);
  });

  it("flags an unlogged table, and the tables after a name with dollar signs", () => {
    expect(p1("CREATE UNLOGGED TABLE events (id uuid);")).toEqual(["events"]);
    expect(p1("CREATE TABLE a$b$c (id int); CREATE TABLE z (id int);")).toEqual(["a$b$c", "z"]);
  });

  it("does NOT flag P1 when RLS is on, with IF EXISTS or another case", () => {
    expect(p1("CREATE TABLE a (id int); ALTER TABLE IF EXISTS public.a ENABLE ROW LEVEL SECURITY;")).toEqual([]);
    expect(p1("CREATE TABLE Tickets (id int); ALTER TABLE tickets ENABLE ROW LEVEL SECURITY;")).toEqual([]);
  });

  it("flags using(true) for signed-in users beside service_role, and under the name service_role (P9)", () => {
    expect(rules("CREATE POLICY p ON a TO authenticated, service_role USING (true);")).toContain("P9");
    expect(rules("CREATE POLICY service_role ON a USING (true);")).toContain("P9");
  });
});

describe("lintRls — the table's name, and every way to make or drop a table", () => {
  const p1 = (sql: string): string[] => lintRls(sql).violations.filter((v) => v.rule === "P1").map((v) => v.table);
  const messages = (sql: string): string => lintRls(sql).violations.map((v) => v.message).join("\n");
  const on = (table: string): string => `CREATE TABLE ${table} (id int); ALTER TABLE ${table} ENABLE ROW LEVEL SECURITY; `;

  it("names a table outside public by its own schema, in every rule", () => {
    const sql = `CREATE TABLE private.audit (id int, user_id uuid);
      CREATE POLICY p ON private.audit FOR ALL USING (auth.uid() = user_id);
      CREATE POLICY q ON private.audit USING (user_id = (select auth.uid()) OR id IN (SELECT id FROM private.staff));
      CREATE POLICY r ON private.audit USING (true);`;
    expect(new Set(rules(sql))).toEqual(new Set(["P1", "P2", "P3", "P4", "P5", "P7", "P9"]));
    expect(messages(sql)).toContain("ALTER TABLE private.audit ENABLE ROW LEVEL SECURITY;");
    expect(messages(sql)).not.toContain("public.private");
    expect(messages(sql)).not.toContain("the anon key reads everything");
  });

  it("gives the fix for a quoted name with its quotes, so that Postgres can run it", () => {
    expect(messages(`CREATE TABLE "User" (id int);`)).toContain(`'ALTER TABLE public."User" ENABLE ROW LEVEL SECURITY;'`);
  });

  it("flags a table that SELECT INTO makes, and no other use of INTO", () => {
    expect(p1("SELECT * INTO public.report FROM tickets;")).toEqual(["report"]);
    expect(p1(`WITH x AS (INSERT INTO log VALUES (1) RETURNING id) SELECT id INTO UNLOGGED TABLE "Copy" FROM x;`)).toEqual(["Copy"]);
    expect(p1("SELECT * INTO TEMP scratch FROM tickets; SELECT * INTO LOCAL TEMPORARY TABLE s2 FROM tickets;")).toEqual([]);
    expect(p1("WITH x AS (SELECT 1) INSERT INTO log SELECT * FROM x; MERGE INTO log USING x ON true WHEN MATCHED THEN DO NOTHING;")).toEqual([]);
  });

  it("reads the body of a DO block, on its own lines", () => {
    const block = (body: string): string => `DO $$\nDECLARE n int;\nBEGIN\n  ${body}\nEND $$;`;
    const made = lintRls(block("IF NOT EXISTS (SELECT 1 FROM pg_class WHERE relname = 'audit') THEN\n    CREATE TABLE audit (id int);\n  END IF;")).violations;
    expect(made.map((v) => [v.rule, v.table, v.line])).toEqual([["P1", "audit", 5]]);
    expect(p1(block(on("audit")))).toEqual([]);
    expect(p1(`CREATE TABLE audit (id int); ${block("ALTER TABLE audit ENABLE ROW LEVEL SECURITY;")}`)).toEqual([]);
    expect(p1("DO LANGUAGE plpgsql 'BEGIN CREATE TABLE \"it''s\" (id int); END';")).toEqual(["it's"]);
    // In PL/pgSQL, SELECT INTO sets a variable. The body of a function runs only when someone calls it.
    expect(p1(block("SELECT count(*) INTO n FROM tickets; SELECT 1 INTO n;"))).toEqual([]);
    expect(p1("CREATE FUNCTION f() RETURNS void LANGUAGE plpgsql AS $$ BEGIN CREATE TABLE ghost (id int); END $$;")).toEqual([]);
  });

  it("reads every name in DROP TABLE a, b", () => {
    expect(p1(`CREATE TABLE a (id int); CREATE TABLE "B" (id int); DROP TABLE IF EXISTS a, public."B" CASCADE;`)).toEqual([]);
    expect(p1(`${on("a")}${on("b")}DROP TABLE a, b; CREATE TABLE b (id int);`)).toEqual(["b"]);
  });
});

describe("lintRls — the hardened fixture is clean", () => {
  it("finds ZERO error-severity violations on safe-rls.sql", () => {
    const result = lintRls(fixture("safe-rls.sql"));
    const errors = result.violations.filter((v) => v.severity === "error");
    expect(errors).toEqual([]);
    expect(result.failed).toBe(false);
  });
});

describe("lintRls — comments and strings never false-trigger (sql-util noise stripping)", () => {
  it("still lints the SQL after an E'...' string with an escaped quote", () => {
    const sql = "COMMENT ON SCHEMA public IS E'it\\'s ours';\nCREATE TABLE public.leads (id uuid PRIMARY KEY);";
    const p1 = lintRls(sql).violations.find((v) => v.rule === "P1");
    expect(p1?.table).toBe("leads");
    expect(p1?.line).toBe(2);
  });

  it("ignores a CREATE TABLE that appears only inside a comment", () => {
    const sql = `
      -- CREATE TABLE public.ghost (id uuid); this is a comment, not a table
      CREATE TABLE public.real_table (id uuid PRIMARY KEY, user_id uuid);
      ALTER TABLE public.real_table ENABLE ROW LEVEL SECURITY;
    `;
    const tables = lintRls(sql).violations.map((v) => v.table);
    expect(tables).not.toContain("ghost");
  });
});
