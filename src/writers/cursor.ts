import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { SessionContext } from '../types/index.js';
import { homeDir } from '../utils/parser-helpers.js';
import type { NativeWriteResult } from './jcode.js';

function getCursorProjectsDir(): string {
  const configured = process.env.CURSOR_HOME?.trim();
  const base = configured ? path.resolve(configured) : path.join(homeDir(), '.cursor');
  return path.join(base, 'projects');
}

function encodeCursorSlug(cwd: string): string {
  return path
    .resolve(cwd || process.cwd())
    .replace(/^[/\\]+/, '')
    .replace(/[^A-Za-z0-9]/g, '-');
}

/**
 * Create a brand-new Cursor JSONL agent transcript under ~/.cursor/projects/<slug>/agent-transcripts/<uuid>.jsonl.
 * Never mutates Cursor's live content-addressed SQLite store.
 */
export function writeCursorNativeSession(context: SessionContext): NativeWriteResult {
  const cwd = path.resolve(context.session.cwd || process.cwd());
  const sessionId = crypto.randomUUID();
  const transcriptsDir = path.join(getCursorProjectsDir(), encodeCursorSlug(cwd), 'agent-transcripts');
  fs.mkdirSync(transcriptsDir, { recursive: true });

  const lines = context.recentMessages.map((msg) =>
    JSON.stringify({
      role: msg.role,
      message: {
        content: [{ type: 'text', text: msg.content }],
      },
    }),
  );

  const filePath = path.join(transcriptsDir, `${sessionId}.jsonl`);
  fs.writeFileSync(filePath, lines.length > 0 ? `${lines.join('\n')}\n` : '', { encoding: 'utf-8', flag: 'wx' });
  return { id: sessionId, path: filePath };
}
