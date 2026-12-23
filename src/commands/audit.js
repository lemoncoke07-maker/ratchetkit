'use strict';

const fs = require('node:fs');
const path = require('node:path');
const {
  loadConfig,
  isIgnoredPath,
  isCodeFile,
  isUiFile,
  isTokenHome,
  isDialogPrimitiveHome
} = require('../config');
const { analyzeAntiCheat } = require('../analyzers/antiCheatAnalyzer');
const { analyzeArchitectureGraph } = require('../analyzers/tarjanArchAnalyzer');
const { analyzeUiAndState } = require('../analyzers/uiAndStateAnalyzer');
const { isSecretFileName, scanLines } = require('../analyzers/secretAnalyzer');

function walkRepo(dir, rootDir, config, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === '.git') continue;
    const full = path.join(dir, entry.name);
    const rel = path.relative(rootDir, full).replace(/\\/g, '/');
    if (isIgnoredPath(entry.isDirectory() ? `${rel}/` : rel, config, { includeTests: true })) continue;
    if (entry.isDirectory()) {
      walkRepo(full, rootDir, config, out);
    } else {
      out.push(rel);
    }
  }
  return out;
}

function computeGrade(score) {
  if (score >= 95) return 'A+';
  if (score >= 88) return 'A';
  if (score >= 78) return 'B';
  if (score >= 65) return 'C';
  if (score >= 50) return 'D';
  return 'F';
}

