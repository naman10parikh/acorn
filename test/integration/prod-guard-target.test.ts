// test/integration/prod-guard-target.test.ts — prodGuard must judge the host psql connects to (no DB needed).

import { describe, it, expect } from "vitest";
import { prodGuard } from "../../src/sandbox/provision.js";

const allowed = (url: string): boolean => prodGuard(url, { devOverride: false }).allowed;

describe("prodGuard — judges the real target, not the whole address text", () => {
  it("REFUSES a local-looking address whose query replaces the host", () => {
    expect(allowed("postgresql://u:pw@localhost:5432/app?host=main.example.com")).toBe(false);
    expect(allowed("postgresql://u:pw@localhost:5432/app?sslmode=require&hostaddr=203.0.113.7")).toBe(false);
    expect(allowed("postgresql://u:pw@localhost:5432/app?service=main")).toBe(false); // its file can name another host
  });

  it("REFUSES an address that lists a second host", () => {
    expect(allowed("postgresql://u:pw@localhost:5432,main.example.com:5432/app")).toBe(false);
  });

  it("REFUSES a branch marker that is only in the database name or the password", () => {
    expect(allowed("postgresql://u:pw@ep-cool-bird-123456.us-east-2.aws.neon.tech/branches")).toBe(false);
    expect(allowed("postgresql://u:my-branch@ep-cool-bird-123456.us-east-2.aws.neon.tech/app")).toBe(false);
    expect(allowed("postgresql://postgres:a-device@db.abcdefgh.supabase.co:5432/postgres")).toBe(false);
  });

  it("still ALLOWS real local and branch targets", () => {
    expect(allowed("postgresql://u:pw@localhost:5432/app?connect_timeout=2")).toBe(true);
    expect(allowed("postgresql://u:pw@[::1]:5432/app")).toBe(true);
    expect(allowed("postgresql://u:pw@ep-cool-bird-br-123.us-east-2.aws.neon.tech/db?sslmode=require")).toBe(true);
  });
});
