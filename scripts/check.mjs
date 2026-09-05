import fs from 'node:fs/promises';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
let count = 0;
async function check(dir) {
  for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) await check(p);
    else if (p.endsWith('.mjs')) {
      const result = spawnSync(process.execPath, ['--check', p], { stdio: 'inherit', windowsHide: true });
      if (result.error) throw result.error;
      if (result.status !== 0) process.exit(result.status || 1);
      count++;
    }
  }
}
for (const dir of ['src', 'tests', 'scripts']) await check(dir);
console.log(`Sintaxe válida: ${count} módulos.`);