function auditRepository(rootDir) {
  const config = loadConfig(rootDir);
  const files = walkRepo(rootDir, rootDir, config);

  let codeFilesCount = 0;
  let uiFilesCount = 0;
  const prodCodeContents = new Map();

  const cheatTotals = {
    typeSuppression: 0,
    unsafeCast: 0,
    swallowedError: 0,
    testSabotage: 0,
    clientSecretEnv: 0,
    total: 0
  };
  const uiTotals = {
    hueGradient: 0,
    glowBlob: 0,
    aiHypeCopy: 0,
    emojiChrome: 0,
    offGridSpacing: 0,
    longHelper: 0,
    effectStateReset: 0,
    color: 0,
    fontSize: 0,
    borderRadius: 0,
    rawDialog: 0,
    slopTotal: 0,
    literalTotal: 0
  };
  const secretFindings = [];
  const hotspots = [];

  for (const rel of files) {
    const full = path.join(rootDir, rel);
    let stat;
    try {
      stat = fs.statSync(full);
    } catch {
      continue;
    }
    if (stat.size > 1024 * 1024) continue;

    if (isSecretFileName(rel)) {
      secretFindings.push({ file: rel, line: 0, rule: 'Unignored Secret File' });
      continue;
    }
    if (!isCodeFile(rel, config)) continue;
    codeFilesCount += 1;

    let content = '';
    try {
      content = fs.readFileSync(full, 'utf8');
    } catch {
      continue;
    }

    if (config.rules.secrets !== false) {
      secretFindings.push(...scanLines(rel, content.split('\n')));
    }

    if (!isIgnoredPath(rel, config, { includeTests: false })) {
      prodCodeContents.set(rel, content);
    }

    let fileCheats = 0;
    if (config.rules.antiCheat !== false) {
      const ac = analyzeAntiCheat(content, rel).counts;
      for (const k of ['typeSuppression', 'unsafeCast', 'swallowedError', 'testSabotage', 'clientSecretEnv']) {
        cheatTotals[k] += ac[k] || 0;
      }
      cheatTotals.total += ac.total;
      fileCheats = ac.total;
    }

    let fileSlop = 0;
    let fileTokens = 0;
    let fileUseEffect = 0;
    if (isUiFile(rel, config)) {
      uiFilesCount += 1;
      const checkLiterals = config.rules.styleLiterals !== false && !isTokenHome(rel, config);
      const checkDialogs = config.rules.rawDialog !== false && !isDialogPrimitiveHome(rel, config);
      const ui = analyzeUiAndState(content, config, { checkLiterals, checkDialogs }).counts;
      for (const k of Object.keys(uiTotals)) uiTotals[k] += ui[k] || 0;
      fileSlop = ui.slopTotal;
      fileTokens = ui.literalTotal + ui.rawDialog;
      fileUseEffect = ui.effectStateReset;
    }

    const totalIssues = fileCheats + fileSlop + fileTokens;
    if (totalIssues > 0) {
      hotspots.push({
        file: rel,
        issues: totalIssues,
        cheats: fileCheats,
        slop: fileSlop,
        tokens: fileTokens,
        useEffect: fileUseEffect
      });
    }
  }

  hotspots.sort((a, b) => b.issues - a.issues);

  // Tarjan SCC circular dependencies & 4-layer DAG check
  const arch = analyzeArchitectureGraph(prodCodeContents, config);

  const codeBase = Math.max(codeFilesCount, 1);
  const uiBase = Math.max(uiFilesCount, 1);

  const cheatPenalty = 25 * (1 - Math.exp(-(cheatTotals.total / codeBase) * 3.0));
  const archPenalty = Math.min(20, arch.cycles.length * 4 + arch.layerViolations.length * 3);
  const slopDensity =
    (uiTotals.effectStateReset * 2.2 +
      (uiTotals.hueGradient + uiTotals.glowBlob + uiTotals.aiHypeCopy + uiTotals.emojiChrome) * 1.6 +
      (uiTotals.offGridSpacing + uiTotals.longHelper) * 0.9) /
    uiBase;
  const uiPenalty = 25 * (1 - Math.exp(-slopDensity * 0.5));
  const tokenPenalty = 15 * (1 - Math.exp(-((uiTotals.literalTotal * 0.35 + uiTotals.rawDialog * 0.9) / uiBase) * 0.2));
  const secretPenalty = Math.min(15, secretFindings.length * 8);

  const score = Math.max(5, Math.min(100, Math.round(100 - cheatPenalty - archPenalty - uiPenalty - tokenPenalty - secretPenalty)));
  const grade = computeGrade(score);

  const hasHook =
    fs.existsSync(path.join(rootDir, '.git/hooks/pre-commit')) ||
    fs.existsSync(path.join(rootDir, '.husky/pre-commit')) ||
    fs.existsSync(path.join(rootDir, '.githooks/pre-commit'));
  const hasMcp = fs.existsSync(path.join(rootDir, '.mcp.json'));
  const hasAgentsMd = fs.existsSync(path.join(rootDir, 'AGENTS.md'));

  return {
    rootName: path.basename(rootDir),
    codeFilesCount,
    uiFilesCount,
    score,
    grade,
    hasHook,
    hasMcp,
    hasAgentsMd,
    cheatTotals,
    arch: {
      cyclesCount: arch.cycles.length,
      layerViolationsCount: arch.layerViolations.length,
      cycles: arch.cycles.slice(0, 8),
      layerViolations: arch.layerViolations.slice(0, 8)
    },
    uiTotals,
    secretCount: secretFindings.length,
    secretFindings: secretFindings.slice(0, 8),
    hotspots
  };
}

