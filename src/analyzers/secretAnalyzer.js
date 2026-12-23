'use strict';

/**
 * Staged Diff & Repo Secret Leak Shield (Zero Dependencies).
 */

const SECRET_FILE_NAME =
  /(?:^|\/)(?:\.env(?:\.[^/]*)?|\.dev\.vars(?:\.[^/]*)?|[^/]*\.(?:pem|key|p12|pfx)|[^/]*service[-_]?account[^/]*\.json|id_(?:rsa|ed25519|ecdsa))$/i;
const ALLOWED_FILE_NAME = /\.(?:example|sample|template)$/i;
const TEST_FILE = /(?:^|\/)(?:__tests__|__fixtures__|fixtures|test|tests|e2e)\/|\.(?:test|spec)\.[cm]?[jt]sx?$/;

const PRIVATE_KEY_BLOCK = /-----BEGIN (?:RSA |EC |DSA |OPENSSH |ENCRYPTED )?PRIVATE KEY-----/;
const KNOWN_TOKEN =
  /(?:^|[^A-Za-z0-9])(?:sk-ant-[A-Za-z0-9_-]{20,}|sk-(?:proj-)?[A-Za-z0-9]{32,}|(?:sk|rk)_live_[A-Za-z0-9]{16,}|AKIA[0-9A-Z]{16}|ghp_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,}|xox[abp]-[A-Za-z0-9-]{10,}|AIza[0-9A-Za-z_-]{35})/;
const SECRET_ASSIGNMENT =
  /(?:^|[^A-Za-z0-9_])[A-Za-z0-9_]*(?:SECRET|PASSWORD|PASSWD|TOKEN|API_?KEY|SERVICE_?KEY|PRIVATE_?KEY|ACCESS_?KEY)[A-Za-z0-9_]*["']?\s*[=:]\s*["'`]?([A-Za-z0-9+/_=%.-]{32,})/i;
const PLACEHOLDER =
  /change|your|example|placeholder|replace|dummy|sample|fake|synthetic|redacted|xxxx|\.\.\.|<|>/i;

function looksRandom(value) {
  return /[0-9]/.test(value) && /[A-Za-z]/.test(value) && !PLACEHOLDER.test(value);
}

function isSecretFileName(name) {
  return SECRET_FILE_NAME.test(name) && !ALLOWED_FILE_NAME.test(name);
}

function scanLines(fileName, lines) {
  const findings = [];
  const isTest = TEST_FILE.test(fileName);
  lines.forEach((line, idx) => {
    if (/ratchetkit-ignore:\s*secret\b/.test(line) || /secret-scan:\s*allow\b/.test(line)) return;
    if (PRIVATE_KEY_BLOCK.test(line)) {
      findings.push({ file: fileName, line: idx + 1, rule: 'Private Key Block' });
    } else if (KNOWN_TOKEN.test(line)) {
      findings.push({ file: fileName, line: idx + 1, rule: 'Live Provider API Token' });
    } else if (!isTest) {
      const match = SECRET_ASSIGNMENT.exec(line);
      if (match && looksRandom(match[1])) {
        findings.push({ file: fileName, line: idx + 1, rule: 'High-Entropy Secret Assignment' });
      }
    }
  });
  return findings;
}

function addedLinesByFile(diffText) {
  const files = new Map();
  let current = null;
  for (const line of String(diffText || '').split('\n')) {
    if (line.startsWith('diff --git ')) current = null;
    else if (line.startsWith('+++ ')) {
      current = line === '+++ /dev/null' ? null : line.slice(6);
      if (current && !files.has(current)) files.set(current, []);
    } else if (current && line.startsWith('+')) {
      files.get(current).push(line.slice(1));
    }
  }
  return files;
}

function scanStagedDiff({ changedFiles, diffText }) {
  const added = addedLinesByFile(diffText);
  const findings = [];
  for (const file of changedFiles) {
    if (!isSecretFileName(file)) continue;
    const lines = added.get(file) || [];
    if (lines.some((l) => /ratchetkit-ignore:\s*secret-file\b/.test(l))) continue;
    findings.push({ file, line: 0, rule: 'Forbidden Secret/Env File Staged' });
  }
  for (const [file, lines] of added.entries()) {
    findings.push(...scanLines(file, lines));
  }
  return findings;
}

const SECRET_FIX_HINT = [
  '  Fix Guide (RatchetKit Secret Shield):',
  '  - Unstage secret files and add them to .gitignore.',
  '  - Store credentials in Cloudflare Secrets / .env.local, never in Git.'
].join('\n');

module.exports = {
  isSecretFileName,
  scanLines,
  scanStagedDiff,
  SECRET_FIX_HINT
};
