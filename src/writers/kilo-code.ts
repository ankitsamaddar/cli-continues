import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { SessionContext } from '../types/index.js';
import { homeDir } from '../utils/parser-helpers.js';
import type { NativeWriteResult } from './jcode.js';

function getKiloImportsDir(): string {
  const xdg = process.env.XDG_DATA_HOME?.trim();
  const base = xdg ? path.resolve(xdg) : path.join(homeDir(), '.local', 'share');
  return path.join(base, 'kilo', 'continues-imports');
}

/**
 * Create a brand-new Kilo Code import bundle JSON compatible with `kilo import <file>`.
 * Schema aligned with xhluca/session-migrate (Kilo 7.5.0 legacy nested import/export schema).
 * Never mutates live kilo.db directly.
 */
export function writeKiloCodeNativeSession(context: SessionContext): NativeWriteResult {
  const cwd = path.resolve(context.session.cwd || process.cwd());
  const importsDir = getKiloImportsDir();
  fs.mkdirSync(importsDir, { recursive: true });

  const now = Date.now();
  const sessionId = `ses_${now.toString(16)}${crypto.randomBytes(6).toString('hex')}`;
  const title = context.session.summary || `Handoff from ${context.session.source}`;

  const messages = context.recentMessages.map((msg, idx) => {
    const msgId = `msg_${(now + idx).toString(16)}${crypto.randomBytes(4).toString('hex')}`;
    const partId = `prt_${(now + idx).toString(16)}${crypto.randomBytes(4).toString('hex')}`;
    const ts = msg.timestamp?.getTime() ?? now + idx;
    return {
      info: {
        id: msgId,
        sessionID: sessionId,
        role: msg.role,
        time: { created: ts, ...(msg.role === 'assistant' ? { completed: ts } : {}) },
        ...(msg.role === 'assistant' ? { modelID: context.session.model ?? 'unknown', providerID: 'anthropic' } : {}),
      },
      parts: [
        {
          id: partId,
          sessionID: sessionId,
          messageID: msgId,
          type: 'text',
          text: msg.content,
        },
      ],
    };
  });

  const bundle = {
    info: {
      id: sessionId,
      slug: `handoff-${sessionId.slice(4, 12)}`,
      version: '7.5.0',
      directory: cwd,
      title,
      time: { created: context.session.createdAt?.getTime() ?? now, updated: now },
    },
    messages,
  };

  const filePath = path.join(importsDir, `${sessionId}.json`);
  fs.writeFileSync(filePath, JSON.stringify(bundle, null, 2), { encoding: 'utf-8', flag: 'wx' });
  return { id: sessionId, path: filePath };
}
