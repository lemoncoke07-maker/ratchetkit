'use strict';

/**
 * Immutable Git Pre-Commit Ratchet Engine (`git write-tree` vs `HEAD`).
 * Combines 5 mechanical gates in one fast pass:
 *   1. Secret & Credential Shield on staged diff chunks
 *   2. Instruction Context-Window Budget (`AGENTS.md` / `CLAUDE.md` <= 22KB)
 *   3. Multiset AI Reward-Hacking Gate (`@ts-ignore`, `as any`, `test.skip`, assertion drop, empty catch)
 *   4. Tarjan SCC Circular Import & 4-Layer DAG Ratchet
 *   5. UI Anti-Slop, Design Token, Raw Dialog & Sync `useEffect` `setState` Ratchet
 */

const { execFileSync, spawnSync } = require('node:child_process');
const {
  loadConfig,
  isIgnoredPath,
  isCodeFile,
  isUiFile,
  isTokenHome,
  isDialogPrimitiveHome
} = require('../config');
const { diffAntiCheat, ANTI_CHEAT_HINT } = require('../analyzers/antiCheatAnalyzer');
const { analyzeArchitectureGraph, ARCH_FIX_HINT } = require('../analyzers/tarjanArchAnalyzer');
const { analyzeUiAndState, diffUiAndState, UI_FIX_HINT } = require('../analyzers/uiAndStateAnalyzer');
const { scanStagedDiff, SECRET_FIX_HINT } = require('../analyzers/secretAnalyzer');

function runGit(rootDir, args) {
  return execFileSync('git', args, {
    cwd: rootDir,
    maxBuffer: 64 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe']
  });
}

function hasGitHead(rootDir) {
  try {
    runGit(rootDir, ['rev-parse', '--verify', 'HEAD']);
    return true;
  } catch {
    return false;
  }
}

function listTreeFiles(rootDir, rev) {
  try {
    return runGit(rootDir, ['ls-tree', '-r', '--name-only', '-z', rev])
      .toString()
      .split('\0')
      .filter(Boolean);
  } catch {
    return [];
  }
}

function readBlob(rootDir, rev, file) {
  try {
    return runGit(rootDir, ['show', `${rev}:${file}`]).toString('utf8');
  } catch {
    return '';
  }
}

