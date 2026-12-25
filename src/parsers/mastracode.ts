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
    logger.debug('mastracode: failed to open sqlite read-only', dbPath, err);
    return undefined;
  }
}

interface MastraThreadRow {
  id: string;
  resourceId: string;
  title: string;
  metadata?: string | Uint8Array | null;
  createdAt: string;
  updatedAt: string;
}

interface MastraMessageRow {
  role: string;
  content: string;
  createdAt: string;
}

interface MastraPart {
  type?: string;
  text?: string;
  toolInvocation?: {
    toolName?: string;
    args?: Record<string, unknown>;
    state?: string;
    result?: unknown;
  };
}

function parseThreadMetadata(raw: string | Uint8Array | null | undefined): Record<string, unknown> {
  if (!raw) return {};
  if (typeof raw === 'string') {
    try {
      return JSON.parse(raw) as Record<string, unknown>;
    } catch {
      return {};
    }
  }
  return {};
}

export async function parseMastraCodeSessions(_options?: SessionParseOptions): Promise<UnifiedSession[]> {
  const dbPath = getMastraCodeDbPath();
  if (!fs.existsSync(dbPath)) return [];
  const db = openReadOnlySqlite(dbPath);
  if (!db) return [];

  try {
    const hasTable = Boolean(
      db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'mastra_threads'").get(),
    );
    if (!hasTable) return [];

    const rows = db
      .prepare('SELECT id, resourceId, title, metadata, createdAt, updatedAt FROM mastra_threads')
      .all() as MastraThreadRow[];

    return rows
      .map((row): UnifiedSession => {
        const meta = parseThreadMetadata(row.metadata);
        const cwd = typeof meta.projectPath === 'string' ? meta.projectPath : '';
        const model = typeof meta.currentModelId === 'string' ? meta.currentModelId : undefined;
        return {
          id: row.id,
          source: 'mastracode',
          cwd,
          repo: cwd ? extractRepoFromCwd(cwd) : undefined,
          summary: cleanSummary(row.title) || undefined,
          lines: 0,
          bytes: 0,
          createdAt: new Date(row.createdAt || 0),
          updatedAt: new Date(row.updatedAt || row.createdAt || 0),
          originalPath: dbPath,
          model,
        };
      })
      .sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime());
  } catch (err) {
    logger.debug('mastracode: failed to query threads', dbPath, err);
    return [];
  } finally {
    db.close();
  }
}

export async function extractMastraCodeContext(
  session: UnifiedSession,
  config?: VerbosityConfig,
): Promise<SessionContext> {
  const resolvedConfig = config ?? getPreset('standard');
  const collector = new SummaryCollector(resolvedConfig);
  const recentMessages: ConversationMessage[] = [];
  const reasoning: string[] = [];
  let compactSummary: string | undefined;

  const db = openReadOnlySqlite(session.originalPath);
  if (db) {
    try {
      const rows = db
        .prepare('SELECT role, content, createdAt FROM mastra_messages WHERE thread_id = ? ORDER BY createdAt ASC')
        .all(session.id) as MastraMessageRow[];

      for (const row of rows) {
        let parts: MastraPart[] = [];
        try {
          const parsed = JSON.parse(row.content) as { parts?: MastraPart[] };
          if (Array.isArray(parsed.parts)) parts = parsed.parts;
        } catch (err) {
          logger.debug('mastracode: invalid message content', session.id, err);
          continue;
        }

        const role: 'user' | 'assistant' | undefined =
          row.role === 'user' || row.role === 'signal' ? 'user' : row.role === 'assistant' ? 'assistant' : undefined;
        if (!role) continue;

        const texts: string[] = [];
        for (const part of parts) {
          if (part.type === 'text' && part.text?.trim()) {
            const text = part.text.trim();
            if (/^\[Imported conversation summary\]\s*/i.test(text)) {
              compactSummary = text.replace(/^\[Imported conversation summary\]\s*/i, '').slice(0, 500);
            } else {
              texts.push(text);
            }
          } else if (part.type === 'reasoning' && part.text?.trim()) {
            if (reasoning.length < 10) reasoning.push(part.text.trim().slice(0, 300));
          } else if (part.type === 'tool-invocation' && part.toolInvocation?.toolName) {
            const name = part.toolInvocation.toolName;
            const args = part.toolInvocation.args ?? {};
            if (/exec|bash|shell|command/i.test(name)) {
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
        }
        const combined = texts.join('\n').trim();
        if (combined) {
          recentMessages.push({
            role,
            content: combined,
            timestamp: row.createdAt ? new Date(row.createdAt) : undefined,
          });
        }
      }
    } catch (err) {
      logger.debug('mastracode: failed to extract context', session.id, err);
    } finally {
      db.close();
    }
  }

  const trimmed = trimMessages(recentMessages, resolvedConfig.recentMessages);
  const toolSummaries = collector.getSummaries();
  const filesModified = collector.getFilesModified();
  const sessionNotes: SessionNotes | undefined =
    reasoning.length > 0 || compactSummary
      ? {
          ...(reasoning.length > 0 ? { reasoning } : {}),
          ...(compactSummary ? { compactSummary } : {}),
        }
      : undefined;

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
