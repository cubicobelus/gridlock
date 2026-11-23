import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('commute.html (the single-file game) is built from the current source', () => {
  const r = spawnSync(process.execPath, [path.join(ROOT, 'tools', 'build.mjs'), '--check'], { encoding: 'utf8' });
  assert.equal(r.status, 0, (r.stderr || r.stdout).trim() + ' (run: npm run build)');
});
