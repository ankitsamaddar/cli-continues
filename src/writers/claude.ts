import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { SessionContext } from '../types/index.js';
import { homeDir } from '../utils/parser-helpers.js';
import type { NativeWriteResult } from './jcode.js';

function getClaudeConfigDir(): string {
  const configured = process.env.CLAUDE_CONFIG_DIR?.trim();
  return configured ? path.resolve(configured) : path.join(homeDir(), '.claude');
}

export function encodeClaudeProjectDir(cwd: string): string {
  const resolved = path.resolve(cwd || process.cwd());
  return resolved.replace(/[^A-Za-z0-9]/g, '-') || '-';
}

/**
 * Create a brand-new Claude Code JSONL transcript under $CLAUDE_CONFIG_DIR/projects/<encoded-cwd>/<uuid>.jsonl.
 * Schema aligned with xhluca/session-migrate (Claude Code 2.1.x). Never modifies existing sessions.
 */
export function writeClaudeNativeSession(context: SessionContext): NativeWriteResult {
  const cwd = path.resolve(context.session.cwd || process.cwd());
  const sessionId = crypto.randomUUID();
  const projectDir = path.join(getClaudeConfigDir(), 'projects', encodeClaudeProjectDir(cwd));
  fs.mkdirSync(projectDir, { recursive: true });

  const fallbackTs = context.session.createdAt?.toISOString() || new Date().toISOString();
  const model = context.session.model || 'unknown';
  let parentUuid: string | null = null;
  const lines: string[] = [];

  for (const msg of context.recentMessages) {
    const uuid = crypto.randomUUID();
    const timestamp = msg.timestamp ? msg.timestamp.toISOString() : fallbackTs;
    const common = {
      parentUuid,
      isSidechain: false,
      userType: 'external',
      cwd,
      sessionId,
      version: '2.1.209',
      gitBranch: context.session.branch || '',
      uuid,
      timestamp,
    };

    if (msg.role === 'user') {
      lines.push(
        JSON.stringify({
          ...common,
          type: 'user',
          message: { role: 'user', content: msg.content },
        }),
      );
    } else {
      lines.push(
        JSON.stringify({
          ...common,
          type: 'assistant',
          message: {
            id: `msg_continues_${crypto.randomBytes(8).toString('hex')}`,
            type: 'message',
            role: 'assistant',
            model,
            content: [{ type: 'text', text: msg.content }],
            stop_reason: 'end_turn',
            stop_sequence: null,
            usage: {
              input_tokens: 0,
              cache_creation_input_tokens: 0,
              cache_read_input_tokens: 0,
              output_tokens: 0,
            },
          },
          requestId: `req_continues_${crypto.randomBytes(8).toString('hex')}`,
        }),
      );
    }
    parentUuid = uuid;
  }

  const filePath = path.join(projectDir, `${sessionId}.jsonl`);
  fs.writeFileSync(filePath, lines.length > 0 ? `${lines.join('\n')}\n` : '', { encoding: 'utf-8', flag: 'wx' });
  return { id: sessionId, path: filePath };
}
