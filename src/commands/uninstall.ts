import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import chalk from 'chalk';

const UNINSTALL_PS1_URL = 'https://ankitsamaddar.github.io/cli-continues/uninstall.ps1';
const UNINSTALL_SH_URL = 'https://ankitsamaddar.github.io/cli-continues/uninstall.sh';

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
 * Uninstall continues (unlinks local repo build, or runs the platform uninstall script).
 */
export function uninstallCommand(options: { purge?: boolean }): void {
  const repoRoot = findLocalRepoRoot();
  if (repoRoot) {
    console.log(chalk.gray(`Unlinking local continues build at ${repoRoot}...`));
    const res = spawnSync('bun', ['unlink'], { cwd: repoRoot, stdio: 'inherit' });
    if (res.error || res.status !== 0) {
      console.error(chalk.red('Failed running: bun unlink'));
      process.exitCode = 1;
      return;
    }
    if (options.purge) {
      const home = process.env.USERPROFILE || process.env.HOME;
      if (home) {
        const dataDir = path.join(home, '.continues');
        if (fs.existsSync(dataDir)) {
          fs.rmSync(dataDir, { recursive: true, force: true });
          console.log(chalk.green(`Removed ${dataDir}`));
        }
      }
    }
    console.log(chalk.green('Unlinked local continues build.'));
    return;
  }

  const env = options.purge ? { ...process.env, CONTINUES_PURGE: '1' } : process.env;

  if (process.platform === 'win32') {
    console.log(chalk.gray(`Running uninstall script from ${UNINSTALL_PS1_URL}...`));
    const res = spawnSync(
      'powershell',
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', `irm ${UNINSTALL_PS1_URL} | iex`],
      { stdio: 'inherit', env },
    );
    if (res.error || res.status !== 0) {
      console.log(chalk.yellow(`Could not auto-uninstall. Run:\n  irm ${UNINSTALL_PS1_URL} | iex`));
      process.exitCode = 1;
    }
    return;
  }

  console.log(chalk.gray(`Running uninstall script from ${UNINSTALL_SH_URL}...`));
  const res = spawnSync('sh', ['-c', `curl -fsSL ${UNINSTALL_SH_URL} | sh`], { stdio: 'inherit', env });
  if (res.error || res.status !== 0) {
    console.log(chalk.yellow(`Could not auto-uninstall. Run:\n  curl -fsSL ${UNINSTALL_SH_URL} | sh`));
    process.exitCode = 1;
  }
}
