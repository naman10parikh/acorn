// test/dispatch/schema-ownership.test.ts: a table points to the owner the brief names, not to the table listed before it.

import { describe, it, expect } from "vitest";
import { deriveSchema } from "../../src/dispatch/schema-flow.js";

describe("deriveSchema ownership", () => {
  it("does not tie projects to members when orgs own both", () => {
    const tables = deriveSchema("orgs have members; orgs have projects");
    expect(tables.map((t) => t.name)).toEqual(["orgs", "members", "projects"]);
    expect(tables[2].createSql).toContain("org_id uuid NOT NULL REFERENCES public.orgs(id)");
    expect(tables[2].createSql).not.toContain("member_id");
  });

  it("follows a repeated owner that is not the root, and keeps the plain chain", () => {
    const byName = (brief: string, name: string) => deriveSchema(brief).find((t) => t.name === name)?.createSql ?? "";
    const brief = "orgs have members; members file tickets; tickets have messages; members have badges";
    expect(byName(brief, "messages")).toContain("ticket_id uuid NOT NULL REFERENCES public.tickets(id)");
    expect(byName(brief, "badges")).toContain("member_id uuid NOT NULL REFERENCES public.members(id)");
    expect(byName(brief, "badges")).not.toContain("message_id");
  });
});
