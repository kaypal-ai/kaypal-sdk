import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

const dist = process.argv[2] ?? 'dist';
const manifest = JSON.parse(await readFile('release-manifest.json', 'utf8'));
let failed = false;

for (const [name, expected] of Object.entries(manifest.packages)) {
  const file = join(dist, expected.tarball);
  const data = await readFile(file);
  const hash = createHash('sha256').update(data).digest('hex');
  const ok = hash === expected.sha256;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name} ${expected.tarball} ${hash}`);
  if (!ok) failed = true;
}

process.exit(failed ? 1 : 0);