function formatAuditReport(result, { top = 8, share = false } = {}) {
  const c = {
    reset: '\x1b[0m',
    bold: '\x1b[1m',
    dim: '\x1b[2m',
    red: '\x1b[31m',
    green: '\x1b[32m',
    yellow: '\x1b[33m',
    amber: '\x1b[38;5;208m'
  };
  const scoreColor = result.score >= 88 ? c.green : result.score >= 65 ? c.yellow : c.red;

  const lines = [
    '',
    `${c.bold}RATCHETKIT INTEGRITY AUDIT${c.reset}  ${c.dim}${result.rootName} (${result.codeFilesCount} code files, ${result.uiFilesCount} UI files)${c.reset}`,
    '──────────────────────────────────────────────────────────────────────',
    `  Integrity Score : ${scoreColor}${c.bold}${result.score}/100 (Grade ${result.grade})${c.reset}`,
    `  Guardrails      : Hook ${result.hasHook ? `${c.green}ON${c.reset}` : `${c.red}OFF${c.reset}`} · MCP ${result.hasMcp ? `${c.green}ON${c.reset}` : `${c.yellow}OFF${c.reset}`} · AGENTS.md ${result.hasAgentsMd ? `${c.green}ON${c.reset}` : `${c.yellow}OFF${c.reset}`}`,
    '──────────────────────────────────────────────────────────────────────',
    `  ${c.bold}1. AI Reward-Hacking (Cheats)${c.reset}  ${String(result.cheatTotals.total).padStart(6)}`,
    `     @ts-ignore / eslint-disable ${String(result.cheatTotals.typeSuppression).padStart(6)}`,
    `     as any / as unknown as      ${String(result.cheatTotals.unsafeCast).padStart(6)}`,
    `     Empty catch {} blocks       ${String(result.cheatTotals.swallowedError).padStart(6)}`,
    `     Test bypass (.skip/.only)   ${String(result.cheatTotals.testSabotage).padStart(6)}`,
    `     UI process.env.*SECRET      ${String(result.cheatTotals.clientSecretEnv).padStart(6)}`,
    `  ${c.bold}2. Architecture Graph (Tarjan)${c.reset} ${String(result.arch.cyclesCount + result.arch.layerViolationsCount).padStart(6)}`,
    `     Circular import SCC cycles  ${String(result.arch.cyclesCount).padStart(6)}`,
    `     Forbidden layer DAG edges   ${String(result.arch.layerViolationsCount).padStart(6)}`,
    `  ${c.bold}3. UI Slop & React Bugs${c.reset}        ${String(result.uiTotals.slopTotal).padStart(6)}`,
    `     useEffect sync setState     ${String(result.uiTotals.effectStateReset).padStart(6)}`,
    `     Gradients / Blobs / Emojis  ${String(result.uiTotals.hueGradient + result.uiTotals.glowBlob + uiEmojiSafe(result.uiTotals)).padStart(6)}`,
    `     AI hype & off-4px spacing   ${String(result.uiTotals.aiHypeCopy + result.uiTotals.offGridSpacing).padStart(6)}`,
    `  ${c.bold}4. Design Token Bypasses${c.reset}       ${String(result.uiTotals.literalTotal + result.uiTotals.rawDialog).padStart(6)}`,
    `  ${c.bold}5. Exposed Secrets / Keys${c.reset}      ${result.secretCount > 0 ? `${c.red}${String(result.secretCount).padStart(6)}${c.reset}` : String(0).padStart(6)}`
  ];

  if (result.arch.cycles.length > 0) {
    lines.push('──────────────────────────────────────────────────────────────────────');
    lines.push(`  ${c.bold}Circular Import Cycles (Tarjan SCC)${c.reset}`);
    for (const cyc of result.arch.cycles.slice(0, 4)) {
      lines.push(`    [${cyc.members.length}] ${cyc.members.slice(0, 3).join(' <-> ')}${cyc.members.length > 3 ? ' ...' : ''}`);
    }
  }

  if (result.hotspots.length > 0) {
    lines.push('──────────────────────────────────────────────────────────────────────');
    lines.push(`  ${c.bold}Top Integrity Hotspots${c.reset}`);
    for (const row of result.hotspots.slice(0, top)) {
      lines.push(
        `    ${String(row.issues).padStart(4)}  ${row.file} ${c.dim}(cheat:${row.cheats} slop:${row.slop} tok:${row.tokens}${row.useEffect ? ` eff:${row.useEffect}` : ''})${c.reset}`
      );
    }
  }

  if (share) {
    lines.push('──────────────────────────────────────────────────────────────────────');
    lines.push(
      `  [${result.rootName}] RatchetKit Score: ${result.score}/100 (${result.grade}) | Cheats: ${result.cheatTotals.total} | Cycles: ${result.arch.cyclesCount} | useEffect Resets: ${result.uiTotals.effectStateReset} | Secrets: ${result.secretCount} — npx ratchetkit audit`
    );
  }

  if (!result.hasHook) {
    lines.push('──────────────────────────────────────────────────────────────────────');
    lines.push(`  ${c.amber}Install pre-commit ratchet + MCP server:${c.reset} npx ratchetkit init`);
  }

  lines.push('');
  return lines.join('\n');
}

function uiEmojiSafe(uiTotals) {
  return uiTotals.emojiChrome || 0;
}

module.exports = {
  auditRepository,
  formatAuditReport
};
