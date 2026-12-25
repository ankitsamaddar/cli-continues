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

function getZcodeDbPath(): string {
  const configured = process.env.ZCODE_HOME?.trim();
  const base = configured ? path.resolve(configured) : path.join(homeDir(), '.zcode');
  return path.join(base, 'cli', 'db', 'db.sqlite');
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
    logger.debug('zcode: failed to open sqlite read-only', dbPath, err);
    return undefined;
  }
}

interface ZcodeSessionRow {
  id: string;
  directory?: string | null;
  title?: string | null;
  time_created?: number | null;
  time_updated?: number | null;
  time_deleted?: number | null;
}

interface ZcodeMessageRow {
  id: string;
  time_created: number;
  data: string;
}

interface ZcodePartRow {
  data: string;
}

export async function parseZcodeSessions(_options?: SessionParseOptions): Promise<UnifiedSession[]> {
  const dbPath = getZcodeDbPath();
  if (!fs.existsSync(dbPath)) return [];
  const db = openReadOnlySqlite(dbPath);
  if (!db) return [];

  try {
    const hasSession = Boolean(
      db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'session'").get(),
    );
    if (!hasSession) return [];

    const cols = new Set(
      (db.prepare('PRAGMA table_info(session)').all() as Array<{ name: string }>).map((c) => c.name),
    );
    const deletedClause = cols.has('time_deleted') ? 'WHERE time_deleted IS NULL' : '';
    const rows = db
      .prepare(
        `SELECT id, directory, title, time_created, time_updated${cols.has('time_deleted') ? ', time_deleted' : ''} FROM session ${deletedClause}`,
      )
      .all() as ZcodeSessionRow[];

    return rows
      .map((row): UnifiedSession => {
        const cwd = row.directory?.trim() ?? '';
        const createdAt = new Date(row.time_created ?? 0);
        const updatedAt = new Date(row.time_updated ?? row.time_created ?? 0);
        return {
          id: row.id,
          source: 'zcode',
          cwd,
          repo: cwd ? extractRepoFromCwd(cwd) : undefined,
          summary: cleanSummary(row.title ?? '') || undefined,
          lines: 0,
          bytes: 0,
          createdAt,
          updatedAt,
          originalPath: dbPath,
        };
      })
      .sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime());
  } catch (err) {
    logger.debug('zcode: failed to query sessions', dbPath, err);
    return [];
  } finally {
    db.close();
  }
}

export async function extractZcodeContext(session: UnifiedSession, config?: VerbosityConfig): Promise<SessionContext> {
  const resolvedConfig = config ?? getPreset('standard');
  const collector = new SummaryCollector(resolvedConfig);
  const recentMessages: ConversationMessage[] = [];
  let compactSummary: string | undefined;

  const db = openReadOnlySqlite(session.originalPath);
  if (db) {
    try {
      const msgCols = new Set(
        (db.prepare('PRAGMA table_info(message)').all() as Array<{ name: string }>).map((c) => c.name),
      );
      const partCols = new Set(
        (db.prepare('PRAGMA table_info(part)').all() as Array<{ name: string }>).map((c) => c.name),
      );
      const msgOrder = msgCols.has('sequence')
        ? 'ORDER BY CASE WHEN sequence IS NULL THEN 1 ELSE 0 END, sequence ASC, time_created ASC, rowid ASC'
        : 'ORDER BY time_created ASC, rowid ASC';
      const partOrder = partCols.has('sequence')
        ? 'ORDER BY CASE WHEN sequence IS NULL THEN 1 ELSE 0 END, sequence ASC, time_created ASC, rowid ASC'
        : 'ORDER BY time_created ASC, rowid ASC';

      const msgRows = db
        .prepare(`SELECT id, time_created, data FROM message WHERE session_id = ? ${msgOrder}`)
        .all(session.id) as ZcodeMessageRow[];
      const selectParts = db.prepare(`SELECT data FROM part WHERE message_id = ? ${partOrder}`);

      for (const msgRow of msgRows) {
        let role: 'user' | 'assistant' | undefined;
        try {
          const parsed = JSON.parse(msgRow.data) as { role?: string };
          if (parsed.role === 'user' || parsed.role === 'assistant') role = parsed.role;
        } catch {
          continue;
        }
        if (!role) continue;

        const parts = selectParts.all(msgRow.id) as ZcodePartRow[];
        const texts: string[] = [];
        for (const p of parts) {
          try {
            const pd = JSON.parse(p.data) as {
              type?: string;
              text?: string;
              summary?: string;
              tool?: string;
              state?: { input?: Record<string, unknown>; status?: string };
            };
            if (pd.type === 'text' && pd.text?.trim()) {
              texts.push(pd.text.trim());
            } else if (pd.type === 'compaction' && (pd.summary ?? pd.text)?.trim()) {
              compactSummary = (pd.summary ?? pd.text ?? '').trim().slice(0, 500);
            } else if (pd.type === 'tool' && pd.tool) {
              const args = pd.state?.input ?? {};
              const isError = pd.state?.status === 'error';
              if (/bash|shell|command/i.test(pd.tool)) {
                collector.add(pd.tool, shellSummary(String(args.command ?? args.cmd ?? '')), { isError });
              } else if (/read|write|edit/i.test(pd.tool)) {
                const fp = String(args.path ?? args.file_path ?? '');
                if (fp) {
                  collector.add(pd.tool, fileSummary(/read/i.test(pd.tool) ? 'read' : 'edit', fp), {
                    filePath: fp,
                    isWrite: !/read/i.test(pd.tool),
                    isError,
                  });
                }
              } else {
                collector.add(pd.tool, mcpSummary(pd.tool, JSON.stringify(args).slice(0, 80)), { isError });
              }
            }
          } catch (err) {
            logger.debug('zcode: skipping invalid part JSON', msgRow.id, err);
          }
        }
        const combined = texts.join('\n').trim();
        if (combined) {
          recentMessages.push({
            role,
            content: combined,
            timestamp: new Date(msgRow.time_created),
          });
        }
      }
    } catch (err) {
      logger.debug('zcode: failed to extract context', session.id, err);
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
