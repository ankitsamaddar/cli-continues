import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import { createRequire } from 'node:module';
import * as path from 'node:path';
import type { SessionContext } from '../types/index.js';
import { homeDir } from '../utils/parser-helpers.js';
import type { NativeWriteResult } from './jcode.js';

function getHermesDbPath(): string {
  const configured = process.env.HERMES_HOME?.trim();
  const base = configured ? path.resolve(configured) : path.join(homeDir(), '.hermes');
  return path.join(base, 'state.db');
}

function hermesSessionId(date: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  const stamp = `${date.getUTCFullYear()}${p(date.getUTCMonth() + 1)}${p(date.getUTCDate())}_${p(date.getUTCHours())}${p(date.getUTCMinutes())}${p(date.getUTCSeconds())}`;
  return `${stamp}_${crypto.randomBytes(3).toString('hex')}`;
}

interface SqliteDb {
  exec(sql: string): void;
  prepare(sql: string): {
    run(...params: unknown[]): void;
    get(...params: unknown[]): unknown;
  };
  close(): void;
}

function openSqliteSync(dbPath: string): SqliteDb {
  const req = createRequire(import.meta.url);
  const { DatabaseSync } = req('node:sqlite') as { DatabaseSync: new (p: string) => SqliteDb };
  return new DatabaseSync(dbPath);
}

/**
 * Create a brand-new Hermes Agent session row in $HERMES_HOME/state.db (schema 26 compatible).
 * Strictly inserts a new session ID and never modifies existing sessions.
 */
export function writeHermesNativeSession(context: SessionContext): NativeWriteResult {
  const dbPath = getHermesDbPath();
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });

  const now = context.session.updatedAt ?? new Date();
  const sessionId = hermesSessionId(now);
  const cwd = path.resolve(context.session.cwd || process.cwd());
  const startedSec = (context.session.createdAt?.getTime() ?? now.getTime()) / 1000;
  const endedSec = now.getTime() / 1000;
  const title = context.session.summary || `Handoff from ${context.session.source}`;

  const db = openSqliteSync(dbPath);
  try {
    db.exec('PRAGMA busy_timeout = 3000;');
    const hasSessions = Boolean(
      db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'sessions'").get(),
    );
    if (!hasSessions) {
      db.exec(`
        CREATE TABLE schema_version (version INTEGER PRIMARY KEY);
        INSERT INTO schema_version(version) VALUES (26);
        CREATE TABLE sessions (
          id TEXT PRIMARY KEY, source TEXT, title TEXT, cwd TEXT, model TEXT,
          started_at REAL, ended_at REAL, last_activity REAL, message_count INTEGER DEFAULT 0
        );
        CREATE TABLE messages (
          id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL, role TEXT NOT NULL,
          content TEXT, tool_calls TEXT, tool_call_id TEXT, tool_name TEXT,
          timestamp REAL, active INTEGER DEFAULT 1, compacted INTEGER DEFAULT 0,
          _compressed_summary INTEGER DEFAULT 0,
          FOREIGN KEY (session_id) REFERENCES sessions(id)
        );
      `);
    }

    let messageCount = 0;
    const insertMsg = db.prepare(
      'INSERT INTO messages (session_id, role, content, tool_calls, tool_call_id, tool_name, timestamp, active, compacted, _compressed_summary) VALUES (?, ?, ?, ?, ?, ?, ?, 1, 0, ?)',
    );

    db.exec('BEGIN IMMEDIATE;');
    try {
      db.prepare(
        'INSERT INTO sessions (id, source, title, cwd, model, started_at, ended_at, last_activity, message_count) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0)',
      ).run(
        sessionId,
        context.session.source,
        title,
        cwd,
        context.session.model ?? null,
        startedSec,
        endedSec,
        endedSec,
      );

      let clock = startedSec;
      const compactSummary = context.sessionNotes?.compactSummary?.trim();
      if (compactSummary) {
        insertMsg.run(sessionId, 'user', compactSummary, null, null, null, clock, 1);
        clock += 0.001;
        messageCount += 1;
      }

      for (const msg of context.recentMessages) {
        const ts = msg.timestamp ? Math.max(clock, msg.timestamp.getTime() / 1000) : clock;
        clock = ts + 0.001;
        if (msg.role === 'user') {
          if (!msg.content.trim()) continue;
          insertMsg.run(sessionId, 'user', msg.content, null, null, null, ts, 0);
          messageCount += 1;
          continue;
        }
        const toolCalls = (msg.toolCalls ?? []).map((tc) => ({
          id: tc.id || `call_${crypto.randomBytes(6).toString('hex')}`,
          type: 'function',
          function: { name: tc.name || 'unknown_tool', arguments: JSON.stringify(tc.arguments ?? {}) },
        }));
        if (!msg.content.trim() && toolCalls.length === 0) continue;
        insertMsg.run(
          sessionId,
          'assistant',
          msg.content,
          toolCalls.length > 0 ? JSON.stringify(toolCalls) : null,
          null,
          null,
          ts,
          0,
        );
        messageCount += 1;

        for (let i = 0; i < toolCalls.length; i += 1) {
          const orig = msg.toolCalls?.[i];
          if (!orig || orig.result === undefined) continue;
          insertMsg.run(
            sessionId,
            'tool',
            orig.result,
            null,
            toolCalls[i].id,
            toolCalls[i].function.name,
            ts + 0.0005,
            0,
          );
          messageCount += 1;
        }
      }

      db.prepare('UPDATE sessions SET message_count = ?, last_activity = ? WHERE id = ?').run(
        messageCount,
        clock,
        sessionId,
      );
      db.exec('COMMIT;');
    } catch (err) {
      try {
        db.exec('ROLLBACK;');
      } catch {
        // Ignore rollback failure.
      }
      throw err;
    }
  } finally {
    db.close();
  }

  return { id: sessionId, path: dbPath };
}
