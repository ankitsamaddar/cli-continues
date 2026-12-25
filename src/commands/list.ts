import chalk from 'chalk';
import ora from 'ora';
import { formatSessionColored } from '../display/format.js';
import { showNoSessionsHelp } from '../display/help.js';
import type { SessionSource, UnifiedSession } from '../types/index.js';
import { getAllSessions, getSessionsBySource, sessionsToJsonl } from '../utils/index.js';
import { matchesCwd } from '../utils/slug.js';

/**
 * List sessions command handler
 */
export async function listCommand(
  options: {
    source?: string;
    limit: string;
    json?: boolean;
    jsonl?: boolean;
    rebuild?: boolean;
    all?: boolean;
    query?: string;
  },
  context: { isTTY: boolean },
): Promise<void> {
  try {
    // Use simple spinner for non-interactive
    const spinner = context.isTTY && !options.json && !options.jsonl ? ora('Loading sessions...').start() : null;

    let sessions: UnifiedSession[];
    if (options.source) {
      sessions = await getSessionsBySource(options.source as SessionSource, options.rebuild);
    } else {
      sessions = await getAllSessions(options.rebuild);
    }

    if (!options.all) {
      const cwd = process.cwd();
      sessions = sessions.filter((s) => matchesCwd(s.cwd, cwd));
    }

    if (options.query?.trim()) {
      const q = options.query.trim().toLowerCase();
      sessions = sessions.filter((s) =>
        [s.id, s.summary, s.cwd, s.repo, s.branch, s.source, s.model].some((v) => v?.toLowerCase().includes(q)),
      );
    }

    if (spinner) spinner.stop();

    const limit = Number.parseInt(options.limit, 10);
    if (!Number.isFinite(limit) || limit < 1) {
      console.error(`Error: --limit must be a positive integer, got "${options.limit}".`);
      process.exitCode = 1;
      return;
    }
    const displaySessions = sessions.slice(0, limit);

    if (options.json) {
      console.log(JSON.stringify(displaySessions, null, 2));
      return;
    }

    if (options.jsonl) {
      console.log(sessionsToJsonl(displaySessions));
      return;
    }

    if (sessions.length === 0) {
      if (context.isTTY) {
        showNoSessionsHelp();
      } else {
        console.log('No sessions found.');
      }
      return;
    }

    // Print header
    console.log(chalk.gray(`Found ${sessions.length} sessions (showing ${displaySessions.length}):`));
    console.log();

    for (const session of displaySessions) {
      console.log(formatSessionColored(session));
    }
  } catch (error) {
    console.error(chalk.red('Error:'), (error as Error).message);
    process.exitCode = 1;
  }
}
