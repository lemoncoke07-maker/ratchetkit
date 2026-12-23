'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { DEFAULT_CONFIG } = require('../config');

const AGENTS_TEMPLATE = `# Multi-Agent Engineering Constitution (Managed by RatchetKit)

All commits and agent loops in this repository are gated by **RatchetKit** (local MCP server + pre-commit ratchet). Prompts guide intent; the ratchet physically blocks regressions vs \`HEAD\`.

## Non-Negotiable Rules

1. **Zero AI Reward-Hacking**
   - Never add \`@ts-ignore\`, \`@ts-nocheck\`, \`eslint-disable\`, \`as any\`, or \`as unknown as\` to silence compiler errors.
   - Never swallow failures inside empty \`catch {}\` blocks.
   - Never add \`.skip\` / \`.only\` / \`.todo\` or delete existing \`expect()\` / \`assert()\` calls to make a test suite pass.
   - Never reference server secrets (\`process.env.*SECRET\`) inside browser/UI files.

2. **Acyclic 4-Layer Architecture (Tarjan SCC)**
   - Respect unidirectional dependencies: \`contracts\` -> \`domain\` -> \`api/worker\` -> \`ui\`.
   - Zero new circular dependency cycles.

3. **Deterministic React State & Zero UI Slop**
   - Replace synchronous \`useEffect(() => setForm(...), [id])\` with a keyed inner form component (\`<InnerForm key={id} />\`).
   - Use neutral surfaces, 4px spacing grids, and theme tokens; wrap \`<Dialog>\` / \`<Modal>\` in shared UI primitives.

4. **Verify via MCP Before Finishing**
   - Run \`ratchet_verify_staged\` before committing and \`ratchet_run_mutants\` on critical business logic tests.
   - Keep this file under 22,000 bytes so no agent truncates repository rules.
`;

const CLAUDE_TEMPLATE = `# Claude Code Instructions

Follow [AGENTS.md](./AGENTS.md). Call the \`ratchetkit\` MCP tools (\`ratchet_verify_staged\`, \`ratchet_run_mutants\`) before claiming a task is complete.
`;

const CURSOR_RULE_TEMPLATE = `---
description: RatchetKit mechanical anti-cheat, Tarjan cycle, and UI/state ratchet
globs: **/*.{ts,tsx,js,jsx,mjs,cjs,vue,svelte}
alwaysApply: true
---

Follow \`AGENTS.md\`.
- Zero new \`@ts-ignore\`, \`as any\`, empty \`catch {}\`, \`.skip\`, or deleted test assertions.
- Zero new circular imports (Tarjan SCC) or forbidden layer imports.
- Zero synchronous \`setState\` inside \`useEffect\`; use keyed inner components.
- Zero new purple AI gradients, hype copy, off-4px spacing, or hardcoded \`#hex\` outside token files.
`;

const MCP_JSON_TEMPLATE = {
  mcpServers: {
    ratchetkit: {
      command: 'npx',
      args: ['-y', 'ratchetkit', 'mcp']
    }
  }
};

const PRE_COMMIT_HOOK_BLOCK = [
  '# --- RATCHETKIT START ---',
  'if command -v ratchetkit >/dev/null 2>&1; then',
  '  ratchetkit check || exit 1',
  'elif [ -f "./node_modules/.bin/ratchetkit" ]; then',
  '  ./node_modules/.bin/ratchetkit check || exit 1',
  'else',
  '  npx --no-install ratchetkit check || exit 1',
  'fi',
  '# --- RATCHETKIT END ---'
].join('\n');

function initRepository(rootDir, { force = false } = {}) {
  const created = [];
  const skipped = [];

  const writeIfMissing = (relPath, content) => {
    const full = path.join(rootDir, relPath);
    if (fs.existsSync(full) && !force) {
      skipped.push(relPath);
      return;
    }
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content, 'utf8');
    created.push(relPath);
  };

  writeIfMissing('.ratchetkit.json', `${JSON.stringify(DEFAULT_CONFIG, null, 2)}\n`);
  writeIfMissing('AGENTS.md', AGENTS_TEMPLATE);
  writeIfMissing('CLAUDE.md', CLAUDE_TEMPLATE);
  writeIfMissing('.cursor/rules/ratchetkit.mdc', CURSOR_RULE_TEMPLATE);
  writeIfMissing('.mcp.json', `${JSON.stringify(MCP_JSON_TEMPLATE, null, 2)}\n`);

  const gitHooksDir = path.join(rootDir, '.git', 'hooks');
  if (fs.existsSync(path.join(rootDir, '.git'))) {
    fs.mkdirSync(gitHooksDir, { recursive: true });
    const hookPath = path.join(gitHooksDir, 'pre-commit');
    if (!fs.existsSync(hookPath)) {
      fs.writeFileSync(hookPath, `#!/bin/sh\n${PRE_COMMIT_HOOK_BLOCK}\n`, 'utf8');
      fs.chmodSync(hookPath, 0o755);
      created.push('.git/hooks/pre-commit');
    } else {
      const existing = fs.readFileSync(hookPath, 'utf8');
      if (!existing.includes('RATCHETKIT START')) {
        fs.writeFileSync(hookPath, `${existing.trimEnd()}\n\n${PRE_COMMIT_HOOK_BLOCK}\n`, 'utf8');
        fs.chmodSync(hookPath, 0o755);
        created.push('.git/hooks/pre-commit (chained)');
      } else {
        skipped.push('.git/hooks/pre-commit');
      }
    }
  }

  return { created, skipped };
}

module.exports = {
  initRepository
};
