import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseAgenttySessions } from '../parsers/agentty.js';
import { parseFreebuffSessions } from '../parsers/freebuff.js';
import { parseJcodeSessions } from '../parsers/jcode.js';
import type { SessionContext } from '../types/index.js';
import { getNativeWriterTools, writeNativeSession } from '../writers/index.js';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function makeContext(cwd: string): SessionContext {
  const now = new Date();
  return {
    session: {
      id: 'src-session-123',
      source: 'claude',
      cwd,
      summary: 'Native handoff test',
      lines: 2,
      bytes: 128,
      createdAt: now,
      updatedAt: now,
      originalPath: path.join(cwd, 'source.jsonl'),
      model: 'claude-sonnet-4',
    },
    recentMessages: [
      { role: 'user', content: 'Refactor the parser' },
      { role: 'assistant', content: 'Done refactoring.' },
    ],
    filesModified: [],
    pendingTasks: [],
    toolSummaries: [],
    markdown: '# Handoff',
  };
}

afterEach(() => {
  vi.unstubAllEnvs();
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('Native session writers', () => {
  it('registers all 16 native writers', () => {
    expect(getNativeWriterTools().sort()).toEqual([
      'agentty',
      'antigravity',
      'claude',
      'codex',
      'copilot',
      'cursor',
      'devin',
      'freebuff',
      'jcode',
      'kilo-code',
      'kimi',
      'mistral-vibe',
      'omp',
      'opencode',
      'pi',
      'qwen-code',
    ]);
  });

  it('writes a JCode session matching real JCode schema (no display_role on user/assistant)', async () => {
    const home = makeTempDir('continues-native-jcode-');
    vi.stubEnv('JCODE_HOME', home);

    const created = writeNativeSession('jcode', makeContext('/home/user/project'));
    expect(created).not.toBeNull();
    const raw = JSON.parse(fs.readFileSync(created!.path, 'utf-8')) as {
      id: string;
      status: string;
      messages: Array<Record<string, unknown>>;
    };
    expect(raw.status).toBe('Closed');
    expect(raw.messages[0].display_role).toBeUndefined();
    expect(raw.messages[1].display_role).toBeUndefined();

    const sessions = await parseJcodeSessions();
    expect(sessions.some((s) => s.id === created!.id)).toBe(true);
  });

  it('writes an Agentty/Xibe thread with valid .ofs byte offsets and meta fields', async () => {
    const home = makeTempDir('continues-native-agentty-');
    vi.stubEnv('AGENTTY_HOME', home);

    const created = writeNativeSession('agentty', makeContext('/home/user/project'));
    expect(created).not.toBeNull();
    const ofsPath = created!.path.replace(/\.jsonl$/, '.ofs');
    const metaPath = created!.path.replace(/\.jsonl$/, '.meta.json');
    expect(fs.existsSync(ofsPath)).toBe(true);
    expect(fs.existsSync(metaPath)).toBe(true);

    const ofs = fs.readFileSync(ofsPath);
    expect(ofs.length).toBe(16);
    expect(ofs.readBigUInt64LE(0)).toBe(0n);
    const firstLine = fs.readFileSync(created!.path, 'utf-8').split('\n')[0];
    expect(ofs.readBigUInt64LE(8)).toBe(BigInt(Buffer.byteLength(`${firstLine}\n`, 'utf-8')));

    const meta = JSON.parse(fs.readFileSync(metaPath, 'utf-8')) as { message_count: number; auto_title_ok: boolean };
    expect(meta.message_count).toBe(2);
    expect(meta.auto_title_ok).toBe(true);

    const sessions = await parseAgenttySessions();
    expect(sessions.some((s) => s.id === created!.id)).toBe(true);
  });

  it('writes a Freebuff chat with both TUI blocks and mainAgentState.messageHistory', async () => {
    const home = makeTempDir('continues-native-freebuff-');
    vi.stubEnv('MANICODE_HOME', home);

    const created = writeNativeSession('freebuff', makeContext('/home/user/project'));
    expect(created).not.toBeNull();
    const msgs = JSON.parse(fs.readFileSync(path.join(created!.path, 'chat-messages.json'), 'utf-8')) as Array<{
      variant: string;
      blocks?: Array<{ type: string; content?: string; textType?: string }>;
    }>;
    expect(msgs[1].blocks?.[0]).toEqual({ type: 'text', content: 'Done refactoring.', textType: 'text' });

    const runState = JSON.parse(fs.readFileSync(path.join(created!.path, 'run-state.json'), 'utf-8')) as {
      sessionState: { mainAgentState: { messageHistory: unknown[] } };
    };
    expect(runState.sessionState.mainAgentState.messageHistory).toHaveLength(2);

    const sessions = await parseFreebuffSessions();
    expect(sessions.some((s) => s.id === created!.id)).toBe(true);
  });

  it('writes Claude, Codex, Pi, OMP, Qwen, Mistral Vibe, Copilot, and Kimi native sessions', async () => {
    const claudeHome = makeTempDir('continues-native-claude-');
    vi.stubEnv('CLAUDE_CONFIG_DIR', claudeHome);
    const claudeRes = writeNativeSession('claude', makeContext(claudeHome));
    expect(fs.existsSync(claudeRes!.path)).toBe(true);
    vi.resetModules();
    const { parseClaudeSessions } = await import('../parsers/claude.js');
    expect((await parseClaudeSessions()).some((s) => s.id === claudeRes!.id)).toBe(true);

    const codexHome = makeTempDir('continues-native-codex-');
    vi.stubEnv('CODEX_HOME', codexHome);
    const codexRes = writeNativeSession('codex', makeContext(codexHome));
    expect(fs.existsSync(codexRes!.path)).toBe(true);
    vi.resetModules();
    const { parseCodexSessions } = await import('../parsers/codex.js');
    expect((await parseCodexSessions()).some((s) => s.id === codexRes!.id)).toBe(true);

    const piHome = makeTempDir('continues-native-pi-');
    vi.stubEnv('PI_CODING_AGENT_SESSION_DIR', piHome);
    const piRes = writeNativeSession('pi', makeContext(piHome));
    expect(fs.existsSync(piRes!.path)).toBe(true);
    vi.resetModules();
    const { parsePiSessions } = await import('../parsers/pi-family.js');
    expect((await parsePiSessions()).some((s) => s.id === piRes!.id)).toBe(true);

    const ompHome = makeTempDir('continues-native-omp-');
    const ompRes = writeNativeSession('omp', makeContext(ompHome));
    const firstLine = fs.readFileSync(ompRes!.path, 'utf-8').split('\n')[0];
    expect(Buffer.byteLength(`${firstLine}\n`, 'utf-8')).toBeGreaterThanOrEqual(256);
    expect(JSON.parse(firstLine).type).toBe('title');
    fs.rmSync(ompRes!.path, { force: true });

    const qwenHome = makeTempDir('continues-native-qwen-');
    vi.stubEnv('QWEN_RUNTIME_DIR', qwenHome);
    const qwenRes = writeNativeSession('qwen-code', makeContext(qwenHome));
    expect(fs.existsSync(qwenRes!.path)).toBe(true);
    vi.resetModules();
    const { parseQwenCodeSessions } = await import('../parsers/qwen-code.js');
    expect((await parseQwenCodeSessions()).some((s) => s.id === qwenRes!.id)).toBe(true);

    const vibeHome = makeTempDir('continues-native-vibe-');
    vi.stubEnv('VIBE_HOME', vibeHome);
    const vibeRes = writeNativeSession('mistral-vibe', makeContext(vibeHome));
    expect(fs.existsSync(path.join(vibeRes!.path, 'meta.json'))).toBe(true);
    expect(fs.existsSync(path.join(vibeRes!.path, 'messages.jsonl'))).toBe(true);
    vi.resetModules();
    const { parseMistralVibeSessions } = await import('../parsers/mistral-vibe.js');
    expect((await parseMistralVibeSessions()).some((s) => s.id === vibeRes!.id)).toBe(true);

    const copilotHome = makeTempDir('continues-native-copilot-');
    vi.stubEnv('COPILOT_HOME', copilotHome);
    const copilotRes = writeNativeSession('copilot', makeContext(copilotHome));
    expect(fs.existsSync(path.join(copilotRes!.path, 'workspace.yaml'))).toBe(true);
    vi.resetModules();
    const { parseCopilotSessions } = await import('../parsers/copilot.js');
    expect((await parseCopilotSessions()).some((s) => s.id === copilotRes!.id)).toBe(true);

    const kimiHome = makeTempDir('continues-native-kimi-');
    vi.stubEnv('KIMI_SHARE_DIR', kimiHome);
    const kimiRes = writeNativeSession('kimi', makeContext(kimiHome));
    expect(fs.existsSync(kimiRes!.path)).toBe(true);
  });

  it('writes Antigravity, OpenCode, Kilo Code, Cursor, and Devin native artifacts', async () => {
    const agyHome = makeTempDir('continues-native-agy-');
    vi.stubEnv('ANTIGRAVITY_CLI_HOME', agyHome);
    const agyRes = writeNativeSession('antigravity', makeContext(agyHome));
    expect(fs.existsSync(agyRes!.path)).toBe(true);
    vi.resetModules();
    const { extractAntigravityContext, parseAntigravitySessions } = await import('../parsers/antigravity.js');
    const agySessions = await parseAntigravitySessions();
    const agyMatch = agySessions.find((s) => s.id === agyRes!.id);
    expect(agyMatch).toBeDefined();
    const agyCtx = await extractAntigravityContext(agyMatch!);
    expect(agyCtx.recentMessages.some((m) => m.content.includes('Refactor the parser'))).toBe(true);
    expect(agyCtx.recentMessages.some((m) => m.content.includes('Done refactoring.'))).toBe(true);

    const xdgHome = makeTempDir('continues-native-xdg-');
    vi.stubEnv('XDG_DATA_HOME', xdgHome);
    const ocRes = writeNativeSession('opencode', makeContext(xdgHome));
    expect(fs.existsSync(ocRes!.path)).toBe(true);

    const kiloRes = writeNativeSession('kilo-code', makeContext(xdgHome));
    expect(fs.existsSync(kiloRes!.path)).toBe(true);
    const kiloBundle = JSON.parse(fs.readFileSync(kiloRes!.path, 'utf-8')) as {
      info: { id: string; version: string };
      messages: unknown[];
    };
    expect(kiloBundle.info.id).toBe(kiloRes!.id);
    expect(kiloBundle.messages).toHaveLength(2);

    const cursorHome = makeTempDir('continues-native-cursor-');
    vi.stubEnv('CURSOR_HOME', cursorHome);
    const cursorRes = writeNativeSession('cursor', makeContext(cursorHome));
    expect(fs.existsSync(cursorRes!.path)).toBe(true);

    const devinHome = makeTempDir('continues-native-devin-');
    vi.stubEnv('DEVIN_CLI_HOME', devinHome);
    const devinRes = writeNativeSession('devin', makeContext(devinHome));
    expect(fs.existsSync(devinRes!.path)).toBe(true);
  });
});
