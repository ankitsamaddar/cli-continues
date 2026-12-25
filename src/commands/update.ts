import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import chalk from 'chalk';
import { writeUpdateCheckState } from '../utils/auto-update.js';

const REPO = 'ankitsamaddar/cli-continues';
const RELEASES_API = `https://api.github.com/repos/${REPO}/releases/latest`;
const RELEASES_URL = `https://github.com/${REPO}/releases/latest`;
const INSTALL_PS1_URL = 'https://ankitsamaddar.github.io/cli-continues/install.ps1';
const INSTALL_SH_URL = 'https://ankitsamaddar.github.io/cli-continues/install.sh';

interface GitHubRelease {
  tag_name?: string;
  html_url?: string;
}

function normalizeVersion(raw: string): string {
  return raw.trim().replace(/^v/i, '');
}

function compareVersions(a: string, b: string): number {
  const pa = normalizeVersion(a)
    .split('.')
    .map((n) => Number.parseInt(n, 10) || 0);
  const pb = normalizeVersion(b)
    .split('.')
    .map((n) => Number.parseInt(n, 10) || 0);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i += 1) {
    const da = pa[i] ?? 0;
    const db = pb[i] ?? 0;
    if (da !== db) return da - db;
  }
  return 0;
}

function findLocalRepoRoot(): string | null {
  try {
    const here = path.dirname(fileURLToPath(import.meta.url));
    let dir = here;
    for (let i = 0; i < 4; i += 1) {
      if (fs.existsSync(path.join(dir, '.git')) && fs.existsSync(path.join(dir, 'package.json'))) {
        return dir;
      }
      const parent = path.dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
  } catch {
    return null;
  }
  return null;
}

/**
 * Check for updates and upgrade continues via local git repo or hosted installers.
 */
export async function updateCommand(
  options: { check?: boolean; background?: boolean },
  context: { version: string },
): Promise<void> {
  const silent = Boolean(options.background);
  const current = normalizeVersion(context.version);
  if (!silent) {
    console.log(chalk.gray(`Current version: v${current}`));
  }

  let latestTag: string | undefined;
  let releaseUrl = RELEASES_URL;
  try {
    const res = await fetch(RELEASES_API, {
      headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'continues-cli' },
      signal: AbortSignal.timeout(8000),
    });
    if (res.ok) {
      const data = (await res.json()) as GitHubRelease;
      latestTag = data.tag_name;
      if (data.html_url) releaseUrl = data.html_url;
    } else if (!silent && res.status === 404) {
      console.log(chalk.yellow('No GitHub release published yet.'));
    } else if (!silent) {
      console.log(chalk.yellow(`Could not check latest release (HTTP ${res.status}).`));
    }
  } catch (err) {
    if (!silent) {
      console.log(chalk.yellow(`Could not reach GitHub Releases: ${(err as Error).message}`));
    }
    return;
  }

  writeUpdateCheckState({ lastCheckedAt: Date.now(), latestTag });

  if (latestTag) {
    const cmp = compareVersions(latestTag, current);
    if (cmp <= 0) {
      if (!silent) {
        console.log(chalk.green(`Already up to date (latest: ${latestTag}).`));
      }
      return;
    }
    if (!silent) {
      console.log(chalk.cyan(`Update available: v${current} → ${latestTag}`));
      console.log(chalk.gray(`Release: ${releaseUrl}`));
    }
  } else if (silent) {
    return;
  }

  if (options.check) return;

  const repoRoot = findLocalRepoRoot();
  if (repoRoot) {
    if (silent) return;
    console.log(chalk.gray(`Updating local clone at ${repoRoot}...`));
    const commands: Array<[string, string[]]> = [
      ['git', ['pull', '--ff-only']],
      ['bun', ['install']],
      ['bun', ['run', 'build']],
      ['bun', ['link']],
    ];
    for (const [cmd, args] of commands) {
      const res = spawnSync(cmd, args, { cwd: repoRoot, stdio: 'inherit' });
      if (res.error || res.status !== 0) {
        console.error(chalk.red(`Upgrade failed running: ${cmd} ${args.join(' ')}`));
        process.exitCode = 1;
        return;
      }
    }
    console.log(chalk.green('Updated and re-linked local continues build.'));
    return;
  }

  const stdio = silent ? 'ignore' : 'inherit';

  if (process.platform === 'win32') {
    if (!silent) console.log(chalk.gray(`Updating via ${INSTALL_PS1_URL}...`));
    const res = spawnSync(
      'powershell',
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', `irm ${INSTALL_PS1_URL} | iex`],
      { stdio, windowsHide: silent },
    );
    if (!silent && (res.error || res.status !== 0)) {
      console.log(
        chalk.yellow(
          `Could not auto-update. Run:\n  irm ${INSTALL_PS1_URL} | iex\nOr download manually from:\n  ${releaseUrl}`,
        ),
      );
      process.exitCode = 1;
    }
    return;
  }

  if (!silent) console.log(chalk.gray(`Updating via ${INSTALL_SH_URL}...`));
  const res = spawnSync('sh', ['-c', `curl -fsSL ${INSTALL_SH_URL} | sh`], { stdio });
  if (!silent && (res.error || res.status !== 0)) {
    console.log(
      chalk.yellow(
        `Could not auto-update. Run:\n  curl -fsSL ${INSTALL_SH_URL} | sh\nOr download manually from:\n  ${releaseUrl}`,
      ),
    );
    process.exitCode = 1;
  }
}
