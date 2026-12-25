import * as fs from 'node:fs';
import * as fsp from 'node:fs/promises';
import * as path from 'node:path';
import type { VerbosityConfig } from '../config/index.js';
import { getPreset } from '../config/index.js';
import { logger } from '../logger.js';
import type { ConversationMessage, SessionContext, SessionParseOptions, UnifiedSession } from '../types/index.js';
import { findFiles } from '../utils/fs-helpers.js';
import { scanJsonlFile } from '../utils/jsonl.js';
import { generateHandoffMarkdown } from '../utils/markdown.js';
import { cleanSummary, extractRepoFromCwd, homeDir, trimMessages } from '../utils/parser-helpers.js';
import { mcpSummary, SummaryCollector } from '../utils/tool-summarizer.js';

function getMuseSessionsDir(): string {
  const xdg = process.env.XDG_DATA_HOME?.trim();
  const base = xdg ? path.resolve(xdg) : path.join(homeDir(), '.local', 'share');
  return path.join(base, 'muse', 'sessions');
}

interface MuseRecord {
  type?: string;
  event_type?: string;
  timestamp?: string;
  session_id?: string;
  payload?: Record<string, unknown>;
}

function extractTextBlocks(blocks: unknown): string {
  if (!Array.isArray(blocks)) return '';
  return blocks
    .filter((b): b is { kind?: string; type?: string; text?: string } => typeof b === 'object' && b !== null)
    .filter((b) => b.kind === 'text' || b.type === 'text')
    .map((b) => (typeof b.text === 'string' ? b.text : ''))
    .join('\n')
    .trim();
}

export async function parseMuseSessions(_options?: SessionParseOptions): Promise<UnifiedSession[]> {
  const sessionsDir = getMuseSessionsDir();
  if (!fs.existsSync(sessionsDir)) return [];

  const files = findFiles(sessionsDir, {
    match: (entry) => entry.name === 'session.jsonl',
    maxDepth: 6,
  });

  const sessions: UnifiedSession[] = [];
  for (const filePath of files) {
    try {
      const stat = await fsp.stat(filePath);
      const id = path.basename(path.dirname(filePath));
      let cwd = '';
      let title = '';
      let model: string | undefined;

      await scanJsonlFile(filePath, (parsed) => {
        const rec = parsed as MuseRecord;
        const kind = rec.type || rec.event_type || '';
        const payload = rec.payload ?? {};
        if (kind === 'runtime.session.metadata') {
          if (typeof payload.cwd === 'string') cwd = payload.cwd;
          if (typeof payload.title === 'string') title = payload.title;
          if (typeof payload.model === 'string') model = payload.model;
        } else if (kind === 'runtime.user_intent.accepted' && !title) {
          const text = extractTextBlocks(payload.refill_blocks);
          if (text) title = text;
        }
        return cwd && title ? 'stop' : 'continue';
      });

      sessions.push({
        id,
        source: 'muse',
        cwd,
        repo: cwd ? extractRepoFromCwd(cwd) : undefined,
        summary: cleanSummary(title) || undefined,
        lines: 0,
        bytes: stat.size,
        createdAt: new Date(stat.birthtimeMs || stat.mtimeMs),
        updatedAt: new Date(stat.mtimeMs),
        originalPath: filePath,
        model,
      });
    } catch (err) {
      logger.debug('muse: skipping unparseable session', filePath, err);
    }
  }

  return sessions.sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime());
}

export async function extractMuseContext(session: UnifiedSession, config?: VerbosityConfig): Promise<SessionContext> {
  const resolvedConfig = config ?? getPreset('standard');
  const collector = new SummaryCollector(resolvedConfig);
  const recentMessages: ConversationMessage[] = [];

  await scanJsonlFile(session.originalPath, (parsed) => {
    const rec = parsed as MuseRecord;
    const kind = rec.type || rec.event_type || '';
    const payload = rec.payload ?? {};
    const ts = rec.timestamp ? new Date(rec.timestamp) : undefined;

    if (kind === 'runtime.user_intent.accepted') {
      const text = extractTextBlocks(payload.refill_blocks);
      if (text) recentMessages.push({ role: 'user', content: text, timestamp: ts });
    } else if (kind === 'runtime.session') {
      const ev = payload.event as Record<string, unknown> | undefined;
      if (ev?.kind === 'assistant' || ev?.kind === 'message') {
        const text = typeof ev.text === 'string' ? ev.text.trim() : extractTextBlocks(ev.content);
        if (text) recentMessages.push({ role: 'assistant', content: text, timestamp: ts });
      } else if (ev?.kind === 'tool_call' && typeof ev.name === 'string') {
        collector.add(ev.name, mcpSummary(ev.name, JSON.stringify(ev.input ?? {}).slice(0, 80)));
      }
    }
    return 'continue';
  });

  const trimmed = trimMessages(recentMessages, resolvedConfig.recentMessages);
  const toolSummaries = collector.getSummaries();
  const filesModified = collector.getFilesModified();

  const markdown = generateHandoffMarkdown(
    session,
    trimmed,
    filesModified,
    [],
    toolSummaries,
    undefined,
    resolvedConfig,
    'inline',
  );

  return {
    session,
    recentMessages: trimmed,
    filesModified,
    pendingTasks: [],
    toolSummaries,
    markdown,
  };
}
