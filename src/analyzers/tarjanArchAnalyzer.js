'use strict';

/**
 * Tarjan Strongly-Connected-Components (SCC) Circular Import & 4-Layer DAG Analyzer.
 * Zero external dependencies. Runs in O(V + E) over thousands of TS/JS files in milliseconds.
 */

const path = require('node:path').posix;
const { normalizeRelPath } = require('../config');

const IMPORT_FROM_RE =
  /^\s*import\s+(type\s+)?(?:[^;'"`]*?\bfrom\s+)?['"]([^'"]+)['"]/gm;
const EXPORT_FROM_RE =
  /^\s*export\s+(type\s+)?(?:\*(?:\s+as\s+[A-Za-z_$][\w$]*)?|\{[^};]*\})\s+from\s+['"]([^'"]+)['"]/gm;
const DYNAMIC_IMPORT_RE = /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g;
const REQUIRE_RE = /\brequire\s*\(\s*['"]([^'"]+)['"]\s*\)/g;

const RESOLVE_EXTS = ['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.mts', '.cts'];

function stripComments(source) {
  return String(source || '')
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
    .replace(/(^|[^:\\])\/\/.*$/gm, (m, prefix) => prefix + ' '.repeat(m.length - prefix.length));
}

function extractImports(sourceText) {
  const clean = stripComments(sourceText);
  const refs = [];

  IMPORT_FROM_RE.lastIndex = 0;
  let m;
  while ((m = IMPORT_FROM_RE.exec(clean)) !== null) {
    refs.push({ spec: m[2], kind: m[1] ? 'type' : 'static' });
  }

  EXPORT_FROM_RE.lastIndex = 0;
  while ((m = EXPORT_FROM_RE.exec(clean)) !== null) {
    refs.push({ spec: m[2], kind: m[1] ? 'type' : 'static' });
  }

  DYNAMIC_IMPORT_RE.lastIndex = 0;
  while ((m = DYNAMIC_IMPORT_RE.exec(clean)) !== null) {
    refs.push({ spec: m[1], kind: 'dynamic' });
  }

  REQUIRE_RE.lastIndex = 0;
  while ((m = REQUIRE_RE.exec(clean)) !== null) {
    refs.push({ spec: m[1], kind: 'static' });
  }

  return refs;
}

function resolveImportPath(fromFile, spec, knownFilesSet, aliases = {}) {
  let cleanSpec = String(spec || '').split('?')[0].split('#')[0];
  if (!cleanSpec) return null;

  let candidate = null;
  if (cleanSpec.startsWith('.')) {
    candidate = path.normalize(path.join(path.dirname(normalizeRelPath(fromFile)), cleanSpec));
  } else {
    for (const [aliasPrefix, targetPrefix] of Object.entries(aliases)) {
      if (cleanSpec.startsWith(aliasPrefix)) {
        candidate = path.normalize(targetPrefix + cleanSpec.slice(aliasPrefix.length));
        break;
      }
    }
  }
  if (!candidate) return null;

  if (knownFilesSet.has(candidate)) return candidate;
  const bare = candidate.replace(/\.[cm]?js$/, '');
  for (const ext of RESOLVE_EXTS) {
    if (knownFilesSet.has(bare + ext)) return bare + ext;
  }
  for (const ext of RESOLVE_EXTS) {
    if (knownFilesSet.has(`${bare}/index${ext}`)) return `${bare}/index${ext}`;
  }
  return null;
}

function classifyLayer(relFile, layersPolicy = []) {
  const norm = normalizeRelPath(relFile);
  for (const rule of layersPolicy) {
    if (rule.matchPrefix.some((prefix) => norm.startsWith(prefix) || norm.includes(`/${prefix}`))) {
      return rule;
    }
  }
  return null;
}

/**
 * Iterative/recursive Tarjan SCC finder (handles self-loops & multi-file cycles).
 */
function findCycles(adjMap) {
  let nextIndex = 0;
  const indexMap = new Map();
  const lowMap = new Map();
  const onStack = new Set();
  const stack = [];
  const cycles = [];

  function strongConnect(v) {
    indexMap.set(v, nextIndex);
    lowMap.set(v, nextIndex);
    nextIndex += 1;
    stack.push(v);
    onStack.add(v);

    const neighbors = adjMap.get(v) || [];
    for (const w of neighbors) {
      if (!indexMap.has(w)) {
        strongConnect(w);
        lowMap.set(v, Math.min(lowMap.get(v), lowMap.get(w)));
      } else if (onStack.has(w)) {
        lowMap.set(v, Math.min(lowMap.get(v), indexMap.get(w)));
      }
    }

    if (lowMap.get(v) === indexMap.get(v)) {
      const component = [];
      let w;
      do {
        w = stack.pop();
        onStack.delete(w);
        component.push(w);
      } while (w !== v);

      const isSelfLoop = component.length === 1 && neighbors.includes(v);
      if (component.length > 1 || isSelfLoop) {
        component.sort();
        cycles.push({
          id: component.join(' -> '),
          members: component
        });
      }
    }
  }

  const allNodes = [...adjMap.keys()].sort();
  for (const node of allNodes) {
    if (!indexMap.has(node)) strongConnect(node);
  }

  cycles.sort((a, b) => a.id.localeCompare(b.id));
  return cycles;
}

/**
 * Analyzes an entire file map (`Map<relPath, sourceText>`) for:
 *  - Tarjan circular dependencies (runtime static imports)
 *  - Forbidden 4-layer DAG edges
 */
function analyzeArchitectureGraph(fileContentsMap, config = {}) {
  const knownFiles = new Set([...fileContentsMap.keys()].map(normalizeRelPath));
  const aliases = config.aliases || {};
  const layersPolicy = config.layers || [];
  const adj = new Map();
  const layerViolations = [];

  for (const [rawFile, sourceText] of fileContentsMap.entries()) {
    const file = normalizeRelPath(rawFile);
    const refs = extractImports(sourceText);
    const targets = [];
    const fromLayer = classifyLayer(file, layersPolicy);

    for (const ref of refs) {
      if (ref.kind === 'type') continue;
      const target = resolveImportPath(file, ref.spec, knownFiles, aliases);
      if (!target) continue;
      if (ref.kind === 'static') targets.push(target);

      if (fromLayer && fromLayer.forbidLayers && fromLayer.forbidLayers.length > 0) {
        const toLayer = classifyLayer(target, layersPolicy);
        if (toLayer && fromLayer.forbidLayers.includes(toLayer.name)) {
          layerViolations.push({
            id: `${file} => ${target}`,
            from: file,
            to: target,
            fromLayer: fromLayer.name,
            toLayer: toLayer.name
          });
        }
      }
    }

    adj.set(file, [...new Set(targets)]);
  }

  const cycles = findCycles(adj);
  layerViolations.sort((a, b) => a.id.localeCompare(b.id));

  return {
    nodeCount: knownFiles.size,
    cycles,
    layerViolations
  };
}

const ARCH_FIX_HINT = [
  '  Fix Guide (RatchetKit Tarjan & Layer DAG Gate):',
  '  - Break circular imports by extracting shared types/pure helpers into a lower-layer leaf module.',
  '  - Respect unidirectional flow: contracts -> domain -> api/worker -> ui.'
].join('\n');

module.exports = {
  extractImports,
  resolveImportPath,
  findCycles,
  analyzeArchitectureGraph,
  ARCH_FIX_HINT
};
