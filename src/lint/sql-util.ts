// src/lint/sql-util.ts — tiny, dependency-free SQL-text helpers shared by the lints.
//
// acorn's lints are deterministic regex/text analysis over `.sql`, NOT a full SQL parser (Karpathy
// Simplicity First — the 5 outage-makers and the 9 RLS pitfalls are all detectable from statement text;
// a full AST is speculative gold-plating for this job). These helpers strip comments + strings so a
// keyword inside a comment or a string literal never trips a rule, and split a script into statements
// while tracking the source line each statement starts on.

/** A single SQL statement plus the 1-based line it began on in the original source. */
export interface Statement {
  /** statement text with line-comments, block-comments, and string/identifier literals neutralized */
  readonly sql: string;
  /** the original text, from the character where `sql` starts, so `nameAt` can read a name that `sql` blanks */
  readonly source: string;
  /** the original (un-stripped) statement text, for echoing back in messages */
  readonly raw: string;
  /** 1-based line number where this statement starts */
  readonly line: number;
  /** true for a statement in the body of a DO block, which is PL/pgSQL */
  readonly inDo?: boolean;
}

/**
 * Replace the *contents* of `'...'` strings, `$tag$...$tag$` dollar-quoted bodies, `"..."` quoted
 * identifiers, line comments (`-- ...`) and block comments (slash-star ... star-slash) with spaces of
 * equal length. Length-preserving so downstream line/offset math stays valid. Keeps the delimiters'
 * surrounding structure intact enough for statement splitting. A plain quoted table name (after TABLE, ON,
 * EXISTS, ONLY or a schema dot) or role name (after TO) is kept, because the table and policy rules need it.
 */
export function stripNoise(sql: string): string {
  let out = "";
  let i = 0;
  const n = sql.length;
  while (i < n) {
    const c = sql[i];
    const next = sql[i + 1];

    // line comment -- ... (to end of line)
    if (c === "-" && next === "-") {
      while (i < n && sql[i] !== "\n") {
        out += sql[i] === "\n" ? "\n" : " ";
        i++;
      }
      continue;
    }
    // block comment /* ... */ (Postgres lets one hold another, so count them)
    if (c === "/" && next === "*") {
      let depth = 0;
      do {
        const pair = sql.slice(i, i + 2);
        if (pair === "/*" || pair === "*/") {
          depth += pair === "/*" ? 1 : -1;
          out += "  ";
          i += 2;
        } else {
          out += sql[i] === "\n" ? "\n" : " ";
          i++;
        }
      } while (i < n && depth > 0);
      continue;
    }
    // single-quoted string '...'  (handles '' escape, and backslash escapes in an E'...' string)
    if (c === "'") {
      const backslashEscapes = /(?:^|\W)e$/i.test(out.slice(-2));
      out += "'";
      i++;
      while (i < n) {
        if (backslashEscapes && sql[i] === "\\" && i + 1 < n) {
          out += sql[i + 1] === "\n" ? " \n" : "  ";
          i += 2;
          continue;
        }
        if (sql[i] === "'" && sql[i + 1] === "'") {
          out += "  ";
          i += 2;
          continue;
        }
        if (sql[i] === "'") break;
        out += sql[i] === "\n" ? "\n" : " ";
        i++;
      }
      if (i < n) {
        out += "'";
        i++;
      }
      continue;
    }
    // dollar-quoted $tag$ ... $tag$ (a $ that follows a letter is part of a name, as in a$b$c)
    if (c === "$" && !/[\w$]|[^\x00-\x7f]/.test(out.slice(-1))) {
      const tagMatch = /^\$[A-Za-z0-9_]*\$/.exec(sql.slice(i));
      if (tagMatch) {
        const tag = tagMatch[0];
        out += " ".repeat(tag.length);
        i += tag.length;
        const end = sql.indexOf(tag, i);
        const stop = end === -1 ? n : end;
        while (i < stop) {
          out += sql[i] === "\n" ? "\n" : " ";
          i++;
        }
        if (end !== -1) {
          out += " ".repeat(tag.length);
          i += tag.length;
        }
        continue;
      }
    }
    // double-quoted identifier "..."
    if (c === '"') {
      const close = sql.indexOf('"', i + 1);
      const name = close === -1 ? "" : sql.slice(i + 1, close);
      if (/^\w+$/.test(name) && /(?:\b(?:table|exists|only|on|to)\s+|\.)$/i.test(out.slice(-64))) {
        out += `"${name}"`;
        i = close + 1;
        continue;
      }
      out += '"';
      i++;
      while (i < n && sql[i] !== '"') {
        out += sql[i] === "\n" ? "\n" : " ";
        i++;
      }
      if (i < n) {
        out += '"';
        i++;
      }
      continue;
    }
    out += c;
    i++;
  }
  return out;
}

/** Split a SQL script into top-level statements, recording each statement's starting line. */
export function splitStatements(sql: string): Statement[] {
  const stripped = stripNoise(sql);
  const statements: Statement[] = [];
  let start = 0;
  for (let i = 0; i < stripped.length; i++) {
    if (stripped[i] === ";") {
      pushStatement(sql, stripped, start, i + 1, statements);
      start = i + 1;
    }
  }
  // trailing statement with no terminating semicolon
  if (start < stripped.length && stripped.slice(start).trim().length > 0) {
    pushStatement(sql, stripped, start, stripped.length, statements);
  }
  return statements;
}

