import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { SessionContext } from '../types/index.js';
import { homeDir } from '../utils/parser-helpers.js';
import type { NativeWriteResult } from './jcode.js';
import { buildPiV3Records } from './pi.js';

function getOmpSessionsDir(): string {
  return path.join(homeDir(), '.omp', 'agent', 'sessions');
}

function encodeRelativeBucket(prefix: string, relative: string): string {
  const encoded = relative.replace(/[/\\:]/g, '-');
  if (!encoded || encoded === '.') return prefix;
  return prefix.endsWith('-') ? `${prefix}${encoded}` : `${prefix}-${encoded}`;
}

export function encodeOmpSessionBucket(cwd: string): string {
  const resolved = path.resolve(cwd || process.cwd());
  const home = path.resolve(homeDir());
  const tmp = path.resolve(os.tmpdir());

  if (resolved === home || resolved.startsWith(`${home}${path.sep}`)) {
    return encodeRelativeBucket('-', path.relative(home, resolved));
  }
  if (resolved === tmp || resolved.startsWith(`${tmp}${path.sep}`)) {
    return encodeRelativeBucket('--tmp--', path.relative(tmp, resolved));
  }
  const escaped = resolved.replace(/^[/\\]+/, '').replace(/[/\\:]/g, '-');
  return `--${escaped}--`;
}

function buildTitleSlotLine(title: string, updatedAt: string): { line: string; title: string } {
  const trimmed = title.slice(0, 120);
  const record: Record<string, unknown> = {
    type: 'title',
    v: 1,
    title: trimmed,
    ...(trimmed ? { source: 'user' } : {}),
    updatedAt,
    pad: '',
  };
  let encoded = JSON.stringify(record);
  if (Buffer.byteLength(`${encoded}\n`, 'utf-8') < 256) {
    const padLen = 256 - Buffer.byteLength(`${encoded}\n`, 'utf-8');
    record.pad = ' '.repeat(padLen);
    encoded = JSON.stringify(record);
  }
  return { line: `${encoded}\n`, title: trimmed };
}

/**
 * Create a brand-new Oh My Pi v3 title-slot JSONL session file.
 * Schema aligned with xhluca/session-migrate (OMP 18.0.5). Never modifies existing sessions.
 */
export function writeOmpNativeSession(context: SessionContext): NativeWriteResult {
  const cwd = path.resolve(context.session.cwd || process.cwd());
  const sessionId = crypto.randomUUID();
  const bucketDir = path.join(getOmpSessionsDir(), encodeOmpSessionBucket(cwd));
  fs.mkdirSync(bucketDir, { recursive: true });

  const records = buildPiV3Records(context, sessionId, cwd);
  const titleText = context.session.summary?.trim() || '';
  const slot = buildTitleSlotLine(titleText, (records[0].timestamp as string) ?? new Date().toISOString());
  if (slot.title) {
    records[0].title = slot.title;
    records[0].titleSource = 'user';
  }

  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const filePath = path.join(bucketDir, `${stamp}_${sessionId}.jsonl`);
  const body = `${records.map((r) => JSON.stringify(r)).join('\n')}\n`;
  fs.writeFileSync(filePath, `${slot.line}${body}`, { encoding: 'utf-8', flag: 'wx' });
  return { id: sessionId, path: filePath };
}
