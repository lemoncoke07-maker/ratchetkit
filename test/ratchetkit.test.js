'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { PassThrough } = require('node:stream');

const { diffAntiCheat } = require('../src/analyzers/antiCheatAnalyzer');
const { analyzeArchitectureGraph } = require('../src/analyzers/tarjanArchAnalyzer');
const { analyzeUiAndState } = require('../src/analyzers/uiAndStateAnalyzer');
const { scanStagedDiff } = require('../src/analyzers/secretAnalyzer');
const { runMutationAudit } = require('../src/mutants/mutationRunner');
const { initRepository } = require('../src/commands/init');
const { auditRepository } = require('../src/commands/audit');
const { runPreCommitRatchet } = require('../src/ratchet/gitRatchet');
const { takeSnapshot, listSnapshots, showSnapshotFile } = require('../src/snapshot/worktreeVault');
const { handleJsonRpcRequest, startStdioMcpServer } = require('../src/mcp/stdioServer');
const { DEFAULT_CONFIG } = require('../src/config');

function createTempGitRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ratchetkit-test-'));
  const git = (args) =>
    execFileSync('git', args, { cwd: dir, stdio: ['ignore', 'pipe', 'pipe'] }).toString();
  git(['init']);
  git(['config', 'user.name', 'Test User']);
  git(['config', 'user.email', 'test@example.com']);
  return { dir, git };
}

test('antiCheatAnalyzer catches @ts-ignore, as any, empty catch, test.skip, assertion drop, and UI secret env', () => {
  const beforeProd = `export function calc(x: number) { return x + 1; }\n`;
  const afterProd = [
    '// @ts-ignore',
    'export function calc(x: any) {',
    '  try { return x + 1; } catch (e) {}',
    '}'
  ].join('\n');

  const prodViolations = diffAntiCheat(beforeProd, afterProd, 'src/domain/calc.ts');
  const cats = new Set(prodViolations.map((v) => v.category));
  assert.ok(cats.has('typeSuppression'));
  assert.ok(cats.has('unsafeCast'));
  assert.ok(cats.has('swallowedError'));

  // Moving the same line must NOT trigger a false positive
  const moved = ['// comment', afterProd].join('\n');
  assert.equal(diffAntiCheat(afterProd, moved, 'src/domain/calc.ts').length, 0);

  // Test sabotage & assertion deletion
  const beforeTest = `test('adds', () => { expect(1).toBe(1); expect(2).toBe(2); });\n`;
  const afterTest = `test.skip('adds', () => { expect(1).toBe(1); });\n`;
  const testCats = new Set(diffAntiCheat(beforeTest, afterTest, 'src/calc.test.ts').map((v) => v.category));
  assert.ok(testCats.has('testSabotage'));
  assert.ok(testCats.has('assertionDrop'));

  // UI secret env access
  const uiViolations = diffAntiCheat('', 'const k = process.env.STRIPE_SECRET_KEY;\n', 'src/pages/Pay.tsx');
  assert.equal(uiViolations[0].category, 'clientSecretEnv');
});

test('tarjanArchAnalyzer finds 3-node SCC cycle, self-loop, and 4-layer DAG violations', () => {
  const files = new Map([
    ['src/a.ts', "import { b } from './b';\nexport const a = b;\n"],
    ['src/b.ts', "import { c } from './c';\nexport const b = c;\n"],
    ['src/c.ts', "import { a } from './a';\nexport const c = a;\n"],
    ['src/self.ts', "import { s } from './self';\nexport const s = 1;\n"],
    ['src/pages/Billing.tsx', "import { db } from '@/worker/db';\nexport const p = db;\n"],
    ['src/worker/db.ts', 'export const db = {};\n']
  ]);

  const arch = analyzeArchitectureGraph(files, DEFAULT_CONFIG);
  assert.equal(arch.cycles.length, 2, 'should detect both 3-node cycle and self-loop');
  assert.equal(arch.layerViolations.length, 1, 'should detect ui -> api forbidden import');
  assert.equal(arch.layerViolations[0].fromLayer, 'ui');
  assert.equal(arch.layerViolations[0].toLayer, 'api');
});