function pushStatement(
  original: string,
  stripped: string,
  from: number,
  to: number,
  out: Statement[],
): void {
  const rawSlice = original.slice(from, to);
  const strippedSlice = stripped.slice(from, to);
  if (strippedSlice.trim().length === 0) return;
  // leading-whitespace offset → the line the *content* starts on
  const lead = strippedSlice.length - strippedSlice.replace(/^\s+/, "").length;
  const line = lineAt(original, from + lead);
  const sql = strippedSlice.trim();
  out.push({ sql, source: rawSlice.slice(lead), raw: rawSlice.trim(), line });
}

/** What can stand before a DO block and between its words: white space, a comment, or a line of psql's own such as \set. */
const GAP = String.raw`(?:\s|--.*(?:\n|$)|\\.*(?:\n|$)|\/\*(?:[^*]|\*(?!\/))*\*\/)*`;
export const DO_BODY = new RegExp(String.raw`^${GAP}do\b${GAP}(?:language\s+["'\w]+${GAP})?(?:(\$\w*\$)([\s\S]*?)\1|e?'((?:[^']|'')*)')`, "id");
/** What can stand before a statement in PL/pgSQL: BEGIN, IF ... THEN, ELSE, LOOP. */
const BLOCK_WORDS = /^[\s\S]*?\b(?:begin|then|else|loop)\s+(?=(?:alter|create|drop|reset|set)\b)/i;

/**
 * The statements that Postgres runs: as `splitStatements` gives them, with the statements in the body of each DO block in
 * place of the block, read as if every condition in it holds. SQL that a block builds as text for EXECUTE is not read.
 */
export function executedStatements(sql: string): Statement[] {
  return splitStatements(sql).flatMap((st) => {
    const block = DO_BODY.exec(st.source);
    const start = (block?.indices?.[2] ?? block?.indices?.[3])?.[0];
    if (!block || start === undefined) return [st];
    return executedStatements(block[2] ?? block[3].replace(/''/g, "'")).map((inner) => {
      const at = BLOCK_WORDS.exec(inner.sql)?.[0].length ?? 0;
      const line = st.line + lineAt(st.source, start) + lineAt(inner.source, at) + inner.line - 3;
      return { sql: inner.sql.slice(at), source: inner.source.slice(at), raw: inner.raw, line, inDo: true };
    });
  });
}

/** 1-based line number of byte offset `off` in `text`. */
export function lineAt(text: string, off: number): number {
  let line = 1;
  const stop = Math.min(off, text.length);
  for (let i = 0; i < stop; i++) if (text[i] === "\n") line++;
  return line;
}

/** Case-insensitive "does this statement contain all of these word-boundary tokens, in order?" */
export function hasSeq(sql: string, ...tokens: string[]): boolean {
  let idx = 0;
  const lower = sql.toLowerCase();
  for (const t of tokens) {
    const re = new RegExp(`\\b${t.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "g");
    re.lastIndex = idx;
    const m = re.exec(lower);
    if (!m) return false;
    idx = m.index + m[0].length;
  }
  return true;
}

/** A regex group for one name as it looks in SQL: quoted, or plain letters of any alphabet, with its schema if it has one. */
export const NAME = String.raw`((?:"[^"]*"|[\w$.]|[^\x00-\x7f])+)`;

/**
 * The name that `group` of a match on `st.sql` stands for (the regex needs the `d` flag), as SQL can use it anywhere: the
 * way the script wrote it, with `public.` in front when it has no schema. "" when there is no match.
 */
export function writtenAt(st: Statement, match: RegExpExecArray | null, group = 1): string {
  const span = match?.indices?.[group];
  if (!span) return "";
  const name = st.source.slice(span[0], span[1]);
  return name.replace(/"[^"]*"/g, "").includes(".") ? name : `public.${name}`;
}

/** A name as Postgres reads it: a quoted name exactly, any other in lower case. A `public.` in front is left out. */
export function asPostgresReads(name: string): string {
  return name
    .replace(/^(?:public|"public")\./i, "")
    .replace(/"((?:[^"]|"")*)"|[^"]+/g, (plain, quoted?: string) => quoted?.replace(/""/g, '"') ?? plain.toLowerCase());
}

/** The name that `writtenAt` finds, as Postgres reads it. */
export function nameAt(st: Statement, match: RegExpExecArray | null, group = 1): string {
  return asPostgresReads(writtenAt(st, match, group));
}

/** The table that a `CREATE TABLE` or `ALTER TABLE` names, and the first one that a `DROP TABLE` names. */
export const TABLE = new RegExp(
  String.raw`\b(?:create(?:\s+unlogged)?|alter|drop)\s+table\s+(?:if\s+(?:not\s+)?exists\s+)?(?:only\s+)?${NAME}`,
  "id",
);

export function tableNameFrom(st: Statement): string {
  return nameAt(st, TABLE.exec(st.sql));
}
