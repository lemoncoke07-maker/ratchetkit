'use strict';

/**
 * UI Anti-Slop, Design Token, and React `useEffect` Sync-State Analyzer.
 * Zero external dependencies. Calibrated on 6,937 real TypeScript/TSX files.
 */

const ALLOW_COMMENT = /ratchetkit-ignore:\s*\S/;

const HUE_GRADIENT_PATTERNS = [
  /\b(?:from|via|to)-(?:purple|violet|fuchsia|indigo)-[34567]00\b/g,
  /\bbg-clip-text\s+text-transparent\b|\btext-transparent\s+bg-clip-text\b/g,
  /linear-gradient\([^)]*(?:#8b5cf6|#a855f7|#6366f1|#ec4899|rgba?\(\s*(?:139,\s*92,\s*246|168,\s*85,\s*247|99,\s*102,\s*241))/gi
];

const GLOW_BLOB_PATTERNS = [
  /\bblur-(?:2xl|3xl)\b[^"'`\n]*\b(?:bg-(?:purple|violet|indigo|pink|fuchsia|blue)|opacity-[2345]0)\b/g,
  /\bshadow-\[0_0_\d+px_rgba?\([^\]]+\)\]/g,
  /\banimate-(?:pulse|ping|bounce)\b(?![^"'`\n]*(?:skeleton|loading|shimmer))/gi
];

const AI_HYPE_PATTERNS = [
  /\b(?:supercharge|unleash|revolutionize|game-changing|unlock\s+the\s+power|elevate\s+your|next-gen(?:eration)?\s+ai|seamlessly\s+(?:integrate|manage|connect)|empowering\s+teams)\b/gi,
  /\b(?:click\s+here\s+to|please\s+proceed\s+to|search\s+anything\.{2,3}|welcome\s+back,\s*[^!<]{1,24}!)\b/gi,
  /[A-Za-z)!?]\s*!{2,}(?=["'`<\s)\]}]|$)/g
];

const EMOJI_CHROME_PATTERN = /[\u{2728}\u{1F680}\u{1F525}\u{1F48E}\u{1F389}\u{1F44B}\u{1F916}\u{1F4A1}\u{26A1}]/gu;
const ARBITRARY_PX_PATTERN = /\b(?:m|mt|mr|mb|ml|mx|my|p|pt|pr|pb|pl|px|py|gap|space-x|space-y|top|left|right|bottom|w|h)-\[(\d+)px\]/g;
const HELPER_ATTR_PATTERN = /\b(?:helperText|description|subtitle|subTitle)\s*=\s*["']([^"']+)["']/g;

const LITERAL_PATTERNS = {
  color: [
    /(?<=['"`\s(,])#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{3,4})\b/g,
    /\b(?:rgba?|hsla?)\(/g
  ],
  fontSize: [
    /\bfontSize:\s*(?:['"`]\s*\d[\d.]*\s*(?:px|rem|em|pt)?\s*(?:!important)?\s*['"`]|\d[\d.]*\b)/g,
    /\btext-\[\d+(?:px|rem)\]/g
  ],
  borderRadius: [
    /\bborderRadius:\s*['"`]\s*\d[\d.]*px/g,
    /\brounded-\[\d+px\]/g
  ]
};

const RAW_DIALOG_PATTERN = /<(?:Dialog|Modal|dialog)(?=[\s>]|$)/;

const UI_LABELS = {
  hueGradient: 'AI Purple/Gradient Slop',
  glowBlob: 'Neon Glow / Floating Blob / Idle Pulse',
  aiHypeCopy: 'AI Hype Copy / Exclamation Spam',
  emojiChrome: 'Decorative Emoji in UI Chrome',
  offGridSpacing: 'Off-4px-Grid Arbitrary Spacing',
  longHelper: 'Verbose Helper Copy (>72 chars)',
  effectStateReset: 'Sync setState Inside useEffect',
  color: 'Hardcoded Color (#hex/rgb/hsl)',
  fontSize: 'Raw Font Size Literal',
  borderRadius: 'Raw Border Radius Literal',
  rawDialog: 'Unwrapped Raw Dialog/Modal'
};

function isLineAllowed(lines, idx) {
  return ALLOW_COMMENT.test(lines[idx] || '') || (idx > 0 && ALLOW_COMMENT.test(lines[idx - 1] || ''));
}

function stripCommentsPreserveLines(source) {
  return String(source || '')
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
    .replace(/(^|[^:\\])\/\/.*$/gm, (m, prefix) => prefix + ' '.repeat(m.length - prefix.length));
}

function collectStateSetters(cleanSource) {
  const setters = new Set();
  const re = /\[\s*[A-Za-z_$][\w$]*\s*,\s*([A-Za-z_$][\w$]*)\s*\]\s*=\s*(?:React\.)?useState\b/g;
  let m;
  while ((m = re.exec(cleanSource)) !== null) setters.add(m[1]);
  return setters;
}

function detectEffectStateResets(cleanSource, originalLines) {
  const setters = collectStateSetters(cleanSource);
  if (setters.size === 0) return [];
  const findings = [];
  const effectRe = /\b(?:React\.)?useEffect\s*\(/g;
  let match;

  while ((match = effectRe.exec(cleanSource)) !== null) {
    let braceStart = -1;
    let parenDepth = 1;
    for (let i = match.index + match[0].length; i < cleanSource.length; i += 1) {
      const ch = cleanSource[i];
      if (ch === '(') parenDepth += 1;
      else if (ch === ')') {
        parenDepth -= 1;
        if (parenDepth === 0) break;
      } else if (ch === '{' && parenDepth === 1) {
        braceStart = i;
        break;
      }
    }
    if (braceStart === -1) continue;

    let depth = 1;
    let i = braceStart + 1;
    let chunk = '';
    const offset = i;
    while (i < cleanSource.length && depth > 0) {
      const ch = cleanSource[i];
      if (ch === '{') depth += 1;
      else if (ch === '}') depth -= 1;
      chunk += ch;
      i += 1;
    }

    const syncOnly = chunk
      .replace(/(?:async\s+)?function\b[^{]*\{[\s\S]*?\}/g, (m) => m.replace(/[^\n]/g, ' '))
      .replace(/\([^)]*\)\s*=>\s*\{[\s\S]*?\}/g, (m) => m.replace(/[^\n]/g, ' '))
      .replace(/[A-Za-z_$][\w$]*\s*=>\s*\{[\s\S]*?\}/g, (m) => m.replace(/[^\n]/g, ' '));

    for (const setter of setters) {
      const callRe = new RegExp(`\\b${setter}\\s*\\(`, 'g');
      let cm;
      while ((cm = callRe.exec(syncOnly)) !== null) {
        const lineIdx = cleanSource.slice(0, offset + cm.index).split('\n').length - 1;
        if (!isLineAllowed(originalLines, lineIdx)) {
          findings.push({ category: 'effectStateReset', line: lineIdx + 1, snippet: `${setter}(...) inside useEffect` });
        }
      }
    }
  }
  return findings;
}

function analyzeUiAndState(sourceText, config = {}, { checkLiterals = true, checkDialogs = true } = {}) {
  const text = String(sourceText || '');
  const lines = text.split('\n');
  const clean = stripCommentsPreserveLines(text);
  const cleanLines = clean.split('\n');
  const rules = config.rules || {};
  const maxHelperLen = config.maxHelperTextLength || 72;

  const counts = {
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
  const findings = [];

  const pushSlop = (category, lineIdx, snippet) => {
    counts[category] += 1;
    counts.slopTotal += 1;
    findings.push({ category, line: lineIdx + 1, snippet: String(snippet).trim().slice(0, 64) });
  };

  cleanLines.forEach((line, idx) => {
    if (!line.trim() || isLineAllowed(lines, idx)) return;

    if (rules.hueGradient !== false) {
      for (const pat of HUE_GRADIENT_PATTERNS) {
        pat.lastIndex = 0;
        let m;
        while ((m = pat.exec(line)) !== null) pushSlop('hueGradient', idx, m[0]);
      }
    }
    if (rules.glowBlob !== false) {
      for (const pat of GLOW_BLOB_PATTERNS) {
        pat.lastIndex = 0;
        let m;
        while ((m = pat.exec(line)) !== null) pushSlop('glowBlob', idx, m[0]);
      }
    }
    if (rules.aiHypeCopy !== false) {
      for (const pat of AI_HYPE_PATTERNS) {
        pat.lastIndex = 0;
        let m;
        while ((m = pat.exec(line)) !== null) pushSlop('aiHypeCopy', idx, m[0]);
      }
    }
    if (rules.emojiChrome !== false) {
      const rawNoComment = lines[idx].replace(/\/\/.*$/, '');
      EMOJI_CHROME_PATTERN.lastIndex = 0;
      let m;
      while ((m = EMOJI_CHROME_PATTERN.exec(rawNoComment)) !== null) pushSlop('emojiChrome', idx, m[0]);
    }
    if (rules.offGridSpacing !== false) {
      ARBITRARY_PX_PATTERN.lastIndex = 0;
      let m;
      while ((m = ARBITRARY_PX_PATTERN.exec(line)) !== null) {
        const px = Number(m[1]);
        if (px > 2 && px % 4 !== 0) pushSlop('offGridSpacing', idx, m[0]);
      }
    }
    HELPER_ATTR_PATTERN.lastIndex = 0;
    let hm;
    while ((hm = HELPER_ATTR_PATTERN.exec(line)) !== null) {
      if (hm[1].trim().length > maxHelperLen) pushSlop('longHelper', idx, `${hm[1].slice(0, 36)}... (${hm[1].length} chars)`);
    }

    if (checkLiterals) {
      for (const [category, patterns] of Object.entries(LITERAL_PATTERNS)) {
        for (const pat of patterns) {
          pat.lastIndex = 0;
          let lm;
          while ((lm = pat.exec(line)) !== null) {
            counts[category] += 1;
            counts.literalTotal += 1;
            findings.push({ category, line: idx + 1, snippet: lm[0] });
          }
        }
      }
    }

    if (checkDialogs && RAW_DIALOG_PATTERN.test(line)) {
      counts.rawDialog += 1;
      findings.push({ category: 'rawDialog', line: idx + 1, snippet: line.trim().slice(0, 48) });
    }
  });

  if (rules.effectStateReset !== false) {
    for (const item of detectEffectStateResets(clean, lines)) {
      counts.effectStateReset += 1;
      counts.slopTotal += 1;
      findings.push(item);
    }
  }

  return { counts, findings };
}

function diffUiAndState(beforeCounts, afterCounts, { checkLiterals = true, checkDialogs = true } = {}) {
  const slopKeys = ['hueGradient', 'glowBlob', 'aiHypeCopy', 'emojiChrome', 'offGridSpacing', 'longHelper', 'effectStateReset'];
  const increased = slopKeys
    .filter((k) => (afterCounts[k] || 0) > (beforeCounts[k] || 0))
    .map((k) => `${UI_LABELS[k]} ${beforeCounts[k] || 0}->${afterCounts[k] || 0}`);

  if (checkLiterals && afterCounts.literalTotal > beforeCounts.literalTotal) {
    for (const k of ['color', 'fontSize', 'borderRadius']) {
      if ((afterCounts[k] || 0) > (beforeCounts[k] || 0)) {
        increased.push(`${UI_LABELS[k]} ${beforeCounts[k] || 0}->${afterCounts[k] || 0}`);
      }
    }
  }
  if (checkDialogs && afterCounts.rawDialog > beforeCounts.rawDialog) {
    increased.push(`${UI_LABELS.rawDialog} ${beforeCounts.rawDialog || 0}->${afterCounts.rawDialog || 0}`);
  }
  return increased;
}

const UI_FIX_HINT = [
  '  Fix Guide (RatchetKit UI & State Gate):',
  '  - Replace purple/indigo gradients, glow blobs, hype words, emojis, and off-4px spacing with quiet neutral tokens.',
  '  - Replace synchronous `useEffect(() => setState(...), [id])` with `<InnerForm key={id} />`.',
  '  - Move raw #hex/rgba(), fontSize, and borderRadius values into theme tokens; wrap Dialog/Modal primitives.'
].join('\n');

module.exports = {
  UI_LABELS,
  analyzeUiAndState,
  diffUiAndState,
  UI_FIX_HINT
};