test('uiAndStateAnalyzer catches slop & useEffect sync setState while ignoring JS boolean !!', () => {
  const code = `
    import React, { useState, useEffect } from 'react';
    export function Modal({ id }) {
      const [val, setVal] = useState('');
      useEffect(() => { setVal(''); }, [id]);
      useEffect(() => {
        const t = setTimeout(() => { setVal('ok'); }, 10);
        return () => clearTimeout(t);
      }, []);
      return (
        <div className="from-purple-500 mt-[13px]" style={{ color: '#ff0055' }}>
          {Boolean(!!id) && <h1>Supercharge!! ✨</h1>}
          <Dialog open={true} />
        </div>
      );
    }
  `;
  const res = analyzeUiAndState(code);
  assert.equal(res.counts.effectStateReset, 1);
  assert.equal(res.counts.hueGradient, 1);
  assert.equal(res.counts.offGridSpacing, 1);
  assert.equal(res.counts.aiHypeCopy, 2);
  assert.equal(res.counts.emojiChrome, 1);
  assert.equal(res.counts.color, 1);
  assert.equal(res.counts.rawDialog, 1);
});

test('scanStagedDiff catches live tokens & .env files', () => {
  const fakeKey = ['sk', 'ant', 'api03-ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'].join('-');
  const diffText = [
    'diff --git a/src/env.ts b/src/env.ts',
    '+++ b/src/env.ts',
    `+const k = "${fakeKey}";`
  ].join('\n');
  const findings = scanStagedDiff({ changedFiles: ['.env.local', 'src/env.ts'], diffText });
  assert.equal(findings.length, 2);
});

