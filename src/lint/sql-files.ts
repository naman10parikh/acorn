// src/lint/sql-files.ts: how a migration folder is read. `acorn rls lint`, the migration commands and the MCP tools share it.

import { readFileSync, readdirSync } from "node:fs";
import { basename, join } from "node:path";

/** A script's text. `undo` marks one that undoes another file beside it, so it does not run with the rest. */
export type Script = string | { readonly undo: string };

/** The text of a .sql file. PowerShell's `>` writes UTF-16: read as UTF-8 it holds no statement, and a lint would find nothing. */
export function readSql(path: string): string {
  const bytes = readFileSync(path);
  const [a, b] = bytes;
  const little = (a === 0xff && b === 0xfe) || (b === 0 && a !== 0);
  const big = (a === 0xfe && b === 0xff) || (a === 0 && b !== 0 && b !== undefined);
  return new TextDecoder(little ? "utf-16le" : big ? "utf-16be" : "utf-8").decode(bytes); // it drops a byte order mark
}

/** The .sql files directly in a folder, in the order that they run in: 2 before 10. */
export function sqlFilesIn(dir: string): string[] {
  return readdirSync(dir).filter((f) => f.endsWith(".sql")).sort((a, b) => a.localeCompare(b, "en", { numeric: true })).map((f) => join(dir, f));
}

export function readScripts(files: readonly string[]): Script[] {
  const names = new Set(files.map((f) => basename(f).toLowerCase()));
  return files.map((f) => (undoes(f, names) ? { undo: readSql(f) } : readSql(f)));
}

/** Does this file undo another one, as 001_x_down.sql does 001_x.sql or 001_x_up.sql, and 001.undo.x.sql 001.do.x.sql? */
function undoes(path: string, names: ReadonlySet<string>): boolean {
  const name = basename(path).toLowerCase();
  const word = /([._-])(?:down|undo|rollback|revert)(?=[._-])/;
  return word.test(name) && ["$1up", "$1do", ""].some((other) => names.has(name.replace(word, other)));
}
