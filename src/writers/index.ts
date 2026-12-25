import type { SessionContext, SessionSource } from '../types/index.js';
import { writeAgenttyNativeSession } from './agentty.js';
import { writeAntigravityNativeSession } from './antigravity.js';
import { writeClaudeNativeSession } from './claude.js';
import { writeCodexNativeSession } from './codex.js';
import { writeCopilotNativeSession } from './copilot.js';
import { writeCursorNativeSession } from './cursor.js';
import { writeDevinNativeSession } from './devin.js';
import { writeFreebuffNativeSession } from './freebuff.js';
import type { NativeWriteResult } from './jcode.js';
import { writeJcodeNativeSession } from './jcode.js';
import { writeKiloCodeNativeSession } from './kilo-code.js';
import { writeKimiNativeSession } from './kimi.js';
import { writeMistralVibeNativeSession } from './mistral-vibe.js';
import { writeOmpNativeSession } from './omp.js';
import { writeOpenCodeNativeSession } from './opencode.js';
import { writePiNativeSession } from './pi.js';
import { writeQwenCodeNativeSession } from './qwen-code.js';

export type { NativeWriteResult };

export type NativeWriter = (context: SessionContext) => NativeWriteResult;

const WRITERS: Partial<Record<SessionSource, NativeWriter>> = {
  claude: writeClaudeNativeSession,
  codex: writeCodexNativeSession,
  copilot: writeCopilotNativeSession,
  opencode: writeOpenCodeNativeSession,
  cursor: writeCursorNativeSession,
  'kilo-code': writeKiloCodeNativeSession,
  antigravity: writeAntigravityNativeSession,
  kimi: writeKimiNativeSession,
  'qwen-code': writeQwenCodeNativeSession,
  pi: writePiNativeSession,
  omp: writeOmpNativeSession,
  devin: writeDevinNativeSession,
  'mistral-vibe': writeMistralVibeNativeSession,
  jcode: writeJcodeNativeSession,
  agentty: writeAgenttyNativeSession,
  freebuff: writeFreebuffNativeSession,
};

export function hasNativeWriter(target: SessionSource): boolean {
  return Boolean(WRITERS[target]);
}

export function getNativeWriterTools(): SessionSource[] {
  return Object.keys(WRITERS) as SessionSource[];
}

export function writeNativeSession(target: SessionSource, context: SessionContext): NativeWriteResult | null {
  const writer = WRITERS[target];
  return writer ? writer(context) : null;
}
