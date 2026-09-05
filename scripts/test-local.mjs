import { spawn } from 'node:child_process';

const child = spawn(process.execPath, ['--test', '--test-reporter=tap', 'tests/semantic-tools.test.mjs'], {
  stdio: 'inherit',
  env: { ...process.env, MCP_TEST_TRANSPORT: 'stdio' },
  windowsHide: true
});
child.once('error', error => { console.error(error.message); process.exitCode = 1; });
child.once('close', code => { process.exitCode = code ?? 1; });
