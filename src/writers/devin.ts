import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import { createRequire } from 'node:module';
import * as path from 'node:path';
import type { SessionContext } from '../types/index.js';
import { homeDir } from '../utils/parser-helpers.js';
import type { NativeWriteResult } from './jcode.js';

function getDevinImportsDir(): string {
  const explicit = process.env.DEVIN_CLI_HOME?.trim();
  const xdg = process.env.XDG_DATA_HOME?.trim();
  const base = explicit
    ? path.resolve(explicit)
    : path.join(xdg ? path.resolve(xdg) : path.join(homeDir(), '.local', 'share'), 'devin', 'cli');
  return path.join(base, 'continues-imports');
}

/**
 * Create a brand-new standalone Devin CLI SQLite session database matching
 * xhluca/session-migrate's schema (sessions, message_nodes, prompt_history).
 * Never mutates the live sessions.db database.
 */
export function writeDevinNativeSession(context: SessionContext): NativeWriteResult {
  const importsDir = getDevinImportsDir();
  fs.mkdirSync(importsDir, { recursive: true });

  const sessionId = crypto.randomUUID();
  const dbPath = path.join(importsDir, `${sessionId}.db`);
  if (fs.existsSync(dbPath)) {
    throw new Error(`Devin import DB already exists: ${dbPath}`);
  }

  const req = createRequire(import.meta.url);
  const { DatabaseSync } = req('node:sqlite') as {
    DatabaseSync: new (
      p: string,
    ) => {
      exec(sql: string): void;
      prepare(sql: string): { run(...params: unknown[]): void };
      close(): void;
    };
  };

  const db = new DatabaseSync(dbPath);
  try {
    db.exec(`
      CREATE TABLE refinery_schema_history(
        version int4 PRIMARY KEY, name VARCHAR(255), applied_on VARCHAR(255), checksum VARCHAR(255));
      CREATE TABLE sessions (
        id TEXT PRIMARY KEY, working_directory TEXT NOT NULL, backend_type TEXT NOT NULL,
        model TEXT NOT NULL, agent_mode TEXT NOT NULL, created_at INTEGER NOT NULL,
        last_activity_at INTEGER NOT NULL, title TEXT, main_chain_id INTEGER,
        shell_last_seen_index INTEGER DEFAULT 0, cogs_json TEXT, workspace_dirs TEXT,
        hidden INTEGER NOT NULL DEFAULT 0, metadata TEXT);
      CREATE INDEX idx_sessions_activity ON sessions(last_activity_at DESC);
      CREATE INDEX idx_sessions_hidden ON sessions(hidden);
      CREATE TABLE prompt_history (
        id INTEGER PRIMARY KEY AUTOINCREMENT, content TEXT NOT NULL,
        timestamp INTEGER NOT NULL, session_id TEXT NOT NULL, is_shell INTEGER NOT NULL DEFAULT 0);
      CREATE INDEX idx_prompt_history_timestamp ON prompt_history(timestamp DESC);
      CREATE INDEX idx_prompt_history_session ON prompt_history(session_id);
      CREATE TABLE message_nodes (
        row_id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL,
        node_id INTEGER NOT NULL, parent_node_id INTEGER, chat_message TEXT NOT NULL,
        created_at INTEGER NOT NULL, metadata TEXT,
        FOREIGN KEY (session_id) REFERENCES sessions(id), UNIQUE(session_id, node_id));
      CREATE INDEX idx_message_nodes_session ON message_nodes(session_id);
      CREATE TABLE rendered_commits (
        id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL,
        commit_hash TEXT, created_at INTEGER NOT NULL);
    `);

    const cwd = path.resolve(context.session.cwd || process.cwd());
    const nowSec = Math.floor(Date.now() / 1000);
    const title = context.session.summary || `Handoff from ${context.session.source}`;

    db.prepare(
      'INSERT INTO sessions(id,working_directory,backend_type,model,agent_mode,created_at,last_activity_at,title,main_chain_id,hidden) VALUES(?,?,?,?,?,?,?,?,NULL,0)',
    ).run(sessionId, cwd, 'local', context.session.model ?? 'unknown', 'agent', nowSec, nowSec, title);

    const insertNode = db.prepare(
      'INSERT INTO message_nodes(session_id,node_id,parent_node_id,chat_message,created_at,metadata) VALUES(?,?,?,?,?,NULL)',
    );
    const insertPrompt = db.prepare(
      'INSERT INTO prompt_history(content,timestamp,session_id,is_shell) VALUES(?,?,?,0)',
    );

    let nodeId = 1;
    let parentId: number | null = null;
    insertNode.run(
      sessionId,
      nodeId,
      parentId,
      JSON.stringify({
        message_id: crypto.randomUUID(),
        role: 'system',
        content: 'Imported portable session history.',
      }),
      nowSec,
    );
    parentId = nodeId;
    nodeId += 1;

    for (const msg of context.recentMessages) {
      const ts = msg.timestamp ? Math.floor(msg.timestamp.getTime() / 1000) : nowSec + nodeId;
      insertNode.run(
        sessionId,
        nodeId,
        parentId,
        JSON.stringify({
          message_id: crypto.randomUUID(),
          role: msg.role,
          content: msg.content,
        }),
        ts,
      );
      if (msg.role === 'user') {
        insertPrompt.run(msg.content, ts, sessionId);
      }
      parentId = nodeId;
      nodeId += 1;
    }

    db.prepare('UPDATE sessions SET main_chain_id=?, last_activity_at=? WHERE id=?').run(
      parentId,
      nowSec + nodeId,
      sessionId,
    );
  } finally {
    db.close();
  }

  return { id: sessionId, path: dbPath };
}
