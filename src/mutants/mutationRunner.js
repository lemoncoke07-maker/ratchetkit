'use strict';

/**
 * RatchetKit Fault-Injection Mutation Test Oracle (Zero Dependencies).
 *
 * AI coding agents frequently write tautological tests that pass even when business
 * logic is broken. `ratchetkit mutate` clones the target repository files into a
 * disposable temp directory (NEVER mutating working tree files!), verifies baseline
 * tests pass first, injects semantic faults one by one, and reports:
 *   - CAUGHT     : test suite failed on the mutant (real test coverage!)
 *   - MISSED     : test suite STILL PASSED on the mutant (fake/weak test blind spot!)
 *   - UNMEASURED : baseline failed without mutation (aborted cleanly)
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const MUTATION_RULES = [
  { id: 'strict-eq-flip', from: '===', to: '!==', label: 'Flip === to !==' },
  { id: 'strict-neq-flip', from: '!==', to: '===', label: 'Flip !== to ===' },
  { id: 'gte-to-gt', from: '>=', to: '>', label: 'Off-by-one >= to >' },
  { id: 'lte-to-lt', from: '<=', to: '<', label: 'Off-by-one <= to <' },
  { id: 'gt-to-gte', from: ' > ', to: ' >= ', label: 'Boundary > to >=' },
  { id: 'and-to-or', from: '&&', to: '||', label: 'Logic && to ||' },
  { id: 'return-true-false', from: 'return true;', to: 'return false;', label: 'Invert return true' },
  { id: 'return-false-true', from: 'return false;', to: 'return true;', label: 'Invert return false' },
  { id: 'plus-to-minus', from: ' + 1', to: ' - 1', label: 'Off-by-one +1 to -1' }
];

function copyDirClean(srcDir, dstDir) {
  fs.mkdirSync(dstDir, { recursive: true });
  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
    if (entry.name === '.git' || entry.name === 'node_modules' || entry.name === 'dist') continue;
    const s = path.join(srcDir, entry.name);
    const d = path.join(dstDir, entry.name);
    if (entry.isDirectory()) {
      copyDirClean(s, d);
    } else if (entry.isFile()) {
      fs.copyFileSync(s, d);
    }
  }
}

function discoverMutants(sourceText, maxMutants = 12) {
  const lines = String(sourceText || '').split('\n');
  const candidates = [];

  for (let i = 0; i < lines.length && candidates.length < maxMutants; i += 1) {
    const line = lines[i];
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('//') || trimmed.startsWith('/*') || trimmed.startsWith('*')) continue;
    if (/^(?:import|export\s+type|const\s+[A-Z_]+\s*=\s*['"])/.test(trimmed)) continue;

    for (const rule of MUTATION_RULES) {
      if (candidates.length >= maxMutants) break;
      const idx = line.indexOf(rule.from);
      if (idx === -1) continue;
      // Skip strings that accidentally contain rule tokens inside comments/regexes
      if (line.slice(0, idx).includes('//')) continue;

      const mutatedLine = line.slice(0, idx) + rule.to + line.slice(idx + rule.from.length);
      const mutatedSource = [...lines.slice(0, i), mutatedLine, ...lines.slice(i + 1)].join('\n');
      candidates.push({
        id: `${rule.id}@L${i + 1}`,
        rule: rule.id,
        label: rule.label,
        line: i + 1,
        before: trimmed.slice(0, 72),
        after: mutatedLine.trim().slice(0, 72),
        mutatedSource
      });
      break; // one mutant per line keeps signal high and runtime fast
    }
  }

  return candidates;
}

function runTestCommand(cwd, testCmd, timeoutMs = 15000) {
  const cleanEnv = { ...process.env };
  delete cleanEnv.NODE_TEST_CONTEXT;
  const res = spawnSync(testCmd, {
    cwd,
    env: cleanEnv,
    shell: true,
    encoding: 'utf8',
    timeout: timeoutMs,
    stdio: ['ignore', 'pipe', 'pipe']
  });
  return {
    ok: res.status === 0 && !res.error,
    timedOut: Boolean(res.error && res.error.code === 'ETIMEDOUT'),
    status: res.status
  };
}

function runMutationAudit({ rootDir, targetFile, testCmd, maxMutants = 12, timeoutMs = 15000 }) {
  const realRoot = fs.realpathSync(path.resolve(rootDir));
  const absTarget = path.resolve(realRoot, targetFile);
  if (!fs.existsSync(absTarget)) {
    throw new Error(`Target file not found: ${targetFile}`);
  }
  const realTarget = fs.realpathSync(absTarget);
  const relTarget = path.relative(realRoot, realTarget).replace(/\\/g, '/');
  if (relTarget.startsWith('..') || path.isAbsolute(relTarget)) {
    throw new Error(`Security violation: targetFile '${targetFile}' escapes repository root.`);
  }
  const originalSource = fs.readFileSync(realTarget, 'utf8');
  const mutants = discoverMutants(originalSource, maxMutants);

  const sandboxDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ratchetkit-mutate-'));
  try {
    copyDirClean(realRoot, sandboxDir);
    const nmSrc = path.join(realRoot, 'node_modules');
    if (fs.existsSync(nmSrc)) {
      fs.symlinkSync(nmSrc, path.join(sandboxDir, 'node_modules'), 'junction');
    }

    // Gate 1: Verify baseline tests pass cleanly BEFORE checking mutants (even if 0 mutants)
    const baseline = runTestCommand(sandboxDir, testCmd, timeoutMs);
    if (!baseline.ok) {
      return {
        status: 'UNMEASURED',
        reason: 'Baseline test command failed before injecting any fault.',
        targetFile: relTarget,
        score: 0,
        caught: 0,
        missed: 0,
        results: []
      };
    }

    if (mutants.length === 0) {
      return {
        status: 'NO_MUTANTS',
        targetFile: relTarget,
        score: 100,
        caught: 0,
        missed: 0,
        results: []
      };
    }

    const sandboxTarget = path.join(sandboxDir, relTarget);
    const results = [];
    let caught = 0;
    let missed = 0;

    for (const mutant of mutants) {
      fs.writeFileSync(sandboxTarget, mutant.mutatedSource, 'utf8');
      const run = runTestCommand(sandboxDir, testCmd, timeoutMs);
      const outcome = !run.ok ? 'CAUGHT' : 'MISSED';
      if (outcome === 'CAUGHT') caught += 1;
      else missed += 1;
      results.push({
        id: mutant.id,
        line: mutant.line,
        label: mutant.label,
        outcome,
        before: mutant.before,
        after: mutant.after
      });
    }

    const total = caught + missed;
    const score = total > 0 ? Math.round((caught / total) * 100) : 100;
    return {
      status: 'MEASURED',
      targetFile: relTarget,
      total,
      caught,
      missed,
      score,
      results
    };
  } finally {
    fs.rmSync(sandboxDir, { recursive: true, force: true });
  }
}

module.exports = {
  discoverMutants,
  runMutationAudit
};
