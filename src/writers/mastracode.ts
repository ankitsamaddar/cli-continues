import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import { createRequire } from 'node:module';
import * as path from 'node:path';
import type { SessionContext } from '../types/index.js';
import { homeDir } from '../utils/parser-helpers.js';
import type { NativeWriteResult } from './jcode.js';

function getMastraCodeDbPath(): string {
  const explicit = process.env.MASTRA_DB_PATH?.trim();
  if (explicit) return path.resolve(explicit);
  const appData = process.env.MASTRA_APP_DATA_DIR?.trim();
  if (appData) return path.join(path.resolve(appData), 'mastra.db');
  if (process.platform === 'win32' && process.env.APPDATA) {
    return path.join(process.env.APPDATA, 'mastracode', 'mastra.db');
  }
  if (process.platform === 'darwin') {
    return path.join(homeDir(), 'Library', 'Application Support', 'mastracode', 'mastra.db');
  }
  const xdg = process.env.XDG_DATA_HOME?.trim();
  return path.join(xdg ? path.resolve(xdg) : path.join(homeDir(), '.local', 'share'), 'mastracode', 'mastra.db');
}

function resourceIdForCwd(cwd: string): string {
  const slug = path.basename(cwd).replace(/[^a-zA-Z0-9_-]/g, '-') || 'project';
  const hash = crypto.createHash('sha256').update(cwd).digest('hex').slice(0, 12);
  return `${slug}-${hash}`;
}

interface SqliteDb {
  exec(sql: string): void;
  prepare(sql: string): { run(...params: unknown[]): void; get(...params: unknown[]): unknown };
  close(): void;
}

function openSqliteSync(dbPath: string): SqliteDb {
  const req = createRequire(import.meta.url);
  const { DatabaseSync } = req('node:sqlite') as { DatabaseSync: new (p: string) => SqliteDb };
  return new DatabaseSync(dbPath);
}

/**
 * Insert a brand-new MastraCode thread into mastra.db (format v2 parts).
 * MastraCode 0.37.1 thread/message schema. Never modifies existing threads.
 */
export function writeMastraCodeNativeSession(context: SessionContext): NativeWriteResult {
  const dbPath = getMastraCodeDbPath();
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });

  const cwd = path.resolve(context.session.cwd || process.cwd());
  const sessionId = crypto.randomUUID();
  const resourceId = resourceIdForCwd(cwd);
  const title = context.session.summary || `Handoff from ${context.session.source}`;
  const createdIso = (context.session.createdAt ?? new Date()).toISOString();
  const updatedIso = (context.session.updatedAt ?? new Date()).toISOString();

  const db = openSqliteSync(dbPath);
  try {
    db.exec('PRAGMA busy_timeout = 3000;');
    const hasTable = Boolean(
      db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'mastra_threads'").get(),
    );
    if (!hasTable) {
      db.exec(`
        CREATE TABLE mastra_threads (
          id TEXT PRIMARY KEY, resourceId TEXT NOT NULL, title TEXT NOT NULL,
          metadata TEXT, createdAt TEXT NOT NULL, updatedAt TEXT NOT NULL
        );
        CREATE TABLE mastra_messages (
          id TEXT PRIMARY KEY, thread_id TEXT NOT NULL, content TEXT NOT NULL,
          role TEXT NOT NULL, type TEXT NOT NULL, createdAt TEXT NOT NULL, resourceId TEXT
        );
      `);
    }

    const insertMsg = db.prepare(
      'INSERT INTO mastra_messages (id, thread_id, content, role, type, createdAt, resourceId) VALUES (?, ?, ?, ?, ?, ?, ?)',
    );

    db.exec('BEGIN IMMEDIATE;');
    try {
      db.prepare(
        'INSERT INTO mastra_threads (id, resourceId, title, metadata, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?, ?)',
      ).run(
        sessionId,
        resourceId,
        title,
        JSON.stringify({
          projectPath: cwd,
          ...(context.session.model ? { currentModelId: context.session.model } : {}),
        }),
        createdIso,
        updatedIso,
      );

      let offsetMs = Date.parse(createdIso) || Date.now();
      const nextIso = (override?: Date): string => {
        const ms = Math.max(offsetMs, override?.getTime() ?? offsetMs);
        offsetMs = ms + 1;
        return new Date(ms).toISOString();
      };

      const compactSummary = context.sessionNotes?.compactSummary?.trim();
      if (compactSummary) {
        insertMsg.run(
          crypto.randomUUID(),
          sessionId,
          JSON.stringify({
            format: 2,
            parts: [{ type: 'text', text: `[Imported conversation summary]\n${compactSummary}` }],
          }),
          'user',
          'v2',
          nextIso(),
          resourceId,
        );
      }

      let reasoningEmitted = false;
      for (const msg of context.recentMessages) {
        const parts: Array<Record<string, unknown>> = [];
        if (msg.role === 'assistant' && !reasoningEmitted && context.sessionNotes?.reasoning?.length) {
          reasoningEmitted = true;
          for (const thought of context.sessionNotes.reasoning) {
            if (thought.trim()) parts.push({ type: 'reasoning', text: thought.trim() });
          }
        }
        if (msg.content.trim()) {
          parts.push({ type: 'text', text: msg.content });
        }
        if (msg.role === 'assistant') {
          for (const tc of msg.toolCalls ?? []) {
            parts.push({
              type: 'tool-invocation',
              toolInvocation: {
                toolCallId: tc.id || `call_${crypto.randomBytes(6).toString('hex')}`,
                toolName: tc.name || 'unknown_tool',
                args: tc.arguments ?? {},
                state: tc.result !== undefined ? 'result' : 'call',
                ...(tc.result !== undefined ? { result: tc.result } : {}),
              },
            });
          }
        }
        if (parts.length === 0) continue;
        insertMsg.run(
          crypto.randomUUID(),
          sessionId,
          JSON.stringify({ format: 2, parts }),
          msg.role,
          'v2',
          nextIso(msg.timestamp),
          resourceId,
        );
      }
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
