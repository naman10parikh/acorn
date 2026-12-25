// test/dispatch/clerk-user-root.test.ts: a Clerk policy casts the user id to text, so the columns it reads must be text.

import { describe, it, expect } from "vitest";
import { deriveSchema, runSchemaFlow } from "../../src/dispatch/schema-flow.js";

const devnull = { write: () => true } as unknown as NodeJS.WritableStream;

describe("schema-flow: Clerk with users as the tenant root", () => {
  it("makes the user id columns text, to match the ::text policy", () => {
    const brief = "a Clerk-authed app: users have notes";
    const r = runSchemaFlow({ brief, provider: "supabase", dryRun: true }, devnull);
    expect(r.rlsSql).toContain("USING (id = (select auth.uid())::text)");
    expect(r.rlsSql).toContain("USING (user_id = (select auth.uid())::text)");

    const [users, notes] = deriveSchema(brief);
    expect(users.createSql).toMatch(/^ {2}id text PRIMARY KEY,$/m);
    expect(notes.createSql).toMatch(/^ {2}user_id text NOT NULL REFERENCES public\.users\(id\)/m);
    expect(r.selfCheckPassed).toBe(true);
  });

  it("keeps uuid ids without Clerk, and for a Clerk brief rooted at orgs", () => {
    for (const brief of ["users have notes", "a Clerk-authed SaaS: orgs have members"]) {
      for (const t of deriveSchema(brief)) expect(t.createSql).not.toMatch(/\bid text\b/);
    }
  });
});
