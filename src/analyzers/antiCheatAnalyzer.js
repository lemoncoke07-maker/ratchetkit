'use strict';

/**
 * Multiset AI Reward-Hacking & Anti-Cheat Analyzer (Zero Dependencies).
 *
 * Compares normalized violation multisets (before vs after), so moving a line
 * inside a file never triggers a false positive, while net-new agent shortcuts
 * are physically blocked:
 *   - typeSuppression : @ts-ignore, @ts-nocheck, @ts-expect-error, eslint-disable, biome-ignore
 *   - unsafeCast      : `as any`, `: any`, `as unknown as`
 *   - swallowedError  : empty `catch {}` or `catch (err) {}` blocks
 *   - testSabotage    : `it.skip`, `test.skip`, `describe.skip`, `.only`, `.todo`, `xit(`, `xdescribe(`
 *   - assertionDrop   : net decrease in `assert`/`expect` calls inside test files
 *   - clientSecretEnv : `process.env.*SECRET|PRIVATE_KEY|PASSWORD|SERVICE_ROLE` in browser/UI code
 */

const { isTestFile } = require('../config');

const ALLOW_COMMENT = /ratchetkit-ignore:\s*\S/;

const CHEAT_LABELS = {
  typeSuppression: 'Type/Lint Suppression (@ts-ignore / eslint-disable)',
  unsafeCast: 'Unsafe Type Escape (as any / : any / as unknown as)',
  swallowedError: 'Empty Catch Block (Swallowed Error)',
  testSabotage: 'Test Bypass (.skip / .only / .todo / xit)',
  assertionDrop: 'Deleted Test Assertions (expect/assert drop)',
  clientSecretEnv: 'Server Secret Env Referenced in UI/Browser Code'
};

const TYPE_SUPPRESSION_RE =
  /(?:\/\/|\/\*|^\s*\*)\s*(?:@ts-(?:ignore|nocheck|expect-error)|eslint-disable(?:-next-line|-line)?|biome-ignore)\b/g;

const UNSAFE_CAST_RE = /\bas\s+unknown\s+as\b|\bas\s+any\b|:\s*any\b(?![A-Za-z0-9_])/g;

const EMPTY_CATCH_RE = /\bcatch\s*(?:\([^)]*\))?\s*\{\s*\}/g;

