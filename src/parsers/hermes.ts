import * as fs from 'node:fs';
import { createRequire } from 'node:module';
import * as path from 'node:path';
import type { VerbosityConfig } from '../config/index.js';
import { getPreset } from '../config/index.js';
import { logger } from '../logger.js';
import type {
  ConversationMessage,
  SessionContext,
  SessionNotes,
  SessionParseOptions,
  UnifiedSession,
} from '../types/index.js';
import { generateHandoffMarkdown } from '../utils/markdown.js';
import { cleanSummary, extractRepoFromCwd, homeDir, trimMessages } from '../utils/parser-helpers.js';
import { fileSummary, mcpSummary, SummaryCollector, shellSummary } from '../utils/tool-summarizer.js';

function getHermesDbPath(): string {
  const configured = process.env.HERMES_HOME?.trim();
  const base = configured ? path.resolve(configured) : path.join(homeDir(), '.hermes');
  return path.join(base, 'state.db');
}

interface SqliteDb {
  prepare(sql: string): { all(...params: unknown[]): unknown[]; get(...params: unknown[]): unknown };
  close(): void;
}

function openReadOnlySqlite(dbPath: string): SqliteDb | undefined {
  try {
    const req = createRequire(import.meta.url);
    const { DatabaseSync } = req('node:sqlite') as {
      DatabaseSync: new (p: string, opts?: { readOnly?: boolean }) => SqliteDb;
    };
    return new DatabaseSync(dbPath, { readOnly: true });
  } catch (err) {
    logger.debug('hermes: failed to open sqlite read-only', dbPath, err);
    return undefined;
  }
}

interface HermesSessionRow {
  id: string;
  title?: string | null;
  cwd?: string | null;
  model?: string | null;
  started_at?: number | null;
  ended_at?: number | null;
  last_activity?: number | null;
  message_count?: number | null;
}

interface HermesMessageRow {
  role?: string;
  content?: string | null;
  tool_calls?: string | null;
  tool_call_id?: string | null;
  tool_name?: string | null;
  timestamp?: number | null;
  active?: number | null;
  compacted?: number | null;
  _compressed_summary?: number | null;
}

function epochToDate(value: number | null | undefined, fallback: Date): Date {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return fallback;
  return new Date(value < 1e12 ? value * 1000 : value);
}

export async function parseHermesSessions(_options?: SessionParseOptions): Promise<UnifiedSession[]> {
  const dbPath = getHermesDbPath();
  if (!fs.existsSync(dbPath)) return [];

  const db = openReadOnlySqlite(dbPath);
  if (!db) return [];

  try {
    const hasSessions = Boolean(
      db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'sessions'").get(),
    );
    if (!hasSessions) return [];

    const rows = db
      .prepare('SELECT id, title, cwd, model, started_at, ended_at, last_activity, message_count FROM sessions')
      .all() as HermesSessionRow[];
    const fallback = new Date(0);

    return rows
      .map((row): UnifiedSession => {
        const cwd = row.cwd?.trim() ?? '';
        const createdAt = epochToDate(row.started_at, fallback);
        const updatedAt = epochToDate(row.last_activity ?? row.ended_at ?? row.started_at, createdAt);
        return {
          id: row.id,
          source: 'hermes',
          cwd,
          repo: cwd ? extractRepoFromCwd(cwd) : undefined,
          summary: cleanSummary(row.title ?? '') || undefined,
          lines: row.message_count ?? 0,
          bytes: 0,
          createdAt,
          updatedAt,
          originalPath: dbPath,
          model: row.model ?? undefined,
        };
      })
      .sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime());
  } catch (err) {
    logger.debug('hermes: failed to query sessions', dbPath, err);
    return [];
  } finally {
    db.close();
  }
}

export async function extractHermesContext(session: UnifiedSession, config?: VerbosityConfig): Promise<SessionContext> {
  const resolvedConfig = config ?? getPreset('standard');
  const collector = new SummaryCollector(resolvedConfig);
  const recentMessages: ConversationMessage[] = [];
  let compactSummary: string | undefined;

  const db = openReadOnlySqlite(session.originalPath);
  if (db) {
    try {
      const cols = new Set(
        (db.prepare('PRAGMA table_info(messages)').all() as Array<{ name: string }>).map((c) => c.name),
      );
      const selectCols = [
        'role',
        'content',
        cols.has('tool_calls') ? 'tool_calls' : 'NULL AS tool_calls',
        cols.has('tool_call_id') ? 'tool_call_id' : 'NULL AS tool_call_id',
        cols.has('tool_name') ? 'tool_name' : 'NULL AS tool_name',
        cols.has('timestamp') ? 'timestamp' : 'NULL AS timestamp',
        cols.has('active') ? 'active' : '1 AS active',
        cols.has('compacted') ? 'compacted' : '0 AS compacted',
        cols.has('_compressed_summary') ? '_compressed_summary' : '0 AS _compressed_summary',
      ].join(', ');

      const rows = db
        .prepare(`SELECT ${selectCols} FROM messages WHERE session_id = ? ORDER BY rowid ASC`)
        .all(session.id) as HermesMessageRow[];

      for (const row of rows) {
        if (row.active === 0 || row.compacted === 1) continue;
        const content = (row.content ?? '').trim();
        const ts = epochToDate(row.timestamp, session.updatedAt);

        if (row._compressed_summary === 1 && content) {
          compactSummary = content.slice(0, 500);
          continue;
        }
        if ((row.role === 'user' || row.role === 'assistant') && content) {
          recentMessages.push({ role: row.role, content, timestamp: ts });
        }
        if (row.role === 'assistant' && row.tool_calls) {
          try {
            const calls = JSON.parse(row.tool_calls) as Array<{
              function?: { name?: string; arguments?: string };
              name?: string;
              arguments?: Record<string, unknown> | string;
            }>;
            for (const tc of Array.isArray(calls) ? calls : []) {
              const name = tc.function?.name || tc.name || '';
              if (!name) continue;
              const rawArgs = tc.function?.arguments ?? tc.arguments;
              const args =
                typeof rawArgs === 'string' ? (JSON.parse(rawArgs) as Record<string, unknown>) : (rawArgs ?? {});
              if (/bash|shell|terminal|exec/i.test(name)) {
                collector.add(name, shellSummary(String(args.command ?? args.cmd ?? '')));
              } else if (/read|write|edit/i.test(name)) {
                const fp = String(args.path ?? args.file_path ?? '');
                if (fp)
                  collector.add(name, fileSummary(/read/i.test(name) ? 'read' : 'edit', fp), {
                    filePath: fp,
                    isWrite: !/read/i.test(name),
                  });
              } else {
                collector.add(name, mcpSummary(name, JSON.stringify(args).slice(0, 80)));
              }
            }
          } catch (err) {
            logger.debug('hermes: invalid tool_calls json', session.id, err);
          }
        }
      }
    } catch (err) {
      logger.debug('hermes: failed to extract context', session.id, err);
    } finally {
      db.close();
    }
  }

  const trimmed = trimMessages(recentMessages, resolvedConfig.recentMessages);
  const toolSummaries = collector.getSummaries();
  const filesModified = collector.getFilesModified();
  const sessionNotes: SessionNotes | undefined = compactSummary ? { compactSummary } : undefined;

  const markdown = generateHandoffMarkdown(
    session,
    trimmed,
    filesModified,
    [],
    toolSummaries,
    sessionNotes,
    resolvedConfig,
    'inline',
  );

  return {
    session,
    recentMessages: trimmed,
    filesModified,
    pendingTasks: [],
    toolSummaries,
    sessionNotes,
    markdown,
  };
}
