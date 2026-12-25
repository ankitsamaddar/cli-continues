import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { SessionContext } from '../types/index.js';
import { homeDir } from '../utils/parser-helpers.js';
import type { NativeWriteResult } from './jcode.js';

function getMuseSessionsDir(): string {
  const xdg = process.env.XDG_DATA_HOME?.trim();
  const base = xdg ? path.resolve(xdg) : path.join(homeDir(), '.local', 'share');
  return path.join(base, 'muse', 'sessions');
}

/**
 * Create a brand-new Muse Code session.jsonl under $XDG_DATA_HOME/muse/sessions/YYYY/MM/DD/<uuid>/session.jsonl.
 * Muse 0.2.1 lifecycle event schema. Never modifies existing sessions.
 */
export function writeMuseNativeSession(context: SessionContext): NativeWriteResult {
  const cwd = path.resolve(context.session.cwd || process.cwd());
  const sessionId = crypto.randomUUID();
  const now = context.session.createdAt ?? new Date();
  const yyyy = String(now.getUTCFullYear());
  const mm = String(now.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(now.getUTCDate()).padStart(2, '0');
  const sessionDir = path.join(getMuseSessionsDir(), yyyy, mm, dd, sessionId);
  fs.mkdirSync(sessionDir, { recursive: true });

  const lines: string[] = [];
  let seq = 1;
  const append = (eventType: string, payload: Record<string, unknown>, ts?: Date) => {
    const recordId = crypto.randomUUID();
    lines.push(
      JSON.stringify({
        record_id: recordId,
        sequence: seq++,
        session_id: sessionId,
        type: eventType,
        timestamp: (ts ?? now).toISOString(),
        payload,
      }),
    );
    return recordId;
  };

  append('runtime.session.metadata', {
    cwd,
    title: context.session.summary || `Handoff from ${context.session.source}`,
    model: context.session.model ?? null,
  });
  append('session.opened.observed', { cwd });

  let runId: string | null = null;
  let sourceRunId: string | null = null;
  let runSeq = 0;

  const endRun = () => {
    if (!runId || !sourceRunId) return;
    append('runtime.session', {
      event: {
        eot_gate_ms: 0,
        kind: 'terminal',
        reason: null,
        terminal: 'completed',
        time_to_first_token_ms: 0,
        turn_duration_ms: 0,
      },
      kind: 'run',
      run_id: runId,
      source_run_record_id: sourceRunId,
      source_run_record_sequence: runSeq,
    });
    runId = null;
    sourceRunId = null;
  };

  for (const msg of context.recentMessages) {
    if (msg.role === 'user') {
      if (!msg.content.trim()) continue;
      endRun();
      const intentId = crypto.randomUUID();
      append(
        'runtime.user_intent.accepted',
        {
          bindings: [],
          delivery_policy: 'session_current',
          intent_id: intentId,
          model_messages: [{ content: [{ kind: 'text', text: msg.content }] }],
          refill_blocks: [{ kind: 'text', text: msg.content }],
          semantic_kind: { kind: 'chat' },
          source_session_id: sessionId,
          surface: 'main',
          wake_policy: 'start_once',
        },
        msg.timestamp,
      );
      runId = crypto.randomUUID();
      sourceRunId = crypto.randomUUID();
      runSeq += 1;
      append(
        'runtime.session',
        {
          event: { kind: 'started' },
          kind: 'run',
          run_id: runId,
          source_run_record_id: sourceRunId,
          source_run_record_sequence: runSeq,
        },
        msg.timestamp,
      );
      append('runtime.user_intent.materialized', { intent_id: intentId, run_id: runId }, msg.timestamp);
      continue;
    }

    if (msg.content.trim()) {
      append(
        'runtime.session',
        {
          event: { kind: 'assistant', text: msg.content },
          kind: 'run',
          run_id: runId ?? crypto.randomUUID(),
          source_run_record_id: sourceRunId ?? crypto.randomUUID(),
          source_run_record_sequence: runSeq || 1,
        },
        msg.timestamp,
      );
    }
    for (const tc of msg.toolCalls ?? []) {
      append(
        'runtime.session',
        {
          event: {
            kind: 'tool_call',
            id: tc.id || `call_${crypto.randomBytes(6).toString('hex')}`,
            name: tc.name || 'unknown_tool',
            input: tc.arguments ?? {},
            output: tc.result ?? '',
          },
          kind: 'run',
          run_id: runId ?? crypto.randomUUID(),
          source_run_record_id: sourceRunId ?? crypto.randomUUID(),
          source_run_record_sequence: runSeq || 1,
        },
        msg.timestamp,
      );
    }
  }
  endRun();

  const filePath = path.join(sessionDir, 'session.jsonl');
  fs.writeFileSync(filePath, `${lines.join('\n')}\n`, { encoding: 'utf-8', flag: 'wx' });
  return { id: sessionId, path: filePath };
}
