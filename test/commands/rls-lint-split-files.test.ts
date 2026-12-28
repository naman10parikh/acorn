// test/commands/rls-lint-split-files.test.ts: `acorn rls lint <dir>` reads the folder as one schema for the RLS-enabled rule.

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { rlsCommand } from "../../src/commands/rls.js";

describe("acorn rls lint on a folder of migrations", () => {
  let dir: string;
  let out: string;
  const savedExit = process.exitCode;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "acorn-rls-split-"));
    out = "";
    vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
      out += String(chunk);
      return true;
    });
    writeFileSync(join(dir, "0001.sql"), "CREATE TABLE public.tickets (id uuid PRIMARY KEY);\n");
    writeFileSync(join(dir, "0002.sql"), "ALTER TABLE public.tickets ENABLE ROW LEVEL SECURITY;\n");
  });
  afterEach(() => {
    vi.restoreAllMocks();
    process.exitCode = savedExit;
    rmSync(dir, { recursive: true, force: true });
  });

  const lint = () => {
    rlsCommand().parse(["lint", dir, "--json"], { from: "user" });
    return { code: process.exitCode, tables: (JSON.parse(out).violations as { table: string }[]).map((v) => v.table) };
  };

  it("passes when a later file turns RLS on", () => {
    expect(lint()).toEqual({ code: 0, tables: [] });
  });

  it("still fails for a table that no file covers", () => {
    writeFileSync(join(dir, "0003.sql"), "CREATE TABLE public.notes (id uuid PRIMARY KEY);\n");
    expect(lint()).toEqual({ code: 1, tables: ["notes"] });
  });

  it("fails when a later file turns RLS off again", () => {
    writeFileSync(join(dir, "0003.sql"), "ALTER TABLE public.tickets DISABLE ROW LEVEL SECURITY;\n");
    expect(lint()).toEqual({ code: 1, tables: ["tickets"] });
  });

  it("fails when one later file drops the table and another creates it again without RLS", () => {
    writeFileSync(join(dir, "0003.sql"), "DROP TABLE public.tickets;\n");
    expect(lint()).toEqual({ code: 0, tables: [] });
    out = "";
    writeFileSync(join(dir, "0004.sql"), "CREATE TABLE public.tickets (id uuid PRIMARY KEY);\n");
    expect(lint()).toEqual({ code: 1, tables: ["tickets"] });
  });

  it("fails when the table is renamed and a new one takes its name, as in a move to partitions", () => {
    writeFileSync(join(dir, "0003.sql"), "ALTER TABLE tickets RENAME TO tickets_old;\nCREATE TABLE tickets (id uuid) PARTITION BY HASH (id);\n");
    expect(lint()).toEqual({ code: 1, tables: ["tickets"] });
  });

  it("passes a new table that takes the old one's name and then gets RLS", () => {
    writeFileSync(join(dir, "0003.sql"), "CREATE TABLE tickets_new (id uuid);\nDROP TABLE tickets;\nALTER TABLE tickets_new RENAME TO tickets;\nALTER TABLE tickets ENABLE ROW LEVEL SECURITY;\n");
    expect(lint()).toEqual({ code: 0, tables: [] });
  });

  it.each([["-- +goose Up", "-- +goose Down"], ["-- migrate:up", "-- migrate:down"], ["-- Up Migration", "-- Down Migration"]])(
    "does not take the part under '%s' as undone by the part under '%s'",
    (up, down) => {
      writeFileSync(join(dir, "0003.sql"), `${up}\nCREATE TABLE public.notes (id uuid PRIMARY KEY);\n\n${down}\nDROP TABLE public.notes;\n`);
      writeFileSync(join(dir, "0004.sql"), `${up}\nCREATE TABLE a (id int);\nALTER TABLE a ENABLE ROW LEVEL SECURITY;\n${down}\nALTER TABLE a DISABLE ROW LEVEL SECURITY;\nCREATE TABLE back (id int);\n`);
      expect(lint()).toEqual({ code: 1, tables: ["notes", "back"] });
    },
  );

  it("still fails when a later file drops the table and creates it again without RLS", () => {
    writeFileSync(join(dir, "0003.sql"), "DROP TABLE public.tickets;\nCREATE TABLE public.tickets (id uuid PRIMARY KEY);\n");
    expect(lint()).toEqual({ code: 1, tables: ["tickets"] });
  });
});
