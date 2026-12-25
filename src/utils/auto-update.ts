import { spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

const CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000; // 24 hours
const STATE_FILE = path.join(os.homedir(), '.continues', 'update-check.json');

interface UpdateCheckState {
  lastCheckedAt?: number;
  latestTag?: string;
}

export function isLocalRepoCheckout(): boolean {
  try {
    const here = path.dirname(fileURLToPath(import.meta.url));
    let dir = here;
    for (let i = 0; i < 4; i += 1) {
      if (fs.existsSync(path.join(dir, '.git')) && fs.existsSync(path.join(dir, 'package.json'))) {
        return true;
      }
      const parent = path.dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
  } catch {
    return false;
  }
  return false;
}

export function readUpdateCheckState(): UpdateCheckState {
  try {
    if (!fs.existsSync(STATE_FILE)) return {};
    return JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')) as UpdateCheckState;
  } catch {
    return {};
  }
}

export function writeUpdateCheckState(state: UpdateCheckState): void {
  try {
    fs.mkdirSync(path.dirname(STATE_FILE), { recursive: true });
    fs.writeFileSync(STATE_FILE, JSON.stringify(state), 'utf8');
  } catch {
    // Best-effort cache write; ignore permission/disk errors.
  }
}

/**
 * Spawn a detached background update check at most once every 24 hours.
 * Only runs for standalone/installed binaries (never local git checkouts, CI, or tests).
 */
export function maybeScheduleAutoUpdate(commandArgs: string[]): void {
  if (
    process.env.CI ||
    process.env.VITEST ||
    process.env.CONTINUES_NO_AUTO_UPDATE === '1' ||
    process.env.CONTINUES_BG_UPDATE_CHECK === '1'
  ) {
    return;
  }

  const firstArg = commandArgs[0];
  if (
    firstArg === 'update' ||
    firstArg === 'upgrade' ||
    firstArg === 'uninstall' ||
    firstArg === 'version' ||
    commandArgs.includes('--background') ||
    commandArgs.includes('--version') ||
    commandArgs.includes('-v') ||
    commandArgs.includes('-V') ||
    commandArgs.includes('--help') ||
    commandArgs.includes('-h')
  ) {
    return;
  }

  if (isLocalRepoCheckout()) return;

  // Never spawn `bun update` or `node update` if invoked via a runtime binary directly.
  const execBase = path.basename(process.execPath).toLowerCase();
  if (execBase === 'bun' || execBase === 'bun.exe' || execBase === 'node' || execBase === 'node.exe') {
    return;
  }

  const state = readUpdateCheckState();
  const now = Date.now();
  if (state.lastCheckedAt && now - state.lastCheckedAt < CHECK_INTERVAL_MS) {
    return;
  }

  // Stamp timestamp immediately so concurrent invocations don't race.
  writeUpdateCheckState({ ...state, lastCheckedAt: now });

  try {
    const child = spawn(process.execPath, ['update', '--background'], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
      env: { ...process.env, CONTINUES_BG_UPDATE_CHECK: '1' },
    });
    child.unref();
  } catch {
    // Never break normal CLI execution if spawning fails.
  }
}
