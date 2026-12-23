'use strict';

/**
 * Parallel Multi-Agent Worktree Snapshot Vault.
 * Zero-touch shadow Git commits under `refs/snapshots/<timestamp>`.
 */

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const REF_PREFIX = 'refs/snapshots/';
const MAX_UNTRACKED_BYTES = 5 * 1024 * 1024;
const VAULT_IDENTITY = {
  GIT_AUTHOR_NAME: 'ratchetkit-vault',
  GIT_AUTHOR_EMAIL: 'vault@ratchetkit.local',
  GIT_COMMITTER_NAME: 'ratchetkit-vault',
  GIT_COMMITTER_EMAIL: 'vault@ratchetkit.local'
};

function makeGit(rootDir, extraEnv = {}) {
  const env = { ...process.env, ...extraEnv };
  for (const key of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_PREFIX']) {
    if (!(key in extraEnv)) delete env[key];
  }
  return (args) =>
    execFileSync('git', args, {
      cwd: rootDir,
      env,
      maxBuffer: 128 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'pipe']
    });
}

function formatStamp(date) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
}

function listSnapshots(rootDir) {
  const git = makeGit(rootDir);
  const raw = git([
    'for-each-ref',
    '--sort=-committerdate',
    '--format=%(refname)%09%(objectname)%09%(committerdate:unix)%09%(subject)',
    REF_PREFIX
  ])
    .toString()
    .trim();
  if (!raw) return [];
  return raw.split('\n').map((line) => {
    const [ref, commit, unixSec, subject] = line.split('\t');
    return {
      ref,
      name: ref.slice(REF_PREFIX.length),
      commit,
      timeMs: Number(unixSec) * 1000,
      subject
    };
  });
}

function takeSnapshot(rootDir, { retentionDays = 7, now = new Date() } = {}) {
  const git = makeGit(rootDir);
  let head;
  try {
    head = git(['rev-parse', '--verify', 'HEAD']).toString().trim();
  } catch {
    return { skipped: 'no-head' };
  }

  const sharedIndex = git(['rev-parse', '--path-format=absolute', '--git-path', 'index'])
    .toString()
    .trim();
  const tempIndex = git([
    'rev-parse',
    '--path-format=absolute',
    '--git-path',
    `ratchetkit-index.${process.pid}`
  ])
    .toString()
    .trim();

  try {
    if (fs.existsSync(sharedIndex)) {
      const { atime, mtime } = fs.statSync(sharedIndex);
      fs.copyFileSync(sharedIndex, tempIndex);
      fs.utimesSync(tempIndex, atime, mtime);
    }
    const tmpGit = makeGit(rootDir, { GIT_INDEX_FILE: tempIndex });
    if (!fs.existsSync(tempIndex)) tmpGit(['read-tree', head]);

    const largeExcludes = tmpGit(['ls-files', '--others', '--exclude-standard', '-z'])
      .toString()
      .split('\0')
      .filter(Boolean)
      .filter((rel) => {
        try {
          return fs.statSync(path.join(rootDir, rel)).size > MAX_UNTRACKED_BYTES;
        } catch {
          return false;
        }
      })
      .map((rel) => `:(exclude,literal)${rel}`);

    tmpGit(['add', '--all', '--', '.', ...largeExcludes]);
    const tree = tmpGit(['write-tree']).toString().trim();

    const existing = listSnapshots(rootDir);
    if (existing.length > 0) {
      const latestTree = git(['rev-parse', `${existing[0].commit}^{tree}`]).toString().trim();
      if (latestTree === tree) {
        return { skipped: 'unchanged', latest: existing[0].name };
      }
    }

    const name = formatStamp(now);
    const gitDate = `${Math.floor(now.getTime() / 1000)} +0000`;
    const commit = makeGit(rootDir, {
      ...VAULT_IDENTITY,
      GIT_AUTHOR_DATE: gitDate,
      GIT_COMMITTER_DATE: gitDate
    })(['commit-tree', tree, '-p', head, '-m', `RatchetKit vault ${name} (HEAD ${head.slice(0, 8)})`])
      .toString()
      .trim();

    git(['update-ref', `${REF_PREFIX}${name}`, commit]);

    const keepMs = retentionDays * 24 * 60 * 60 * 1000;
    let pruned = 0;
    for (const snap of listSnapshots(rootDir)) {
      if (now.getTime() - snap.timeMs > keepMs) {
        git(['update-ref', '-d', snap.ref]);
        pruned += 1;
      }
    }

    return { name, commit, pruned, excludedCount: largeExcludes.length };
  } finally {
    fs.rmSync(tempIndex, { force: true });
  }
}

function showSnapshotFile(rootDir, snapshotName, relFile) {
  const git = makeGit(rootDir);
  return git(['show', `${REF_PREFIX}${snapshotName}:${relFile}`]).toString('utf8');
}

module.exports = {
  listSnapshots,
  takeSnapshot,
  showSnapshotFile
};