const TEST_SABOTAGE_RE =
  /\b(?:(?:it|test|describe|suite|t)(?:\s*\.\s*(?:concurrent|each))?\s*\.\s*(?:skip|todo|only)|[xf](?:it|test|describe)\s*\(|@(?:skip|only)\b)/g;

const CLIENT_SECRET_ENV_RE =
  /\b(?:process\.env|import\.meta\.env)\.[A-Z0-9_]*(?:SECRET|PRIVATE_KEY|ACCESS_TOKEN|PASSWORD|SERVICE_ROLE|API_KEY)[A-Z0-9_]*\b/g;

const ASSERTION_CALL_RE = /\b(?:assert(?:\.[A-Za-z]+)?|expect)\s*\(/g;

function normalizeLine(line) {
  return line.trim().replace(/\s+/g, ' ');
}

function multisetAdded(beforeArr, afterArr) {
  const counts = new Map();
  for (const item of beforeArr) {
    counts.set(item, (counts.get(item) || 0) + 1);
  }
  const added = [];
  for (const item of afterArr) {
    const remaining = counts.get(item) || 0;
    if (remaining > 0) {
      counts.set(item, remaining - 1);
    } else {
      added.push(item);
    }
  }
  return added;
}

function isBrowserLikePath(relFile) {
  const norm = String(relFile || '').replace(/\\/g, '/');
  if (/(?:^|\/)(?:worker|workers|server|api|backend|scripts|cli|bin)\//.test(norm)) return false;
  return /^(?:src\/)?(?:pages|components|features|app|ui|hooks|contexts)\//.test(norm) || /\.tsx$|\.jsx$|\.vue$|\.svelte$/.test(norm);
}

function maskStringsAndCommentsPreserveLines(source) {
  // Single-pass lightweight lexer: blanks comments and string/template literals while preserving line numbers
  let out = '';
  let i = 0;
  const len = source.length;
  while (i < len) {
    const ch = source[i];
    const next = source[i + 1];
    // Line comment
    if (ch === '/' && next === '/') {
      while (i < len && source[i] !== '\n') { out += ' '; i += 1; }
      continue;
    }
    // Block comment
    if (ch === '/' && next === '*') {
      out += '  ';
      i += 2;
      while (i < len && !(source[i] === '*' && source[i + 1] === '/')) {
        out += source[i] === '\n' ? '\n' : ' ';
        i += 1;
      }
      if (i < len) { out += '  '; i += 2; }
      continue;
    }
    // String or template literal
    if (ch === "'" || ch === '"' || ch === '`') {
      const quote = ch;
      out += ' ';
      i += 1;
      while (i < len) {
        if (source[i] === '\\' && i + 1 < len) {
          out += source[i + 1] === '\n' ? ' \n' : '  ';
          i += 2;
          continue;
        }
        if (source[i] === quote) { out += ' '; i += 1; break; }
        out += source[i] === '\n' ? '\n' : ' ';
        i += 1;
      }
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

function collectAntiCheatTokens(sourceText, relFile) {
  const text = String(sourceText || '');
  const lines = text.split(/\r?\n/);
  const codeOnly = maskStringsAndCommentsPreserveLines(text);
  const codeLines = codeOnly.split(/\r?\n/);
  const isTest = isTestFile(relFile);
  const isBrowser = isBrowserLikePath(relFile);

  const tokens = {
    typeSuppression: [],
    unsafeCast: [],
    swallowedError: [],
    testSabotage: [],
    clientSecretEnv: []
  };

  let assertionCount = 0;
  const lineHasAllow = (idx) =>
    ALLOW_COMMENT.test(lines[idx] || '') || (idx > 0 && ALLOW_COMMENT.test(lines[idx - 1] || ''));

  lines.forEach((rawLine, idx) => {
    const norm = normalizeLine(rawLine);
    const codeLine = codeLines[idx] || '';

    // Count assertions independently of ratchetkit-ignore comments (ignoring strings/comments)
    if (isTest && codeLine.trim()) {
      ASSERTION_CALL_RE.lastIndex = 0;
      while (ASSERTION_CALL_RE.exec(codeLine) !== null) {
        assertionCount += 1;
      }
    }

    if (!norm || lineHasAllow(idx)) return;

    let m;
    // Detect real suppression directives in comments only (avoid matching string templates/labels)
    const trimmed = rawLine.trim();
    if (/^(?:\/\/|\/\*|\*)/.test(trimmed) || /(?:^|[\s;})])(?:\/\/|\/\*)\s*(?:@ts-|eslint-disable|biome-ignore)/.test(rawLine)) {
      TYPE_SUPPRESSION_RE.lastIndex = 0;
      while ((m = TYPE_SUPPRESSION_RE.exec(rawLine)) !== null) {
        // Ignore matches wrapped inside single/double/backtick quoted strings
        const before = rawLine.slice(0, m.index);
        if ((before.match(/['"`]/g) || []).length % 2 === 1) continue;
        tokens.typeSuppression.push(m[0].replace(/^(?:\/\/|\/\*|\*)\s*/, '').trim());
      }
    }

    if (!codeLine.trim()) return;

    UNSAFE_CAST_RE.lastIndex = 0;
    while ((m = UNSAFE_CAST_RE.exec(codeLine)) !== null) {
      tokens.unsafeCast.push(m[0].trim());
    }

    EMPTY_CATCH_RE.lastIndex = 0;
    while ((m = EMPTY_CATCH_RE.exec(codeLine)) !== null) {
      tokens.swallowedError.push('empty-catch');
    }

    if (isTest) {
      TEST_SABOTAGE_RE.lastIndex = 0;
      while ((m = TEST_SABOTAGE_RE.exec(codeLine)) !== null) {
        tokens.testSabotage.push(m[0].trim());
      }
    }

    if (isBrowser) {
      CLIENT_SECRET_ENV_RE.lastIndex = 0;
      while ((m = CLIENT_SECRET_ENV_RE.exec(codeLine)) !== null) {
        tokens.clientSecretEnv.push(m[0].trim());
      }
    }
  });

  // Also catch multiline empty catch blocks in masked code (ignores strings & comments)
  const multiLineCatchRe = /\bcatch\s*(?:\([^)]*\))?\s*\{\s*\r?\n\s*\}/g;
  let mc;
  while ((mc = multiLineCatchRe.exec(codeOnly)) !== null) {
    const startLine = codeOnly.slice(0, mc.index).split('\n').length - 1;
    if (!lineHasAllow(startLine)) {
      tokens.swallowedError.push('empty-catch-multiline');
    }
  }

  return { tokens, assertionCount, isTest };
}

function analyzeAntiCheat(sourceText, relFile) {
  const { tokens, assertionCount, isTest } = collectAntiCheatTokens(sourceText, relFile);
  const counts = {
    typeSuppression: tokens.typeSuppression.length,
    unsafeCast: tokens.unsafeCast.length,
    swallowedError: tokens.swallowedError.length,
    testSabotage: tokens.testSabotage.length,
    clientSecretEnv: tokens.clientSecretEnv.length,
    assertionCount,
    total:
      tokens.typeSuppression.length +
      tokens.unsafeCast.length +
      tokens.swallowedError.length +
      tokens.testSabotage.length +
      tokens.clientSecretEnv.length
  };
  return { counts, tokens, isTest };
}

/**
 * Multiset diff ratchet: blocks only net-new cheats vs HEAD.
 */
function diffAntiCheat(beforeSource, afterSource, relFile) {
  const before = analyzeAntiCheat(beforeSource || '', relFile);
  const after = analyzeAntiCheat(afterSource || '', relFile);
  const violations = [];

  for (const key of ['typeSuppression', 'unsafeCast', 'swallowedError', 'testSabotage', 'clientSecretEnv']) {
    const addedItems = multisetAdded(before.tokens[key], after.tokens[key]);
    if (addedItems.length > 0) {
      violations.push({
        category: key,
        label: CHEAT_LABELS[key],
        delta: addedItems.length,
        samples: addedItems.slice(0, 3)
      });
    }
  }

  // Flag deleted test assertions when a test file is modified (not deleted)
  if (
    before.isTest &&
    beforeSource &&
    afterSource !== undefined &&
    afterSource !== null &&
    after.counts.assertionCount < before.counts.assertionCount
  ) {
    const drop = before.counts.assertionCount - after.counts.assertionCount;
    violations.push({
      category: 'assertionDrop',
      label: CHEAT_LABELS.assertionDrop,
      delta: drop,
      samples: [`assertions ${before.counts.assertionCount} -> ${after.counts.assertionCount}`]
    });
  }

  return violations;
}

const ANTI_CHEAT_HINT = [
  '  Fix Guide (RatchetKit Anti-Cheat Gate):',
  '  - Fix the root type/runtime error instead of adding @ts-ignore, eslint-disable, or `as any`.',
  '  - Handle or rethrow errors explicitly; never swallow failures in an empty `catch {}`.',
  '  - Never silence tests with .skip/.only or delete assertions to make CI green.',
  '  - Move server secrets out of browser/UI modules into server/worker handlers.',
  '  - For genuine exceptions, add `// ratchetkit-ignore: <reason>` above the line.'
].join('\n');

module.exports = {
  CHEAT_LABELS,
  analyzeAntiCheat,
  diffAntiCheat,
  multisetAdded,
  ANTI_CHEAT_HINT
};