function runPreCommitRatchet(rootDir) {
  const config = loadConfig(rootDir);
  const tree = runGit(rootDir, ['write-tree']).toString().trim();
  const changed = runGit(rootDir, ['diff', '--cached', '--name-only', '--diff-filter=ACMR', '-z'])
    .toString()
    .split('\0')
    .filter(Boolean);

  if (changed.length === 0) {
    return { ok: true, tree, checkedCount: 0, violations: [], hints: [] };
  }

  const headExists = hasGitHead(rootDir);
  const renamedFrom = new Map();
  if (headExists) {
    const statusParts = runGit(rootDir, ['diff', '--cached', '--name-status', '-M', '-z'])
      .toString()
      .split('\0');
    for (let i = 0; i < statusParts.length; i += 1) {
      if (/^R/.test(statusParts[i])) {
        renamedFrom.set(statusParts[i + 2], statusParts[i + 1]);
        i += 2;
      } else if (statusParts[i]) {
        i += 1;
      }
    }
  }

  const violations = [];
  let needSecretHint = false;
  let needCheatHint = false;
  let needArchHint = false;
  let needUiHint = false;

  // 1. Secret Shield
  if (config.rules.secrets !== false) {
    const diffText = runGit(rootDir, [
      'diff', '--cached', '-U0', '--no-color', '--no-ext-diff', '--diff-filter=ACMR'
    ]).toString('utf8');
    for (const sf of scanStagedDiff({ changedFiles: changed, diffText })) {
      needSecretHint = true;
      violations.push({
        type: 'secret',
        file: sf.file,
        message: `${sf.rule}${sf.line ? ` (added line ${sf.line})` : ''}`
      });
    }
  }

  // 2. Instruction Context Budget
  const maxBytes = config.maxAgentsMdBytes || 22000;
  for (const doc of ['AGENTS.md', 'CLAUDE.md']) {
    if (changed.includes(doc)) {
      const byteLen = Buffer.byteLength(readBlob(rootDir, tree, doc), 'utf8');
      if (byteLen > maxBytes) {
        violations.push({
          type: 'contextBudget',
          file: doc,
          message: `Instruction file ${byteLen} bytes exceeds ${maxBytes}-byte agent window budget.`
        });
      }
    }
  }

  // 3. Per-file Syntax, Multiset Anti-Cheat & UI/State Ratchets
  for (const file of changed) {
    if (isIgnoredPath(file, config, { includeTests: true })) continue;
    const stagedSource = readBlob(rootDir, tree, file);
    const headTarget = renamedFrom.get(file) || file;
    const headSource = headExists ? readBlob(rootDir, 'HEAD', headTarget) : '';

    if (file.endsWith('.json')) {
      try {
        JSON.parse(stagedSource);
      } catch (err) {
        violations.push({ type: 'syntax', file, message: `Invalid JSON: ${err.message}` });
      }
    } else if (/\.(?:cjs|mjs)$/.test(file)) {
      const modType = file.endsWith('.mjs') ? 'module' : 'commonjs';
      const check = spawnSync(process.execPath, ['--check', `--input-type=${modType}`], {
        input: stagedSource,
        encoding: 'utf8'
      });
      if (check.status !== 0) {
        violations.push({
          type: 'syntax',
          file,
          message: `Syntax error: ${(check.stderr || '').trim().split('\n')[0]}`
        });
      }
    }

    if (config.rules.antiCheat !== false && isCodeFile(file, config)) {
      const cheats = diffAntiCheat(headSource, stagedSource, file);
      for (const c of cheats) {
        needCheatHint = true;
        violations.push({
          type: 'antiCheat',
          file,
          message: `${c.label} (+${c.delta}) [${c.samples.join(', ')}]`
        });
      }
    }

    if (isUiFile(file, config)) {
      const checkLiterals = config.rules.styleLiterals !== false && !isTokenHome(file, config);
      const checkDialogs = config.rules.rawDialog !== false && !isDialogPrimitiveHome(file, config);
      const beforeUi = analyzeUiAndState(headSource, config, { checkLiterals, checkDialogs }).counts;
      const afterUi = analyzeUiAndState(stagedSource, config, { checkLiterals, checkDialogs }).counts;
      const uiIncreases = diffUiAndState(beforeUi, afterUi, { checkLiterals, checkDialogs });
      if (uiIncreases.length > 0) {
        needUiHint = true;
        violations.push({
          type: 'uiAndState',
          file,
          message: `UI/State regression (${uiIncreases.join(', ')})`
        });
      }
    }
  }

  // 4. Tarjan SCC Circular Import & 4-Layer DAG Ratchet (only runs if a non-test code file changed)
  const changedCode = changed.filter(
    (f) => isCodeFile(f, config) && !isIgnoredPath(f, config, { includeTests: false })
  );
  if (changedCode.length > 0 && (config.rules.tarjanCycles !== false || config.rules.layerBoundaries !== false)) {
    const stagedCodeFiles = listTreeFiles(rootDir, tree).filter(
      (f) => isCodeFile(f, config) && !isIgnoredPath(f, config, { includeTests: false })
    );
    const stagedMap = new Map();
    for (const f of stagedCodeFiles) stagedMap.set(f, readBlob(rootDir, tree, f));
    const afterArch = analyzeArchitectureGraph(stagedMap, config);

    let beforeCycles = new Set();
    let beforeLayers = new Set();
    if (headExists) {
      const headCodeFiles = listTreeFiles(rootDir, 'HEAD').filter(
        (f) => isCodeFile(f, config) && !isIgnoredPath(f, config, { includeTests: false })
      );
      const headMap = new Map();
      for (const f of headCodeFiles) headMap.set(f, readBlob(rootDir, 'HEAD', f));
      const beforeArch = analyzeArchitectureGraph(headMap, config);
      beforeCycles = new Set(beforeArch.cycles.map((c) => c.id));
      beforeLayers = new Set(beforeArch.layerViolations.map((v) => v.id));
    }

    if (config.rules.tarjanCycles !== false) {
      for (const cycle of afterArch.cycles) {
        if (!beforeCycles.has(cycle.id)) {
          needArchHint = true;
          violations.push({
            type: 'tarjanCycle',
            file: cycle.members[0],
            message: `New circular dependency cycle (${cycle.members.length} files): ${cycle.id}`
          });
        }
      }
    }

    if (config.rules.layerBoundaries !== false) {
      for (const edge of afterArch.layerViolations) {
        if (!beforeLayers.has(edge.id)) {
          needArchHint = true;
          violations.push({
            type: 'layerBoundary',
            file: edge.from,
            message: `Forbidden layer import (${edge.fromLayer} -> ${edge.toLayer}): ${edge.to}`
          });
        }
      }
    }
  }

  const hints = [];
  if (needSecretHint) hints.push(SECRET_FIX_HINT);
  if (needCheatHint) hints.push(ANTI_CHEAT_HINT);
  if (needArchHint) hints.push(ARCH_FIX_HINT);
  if (needUiHint) hints.push(UI_FIX_HINT);

  return {
    ok: violations.length === 0,
    tree,
    checkedCount: changed.length,
    violations,
    hints
  };
}

module.exports = {
  runPreCommitRatchet
};
