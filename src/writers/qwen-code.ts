import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { SessionContext } from '../types/index.js';
import { homeDir } from '../utils/parser-helpers.js';
import type { NativeWriteResult } from './jcode.js';

function getQwenHome(): string {
  const configured = process.env.QWEN_RUNTIME_DIR?.trim() || process.env.QWEN_HOME?.trim();
  return configured ? path.resolve(configured) : path.join(homeDir(), '.qwen');
}

function encodeQwenProjectDir(cwd: string): string {
  return path.resolve(cwd || process.cwd()).replace(/[^A-Za-z0-9_-]/g, '-');
}

/**
 * Create a brand-new Qwen Code JSONL chat record graph under ~/.qwen/projects/<encoded-cwd>/chats/<uuid>.jsonl.
 * Schema aligned with xhluca/session-migrate (Qwen Code 0.22.1). Never modifies existing sessions.
 */
export function writeQwenCodeNativeSession(context: SessionContext): NativeWriteResult {
  const cwd = path.resolve(context.session.cwd || process.cwd());
  const sessionId = crypto.randomUUID();
  const chatsDir = path.join(getQwenHome(), 'projects', encodeQwenProjectDir(cwd), 'chats');
  fs.mkdirSync(chatsDir, { recursive: true });

  const fallbackTs = context.session.createdAt?.toISOString() || new Date().toISOString();
  const model = context.session.model || 'unknown';
  let parentUuid: string | null = null;
  const lines: string[] = [];

  for (const msg of context.recentMessages) {
    const uuid = crypto.randomUUID();
    const timestamp = msg.timestamp ? msg.timestamp.toISOString() : fallbackTs;
    const isUser = msg.role === 'user';
    const record: Record<string, unknown> = {
      uuid,
      parentUuid,
      sessionId,
      timestamp,
      type: isUser ? 'user' : 'assistant',
      cwd,
      version: '0.22.1',
      provenance: isUser ? 'real_user' : 'assistant_output',
      ...(!isUser ? { model } : {}),
      message: {
        role: isUser ? 'user' : 'model',
        parts: [{ text: msg.content }],
      },
    };
    lines.push(JSON.stringify(record));
    parentUuid = uuid;
  }

  const filePath = path.join(chatsDir, `${sessionId}.jsonl`);
  fs.writeFileSync(filePath, lines.length > 0 ? `${lines.join('\n')}\n` : '', { encoding: 'utf-8', flag: 'wx' });
  return { id: sessionId, path: filePath };
}
