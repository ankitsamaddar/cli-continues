import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { SessionContext } from '../types/index.js';
import { homeDir } from '../utils/parser-helpers.js';
import type { NativeWriteResult } from './jcode.js';

function getOpenHandsConversationsDir(): string {
  const configured = process.env.OPENHANDS_CONVERSATIONS_DIR?.trim();
  return configured ? path.resolve(configured) : path.join(homeDir(), '.openhands', 'conversations');
}

/**
 * Create a brand-new OpenHands conversation directory under
 * $OPENHANDS_CONVERSATIONS_DIR/<uuid>/events/event-<ord>-<uuid>.json.
 * OpenHands CLI 1.16.0 / SDK 1.21.0 event schema.
 * Intentionally omits base_state.json so the SDK rebuilds it safely on first resume.
 */
export function writeOpenHandsNativeSession(context: SessionContext): NativeWriteResult {
  const sessionId = crypto.randomUUID();
  const eventsDir = path.join(getOpenHandsConversationsDir(), sessionId, 'events');
  fs.mkdirSync(eventsDir, { recursive: true });

  let clock = context.session.createdAt?.getTime() ?? Date.now();
  let ordinal = 0;

  const writeEvent = (kind: string, source: string, fields: Record<string, unknown>) => {
    const id = crypto.randomUUID();
    const ts = new Date(clock).toISOString().replace('Z', '');
    clock += 1;
    const record = { id, timestamp: ts, source, ...fields, kind };
    const ordStr = String(ordinal).padStart(5, '0');
    ordinal += 1;
    fs.writeFileSync(path.join(eventsDir, `event-${ordStr}-${id}.json`), JSON.stringify(record), {
      encoding: 'utf-8',
      flag: 'wx',
    });
  };

  writeEvent('SystemPromptEvent', 'agent', {
    system_prompt: { cache_prompt: false, type: 'text', text: 'Imported portable session history.' },
    tools: [],
    dynamic_context: { cache_prompt: false, type: 'text', text: '' },
  });

  const compactSummary = context.sessionNotes?.compactSummary?.trim();
  if (compactSummary) {
    writeEvent('Condensation', 'environment', {
      llm_response_id: crypto.randomUUID(),
      summary: compactSummary,
      forgotten_event_ids: [],
    });
  }

  for (const msg of context.recentMessages) {
    if (msg.content.trim()) {
      writeEvent('MessageEvent', msg.role === 'user' ? 'user' : 'agent', {
        llm_message: {
          role: msg.role,
          content: [{ type: 'text', text: msg.content }],
          thinking_blocks: [],
        },
        activated_skills: [],
        extended_content: [],
      });
    }
    if (msg.role === 'assistant') {
      for (const tc of msg.toolCalls ?? []) {
        const callId = tc.id || `call_${crypto.randomBytes(6).toString('hex')}`;
        const respId = crypto.randomUUID();
        writeEvent('ActionEvent', 'agent', {
          llm_response_id: respId,
          tool_call_id: callId,
          tool_name: tc.name || 'unknown_tool',
          action: tc.arguments ?? {},
        });
        if (tc.result !== undefined) {
          writeEvent('ObservationEvent', 'environment', {
            tool_call_id: callId,
            tool_name: tc.name || 'unknown_tool',
            observation: { text: tc.result, is_error: tc.success === false },
          });
        }
      }
    }
  }

  return { id: sessionId, path: eventsDir };
}
