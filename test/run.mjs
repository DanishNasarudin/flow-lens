import { build } from 'esbuild';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');

await build({
  entryPoints: [path.join(here, 'adapter.test.ts')],
  bundle: true,
  platform: 'node',
  alias: { vscode: path.join(here, 'vscode-stub.cjs') },
  outfile: path.join(root, 'dist-test', 'adapter.test.cjs'),
});

const result = spawnSync('node', [path.join(root, 'dist-test', 'adapter.test.cjs')], {
  stdio: 'inherit',
  env: { ...process.env, FIXTURE_DIR: path.join(here, 'fixture') },
});
process.exit(result.status ?? 1);