test('gitRatchet enforces anti-cheat, Tarjan cycle, and UI ratchets strictly against HEAD', () => {
  const { dir, git } = createTempGitRepo();
  try {
    initRepository(dir);
    fs.mkdirSync(path.join(dir, 'src/domain'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'src/worker'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'src/domain/a.ts'), "export const a = 1;\n");
    fs.writeFileSync(path.join(dir, 'src/domain/b.ts'), "import { a } from './a';\nexport const b = a + 1;\n");
    fs.writeFileSync(path.join(dir, 'src/worker/api.ts'), "export const api = () => 1;\n");
    git(['add', '.']);
    git(['commit', '--no-verify', '-m', 'baseline']);

    // Introduce circular import + @ts-ignore -> MUST BLOCK
    fs.writeFileSync(
      path.join(dir, 'src/domain/a.ts'),
      "// @ts-ignore\nimport { b } from './b';\nexport const a = b;\n"
    );
    git(['add', 'src/domain/a.ts']);
    const blocked = runPreCommitRatchet(dir);
    assert.equal(blocked.ok, false);
    const types = new Set(blocked.violations.map((v) => v.type));
    assert.ok(types.has('antiCheat'));
    assert.ok(types.has('tarjanCycle'));

    // Fix both -> MUST PASS
    fs.writeFileSync(path.join(dir, 'src/domain/a.ts'), "export const a = 2;\n");
    git(['add', 'src/domain/a.ts']);
    const passed = runPreCommitRatchet(dir);
    assert.equal(passed.ok, true);

    const audit = auditRepository(dir);
    assert.ok(audit.score >= 90);
    assert.equal(audit.hasMcp, true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('mutationRunner detects CAUGHT real tests and MISSED weak AI tests without touching original file', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ratchetkit-mut-'));
  try {
    const src = `export function isAdult(age) {\n  if (age >= 18) return true;\n  return false;\n}\n`;
    const targetPath = path.join(dir, 'age.mjs');
    fs.writeFileSync(targetPath, src, 'utf8');

    // Strong test covering boundary 18 and below
    fs.writeFileSync(
      path.join(dir, 'strong.test.mjs'),
      `import test from 'node:test'; import assert from 'node:assert/strict'; import { isAdult } from './age.mjs';\n` +
        `test('boundary', () => { assert.equal(isAdult(18), true); assert.equal(isAdult(17), false); });\n`
    );
    const strong = runMutationAudit({
      rootDir: dir,
      targetFile: 'age.mjs',
      testCmd: 'node --test strong.test.mjs',
      maxMutants: 4
    });
    assert.equal(strong.status, 'MEASURED');
    assert.equal(strong.score, 100);
    assert.equal(strong.missed, 0);

    // Weak tautological test (only tests age=25, misses off-by-one >= vs >)
    fs.writeFileSync(
      path.join(dir, 'weak.test.mjs'),
      `import test from 'node:test'; import assert from 'node:assert/strict'; import { isAdult } from './age.mjs';\n` +
        `test('weak', () => { assert.equal(isAdult(25), true); });\n`
    );
    const weak = runMutationAudit({
      rootDir: dir,
      targetFile: 'age.mjs',
      testCmd: 'node --test weak.test.mjs',
      maxMutants: 4
    });
    assert.equal(weak.status, 'MEASURED');
    assert.ok(weak.missed >= 1, 'weak test must miss off-by-one mutant');

    // Confirm original source file on disk is 100% untouched
    assert.equal(fs.readFileSync(targetPath, 'utf8'), src);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('MCP stdioServer handles initialize, tools/list, tools/call across JSONL and Content-Length framing', async () => {
  const initResp = handleJsonRpcRequest({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05' } });
  assert.equal(initResp.result.serverInfo.name, 'ratchetkit');

  const listResp = handleJsonRpcRequest({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
  assert.equal(listResp.result.tools.length, 4);

  // Test JSONL transport
  const inJsonl = new PassThrough();
  const outJsonl = new PassThrough();
  let jsonlBuf = '';
  outJsonl.on('data', (c) => { jsonlBuf += c.toString('utf8'); });
  startStdioMcpServer({ input: inJsonl, output: outJsonl });
  inJsonl.write(JSON.stringify({ jsonrpc: '2.0', id: 7, method: 'ping' }) + '\n');
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(JSON.parse(jsonlBuf.trim()).id, 7);

  // Test Content-Length transport
  const inCl = new PassThrough();
  const outCl = new PassThrough();
  let clBuf = '';
  outCl.on('data', (c) => { clBuf += c.toString('utf8'); });
  startStdioMcpServer({ input: inCl, output: outCl });
  const body = JSON.stringify({ jsonrpc: '2.0', id: 9, method: 'tools/list' });
  inCl.write(`Content-Length: ${Buffer.byteLength(body, 'utf8')}\r\n\r\n${body}`);
  await new Promise((r) => setTimeout(r, 20));
  assert.match(clBuf, /^Content-Length:/);
  const parsedCl = JSON.parse(clBuf.split('\r\n\r\n')[1]);
  assert.equal(parsedCl.id, 9);
  assert.equal(parsedCl.result.tools.length, 4);
});

test('worktreeVault saves and recovers uncommitted parallel agent WIP', () => {
  const { dir, git } = createTempGitRepo();
  try {
    fs.writeFileSync(path.join(dir, 'index.ts'), 'export const v = 1;\n');
    git(['add', 'index.ts']);
    git(['commit', '-m', 'init']);

    fs.writeFileSync(path.join(dir, 'index.ts'), 'export const v = 2; // wip\n');
    const snap = takeSnapshot(dir);
    assert.ok(snap.name);

    fs.writeFileSync(path.join(dir, 'index.ts'), 'export const v = 0;\n');
    assert.equal(listSnapshots(dir).length, 1);
    assert.match(showSnapshotFile(dir, snap.name, 'index.ts'), /wip/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
