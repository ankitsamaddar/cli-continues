import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import { createRequire } from 'node:module';
import * as path from 'node:path';
import type { SessionContext } from '../types/index.js';
import { homeDir } from '../utils/parser-helpers.js';
import type { NativeWriteResult } from './jcode.js';

function getZcodeDbPath(): string {
  const configured = process.env.ZCODE_HOME?.trim();
  const base = configured ? path.resolve(configured) : path.join(homeDir(), '.zcode');
  return path.join(base, 'cli', 'db', 'db.sqlite');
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
 * Create a brand-new ZCode session (sess_<uuid>) in $ZCODE_HOME/cli/db/db.sqlite.
 * ZCode 0.18.4 SQLite session schema.
 * Never modifies existing sessions.
 */
export function writeZcodeNativeSession(context: SessionContext): NativeWriteResult {
  const dbPath = getZcodeDbPath();
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });

  const sessionId = `sess_${crypto.randomUUID()}`;
  const cwd = path.resolve(context.session.cwd || process.cwd());
  const projectId = `proj_${crypto.createHash('sha1').update(cwd).digest('hex').slice(0, 12)}`;
  const now = Date.now();
  const created = context.session.createdAt?.getTime() ?? now;
  const title = context.session.summary || `Handoff from ${context.session.source}`;
  const slug = `handoff-${sessionId.slice(5, 13)}`;
  const model = context.session.model || 'GLM-5.2';

  const db = openSqliteSync(dbPath);
  try {
    db.exec('PRAGMA busy_timeout = 3000;');
    const hasSession = Boolean(
      db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'session'").get(),
    );
    if (!hasSession) {
      db.exec(`
        CREATE TABLE session (
          id TEXT PRIMARY KEY, project_id TEXT NOT NULL, workspace_id TEXT, parent_id TEXT,
          slug TEXT NOT NULL, directory TEXT NOT NULL, path TEXT, title TEXT, version TEXT NOT NULL,
          time_created INTEGER NOT NULL, time_updated INTEGER NOT NULL, task_type TEXT DEFAULT 'interactive',
          time_deleted INTEGER
        );
        CREATE TABLE message (
          id TEXT PRIMARY KEY, session_id TEXT NOT NULL, time_created INTEGER NOT NULL,
          time_updated INTEGER NOT NULL, data TEXT NOT NULL, sequence INTEGER
        );
        CREATE TABLE part (
          id TEXT PRIMARY KEY, message_id TEXT NOT NULL, session_id TEXT NOT NULL,
          time_created INTEGER NOT NULL, time_updated INTEGER NOT NULL, data TEXT NOT NULL, sequence INTEGER
        );
      `);
    }

    const insertMsg = db.prepare(
      'INSERT INTO message (id, session_id, time_created, time_updated, data, sequence) VALUES (?, ?, ?, ?, ?, ?)',
    );
    const insertPart = db.prepare(
      'INSERT INTO part (id, message_id, session_id, time_created, time_updated, data, sequence) VALUES (?, ?, ?, ?, ?, ?, ?)',
    );

    db.exec('BEGIN IMMEDIATE;');
    try {
      db.prepare(
        'INSERT INTO session (id, project_id, slug, directory, title, version, time_created, time_updated) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      ).run(sessionId, projectId, slug, cwd, title, '0.18.4', created, now);

      let msgSeq = 0;
      let clock = created;
      let lastUserId: string | undefined;

      const compactSummary = context.sessionNotes?.compactSummary?.trim();
      if (compactSummary) {
        const cmpMsgId = `msg_${clock.toString(16)}${crypto.randomBytes(4).toString('hex')}`;
        const cmpPartId = `prt_${clock.toString(16)}${crypto.randomBytes(4).toString('hex')}`;
        insertMsg.run(
          cmpMsgId,
          sessionId,
          clock,
          clock,
          JSON.stringify({ role: 'assistant', modelID: model, providerID: 'glm', mode: 'build', finish: 'stop' }),
          msgSeq++,
        );
        insertPart.run(
          cmpPartId,
          cmpMsgId,
          sessionId,
          clock,
          clock,
          JSON.stringify({ type: 'compaction', summary: compactSummary }),
          0,
        );
        clock += 1;
      }

      for (const msg of context.recentMessages) {
        const ts = Math.max(clock, msg.timestamp?.getTime() ?? clock);
        clock = ts + 1;
        const msgId = `msg_${ts.toString(16)}${crypto.randomBytes(4).toString('hex')}`;

        if (msg.role === 'user') {
          lastUserId = msgId;
          insertMsg.run(
            msgId,
            sessionId,
            ts,
            ts,
            JSON.stringify({
              role: 'user',
              modelSelection: { providerId: 'glm', modelLabel: model },
              model: {},
            }),
            msgSeq++,
          );
          if (msg.content.trim()) {
            insertPart.run(
              `prt_${ts.toString(16)}${crypto.randomBytes(4).toString('hex')}`,
              msgId,
              sessionId,
              ts,
              ts,
              JSON.stringify({ type: 'text', text: msg.content }),
              0,
            );
          }
          continue;
        }

        const toolCalls = msg.toolCalls ?? [];
        insertMsg.run(
          msgId,
          sessionId,
          ts,
          ts,
          JSON.stringify({
            role: 'assistant',
            ...(lastUserId ? { parentID: lastUserId } : {}),
            modelID: model,
            providerID: 'glm',
            mode: 'build',
            finish: toolCalls.length > 0 ? 'tool-calls' : 'stop',
            cost: 0,
            tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
          }),
          msgSeq++,
        );

        let partSeq = 0;
        if (msg.content.trim()) {
          insertPart.run(
            `prt_${ts.toString(16)}${crypto.randomBytes(4).toString('hex')}`,
            msgId,
            sessionId,
            ts,
            ts,
            JSON.stringify({ type: 'text', text: msg.content }),
            partSeq++,
          );
        }
        for (const tc of toolCalls) {
          insertPart.run(
            `prt_${ts.toString(16)}${crypto.randomBytes(4).toString('hex')}`,
            msgId,
            sessionId,
            ts,
            ts,
            JSON.stringify({
              type: 'tool',
              callID: tc.id || `call_${crypto.randomBytes(6).toString('hex')}`,
              tool: tc.name || 'unknown_tool',
              state: {
                status: tc.success === false ? 'error' : 'completed',
                input: tc.arguments ?? {},
                output: tc.result ?? '',
                time: { start: ts, end: ts },
              },
            }),
            partSeq++,
          );
        }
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
