import * as fs from 'node:fs';
import * as fsp from 'node:fs/promises';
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
import { findFiles } from '../utils/fs-helpers.js';
import { scanJsonlFile } from '../utils/jsonl.js';
import { generateHandoffMarkdown } from '../utils/markdown.js';
import { cleanSummary, extractRepoFromCwd, homeDir, trimMessages } from '../utils/parser-helpers.js';
import { fileSummary, grepSummary, mcpSummary, SummaryCollector, shellSummary } from '../utils/tool-summarizer.js';

function getGrokSessionsDir(): string {
  const configured = process.env.GROK_HOME?.trim();
  const base = configured ? path.resolve(configured) : path.join(homeDir(), '.grok');
  return path.join(base, 'sessions');
}

interface GrokSummary {
  session_id?: string;
  sessionId?: string;
  title?: string;
  cwd?: string;
  working_directory?: string;
  model?: string;
  created_at?: number | string;
  updated_at?: number | string;
  message_count?: number;
}

interface GrokUpdateRecord {
  timestamp?: number | string;
  method?: string;
  params?: {
    sessionId?: string;
    update?: {
      sessionUpdate?: string;
      content?: { type?: string; text?: string };
      toolCallId?: string;
      title?: string;
      rawInput?: Record<string, unknown>;
      status?: string;
      rawOutput?: unknown;
      text?: string;
    };
  };
}

function parseTs(value: number | string | undefined, fallbackMs: number): Date {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return new Date(value < 1e12 ? value * 1000 : value);
  }
  if (typeof value === 'string' && value.trim()) {
    const ms = Date.parse(value);
    if (Number.isFinite(ms)) return new Date(ms);
  }
  return new Date(fallbackMs);
}

function decodeBucketCwd(bucketName: string): string {
  try {
    return decodeURIComponent(bucketName);
  } catch {
    return '';
  }
}

export async function parseGrokSessions(_options?: SessionParseOptions): Promise<UnifiedSession[]> {
  const sessionsDir = getGrokSessionsDir();
  if (!fs.existsSync(sessionsDir)) return [];

  const updateFiles = findFiles(sessionsDir, {
    match: (entry) => entry.name === 'updates.jsonl',
    maxDepth: 4,
  });

  const sessions: UnifiedSession[] = [];
  for (const updatesPath of updateFiles) {
    try {
      const dir = path.dirname(updatesPath);
      const summaryPath = path.join(dir, 'summary.json');
      const [stat, summaryRaw] = await Promise.all([
        fsp.stat(updatesPath),
        fsp.readFile(summaryPath, 'utf-8').catch(() => ''),
      ]);
      const summaryObj = summaryRaw ? (JSON.parse(summaryRaw) as GrokSummary) : {};
      const id = (summaryObj.session_id || summaryObj.sessionId || path.basename(dir)).trim();
      const bucketDir = path.basename(path.dirname(dir));
      const cwd = (summaryObj.cwd || summaryObj.working_directory || decodeBucketCwd(bucketDir)).trim();
      const title = cleanSummary(summaryObj.title || '') || undefined;

      sessions.push({
        id,
        source: 'grok',
        cwd,
        repo: cwd ? extractRepoFromCwd(cwd) : undefined,
        summary: title,
        lines: summaryObj.message_count ?? 0,
        bytes: stat.size,
        createdAt: parseTs(summaryObj.created_at, stat.birthtimeMs || stat.mtimeMs),
        updatedAt: parseTs(summaryObj.updated_at, stat.mtimeMs),
        originalPath: updatesPath,
        model: summaryObj.model,
      });
    } catch (err) {
      logger.debug('grok: skipping unparseable session', updatesPath, err);
    }
  }

  return sessions.sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime());
}

function recordGrokTool(
  collector: SummaryCollector,
  name: string,
  input: Record<string, unknown>,
  isError: boolean,
): void {
  const lower = name.toLowerCase();
  if (lower.includes('bash') || lower.includes('shell') || lower.includes('command')) {
    const cmd = String(input.command ?? input.cmd ?? '').trim();
    if (cmd) {
      collector.add(name, shellSummary(cmd), { isError });
      return;
    }
  }
  if (lower.includes('read') || lower.includes('view')) {
    const fp = String(input.path ?? input.file_path ?? '').trim();
    if (fp) {
      collector.add(name, fileSummary('read', fp), { filePath: fp, isError });
      return;
    }
  }
  if (lower.includes('write') || lower.includes('edit')) {
    const fp = String(input.path ?? input.file_path ?? '').trim();
    if (fp) {
      collector.add(name, fileSummary(lower.includes('write') ? 'write' : 'edit', fp), {
        filePath: fp,
        isWrite: true,
        isError,
      });
      return;
    }
  }
  if (lower.includes('grep') || lower.includes('search')) {
    const pattern = String(input.pattern ?? input.query ?? '').trim();
    if (pattern) {
      collector.add(name, grepSummary(pattern), { isError });
      return;
    }
  }
  collector.add(name, mcpSummary(name, JSON.stringify(input).slice(0, 80)), { isError });
}

export async function extractGrokContext(session: UnifiedSession, config?: VerbosityConfig): Promise<SessionContext> {
  const resolvedConfig = config ?? getPreset('standard');
  const collector = new SummaryCollector(resolvedConfig);
  const recentMessages: ConversationMessage[] = [];
  const reasoning: string[] = [];
  let compactSummary: string | undefined;

  await scanJsonlFile(session.originalPath, (parsed) => {
    const rec = parsed as GrokUpdateRecord;
    if (rec.method && rec.method !== 'session/update' && rec.method !== '_x.ai/session/update') return 'continue';
    const upd = rec.params?.update;
    if (!upd) return 'continue';
    const ts = rec.timestamp !== undefined ? parseTs(rec.timestamp, session.updatedAt.getTime()) : undefined;

    if (upd.sessionUpdate === 'user_message_chunk' && upd.content?.type === 'text' && upd.content.text?.trim()) {
      const text = upd.content.text.trim();
      if (/^\[Imported conversation summary\]\s*/i.test(text)) {
        compactSummary = text.replace(/^\[Imported conversation summary\]\s*/i, '').slice(0, 500);
      } else {
        recentMessages.push({ role: 'user', content: text, timestamp: ts });
      }
    } else if (
      upd.sessionUpdate === 'agent_message_chunk' &&
      upd.content?.type === 'text' &&
      upd.content.text?.trim()
    ) {
      recentMessages.push({ role: 'assistant', content: upd.content.text.trim(), timestamp: ts });
    } else if (upd.sessionUpdate === 'agent_thought_chunk') {
      const thought = (upd.content?.text ?? upd.text ?? '').trim();
      if (thought && reasoning.length < 10) reasoning.push(thought.slice(0, 300));
    } else if (upd.sessionUpdate === 'tool_call' && upd.title) {
      const isError = typeof upd.status === 'string' && /error|fail/i.test(upd.status);
      recordGrokTool(collector, upd.title, upd.rawInput ?? {}, isError);
    }
    return 'continue';
  });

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
