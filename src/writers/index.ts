import type { SessionContext, SessionSource } from '../types/index.js';
import { writeAgenttyNativeSession } from './agentty.js';
import { writeAntigravityNativeSession } from './antigravity.js';
import { writeClaudeNativeSession } from './claude.js';
import { writeCodexNativeSession } from './codex.js';
import { writeCopilotNativeSession } from './copilot.js';
import { writeCursorNativeSession } from './cursor.js';
import { writeDevinNativeSession } from './devin.js';
import { writeFreebuffNativeSession } from './freebuff.js';
import { writeGrokNativeSession } from './grok.js';
import { writeHermesNativeSession } from './hermes.js';
import type { NativeWriteResult } from './jcode.js';
import { writeJcodeNativeSession } from './jcode.js';
import { writeKiloCodeNativeSession } from './kilo-code.js';
import { writeKimiNativeSession } from './kimi.js';
import { writeMastraCodeNativeSession } from './mastracode.js';
import { writeMistralVibeNativeSession } from './mistral-vibe.js';
import { writeMuseNativeSession } from './muse.js';
import { writeOmpNativeSession } from './omp.js';
import { writeOpenCodeNativeSession } from './opencode.js';
import { writeOpenHandsNativeSession } from './openhands.js';
import { writePiNativeSession } from './pi.js';
import { writeQwenCodeNativeSession } from './qwen-code.js';
import { writeZcodeNativeSession } from './zcode.js';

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
  grok: writeGrokNativeSession,
  hermes: writeHermesNativeSession,
  mastracode: writeMastraCodeNativeSession,
  muse: writeMuseNativeSession,
  openhands: writeOpenHandsNativeSession,
  zcode: writeZcodeNativeSession,
};

/**
 * Native writers that have been live-tested and confirmed to open cleanly in the real CLI.
 * `crossToolResume` enables native handoff automatically for these targets unless `--no-native` is passed.
 * All other writers in WRITERS remain strictly opt-in behind `--native`.
 */
export const VERIFIED_NATIVE_WRITERS: readonly SessionSource[] = [
  'codex',
  'pi',
  'jcode',
  'freebuff',
  'antigravity',
  'opencode',
  'mistral-vibe',
  'devin',
  'agentty',
];

export function isVerifiedNativeWriter(target: SessionSource): boolean {
  return VERIFIED_NATIVE_WRITERS.includes(target);
}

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
