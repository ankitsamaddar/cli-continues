import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { SessionContext } from '../types/index.js';
import { homeDir } from '../utils/parser-helpers.js';
import type { NativeWriteResult } from './jcode.js';

function getGrokSessionsDir(): string {
  const configured = process.env.GROK_HOME?.trim();
  const base = configured ? path.resolve(configured) : path.join(homeDir(), '.grok');
  return path.join(base, 'sessions');
}

/**
 * Create a brand-new Grok ACP session under $GROK_HOME/sessions/<encoded-cwd>/<uuid>/{summary.json,updates.jsonl}.
 * Grok 1.0.5 ACP update schema. Never modifies existing sessions.
 */
export function writeGrokNativeSession(context: SessionContext): NativeWriteResult {
  const cwd = path.resolve(context.session.cwd || process.cwd());
  const sessionId = crypto.randomUUID();
  const bucket = encodeURIComponent(cwd);
  const sessionDir = path.join(getGrokSessionsDir(), bucket, sessionId);
  fs.mkdirSync(sessionDir, { recursive: true });

  const startedSec = Math.floor((context.session.createdAt?.getTime() ?? Date.now()) / 1000);
  const updatedSec = Math.floor((context.session.updatedAt?.getTime() ?? Date.now()) / 1000);
  const updates: string[] = [];

  const append = (update: Record<string, unknown>, ts: number) => {
    updates.push(
      JSON.stringify({
        timestamp: ts,
        method: 'session/update',
        params: { sessionId, update },
      }),
    );
  };

  const compactSummary = context.sessionNotes?.compactSummary?.trim();
  if (compactSummary) {
    append(
      {
        sessionUpdate: 'user_message_chunk',
        content: { type: 'text', text: `[Imported conversation summary]\n${compactSummary}` },
      },
      startedSec,
    );
  }

  let reasoningEmitted = false;
  let messageCount = 0;
  for (const msg of context.recentMessages) {
    const ts = msg.timestamp ? Math.floor(msg.timestamp.getTime() / 1000) : updatedSec;
    if (msg.role === 'user') {
      if (!msg.content.trim()) continue;
      append({ sessionUpdate: 'user_message_chunk', content: { type: 'text', text: msg.content } }, ts);
      messageCount += 1;
      continue;
    }

    if (!reasoningEmitted && context.sessionNotes?.reasoning?.length) {
      reasoningEmitted = true;
      for (const thought of context.sessionNotes.reasoning) {
        if (thought.trim()) {
          append({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: thought.trim() } }, ts);
        }
      }
    }
    if (msg.content.trim()) {
      append({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: msg.content } }, ts);
      messageCount += 1;
    }
    for (const tc of msg.toolCalls ?? []) {
      const callId = tc.id || `call_${crypto.randomBytes(6).toString('hex')}`;
      append(
        {
          sessionUpdate: 'tool_call',
          toolCallId: callId,
          title: tc.name || 'unknown_tool',
          kind: 'other',
          status: tc.result !== undefined ? (tc.success === false ? 'failed' : 'completed') : 'pending',
          rawInput: tc.arguments ?? {},
          ...(tc.result !== undefined ? { rawOutput: tc.result } : {}),
          locations: [],
        },
        ts,
      );
    }
  }

  const title = context.session.summary || `Handoff from ${context.session.source}`;
  const summary = {
    session_id: sessionId,
    title,
    cwd,
    model: context.session.model ?? null,
    created_at: startedSec,
    updated_at: updatedSec,
    message_count: messageCount,
  };

  const updatesPath = path.join(sessionDir, 'updates.jsonl');
  fs.writeFileSync(path.join(sessionDir, 'summary.json'), JSON.stringify(summary, null, 2), {
    encoding: 'utf-8',
    flag: 'wx',
  });
  fs.writeFileSync(updatesPath, updates.length > 0 ? `${updates.join('\n')}\n` : '', {
    encoding: 'utf-8',
    flag: 'wx',
  });

  return { id: sessionId, path: updatesPath };
}
