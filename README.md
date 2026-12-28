# acorn

<!-- fleet:header:start -->
<p align="center"><picture><source media="(prefers-color-scheme: dark)" srcset="assets/banner-dark.svg"><img alt="Acorn: Designs Postgres schemas, makes migrations safe to run and tests row-level security so tenants stay apart." src="assets/banner.svg" width="100%"></picture></p>

<p align="center">
<a href="https://github.com/naman10parikh/acorn/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/naman10parikh/acorn/actions/workflows/ci.yml/badge.svg"></a>
<a href="https://github.com/naman10parikh/acorn/releases"><img alt="Latest release" src="https://img.shields.io/github/v/release/naman10parikh/acorn?style=flat-square&amp;color=2f5d8a"></a>
<a href="LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-2f5d8a?style=flat-square"></a>
<a href="#use-it-from-any-coding-agent"><img alt="MCP server" src="https://img.shields.io/badge/MCP-server-1e3f60?style=flat-square"></a>
<a href="https://x.com/naman10parikh"><img alt="Follow @naman10parikh on X" src="https://img.shields.io/badge/follow-%40naman10parikh-000000?style=flat-square&amp;logo=x&amp;logoColor=white"></a>
<a href="https://www.linkedin.com/in/naman-parikh1/"><img alt="Naman Parikh on LinkedIn" src="https://img.shields.io/badge/LinkedIn-Naman%20Parikh-0a66c2?style=flat-square"></a>
</p>

<p align="center"><a href="#quick-start">Quick start</a> · <a href="https://naman10parikh.github.io/acorn/">Website</a> · <a href="docs/README.md">How it works</a> · <a href="AGENTS.md">AGENTS.md</a> · <a href="llms.txt">llms.txt</a> · <a href="skills/">Skills</a> · <a href="https://github.com/naman10parikh/acorn/discussions">Discussions</a> · <a href="https://github.com/naman10parikh">All projects</a></p>

**Designs Postgres schemas, makes migrations safe to run and tests row-level security so tenants stay apart.**

Acorn is an agent employee, a packaged specialist agent with its own skills, memory and tests. It owns one job: database. Coding agents use it through its skills, its MCP server and its command line. A scheduled job runs its evals and proposes fixes. A person makes every change.

_Acorn is part of an agent-native play for agent-native systems that can eventually be recursively self-improving and evolving, operated by agent employees._

<p align="center"><img alt="Acorn: a real task, run offline" src="assets/demo.svg" width="880"></p>
<!-- fleet:header:end -->

Acorn is a database engineer for coding agents. Give it a one-line product brief and it picks the tenancy model,
writes the migrations so they apply without taking the site down, isolates each tenant with row-level security
(RLS), and proves the isolation with tests run as the un-privileged role, on a throwaway database and never on
production. It is for agents and teams that build on Postgres, Supabase or Neon. It says what it assumes and where
experts still disagree, and it owns the schema and the data layer only. Powered by Energy.

The name: an acorn is a small seed that holds the whole oak. The schema is the seed of the product. Get the data
model right and everything downstream grows correctly; get it wrong and you re-platform under load.

<!-- fleet:use:start -->
## Use it from any coding agent

**Claude Code**: the plugin brings the skills, sub-agents, hooks and MCP server.

```
/plugin marketplace add naman10parikh/acorn
/plugin install acorn@acorn
```

<details><summary>Its MCP server, Codex, Cursor, Gemini CLI, one skill and the command line</summary>

**Its MCP server**, in any MCP client:

```bash
claude mcp add --transport stdio acorn -- npx -y -p github:naman10parikh/acorn acorn-mcp
codex mcp add acorn -- npx -y -p github:naman10parikh/acorn acorn-mcp
```

Cursor (`.cursor/mcp.json`), Gemini CLI (`.gemini/settings.json`) and most other clients take the same command as JSON:

```json
{
  "mcpServers": {
    "acorn": {
      "command": "npx",
      "args": [
        "-y",
        "-p",
        "github:naman10parikh/acorn",
        "acorn-mcp"
      ]
    }
  }
}
```

**Gemini CLI**: the extension brings the context and the MCP server.

```bash
gemini extensions install https://github.com/naman10parikh/acorn
```

**One skill** (5 in all, in [skills/](skills/)), in any agent that reads Agent Skills:

```bash
gemini skills install https://github.com/naman10parikh/acorn --path skills/design-multitenant-schema
git clone --depth 1 https://github.com/naman10parikh/acorn /tmp/acorn && cp -r /tmp/acorn/skills/design-multitenant-schema ~/.claude/skills/
```

**The command line:**

```bash
npx -y -p github:naman10parikh/acorn acorn --help
```

</details>

Codex, Cursor, OpenCode, GitHub Copilot and other agents read [AGENTS.md](AGENTS.md); Gemini CLI reads [GEMINI.md](GEMINI.md), which imports it. Claude Code reads [CLAUDE.md](CLAUDE.md), which stands on its own. [llms.txt](llms.txt) maps every surface for agents that read first.
<!-- fleet:use:end -->

