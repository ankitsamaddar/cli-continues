import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { SessionContext } from '../types/index.js';
import { homeDir } from '../utils/parser-helpers.js';
import type { NativeWriteResult } from './jcode.js';

function getVibeHome(): string {
  const configured = process.env.VIBE_HOME?.trim();
  return configured ? path.resolve(configured) : path.join(homeDir(), '.vibe');
}

function vibeSessionDirName(sessionId: string, date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  const stamp = `${date.getUTCFullYear()}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}_${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}`;
  return `session_${stamp}_${sessionId.slice(0, 8)}`;
}

/**
 * Create a brand-new Mistral Vibe two-file bundle under $VIBE_HOME/logs/session/session_<ts>_<hex>/{meta.json,messages.jsonl}.
 * Schema aligned with xhluca/session-migrate (Mistral Vibe 2.24.3). Never modifies existing sessions.
 */
export function writeMistralVibeNativeSession(context: SessionContext): NativeWriteResult {
  const cwd = path.resolve(context.session.cwd || process.cwd());
  const sessionId = crypto.randomUUID();
  const now = context.session.updatedAt ?? new Date();
  const startIso = (context.session.createdAt ?? now).toISOString();
  const endIso = now.toISOString();

  const sessionDir = path.join(getVibeHome(), 'logs', 'session', vibeSessionDirName(sessionId, now));
  fs.mkdirSync(sessionDir, { recursive: true });

  const messages = context.recentMessages.map((msg) => ({
    role: msg.role,
    content: msg.content,
    injected: false,
    message_id: crypto.randomUUID(),
  }));

  const title = context.session.summary || `Handoff from ${context.session.source}`;
  const meta = {
    session_id: sessionId,
    parent_session_id: null,
    start_time: startIso,
    end_time: endIso,
    git_commit: null,
    git_branch: context.session.branch ?? null,
    environment: { working_directory: cwd },
    username: 'continues',
    child_sessions: [],
    loops: [],
    title,
    title_source: 'manual',
    total_messages: messages.length,
    tools_available: [],
    config: {
      writer: 'continues',
      active_model: context.session.model ?? 'default',
      model: context.session.model ?? null,
    },
    agent_profile: null,
    system_prompt: null,
    import_provenance: {
      source_format: context.session.source,
      source_session_id: context.session.id,
    },
  };

  fs.writeFileSync(path.join(sessionDir, 'meta.json'), JSON.stringify(meta, null, 2), {
    encoding: 'utf-8',
    flag: 'wx',
  });
  fs.writeFileSync(
    path.join(sessionDir, 'messages.jsonl'),
    messages.length > 0 ? `${messages.map((m) => JSON.stringify(m)).join('\n')}\n` : '',
    { encoding: 'utf-8', flag: 'wx' },
  );

  return { id: sessionId, path: sessionDir };
}
