// Runs after `npm install -g mindlytics-cli`: installs the agent skill (the open Agent Skills format) for every
// coding agent found on this machine, through the standard installer (npx skills, https://skills.sh), and
// refreshes it on every upgrade. Skipped for local installs, in CI, or with MAI_WBP_NO_SKILL=1. It never fails the install.
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const skip = process.env.npm_config_global !== 'true' || process.env.CI || process.env.MAI_WBP_NO_SKILL === '1';

if (!skip) {
  const src = fileURLToPath(new URL('../skills/mai-wbp', import.meta.url));
  const r = spawnSync('npx', ['-y', 'skills@1', 'add', src, '-g', '-y'], {
    stdio: ['ignore', 'ignore', 'ignore'],
    // npm sets npm_config_global=true for this script; npx must not inherit it or it installs `skills` globally and breaks.
    env: { ...process.env, npm_config_global: undefined, DO_NOT_TRACK: '1' },
    shell: process.platform === 'win32',
    timeout: 120_000,
  });
  console.log(r.status === 0
    ? 'mai-wbp: installed the agent skill for the coding agents on this machine. Pick others with `mai-wbp skill install`.'
    : 'mai-wbp: could not install the agent skill automatically. Run `mai-wbp skill install` to pick your agents.');
}