## Quick start

In one step, straight from GitHub:

```bash
npx -y -p github:naman10parikh/acorn acorn --help
```

From a clone (Node and pnpm; Python 3 for the evals):

```bash
git clone https://github.com/naman10parikh/acorn && cd acorn
pnpm install && pnpm build
node dist/index.js schema "a multi-tenant helpdesk: orgs have members; members file tickets; tickets have messages"
node dist/index.js rls lint test/fixtures/no-rls.sql
node dist/index.js migration safe test/fixtures/bare-check.sql
node dist/index.js brain search "filtered ANN over-filter"
pnpm test && python3 eval/eval.py --l1-only
```

Without a database, `schema` derives 4 tables (orgs, members, tickets, messages), generates the migration and the RLS
policies, and its self-check finds 0 errors. It does not print the SQL: add `--apply` to write it to
`migrations/0001_acorn_schema.sql`. It reaches a database only when `DATABASE_URL` is a local, branch or dev address. `rls lint` flags the table that has no RLS and exits 1. `migration safe` rewrites a bare `CHECK`
into `NOT VALID` plus `VALIDATE`, with a `lock_timeout`. `pnpm test` runs the unit, command line, MCP and chaos tests; tests that need a live
database skip without one. The L1 eval runs 12 checks on Acorn's output, which do not cover all 12 house rules.

## How it works

Its acceptance test is one command:

```bash
acorn schema "a multi-tenant helpdesk: orgs have members; members file tickets; tickets have messages" \
  --provider supabase --apply --verify-rls
```

It applies the migrations to a fresh database and checks one table as `anon`: it must be denied, or see no rows while RLS is on. Separate integration tests check signed-in tenant isolation as `authenticated`. It
never verifies in the Supabase SQL Editor, which runs as `postgres` and bypasses RLS. That mistake let the anon key
read data in 170 apps (CVE-2025-48757). CI runs the test on every push against a pinned `supabase/postgres`
container ([`acceptance.yml`](.github/workflows/acceptance.yml)), along with the golden tasks.

**The CLI.**

| Job | Command |
| --- | --- |
| Design a multi-tenant schema | `acorn schema "<brief>"` |
| Lint, generate or test RLS | `acorn rls {lint,gen,test}` |
| Ship a migration without an outage | `acorn migration {lint,safe,apply}` |
| Plan pgvector search | `acorn vector {plan,recall}` |
| The pooled and direct connection strings | `acorn conn gen` |
| Provision a throwaway database (branch or dev only) | `acorn provision` |
| Plan backup and point-in-time recovery | `acorn backup plan` |
| Health and feature detection | `acorn doctor` |
| Search the expertise brain | `acorn brain search "<q>"` |

`acorn --help` lists every command; lint and doctor accept `--json`. Today `rls test`, `vector recall` and
`migration ledger-backfill` only print guidance; they check nothing.

**The MCP server.** Acorn ships its own MCP server, `acorn-mcp`, with 12 tools that cover most CLI verbs, so a sibling
agent can call `acorn_rls_lint` over JSON-RPC. The lints are deterministic SQL checks: no model and no API key.
The root [`.mcp.json`](.mcp.json) starts it from GitHub, and the A2A card is at
[`.well-known/agent.json`](.well-known/agent.json). Started from GitHub, the server reads a path only inside its
own package, so pass SQL text inline.

**How it thinks.** Senior, calm, evidence-citing. It does not say "RLS is a good practice"; it says "enable RLS on
this table and test as `authenticated`, never in the SQL Editor." Every strong claim carries a receipt: a CVE, a
postmortem, a benchmark or a brain citation. It date-checks itself against the 2025 to 2026 turning points (PG18,
Prisma 7, Drizzle joining PlanetScale, the agent-database threat model) and feature-detects provider capabilities
(`SELECT uuidv7()`) before using them. Where a real split stays open, such as `bigint` or `uuidv7` for primary
keys, it states both sides and the decision rule.

**The brain.** Its expertise lives in [`brain/`](brain/), searchable with `acorn brain search`:
[`EXPERTISE-MAP.md`](brain/EXPERTISE-MAP.md) (the field by job to be done),
[`BATTLE-TESTED-SCENARIOS.md`](brain/BATTLE-TESTED-SCENARIOS.md) (real incidents, which become the golden tasks),
[`KNOWN-PITFALLS.md`](brain/KNOWN-PITFALLS.md), [`OPINIONS.md`](brain/OPINIONS.md),
[`GAPS-AND-DISPUTES.md`](brain/GAPS-AND-DISPUTES.md) and [`TOOL-MATRIX.md`](brain/TOOL-MATRIX.md).

**The nightly loop.** Every day at 09:00 UTC, [`rsi.yml`](.github/workflows/rsi.yml) builds acorn and runs
[`workflows/rsi.workflow.js`](workflows/rsi.workflow.js). It reports the version-gate snapshot, re-runs the L1
eval, checks that the RLS lint runs and flags brain files older than the newest version-gate event. The run keeps
its proposal as an artifact for a person to review. It never applies or merges anything, and an L1 regression
turns it red.

