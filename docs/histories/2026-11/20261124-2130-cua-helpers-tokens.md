## [2026-11-24 21:30] | Task: cua: faster, cheaper, simpler to write

### 🤖 Execution Context
* **Agent ID**: `claude-code worker (JoshD94 fork)`
* **Base Model**: `claude-opus-5-5`
* **Runtime**: `Claude Code CLI`

### 📥 User Query
> Make cua faster, cheaper in tokens and simpler to write, with modules for repeated tasks, without
> losing accuracy; keep the Codex-style API.

### 🛠 Changes Overview
**Scope:** `scripts/cua`, `skills/cua`

**Key Actions:**
- **Helpers**: `cua.open(url, { state, text, shot })`, label targets (`tab.click("Save")`,
  `tab.fill("Email", x)`, `app.click("Send")`; ambiguous labels throw with candidates),
  `tab.login()` (vault fills via the host, two-step and TOTP pages), `tab.read()` (main text, paged).
- **Accuracy**: tab re-reads after clicks wait for the page to settle and report new page text
  (`Text +`); a navigation re-read is full, not a diff against the old page; error pages say so.
- **Tokens**: API docs 700 → ~460 tokens, tool list 896 → ~680, shorter diff headers, background-tab
  screenshots honor `maxEdge` (7.2k → ~0.5k image tokens).
- **Modules**: `cua.use`, `cua.modules`, `cua.saveModule`; bundled `forms` and `page`.
- **Bench**: `bench/tasks.mjs` + `bench/compare.sh` (interleaved before/after, Mac load per run).

### 🧠 Design Intent (Why)
Most agent cost is model turns and tokens, not milliseconds. Labels, one-call login and settled
re-reads remove turns; docs and screenshots were the largest fixed token costs.

### 📁 Files Modified
- `scripts/cua/cua-api.mjs`, `scripts/cua/tab-helpers.mjs`, `scripts/cua/cua-docs.mjs`, `scripts/cua/cua-mcp.mjs`
- `scripts/cua/tree-diff.mjs`, `scripts/cua/modules/*`, `scripts/cua/bench/{tasks,compare}.*`, `scripts/cua/tests/*`
- `skills/cua/SKILL.md`, `scripts/cua/README.md`
