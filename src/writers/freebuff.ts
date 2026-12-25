import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { SessionContext } from '../types/index.js';
import { homeDir } from '../utils/parser-helpers.js';
import type { NativeWriteResult } from './jcode.js';

function getManicodeHome(): string {
  const configured = process.env.MANICODE_HOME?.trim() || process.env.FREEBUFF_HOME?.trim();
  return configured ? path.resolve(configured) : path.join(homeDir(), '.config', 'manicode');
}

function projectSlug(cwd: string): string {
  const base = path.basename(cwd || process.cwd()).trim();
  return base.replace(/[<>:"/\\|?*]/g, '_') || 'project';
}

function formatClock(date: Date): string {
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}

/**
 * Create a brand-new Freebuff chat directory under ~/.config/manicode/projects/<slug>/chats/<iso-id>/.
 * Writes both chat-messages.json (TUI display) and run-state.json mainAgentState.messageHistory (LLM context).
 * Never modifies or overwrites existing chats.
 */
export function writeFreebuffNativeSession(context: SessionContext): NativeWriteResult {
  const root = getManicodeHome();
  const cwd = context.session.cwd || process.cwd();
  const now = new Date();
  const nowMs = now.getTime();
  const id = now.toISOString().replace(/:/g, '-');
  const chatDir = path.join(root, 'projects', projectSlug(cwd), 'chats', id);
  fs.mkdirSync(chatDir, { recursive: true });

  const title = context.session.summary || `Handoff from ${context.session.source}`;
  const messages = context.recentMessages.map((msg, idx) => {
    const msgDate = msg.timestamp ?? now;
    const msgMs = msgDate.getTime() + idx;
    if (msg.role === 'user') {
      return {
        id: `user-${msgMs}`,
        variant: 'user',
        content: msg.content,
        timestamp: formatClock(msgDate),
      };
    }
    return {
      id: `ai-${msgMs}-${crypto.randomBytes(6).toString('hex')}`,
      variant: 'ai',
      content: '',
      blocks: [{ type: 'text', content: msg.content, textType: 'text' }],
      timestamp: formatClock(msgDate),
      isComplete: true,
    };
  });

  const messageHistory = context.recentMessages.map((msg, idx) => ({
    role: msg.role,
    content: [{ type: 'text', text: msg.content }],
    sentAt: (msg.timestamp?.getTime() ?? nowMs) + idx,
    ...(msg.role === 'user' ? { tags: ['USER_PROMPT'], keepDuringTruncation: true } : {}),
  }));

  const messagesJson = JSON.stringify(messages, null, 2);
  const firstPrompt = context.recentMessages.find((m) => m.role === 'user')?.content ?? title;

  fs.writeFileSync(path.join(chatDir, 'chat-title.txt'), title, { encoding: 'utf-8', flag: 'wx' });
  fs.writeFileSync(path.join(chatDir, 'chat-messages.json'), messagesJson, { encoding: 'utf-8', flag: 'wx' });
  fs.writeFileSync(
    path.join(chatDir, 'chat-meta.json'),
    JSON.stringify({
      messageCount: messages.length,
      firstPrompt: firstPrompt.slice(0, 120),
      messagesSize: Buffer.byteLength(messagesJson, 'utf-8'),
      messagesMtimeMs: nowMs,
    }),
    { encoding: 'utf-8', flag: 'wx' },
  );
  fs.writeFileSync(
    path.join(chatDir, 'run-state.json'),
    JSON.stringify({
      sessionState: {
        fileContext: { projectRoot: cwd, cwd, fileTree: [] },
        mainAgentState: {
          agentId: 'main-agent',
          agentType: 'base3-free',
          agentContext: {},
          ancestorRunIds: [],
          childRunIds: [],
          creditsUsed: 0,
          directCreditsUsed: 0,
          lastActivityAt: nowMs,
          messageHistory,
          runId: crypto.randomUUID(),
          stepsRemaining: 25,
          subagents: [],
          systemPrompt: '',
          toolDefinitions: [],
        },
      },
    }),
    { encoding: 'utf-8', flag: 'wx' },
  );

  return { id, path: chatDir };
}
