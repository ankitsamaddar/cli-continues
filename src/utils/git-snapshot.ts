import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';

function runGit(cwd: string, args: string[]): string | null {
  try {
    const res = spawnSync('git', args, {
      cwd,
      encoding: 'utf-8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 2000,
    });
    if (res.error || res.status !== 0) return null;
    const out = (res.stdout ?? '').trim();
    return out.length > 0 ? out : null;
  } catch {
    return null;
  }
}

/**
 * Capture a compact, read-only git state snapshot for the handoff file.
 * Returns null if cwd is missing, not a git repo, or git is unavailable.
 */
export function buildGitSnapshotMarkdown(cwd: string, maxLines = 25): string | null {
  if (!cwd || !fs.existsSync(cwd)) return null;

  const branch = runGit(cwd, ['branch', '--show-current']);
  const status = runGit(cwd, ['status', '--short']);
  const diffStat = runGit(cwd, ['diff', '--stat']);

  if (!branch && !status && !diffStat) return null;

  const lines: string[] = ['## Current Git State', ''];
  if (branch) lines.push(`- **Branch**: \`${branch}\``);

  if (status) {
    const statusLines = status.split(/\r?\n/);
    const shown = statusLines.slice(0, maxLines);
    const extra = statusLines.length - shown.length;
    lines.push('', '```text', ...shown, ...(extra > 0 ? [`... (+${extra} more files)`] : []), '```');
  }

  if (diffStat) {
    const statLines = diffStat.split(/\r?\n/);
    const shown = statLines.slice(-Math.min(10, statLines.length));
    lines.push('', '**Diff summary:**', '```text', ...shown, '```');
  }

  return lines.join('\n');
}
