import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { SessionContext } from '../types/index.js';
import { homeDir } from '../utils/parser-helpers.js';
import type { NativeWriteResult } from './jcode.js';

function getKimiShareDir(): string {
  const configured = process.env.KIMI_SHARE_DIR?.trim();
  return configured ? path.resolve(configured) : path.join(homeDir(), '.kimi');
}

function hashWorkDir(cwd: string): string {
  return crypto
    .createHash('md5')
    .update(path.resolve(cwd || process.cwd()))
    .digest('hex');
}

/**
 * Create a brand-new Kimi Code CLI wire.jsonl session under $KIMI_SHARE_DIR/sessions/<md5-cwd>/<uuid>/wire.jsonl.
 * Schema aligned with xhluca/session-migrate (Kimi Code 0.38.0). Never modifies existing sessions.
 */
export function writeKimiNativeSession(context: SessionContext): NativeWriteResult {
  const cwd = path.resolve(context.session.cwd || process.cwd());
  const sessionId = crypto.randomUUID();
  const sessionDir = path.join(getKimiShareDir(), 'sessions', hashWorkDir(cwd), sessionId);
  fs.mkdirSync(sessionDir, { recursive: true });

  const startedMs = (context.session.createdAt ?? new Date()).getTime();
  let logicalMs = startedMs;
  const lines: string[] = [
    JSON.stringify({
      type: 'metadata',
      protocol_version: '1.1',
      created_at: startedMs,
    }),
  ];

  for (const msg of context.recentMessages) {
    const candidate = msg.timestamp?.getTime() ?? logicalMs + 1;
    logicalMs = Math.max(candidate, logicalMs + 1);
    const message: Record<string, unknown> = {
      role: msg.role,
      content: [{ type: 'text', text: msg.content }],
      toolCalls: [],
      ...(msg.role === 'user' ? { origin: { kind: 'user' } } : {}),
    };
    lines.push(
      JSON.stringify({
        type: 'context.append_message',
        agentId: 'main',
        message,
        time: logicalMs,
      }),
    );
  }

  const wirePath = path.join(sessionDir, 'wire.jsonl');
  fs.writeFileSync(wirePath, `${lines.join('\n')}\n`, { encoding: 'utf-8', flag: 'wx' });
  return { id: sessionId, path: wirePath };
}
