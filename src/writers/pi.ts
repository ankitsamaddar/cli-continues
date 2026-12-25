import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { SessionContext } from '../types/index.js';
import { homeDir } from '../utils/parser-helpers.js';
import type { NativeWriteResult } from './jcode.js';

function getPiSessionsDir(): string {
  const explicit = process.env.PI_CODING_AGENT_SESSION_DIR?.trim();
  if (explicit) return path.resolve(explicit);
  const agentDir = process.env.PI_CODING_AGENT_DIR?.trim();
  if (agentDir) return path.join(path.resolve(agentDir), 'sessions');
  return path.join(homeDir(), '.pi', 'agent', 'sessions');
}

export function encodePiSessionBucket(cwd: string): string {
  const resolved = path.resolve(cwd || process.cwd());
  const escaped = resolved.replace(/^[/\\]+/, '').replace(/[/\\:]/g, '-');
  return `--${escaped}--`;
}

export function buildPiV3Records(context: SessionContext, sessionId: string, cwd: string): Record<string, unknown>[] {
  const fallbackDate = context.session.createdAt ?? new Date();
  const fallbackTs = fallbackDate.toISOString();
  const model = context.session.model || 'unknown';

  const records: Record<string, unknown>[] = [
    {
      type: 'session',
      version: 3,
      id: sessionId,
      timestamp: fallbackTs,
      cwd,
    },
  ];

  let parentId: string | null = null;
  for (const msg of context.recentMessages) {
    const id = crypto.randomBytes(4).toString('hex');
    const msgDate = msg.timestamp ?? fallbackDate;
    const timestamp = msgDate.toISOString();
    const message =
      msg.role === 'user'
        ? { role: 'user', content: msg.content, timestamp: msgDate.getTime() }
        : {
            role: 'assistant',
            content: [{ type: 'text', text: msg.content }],
            provider: 'anthropic',
            model,
            api: 'anthropic-messages',
            stopReason: 'stop',
            usage: {
              input: 0,
              output: 0,
              cacheRead: 0,
              cacheWrite: 0,
              totalTokens: 0,
              cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
            },
            timestamp: msgDate.getTime(),
          };

    records.push({
      type: 'message',
      id,
      parentId,
      timestamp,
      message,
    });
    parentId = id;
  }

  return records;
}

/**
 * Create a brand-new Pi Coding Agent v3 JSONL session tree.
 * Schema aligned with xhluca/session-migrate (Pi 0.80.6). Never modifies existing sessions.
 */
export function writePiNativeSession(context: SessionContext): NativeWriteResult {
  const cwd = path.resolve(context.session.cwd || process.cwd());
  const sessionId = crypto.randomUUID();
  const bucketDir = path.join(getPiSessionsDir(), encodePiSessionBucket(cwd));
  fs.mkdirSync(bucketDir, { recursive: true });

  const records = buildPiV3Records(context, sessionId, cwd);
  const title = context.session.summary?.trim();
  if (title) {
    const last = records[records.length - 1];
    records.push({
      type: 'session_info',
      id: crypto.randomBytes(4).toString('hex'),
      parentId: (last?.id as string | undefined) ?? null,
      timestamp: (last?.timestamp as string | undefined) ?? new Date().toISOString(),
      name: title,
    });
  }

  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const filePath = path.join(bucketDir, `${stamp}_${sessionId}.jsonl`);
  fs.writeFileSync(filePath, `${records.map((r) => JSON.stringify(r)).join('\n')}\n`, {
    encoding: 'utf-8',
    flag: 'wx',
  });
  return { id: sessionId, path: filePath };
}
