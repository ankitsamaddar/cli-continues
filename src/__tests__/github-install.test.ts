import { execFileSync } from 'node:child_process';
import { copyFileSync, cpSync, mkdtempSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = fileURLToPath(new URL('../../', import.meta.url));
const manifest = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')) as {
  bin: Record<string, string>;
  files: string[];
  version: string;
};

describe('CLI package layout', () => {
  it('ships a runnable compiled CLI entrypoint', () => {
    const entry = manifest.bin.continues;
    expect(manifest.bin.cont).toBe(entry);
    expect(manifest.files).toEqual(expect.arrayContaining(['dist']));
    const install = mkdtempSync(join(tmpdir(), 'continues-pkg-'));
    try {
      copyFileSync(join(root, 'package.json'), join(install, 'package.json'));
      cpSync(join(root, 'dist'), join(install, 'dist'), { recursive: true });
      symlinkSync(
        join(root, 'node_modules'),
        join(install, 'node_modules'),
        process.platform === 'win32' ? 'junction' : 'dir',
      );
      expect(execFileSync(process.execPath, [entry, '--version'], { cwd: install, encoding: 'utf8' }).trim()).toBe(
        manifest.version,
      );
    } finally {
      rmSync(install, { recursive: true, force: true });
    }
  });
});
