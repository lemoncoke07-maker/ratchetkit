'use strict';

/**
 * Standards-Compliant Zero-Dependency MCP (Model Context Protocol) Stdio Server.
 * Auto-detects both:
 *   - Newline-delimited JSON-RPC 2.0 (MCP stdio 2024-11-05 / 2025-03-26 standard)
 *   - Content-Length framed JSON-RPC 2.0 (legacy LSP-style hosts)
 *
 * Exposes 4 deterministic verification tools directly to Claude Code, Cursor, Codex, and Windsurf:
 *   1. ratchet_audit_repo
 *   2. ratchet_verify_staged
 *   3. ratchet_run_mutants
 *   4. ratchet_snapshot_vault
 */

const path = require('node:path');
const { auditRepository } = require('../commands/audit');
const { runPreCommitRatchet } = require('../ratchet/gitRatchet');
const { runMutationAudit } = require('../mutants/mutationRunner');
const { takeSnapshot, listSnapshots } = require('../snapshot/worktreeVault');
const pkg = require('../../package.json');

const TOOLS = [
  {
    name: 'ratchet_audit_repo',
    description:
      'Score repository engineering integrity (0-100): detects AI reward-hacking (@ts-ignore, as any, test.skip, empty catch), Tarjan SCC circular imports, 4-layer DAG violations, synchronous useEffect setState resets, UI slop, design token bypasses, and exposed secrets.',
    inputSchema: {
      type: 'object',
      properties: {
        cwd: { type: 'string', description: 'Absolute or relative path to the target repository root (defaults to server cwd).' }
      }
    }
  },
  {
    name: 'ratchet_verify_staged',
    description:
      'Evaluate staged Git index changes (`git write-tree` vs HEAD) without touching unstaged WIP. Blocks net-new AI cheats, circular imports, layer boundary violations, UI/state regressions, and secret leaks before commit.',
    inputSchema: {
      type: 'object',
      properties: {
        cwd: { type: 'string', description: 'Target repository root path.' }
      }
    }
  },
  {
    name: 'ratchet_run_mutants',
    description:
      'Run fault-injection mutation testing in a disposable temp copy (never edits working files) to prove whether tests actually fail when code is broken (catches fake/tautological AI-generated tests).',
    inputSchema: {
      type: 'object',
      required: ['targetFile', 'testCmd'],
      properties: {
        cwd: { type: 'string', description: 'Target repository root path.' },
        targetFile: { type: 'string', description: 'Relative path to the source file to mutate.' },
        testCmd: { type: 'string', description: 'Fast test command for this module (e.g. `node --test test/foo.test.js`).' },
        maxMutants: { type: 'number', description: 'Maximum semantic mutants to test (default 10).' }
      }
    }
  },
  {
    name: 'ratchet_snapshot_vault',
    description:
      'Take or list zero-touch shadow Git snapshots (`refs/snapshots/*`) of uncommitted WIP to recover from parallel multi-agent file overwrites.',
    inputSchema: {
      type: 'object',
      properties: {
        cwd: { type: 'string', description: 'Target repository root path.' },
        action: { type: 'string', enum: ['take', 'list'], description: 'Action to perform (default: take).' }
      }
    }
  }
];

function resolveSafeRoot(defaultRoot, requestedCwd) {
  const base = path.resolve(defaultRoot);
  if (!requestedCwd) return base;
  const resolved = path.resolve(base, requestedCwd);
  const rel = path.relative(base, resolved);
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error(`Security violation: requested cwd '${requestedCwd}' escapes MCP server root.`);
  }
  return resolved;
}

