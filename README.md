# RatchetKit

**Zero-dependency MCP server + mechanical Git-hook ratchets that physically stop AI coding agents from cheating, creating circular imports, or rotting your codebase.**

Prompt files (`CLAUDE.md`, `.cursorrules`) decay once context compacts. RatchetKit verifies your repository deterministically at commit time (`git write-tree` vs `HEAD`) and directly inside your agent loop via **Model Context Protocol (MCP)**.

## 5 Mechanical Ratchets (0 npm Dependencies)

1. **Multiset AI Reward-Hacking Gate**
   Blocks net-new `@ts-ignore`, `@ts-nocheck`, `eslint-disable`, `as any`, `as unknown as`, empty `catch {}` blocks, `.skip` / `.only` / `.todo` test bypasses, deleted `expect()`/`assert()` calls, and server secret env references (`process.env.*SECRET`) inside browser/UI files. Moving lines never triggers a false positive.
2. **Tarjan SCC Circular Import & 4-Layer DAG Ratchet**
   Runs `O(V + E)` Tarjan strongly-connected-components detection across relative and `@/` imports, catching self-loops and multi-file dependency cycles plus forbidden cross-layer edges (`contracts -> domain -> api -> ui`).
3. **Fault-Injection Mutation Test Oracle (`ratchetkit mutate`)**
   Copies target files into a disposable temp directory (never mutating working files), verifies baseline tests pass first, injects semantic operator/boundary faults, and scores whether AI-written tests actually catch real bugs (`CAUGHT` vs `MISSED`).
4. **UI Craft, Design Token & Sync `useEffect` State Reset Ratchet**
   Blocks synchronous `setState` inside `useEffect`, hardcoded `#hex`/`rgba()` outside token folders, unwrapped raw `<Dialog>`/`<Modal>`, purple-gradient AI slop, hype copy, decorative chrome emojis, and off-4px spacing (`mt-[13px]`).
5. **Secret Shield & Parallel Agent Shadow Git Vault**
   Scans added diff lines for live provider keys (Anthropic, OpenAI, Stripe, AWS, GitHub, Google) and snapshots uncommitted WIP across concurrent agent tabs to `refs/snapshots/*` via a disposable `GIT_INDEX_FILE`.

## Quick Start

```bash
# Score any repository (0-100 Integrity Score, no install required)
npx ratchetkit audit --share

# Install pre-commit ratchet + .mcp.json + AGENTS.md + CLAUDE.md + Cursor rules
npx ratchetkit init

# Register as a local stdio MCP server in Claude Code
claude mcp add ratchetkit -- npx -y ratchetkit mcp

# Prove critical business logic tests aren't fake/tautological
npx ratchetkit mutate src/billing.mjs --cmd "node --test test/billing.test.mjs"
```

## MCP Tools Exposed (`ratchetkit mcp`)

- `ratchet_audit_repo` — Full 0–100 Integrity Audit
- `ratchet_verify_staged` — Immutable `git write-tree` vs `HEAD` pre-commit check
- `ratchet_run_mutants` — Isolated fault-injection mutation test oracle
- `ratchet_snapshot_vault` — Zero-touch shadow Git snapshots for parallel multi-agent safety

Supports both newline-delimited JSON-RPC 2.0 (MCP `2024-11-05` / `2025-03-26`) and `Content-Length` framing.

## RatchetKit Pro — Production SaaS Monorepo (`$99 Launch` / `$149 Reg`)

Get the complete, runnable, test-verified 5-package multi-tenant SaaS architecture at **[ratchetkit.pages.dev](https://ratchetkit.pages.dev)**:

1. **`edge-tenant-engine`** — Cloudflare Durable Object SQLite-per-tenant + monotonic migration collision guard + integer-cent Double-Entry Ledger + 5s/5m resilient edge cache (`~$5/mo` base for 1,000+ isolated tenants)
2. **`surge-fairdrop`** — Bot-proof 1-second latency-equalized surge ordering + SHA-256 commitment/reveal provably-fair lottery & public audit receipt
3. **`zero-leak-rbac`** — Recursive multi-role response projection guard + twin-subject isomorphism contract
4. **`deterministic-actions`** — `Preview === Execution` cryptographic scope digest contract + single-flight lock + keyed React dialog primitive
5. **`polar-edge-billing`** — Pure WebCrypto (`crypto.subtle`) Polar.sh / Lemon Squeezy webhook verifier + idempotent entitlement provisioning

## License

MIT License. UI anti-slop heuristics inspired in part by the open [unslop](https://heydamir.design/unslop) specification by Damir Sokolovsky ([@heydamir](https://x.com/heydamir), CC BY 4.0).
