import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { SessionContext } from '../types/index.js';
import { homeDir } from '../utils/parser-helpers.js';
import type { NativeWriteResult } from './jcode.js';

function getOpenCodeStorageDir(): string {
  const xdg = process.env.XDG_DATA_HOME?.trim();
  const base = xdg ? path.resolve(xdg) : path.join(homeDir(), '.local', 'share');
  return path.join(base, 'opencode', 'storage');
}

function projectIdForCwd(cwd: string): string {
  return `proj_${crypto
    .createHash('sha1')
    .update(path.resolve(cwd || process.cwd()))
    .digest('hex')
    .slice(0, 12)}`;
}

/**
 * Create a brand-new OpenCode legacy JSON session under ~/.local/share/opencode/storage/{session,message,part}/.
 * Never mutates the live opencode.db SQLite database.
 */
export function writeOpenCodeNativeSession(context: SessionContext): NativeWriteResult {
  const cwd = path.resolve(context.session.cwd || process.cwd());
  const storageDir = getOpenCodeStorageDir();
  const projectId = projectIdForCwd(cwd);
  const now = Date.now();
  const sessionId = `ses_${now.toString(16)}${crypto.randomBytes(6).toString('hex')}`;

  const sessionDir = path.join(storageDir, 'session', projectId);
  const messageDir = path.join(storageDir, 'message', sessionId);
  fs.mkdirSync(sessionDir, { recursive: true });
  fs.mkdirSync(messageDir, { recursive: true });

  const title = context.session.summary || `Handoff from ${context.session.source}`;
  fs.writeFileSync(
    path.join(sessionDir, `${sessionId}.json`),
    JSON.stringify(
      {
        id: sessionId,
        slug: `handoff-${sessionId.slice(4, 12)}`,
        version: '1.17.20',
        projectID: projectId,
        directory: cwd,
        title,
        time: { created: context.session.createdAt?.getTime() ?? now, updated: now },
      },
      null,
      2,
    ),
    { encoding: 'utf-8', flag: 'wx' },
  );

  for (let i = 0; i < context.recentMessages.length; i += 1) {
    const msg = context.recentMessages[i];
    const msgId = `msg_${(now + i).toString(16)}${crypto.randomBytes(4).toString('hex')}`;
    const partId = `prt_${(now + i).toString(16)}${crypto.randomBytes(4).toString('hex')}`;
    const ts = msg.timestamp?.getTime() ?? now + i;

    fs.writeFileSync(
      path.join(messageDir, `${msgId}.json`),
      JSON.stringify({
        id: msgId,
        sessionID: sessionId,
        role: msg.role,
        time: { created: ts, ...(msg.role === 'assistant' ? { completed: ts } : {}) },
        ...(msg.role === 'assistant' ? { modelID: context.session.model ?? 'unknown', providerID: 'anthropic' } : {}),
      }),
      { encoding: 'utf-8', flag: 'wx' },
    );

    const partDir = path.join(storageDir, 'part', msgId);
    fs.mkdirSync(partDir, { recursive: true });
    fs.writeFileSync(
      path.join(partDir, `${partId}.json`),
      JSON.stringify({
        id: partId,
        sessionID: sessionId,
        messageID: msgId,
        type: 'text',
        text: msg.content,
      }),
      { encoding: 'utf-8', flag: 'wx' },
    );
  }

  return { id: sessionId, path: path.join(sessionDir, `${sessionId}.json`) };
}
