import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import { createRequire } from 'node:module';
import * as path from 'node:path';
import type { SessionContext } from '../types/index.js';
import { homeDir } from '../utils/parser-helpers.js';
import type { NativeWriteResult } from './jcode.js';

function getAntigravityCliConversationsDir(): string {
  const explicit = process.env.ANTIGRAVITY_CLI_HOME?.trim();
  const base = explicit ? path.resolve(explicit) : path.join(homeDir(), '.gemini', 'antigravity-cli');
  return path.join(base, 'conversations');
}

function encodeVarint(value: number): Buffer {
  const bytes: number[] = [];
  let v = value >>> 0;
  while (v >= 0x80) {
    bytes.push((v & 0x7f) | 0x80);
    v >>>= 7;
  }
  bytes.push(v);
  return Buffer.from(bytes);
}

function fieldVarint(fieldNum: number, value: number): Buffer {
  return Buffer.concat([encodeVarint((fieldNum << 3) | 0), encodeVarint(value)]);
}

function fieldBytes(fieldNum: number, data: Buffer): Buffer {
  return Buffer.concat([encodeVarint((fieldNum << 3) | 2), encodeVarint(data.length), data]);
}

function fieldText(fieldNum: number, text: string): Buffer {
  return fieldBytes(fieldNum, Buffer.from(text, 'utf-8'));
}

function openSqliteSync(dbPath: string): {
  exec(sql: string): void;
  prepare(sql: string): { run(...params: unknown[]): void };
  close(): void;
} {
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
  return new DatabaseSync(dbPath);
}

/**
 * Create a brand-new standalone Antigravity CLI conversation SQLite DB
 * under $ANTIGRAVITY_CLI_HOME/conversations/<uuid>.db.
 * Schema & protobuf wire encoding aligned with xhluca/session-migrate (1.1.16 / 1.4.12).
 * Never modifies conversation_summaries.db or any existing conversation.
 */
export function writeAntigravityNativeSession(context: SessionContext): NativeWriteResult {
  const conversationsDir = getAntigravityCliConversationsDir();
  fs.mkdirSync(conversationsDir, { recursive: true });

  const conversationId = crypto.randomUUID();
  let trajectoryId = crypto.randomUUID();
  while (trajectoryId === conversationId) trajectoryId = crypto.randomUUID();

  const dbPath = path.join(conversationsDir, `${conversationId}.db`);
  if (fs.existsSync(dbPath)) {
    throw new Error(`Antigravity conversation DB already exists: ${dbPath}`);
  }

  const db = openSqliteSync(dbPath);
  try {
    db.exec(`
      CREATE TABLE trajectory_meta (
        trajectory_id text, cascade_id text, trajectory_type integer, source integer,
        PRIMARY KEY (trajectory_id)
      );
      CREATE TABLE steps (
        idx integer, step_type integer NOT NULL DEFAULT 0,
        status integer NOT NULL DEFAULT 0,
        has_subtrajectory numeric NOT NULL DEFAULT false,
        metadata blob, error_details blob, permissions blob, task_details blob,
        render_info blob, step_payload blob,
        step_format integer NOT NULL DEFAULT 0,
        PRIMARY KEY (idx)
      );
      CREATE INDEX idx_steps_status ON steps(status);
      CREATE INDEX idx_steps_step_type ON steps(step_type);
      CREATE TABLE gen_metadata (
        idx integer, data blob, size integer NOT NULL DEFAULT 0, PRIMARY KEY (idx)
      );
      CREATE TABLE executor_metadata (idx integer, data blob, PRIMARY KEY (idx));
      CREATE TABLE parent_references (idx integer, data blob, PRIMARY KEY (idx));
      CREATE TABLE trajectory_metadata_blob (
        id text DEFAULT "main", data blob, PRIMARY KEY (id)
      );
      CREATE TABLE battle_mode_infos (idx integer, data blob, PRIMARY KEY (idx));
    `);

    db.prepare('INSERT INTO trajectory_meta VALUES(?,?,4,17)').run(trajectoryId, conversationId);

    const insertStep = db.prepare(
      'INSERT INTO steps(idx,step_type,status,has_subtrajectory,metadata,step_payload,step_format) VALUES(?,?,?,0,?,?,0)',
    );

    let idx = 0;
    for (const msg of context.recentMessages) {
      if (!msg.content.trim()) continue;
      const isUser = msg.role === 'user';
      const stepType = isUser ? 14 : 15;
      const payloadField = isUser ? 19 : 20;
      const nativePayload = isUser
        ? fieldText(2, msg.content)
        : Buffer.concat([fieldText(1, msg.content), fieldText(6, crypto.randomUUID())]);

      const ref = Buffer.concat([fieldText(1, trajectoryId), fieldVarint(2, idx), fieldText(4, conversationId)]);
      const metadata = fieldBytes(20, ref);
      const outer = Buffer.concat([
        fieldVarint(1, stepType),
        fieldVarint(4, 3),
        fieldBytes(5, metadata),
        fieldBytes(payloadField, nativePayload),
      ]);

      insertStep.run(idx, stepType, 3, metadata, outer);
      idx += 1;
    }

    const cwd = path.resolve(context.session.cwd || process.cwd());
    const trajMeta = Buffer.concat([fieldText(1, conversationId), fieldText(2, `file://${cwd.replace(/\\/g, '/')}`)]);
    db.prepare("INSERT INTO trajectory_metadata_blob(id,data) VALUES('main',?)").run(trajMeta);
  } finally {
    db.close();
  }

  return { id: conversationId, path: dbPath };
}