**Boundary.** Acorn owns the schema, migrations, RLS and the data layer only. It emits the migration, the RLS
policy and the connection-string contract; it does not write the app that consumes them (that
is turbo's backend and pixel's web). No agent path of acorn writes to a production database.

<!-- fleet:anatomy:start -->
## What it is made of

Every project in this fleet is graded on the same 11 harness components and on self-improvement. Each mark is backed by a file you can open.

| Component | Grade | Where |
| --- | --- | --- |
| Identity | ✅ | identity/SOUL.md:5 |
| Memory | ✅ | src/brain/search.ts:155 |
| Skills | ✅ | skills/harden-rls/SKILL.md:1 |
| Tools/CLIs | ✅ | package.json:7 |
| Hooks | ✅ | .claude/settings.json:6 |
| Sub-agents | ✅ | .claude/agents/rls-auditor.md:2 |
| MCPs | ✅ | src/mcp/tools.ts:107 |
| Dispatch | ✅ | src/dispatch/schema-flow.ts:78 |
| Evals | ✅ | .github/workflows/acceptance.yml:90 |
| Observability | ✅ | src/dispatch/log-step.ts:62 |
| Sandbox/Infra | ✅ | src/sandbox/provision.ts:35 |
| Self-improvement | ✅ | dsip.json:27 |

✅ real and tested · 🟡 partial, with the reason in the row · ❌ absent
<!-- fleet:anatomy:end -->

## More

- [`AGENTS.md`](AGENTS.md): the agent-facing reference (every CLI verb and MCP tool, the boundary, the 12 house rules).
- [`llms.txt`](llms.txt): the agent-readable map of every surface.
- [`CLAUDE.md`](CLAUDE.md): the operating rules.
- [`identity/SOUL.md`](identity/SOUL.md): the full persona.
- Sibling employees: **turbo** (backend), **pixel** (web), **badge** (auth), **penny** (payments), **rocket** (deploy and CI).

<!-- fleet:footer:start -->
## How it improves itself

It carries its own evals and a self-improvement contract, [`dsip.json`](dsip.json), which says what it may change and how a change is judged. A scheduled job runs its evals and proposes fixes. A person makes every change. Lessons it learns are kept as rules in its memory files.

## Part of a fleet

One of the projects by [Naman Parikh](https://github.com/naman10parikh). Each owns one part of an agent's harness, or of the product around an agent, and all of them follow one standard.

| Related project | What it owns |
| --- | --- |
| [AgentDial](https://github.com/naman10parikh/agentdial) | Identity |
| [WikiMem](https://github.com/naman10parikh/wikimem) | Memory |
| [Skillsmith](https://github.com/naman10parikh/skillsmith) | Skills |
| [Agent Booster](https://github.com/naman10parikh/agent-booster) | Tools / CLIs |
| [Hooksmith](https://github.com/naman10parikh/hooksmith) | Hooks |
| [AgentCast](https://github.com/naman10parikh/agentcast) | Sub-agents |
| [Plugsmith](https://github.com/naman10parikh/plugsmith) | Plugins |
| [Armory](https://github.com/naman10parikh/armory) | MCPs and the component registry |
| [AgentGrid](https://github.com/naman10parikh/agentgrid) | Dispatch |
| [AgentSwarm](https://github.com/naman10parikh/agentswarm) | Dispatch |
| [AgentBench](https://github.com/naman10parikh/agentbench) | Evals |
| [AgentMoney](https://github.com/naman10parikh/agentmoney) | Observability |
| [Sandforge](https://github.com/naman10parikh/sandforge) | Sandbox / Infra |
| [Claude Harness](https://github.com/naman10parikh/claude-harness) | The whole harness, as a template |

## Community

Questions and ideas go to [Discussions](https://github.com/naman10parikh/acorn/discussions); bugs go to [issues](https://github.com/naman10parikh/acorn/issues/new/choose). Follow the work on [X](https://x.com/naman10parikh) and [LinkedIn](https://www.linkedin.com/in/naman-parikh1/).

## Contributing and security

Read [CONTRIBUTING.md](CONTRIBUTING.md). AI-assisted pull requests are welcome. Report a vulnerability privately, as [SECURITY.md](SECURITY.md) explains.

## License

MIT, © 2026 Naman Parikh. See [LICENSE](LICENSE) and [NOTICE](NOTICE).

## Star history

If it is useful to you, a star helps other people find it.

<a href="https://star-history.com/#naman10parikh/acorn&Date"><picture><source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/svg?repos=naman10parikh/acorn&type=Date&theme=dark"><img alt="Star history chart" src="https://api.star-history.com/svg?repos=naman10parikh/acorn&type=Date" width="640"></picture></a>

## Contributors

<a href="https://github.com/naman10parikh/acorn/graphs/contributors"><img alt="Contributors" src="https://contrib.rocks/image?repo=naman10parikh/acorn"></a>
<!-- fleet:footer:end -->
