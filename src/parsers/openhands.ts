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
import { generateHandoffMarkdown } from '../utils/markdown.js';
import { cleanSummary, extractRepoFromCwd, homeDir, trimMessages } from '../utils/parser-helpers.js';
import { mcpSummary, SummaryCollector } from '../utils/tool-summarizer.js';

function getOpenHandsConversationsDir(): string {
  const configured = process.env.OPENHANDS_CONVERSATIONS_DIR?.trim();
  return configured ? path.resolve(configured) : path.join(homeDir(), '.openhands', 'conversations');
}

interface OpenHandsEvent {
  id?: string;
  timestamp?: string;
  source?: string;
  kind?: string;
  llm_message?: {
    role?: string;
    content?: Array<{ type?: string; text?: string }>;
  };
  tool_name?: string;
  action?: Record<string, unknown>;
  summary?: string;
}

interface OpenHandsBaseState {
  workspace?: { working_dir?: string };
  agent?: { llm?: { model?: string } };
}

function readEventText(ev: OpenHandsEvent): string {
  const blocks = ev.llm_message?.content;
  if (!Array.isArray(blocks)) return '';
  return blocks
    .filter((b) => b.type === 'text' && typeof b.text === 'string')
    .map((b) => b.text as string)
    .join('\n')
    .trim();
}

export async function parseOpenHandsSessions(_options?: SessionParseOptions): Promise<UnifiedSession[]> {
  const root = getOpenHandsConversationsDir();
  if (!fs.existsSync(root)) return [];

  let entries: fs.Dirent[];
  try {
    entries = await fsp.readdir(root, { withFileTypes: true });
  } catch {
    return [];
  }

  const sessions: UnifiedSession[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const convDir = path.join(root, entry.name);
    const eventsDir = path.join(convDir, 'events');
    if (!fs.existsSync(eventsDir)) continue;

    try {
      const eventFiles = (await fsp.readdir(eventsDir)).filter((f) => f.endsWith('.json')).sort();
      if (eventFiles.length === 0) continue;
      const stat = await fsp.stat(path.join(eventsDir, eventFiles[eventFiles.length - 1]));

      let cwd = '';
      let model: string | undefined;
      const baseStatePath = path.join(convDir, 'base_state.json');
      if (fs.existsSync(baseStatePath)) {
        try {
          const base = JSON.parse(await fsp.readFile(baseStatePath, 'utf-8')) as OpenHandsBaseState;
          cwd = base.workspace?.working_dir ?? '';
          model = base.agent?.llm?.model;
        } catch (err) {
          logger.debug('openhands: invalid base_state.json', baseStatePath, err);
        }
      }

      let title = '';
      for (const fileName of eventFiles.slice(0, 10)) {
        try {
          const ev = JSON.parse(await fsp.readFile(path.join(eventsDir, fileName), 'utf-8')) as OpenHandsEvent;
          if (ev.kind === 'MessageEvent' && ev.llm_message?.role === 'user') {
            title = readEventText(ev);
            if (title) break;
          }
        } catch (err) {
          logger.debug('openhands: skipping invalid event preview', fileName, err);
        }
      }

      sessions.push({
        id: entry.name,
        source: 'openhands',
        cwd,
        repo: cwd ? extractRepoFromCwd(cwd) : undefined,
        summary: cleanSummary(title) || undefined,
        lines: eventFiles.length,
        bytes: stat.size,
        createdAt: new Date(stat.birthtimeMs || stat.mtimeMs),
        updatedAt: new Date(stat.mtimeMs),
        originalPath: eventsDir,
        model,
      });
    } catch (err) {
      logger.debug('openhands: skipping unparseable conversation', convDir, err);
    }
  }

  return sessions.sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime());
}

export async function extractOpenHandsContext(
  session: UnifiedSession,
  config?: VerbosityConfig,
): Promise<SessionContext> {
  const resolvedConfig = config ?? getPreset('standard');
  const collector = new SummaryCollector(resolvedConfig);
  const recentMessages: ConversationMessage[] = [];
  let compactSummary: string | undefined;

  let eventFiles: string[] = [];
  try {
    eventFiles = (await fsp.readdir(session.originalPath)).filter((f) => f.endsWith('.json')).sort();
  } catch (err) {
    logger.debug('openhands: failed to list events', session.originalPath, err);
  }

  for (const fileName of eventFiles) {
    try {
      const ev = JSON.parse(await fsp.readFile(path.join(session.originalPath, fileName), 'utf-8')) as OpenHandsEvent;
      const ts = ev.timestamp ? new Date(ev.timestamp) : undefined;
      if (ev.kind === 'MessageEvent') {
        const role =
          ev.llm_message?.role === 'user' || ev.llm_message?.role === 'assistant' ? ev.llm_message.role : undefined;
        const text = readEventText(ev);
        if (role && text) recentMessages.push({ role, content: text, timestamp: ts });
      } else if (ev.kind === 'ActionEvent' && ev.tool_name) {
        collector.add(ev.tool_name, mcpSummary(ev.tool_name, JSON.stringify(ev.action ?? {}).slice(0, 80)));
      } else if (ev.kind === 'Condensation' && ev.summary?.trim()) {
        compactSummary = ev.summary.trim().slice(0, 500);
      }
    } catch (err) {
      logger.debug('openhands: skipping invalid event', fileName, err);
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
