import * as fs from 'node:fs';
import * as path from 'node:path';
import chalk from 'chalk';
import { ALL_TOOLS, adapters } from '../parsers/registry.js';
import { homeDir } from '../utils/parser-helpers.js';
import { resolveToolBinaryName } from '../utils/resume.js';

function expandApproxPath(raw: string): string {
  const first = raw.split(/\s+\(|\s+&/u)[0]?.trim() ?? raw;
  if (first.startsWith('~/')) return path.join(homeDir(), first.slice(2));
  return first;
}

/**
 * Show installed CLIs, storage paths, and env overrides for all supported tools.
 */
export async function doctorCommand(): Promise<void> {
  console.log(chalk.bold(`\ncontinues doctor — ${ALL_TOOLS.length} supported tools\n`));

  const rows = await Promise.all(
    ALL_TOOLS.map(async (tool) => {
      const adapter = adapters[tool];
      const binary = await resolveToolBinaryName(tool);
      const envOverride = adapter.envVar ? process.env[adapter.envVar]?.trim() : undefined;
      const storageTarget = envOverride || expandApproxPath(adapter.storagePath);
      const storageExists = fs.existsSync(storageTarget);
      return {
        tool,
        label: adapter.label,
        binary,
        storageExists,
        storageTarget,
      };
    }),
  );

  for (const row of rows) {
    const cliStatus = row.binary ? chalk.green(`✓ ${row.binary}`) : chalk.gray('✗ missing');
    const storageStatus = row.storageExists ? chalk.green('✓ found') : chalk.gray('· none');
    console.log(
      `  ${row.tool.padEnd(16)} ${cliStatus.padEnd(26)} ${storageStatus.padEnd(18)} ${chalk.gray(row.storageTarget)}`,
    );
  }

  const installedCount = rows.filter((r) => r.binary).length;
  const storageCount = rows.filter((r) => r.storageExists).length;
  console.log(
    chalk.gray(
      `\nSummary: ${installedCount}/${ALL_TOOLS.length} CLIs installed, ${storageCount} storage paths found.\n`,
    ),
  );
}
