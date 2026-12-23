#!/usr/bin/env node
'use strict';

const path = require('node:path');
const { auditRepository, formatAuditReport } = require('../src/commands/audit');
const { initRepository } = require('../src/commands/init');
const { runPreCommitRatchet } = require('../src/ratchet/gitRatchet');
const { runMutationAudit } = require('../src/mutants/mutationRunner');
const { listSnapshots, takeSnapshot, showSnapshotFile } = require('../src/snapshot/worktreeVault');
const { startStdioMcpServer } = require('../src/mcp/stdioServer');
const pkg = require('../package.json');

function printHelp() {
  console.log(`
ratchetkit v${pkg.version} — Zero-dependency MCP server & mechanical Git-hook ratchets

Usage:
  ratchetkit audit [--top N] [--json] [--share]        Score repo integrity (0-100)
  ratchetkit init [--force]                            Install hook + .mcp.json + AGENTS.md + Cursor/Claude rules
  ratchetkit check                                     Compare staged index tree vs HEAD (blocks regressions only)
  ratchetkit mutate <file> --cmd "<test>" [--max N]    Fault-injection mutation oracle (catches fake AI tests)
  ratchetkit snapshot [take|list|show <id> <file>]     Zero-touch shadow Git vault for parallel agents
  ratchetkit mcp                                       Start local stdio Model Context Protocol (MCP) server

Global flags:
  --cwd <dir>                                          Run against a specific repository root
  --version, -v                                        Print version
  --help, -h                                           Print help

MCP quick setup (Claude Code):
  claude mcp add ratchetkit -- npx -y ratchetkit mcp

Production SaaS Monorepo (Cloudflare DO-SQLite + Double-Entry Ledger + FairDrop + Zero-Leak RBAC):
  https://ratchetkit.pages.dev
`);
}

function main(argv) {
  const args = [...argv];
  let rootDir = process.cwd();
  const cwdIdx = args.indexOf('--cwd');
  if (cwdIdx >= 0 && args[cwdIdx + 1]) {
    rootDir = path.resolve(args[cwdIdx + 1]);
    args.splice(cwdIdx, 2);
  }

  const cmd = args.shift() || 'audit';

  if (cmd === '--help' || cmd === '-h' || cmd === 'help') {
    printHelp();
    return 0;
  }

  if (cmd === '--version' || cmd === '-v') {
    console.log(pkg.version);
    return 0;
  }

  if (cmd === 'mcp') {
    startStdioMcpServer({ defaultRoot: rootDir });
    return undefined; // keep event loop alive for stdio stream
  }

  if (cmd === 'audit') {
    const isJson = args.includes('--json');
    const isShare = args.includes('--share');
    const topIdx = args.indexOf('--top');
    const top = topIdx >= 0 ? Number(args[topIdx + 1]) || 8 : 8;
    const result = auditRepository(rootDir);
    if (isJson) {
      console.log(JSON.stringify(result, null, 2));
    } else {
      console.log(formatAuditReport(result, { top, share: isShare }));
    }
    return 0;
  }

  if (cmd === 'init') {
    const force = args.includes('--force');
    const { created, skipped } = initRepository(rootDir, { force });
    console.log('\nRatchetKit initialized:');
    for (const f of created) console.log(`  + created  ${f}`);
    for (const f of skipped) console.log(`  = kept     ${f}`);
    console.log('\nNext: run `npx ratchetkit audit` or `claude mcp add ratchetkit -- npx -y ratchetkit mcp`.\n');
    return 0;
  }

  if (cmd === 'check') {
    const res = runPreCommitRatchet(path.resolve(rootDir));
    if (res.ok) {
      console.log(`[ratchetkit] LOCKED & CLEAN — ${res.checkedCount} staged path(s) passed all 5 ratchets.`);
      return 0;
    }
    console.error(`\n[ratchetkit] COMMIT BLOCKED — ${res.violations.length} regression(s) detected vs HEAD:\n`);
    for (const v of res.violations) {
      console.error(`  x ${v.file}: ${v.message}`);
    }
    if (res.hints && res.hints.length > 0) {
      console.error(`\n${res.hints.join('\n\n')}\n`);
    }
    return 1;
  }

  if (cmd === 'mutate') {
    const isJson = args.includes('--json');
    const cmdIdx = args.indexOf('--cmd');
    const maxIdx = args.indexOf('--max');
    const testCmd = cmdIdx >= 0 ? args[cmdIdx + 1] : '';
    const maxMutants = maxIdx >= 0 ? Number(args[maxIdx + 1]) || 12 : 12;
    const targetFile = args.find(
      (a, idx) =>
        !a.startsWith('-') &&
        !(cmdIdx >= 0 && idx === cmdIdx + 1) &&
        !(maxIdx >= 0 && idx === maxIdx + 1)
    );
    if (!targetFile || !testCmd) {
      console.error('Usage: ratchetkit mutate <targetFile> --cmd "<testCmd>" [--max N] [--json]');
      return 1;
    }
    const report = runMutationAudit({ rootDir, targetFile, testCmd, maxMutants });
    if (isJson) {
      console.log(JSON.stringify(report, null, 2));
    } else if (report.status === 'UNMEASURED') {
      console.error(`[ratchetkit mutate] UNMEASURED — ${report.reason}`);
      return 2;
    } else if (report.status === 'NO_MUTANTS') {
      console.log(`[ratchetkit mutate] NO_MUTANTS in ${report.targetFile}`);
    } else {
      console.log(`\nRATCHETKIT MUTATION ORACLE — ${report.targetFile}`);
      console.log(`  Kill Score : ${report.score}% (${report.caught} CAUGHT / ${report.missed} MISSED of ${report.total})`);
      for (const r of report.results) {
        const mark = r.outcome === 'CAUGHT' ? '✓' : '!';
        console.log(`  ${mark} [${r.outcome.padEnd(6)}] L${r.line}: ${r.label}  (${r.before})`);
      }
      console.log('');
    }
    return report.missed > 0 ? 1 : 0;
  }

  if (cmd === 'snapshot') {
    const sub = args.shift() || 'take';
    if (sub === 'take') {
      const snap = takeSnapshot(rootDir);
      if (snap.skipped) {
        console.log(`[ratchetkit vault] skipped (${snap.skipped}${snap.latest ? `: matches ${snap.latest}` : ''})`);
      } else {
        console.log(`[ratchetkit vault] saved refs/snapshots/${snap.name} (${snap.commit.slice(0, 8)})`);
      }
      return 0;
    }
    if (sub === 'list') {
      const list = listSnapshots(rootDir);
      if (list.length === 0) {
        console.log('[ratchetkit vault] no snapshots recorded yet.');
      } else {
        for (const item of list) {
          console.log(`${item.name}  ${item.commit.slice(0, 8)}  ${new Date(item.timeMs).toISOString()}`);
        }
      }
      return 0;
    }
    if (sub === 'show') {
      const [snapName, relFile] = args;
      if (!snapName || !relFile) {
        console.error('Usage: ratchetkit snapshot show <snapshot-id> <relative-path>');
        return 1;
      }
      process.stdout.write(showSnapshotFile(rootDir, snapName, relFile));
      return 0;
    }
  }

  console.error(`Unknown command: ${cmd}`);
  printHelp();
  return 1;
}

const code = main(process.argv.slice(2));
if (typeof code === 'number') {
  process.exitCode = code;
}
