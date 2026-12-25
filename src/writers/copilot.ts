import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import YAML from 'yaml';
import type { SessionContext } from '../types/index.js';
import { homeDir } from '../utils/parser-helpers.js';
import type { NativeWriteResult } from './jcode.js';

function getCopilotHome(): string {
  const configured = process.env.COPILOT_HOME?.trim();
  return configured ? path.resolve(configured) : path.join(homeDir(), '.copilot');
}

/**
 * Create a brand-new GitHub Copilot CLI session under $COPILOT_HOME/session-state/<uuid>/{workspace.yaml,events.jsonl}.
 * Schema aligned with xhluca/session-migrate (Copilot CLI 1.0.70). Never modifies existing sessions.
 */
export function writeCopilotNativeSession(context: SessionContext): NativeWriteResult {
  const cwd = path.resolve(context.session.cwd || process.cwd());
  const sessionId = crypto.randomUUID();
  const sessionDir = path.join(getCopilotHome(), 'session-state', sessionId);
  fs.mkdirSync(sessionDir, { recursive: true });

  const fallbackDate = context.session.createdAt ?? new Date();
  const fallbackTs = fallbackDate.toISOString();
  const model = context.session.model || 'unknown';
  const title = context.session.summary || `Handoff from ${context.session.source}`;

  let parentId: string | null = null;
  const events: string[] = [];

  const appendEvent = (type: string, data: Record<string, unknown>, timestamp: string) => {
    const id = crypto.randomUUID();
    events.push(JSON.stringify({ type, data, id, timestamp, parentId }));
    parentId = id;
  };

  appendEvent(
    'session.start',
    {
      sessionId,
      version: 1,
      producer: 'continues',
      copilotVersion: '1.0.70',
      startTime: fallbackTs,
      selectedModel: model,
      context: { cwd },
    },
    fallbackTs,
  );

  for (const msg of context.recentMessages) {
    const ts = msg.timestamp ? msg.timestamp.toISOString() : fallbackTs;
    if (msg.role === 'user') {
      appendEvent('user.message', { content: msg.content }, ts);
    } else {
      appendEvent(
        'assistant.message',
        {
          messageId: crypto.randomUUID(),
          content: msg.content,
          toolRequests: [],
        },
        ts,
      );
    }
  }

  const workspaceYaml = YAML.stringify({
    id: sessionId,
    cwd,
    summary: title,
    created_at: fallbackTs,
    updated_at: (context.session.updatedAt ?? fallbackDate).toISOString(),
  });

  fs.writeFileSync(path.join(sessionDir, 'workspace.yaml'), workspaceYaml, { encoding: 'utf-8', flag: 'wx' });
  fs.writeFileSync(path.join(sessionDir, 'events.jsonl'), `${events.join('\n')}\n`, { encoding: 'utf-8', flag: 'wx' });
  return { id: sessionId, path: sessionDir };
}