function handleJsonRpcRequest(msg, defaultRoot = process.cwd()) {
  const { id, method, params } = msg || {};

  // Notifications have no id (undefined) and must never emit a response
  if (id === undefined) {
    return null;
  }

  try {
    if (method === 'initialize') {
      return {
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: (params && params.protocolVersion) || '2024-11-05',
          capabilities: {
            tools: { listChanged: false }
          },
          serverInfo: {
            name: 'ratchetkit',
            version: pkg.version
          }
        }
      };
    }

    if (method === 'ping') {
      return { jsonrpc: '2.0', id, result: {} };
    }

    if (method === 'tools/list') {
      return { jsonrpc: '2.0', id, result: { tools: TOOLS } };
    }

    if (method === 'tools/call') {
      const toolName = params && params.name;
      const args = (params && params.arguments) || {};
      let rootDir;
      try {
        rootDir = resolveSafeRoot(defaultRoot, args.cwd);
      } catch (secErr) {
        return {
          jsonrpc: '2.0',
          id,
          result: { content: [{ type: 'text', text: `Error: ${secErr.message}` }], isError: true }
        };
      }

      let payload;
      let isError = false;

      if (toolName === 'ratchet_audit_repo') {
        payload = auditRepository(rootDir);
      } else if (toolName === 'ratchet_verify_staged') {
        payload = runPreCommitRatchet(rootDir);
        isError = !payload.ok;
      } else if (toolName === 'ratchet_run_mutants') {
        if (!args.targetFile || !args.testCmd) {
          throw new Error('targetFile and testCmd are required for ratchet_run_mutants.');
        }
        payload = runMutationAudit({
          rootDir,
          targetFile: args.targetFile,
          testCmd: args.testCmd,
          maxMutants: Number(args.maxMutants) || 10
        });
      } else if (toolName === 'ratchet_snapshot_vault') {
        const action = args.action || 'take';
        payload = action === 'list' ? { snapshots: listSnapshots(rootDir) } : takeSnapshot(rootDir);
      } else {
        return {
          jsonrpc: '2.0',
          id,
          error: { code: -32601, message: `Unknown tool: ${toolName}` }
        };
      }

      return {
        jsonrpc: '2.0',
        id,
        result: {
          content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
          isError
        }
      };
    }

    return {
      jsonrpc: '2.0',
      id,
      error: { code: -32601, message: `Method not found: ${method}` }
    };
  } catch (err) {
    if (method === 'tools/call') {
      return {
        jsonrpc: '2.0',
        id,
        result: {
          content: [{ type: 'text', text: `Error: ${err.message}` }],
          isError: true
        }
      };
    }
    return {
      jsonrpc: '2.0',
      id,
      error: { code: -32603, message: err.message }
    };
  }
}

function startStdioMcpServer({ input = process.stdin, output = process.stdout, defaultRoot = process.cwd() } = {}) {
  let buffer = Buffer.alloc(0);
  let framingMode = null; // 'jsonl' | 'content-length'

  const writeResponse = (obj) => {
    if (!obj) return;
    const json = JSON.stringify(obj);
    if (framingMode === 'content-length') {
      const byteLen = Buffer.byteLength(json, 'utf8');
      output.write(`Content-Length: ${byteLen}\r\n\r\n${json}`);
    } else {
      output.write(`${json}\n`);
    }
  };

  input.on('data', (chunk) => {
    buffer = Buffer.concat([buffer, Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)]);

    while (buffer.length > 0) {
      const preview = buffer.slice(0, 32).toString('utf8');
      if (/^Content-Length:/i.test(preview)) {
        framingMode = 'content-length';
        const headerEnd = buffer.indexOf('\r\n\r\n');
        if (headerEnd === -1) return;
        const headerText = buffer.slice(0, headerEnd).toString('utf8');
        const lenMatch = /Content-Length:\s*(\d+)/i.exec(headerText);
        if (!lenMatch) {
          buffer = buffer.slice(headerEnd + 4);
          continue;
        }
        const bodyLen = Number(lenMatch[1]);
        const msgEnd = headerEnd + 4 + bodyLen;
        if (buffer.length < msgEnd) return;
        const bodyText = buffer.slice(headerEnd + 4, msgEnd).toString('utf8');
        buffer = buffer.slice(msgEnd);
        try {
          writeResponse(handleJsonRpcRequest(JSON.parse(bodyText), defaultRoot));
        } catch (err) {
          writeResponse({ jsonrpc: '2.0', id: null, error: { code: -32700, message: err.message } });
        }
      } else {
        if (!framingMode) framingMode = 'jsonl';
        const nl = buffer.indexOf('\n');
        if (nl === -1) return;
        const line = buffer.slice(0, nl).toString('utf8').trim();
        buffer = buffer.slice(nl + 1);
        if (!line) continue;
        try {
          writeResponse(handleJsonRpcRequest(JSON.parse(line), defaultRoot));
        } catch (err) {
          writeResponse({ jsonrpc: '2.0', id: null, error: { code: -32700, message: err.message } });
        }
      }
    }
  });
}

module.exports = {
  TOOLS,
  handleJsonRpcRequest,
  startStdioMcpServer
};
