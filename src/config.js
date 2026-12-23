'use strict';

const fs = require('node:fs');
const path = require('node:path');

const DEFAULT_CONFIG = {
  uiExtensions: ['.tsx', '.jsx', '.vue', '.svelte', '.astro'],
  codeExtensions: ['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.mts', '.cts', '.vue', '.svelte'],
  ignorePrefixes: [
    'node_modules/',
    '.git/',
    '.local/',
    'worktrees/',
    'docs/',
    '.turbo/',
    '.husky/',
    'dist/',
    'build/',
    '.next/',
    '.nuxt/',
    '.svelte-kit/',
    'coverage/',
    'out/',
    'vendor/',
    'pro-monorepo/',
    'site/'
  ],
  tokenDirectories: [
    'src/theme/',
    'src/styles/',
    'src/tokens/',
    'app/theme/',
    'styles/tokens/',
    'packages/ui/src/tokens/'
  ],
  dialogPrimitiveDirectories: [
    'src/components/ui/',
    'src/components/primitives/',
    'components/ui/',
    'packages/ui/src/'
  ],
  aliases: {
    '@/': 'src/'
  },
  layers: [
    {
      name: 'contracts',
      matchPrefix: ['packages/shared-', 'packages/shared/', 'src/contracts/'],
      forbidLayers: ['domain', 'api', 'ui', 'server']
    },
    {
      name: 'domain',
      matchPrefix: ['src/domain/', 'packages/domain/', 'apps/api/src/domain/'],
      forbidLayers: ['api', 'ui', 'server']
    },
    {
      name: 'api',
      matchPrefix: ['src/worker/', 'src/workers/', 'src/server/', 'src/routes/', 'src/api/'],
      forbidLayers: ['ui']
    },
    {
      name: 'ui',
      matchPrefix: ['src/pages/', 'src/components/', 'src/features/', 'app/'],
      forbidLayers: ['api', 'server']
    }
  ],
  maxHelperTextLength: 72,
  maxAgentsMdBytes: 22000,
  rules: {
    antiCheat: true,
    tarjanCycles: true,
    layerBoundaries: true,
    hueGradient: true,
    glowBlob: true,
    aiHypeCopy: true,
    emojiChrome: true,
    offGridSpacing: true,
    effectStateReset: true,
    styleLiterals: true,
    rawDialog: true,
    secrets: true
  }
};

function normalizeRelPath(filePath) {
  return String(filePath || '').replace(/\\/g, '/').replace(/^\.\//, '');
}

function loadConfig(rootDir) {
  const configPath = path.join(rootDir, '.ratchetkit.json');
  if (!fs.existsSync(configPath)) {
    return {
      ...DEFAULT_CONFIG,
      aliases: { ...DEFAULT_CONFIG.aliases },
      layers: DEFAULT_CONFIG.layers.map((l) => ({ ...l })),
      rules: { ...DEFAULT_CONFIG.rules }
    };
  }
  const raw = JSON.parse(fs.readFileSync(configPath, 'utf8'));
  return {
    ...DEFAULT_CONFIG,
    ...raw,
    aliases: { ...DEFAULT_CONFIG.aliases, ...(raw.aliases || {}) },
    layers: Array.isArray(raw.layers) ? raw.layers : DEFAULT_CONFIG.layers.map((l) => ({ ...l })),
    rules: { ...DEFAULT_CONFIG.rules, ...(raw.rules || {}) }
  };
}

function isTestFile(relPath) {
  const norm = normalizeRelPath(relPath);
  return /(?:^|\/)(?:__tests__|__mocks__|fixtures|test|tests|e2e)\/|\.(?:test|spec)\.[cm]?[jt]sx?$/.test(norm);
}

function isIgnoredPath(relPath, config, { includeTests = false } = {}) {
  const norm = normalizeRelPath(relPath);
  if (!norm) return true;
  if (config.ignorePrefixes.some((prefix) => norm.startsWith(prefix) || norm.includes(`/${prefix}`))) {
    return true;
  }
  if (/\.d\.ts$/.test(norm)) return true;
  if (!includeTests && isTestFile(norm)) return true;
  return false;
}

function isCodeFile(relPath, config) {
  const norm = normalizeRelPath(relPath);
  return config.codeExtensions.some((ext) => norm.endsWith(ext));
}

function isUiFile(relPath, config) {
  const norm = normalizeRelPath(relPath);
  if (isIgnoredPath(norm, config)) return false;
  return config.uiExtensions.some((ext) => norm.endsWith(ext));
}

function isTokenHome(relPath, config) {
  const norm = normalizeRelPath(relPath);
  return config.tokenDirectories.some((dir) => norm.startsWith(dir));
}

function isDialogPrimitiveHome(relPath, config) {
  const norm = normalizeRelPath(relPath);
  return config.dialogPrimitiveDirectories.some((dir) => norm.startsWith(dir));
}

module.exports = {
  DEFAULT_CONFIG,
  normalizeRelPath,
  loadConfig,
  isTestFile,
  isIgnoredPath,
  isCodeFile,
  isUiFile,
  isTokenHome,
  isDialogPrimitiveHome
};
