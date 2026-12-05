import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline/promises';
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { CliError, DEFAULT_API_URL, checkApiUrl, configPath, loadConfig, maskKey, resolveProfile, saveConfig } from './config.js';
import { call } from './http.js';
import { describe, loadSpec, matchRoute, operations } from './spec.js';
import { VERSION } from './version.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

const COMMON = {
  profile: { type: 'string' },
  'api-url': { type: 'string' },
  'read-only': { type: 'boolean' },
  help: { type: 'boolean', short: 'h' },
  table: { type: 'boolean' },
  yes: { type: 'boolean', short: 'y' },
  'dry-run': { type: 'boolean' },
  all: { type: 'boolean' },
  json: { type: 'string' },
  data: { type: 'string', short: 'd', multiple: true },
  file: { type: 'string' },
  'idempotency-key': { type: 'string' },
};

function parse(args, options) {
  try {
    return parseArgs({ args, options, allowPositionals: true, strict: true });
  } catch (error) {
    throw new CliError(error.message);
  }
}

async function readStdin() {
  let text = '';
  for await (const chunk of process.stdin) text += chunk;
  return text;
}

function parseJson(text, where) {
  try {
    return JSON.parse(text);
  } catch {
    throw new CliError(`${where} is not valid JSON.`);
  }
}

async function buildBody(values) {
  let body;
  if (values.json !== undefined) {
    const source = values.json === '-' ? await readStdin() : values.json.startsWith('@') ? fs.readFileSync(values.json.slice(1), 'utf8') : values.json;
    body = parseJson(source, '--json');
  }
  for (const pair of values.data ?? []) {
    const match = pair.match(/^([^=:]+)(:?=)([\s\S]*)$/);
    if (!match) throw new CliError(`-d needs field=text or field:=json, got "${pair}".`);
    body ??= {};
    if (typeof body !== 'object' || Array.isArray(body)) throw new CliError('-d can only add fields to a JSON object body.');
    body[match[1]] = match[2] === ':=' ? parseJson(match[3], `-d ${match[1]}`) : match[3];
  }
  return body;
}

async function confirm(o, request, values) {
  if (!o.confirm || values.yes) return;
  if (process.stdin.isTTY && process.stderr.isTTY) {
    process.stderr.write(`${JSON.stringify(request, null, 2)}\n`);
    const rl = readline.createInterface({ input: process.stdin, output: process.stderr });
    const answer = await rl.question(`${o.method === 'DELETE' ? 'Delete' : 'Send'} this? [y/N] `);
    rl.close();
    if (/^y(es)?$/i.test(answer.trim())) return;
    throw new CliError('Cancelled.', 6, { code: 'CANCELLED' });
  }
  throw new CliError(
    'This request messages customers, deletes something or breaks an integration, so it needs confirmation. ' +
      'Show the user this request (or its --dry-run result) and rerun with --yes only after they approve it.',
    6,
    { code: 'CONFIRMATION_REQUIRED', request },
  );
}

async function fetchAll(req) {
  const items = [];
  let offset = Number(req.query.offset ?? 0);
  for (;;) {
    const data = await call({ ...req, query: { ...req.query, limit: 100, offset } });
    const key = Object.keys(data ?? {}).find((k) => Array.isArray(data[k]));
    if (!key) return data;
    items.push(...data[key]);
    if (!data.pagination?.hasMore || data[key].length === 0) return { [key]: items, pagination: { total: data.pagination?.total ?? items.length, hasMore: false } };
    offset += data[key].length;
  }
}

async function execute(o, { route, query, values }) {
  const body = o.jsonBody || o.raw ? await buildBody(values) : undefined;
  if (!o.jsonBody && !o.raw && (values.json !== undefined || values.data)) throw new CliError(`${o.group} ${o.action} takes no body.`);
  let form;
  if (o.formBody) {
    if (!values.file) throw new CliError('Pass the file to upload with --file <path>.');
    form = new FormData();
    form.append('file', await fs.openAsBlob(values.file), path.basename(values.file));
  }
  const profile = resolveProfile(values);
  const url = new URL(route, profile.apiUrl);
  for (const [k, v] of Object.entries(query)) url.searchParams.set(k, String(v));
  const request = { method: o.method, url: url.href, ...(body !== undefined ? { body } : {}), ...(form ? { file: values.file } : {}) };
  const req = { apiUrl: profile.apiUrl, apiKey: profile.apiKey, method: o.method, path: route, query, body, form };

  if (values['dry-run']) {
    if (o.serverDryRun) return call({ ...req, query: { ...query, dry_run: 'true' } });
    return { dryRun: true, sent: false, request };
  }
  if (profile.readOnly && o.method !== 'GET') {
    throw new CliError(`Profile "${profile.name}" is read-only, so ${o.method} requests are refused.`, 7, { code: 'READ_ONLY' });
  }
  await confirm(o, request, values);
  if (o.idempotent) req.headers = { 'Idempotency-Key': values['idempotency-key'] ?? randomUUID() };
  if (values.all) {
    if (o.method !== 'GET' || !(o.queryParams ?? []).some((p) => p.name === 'offset') && !o.raw) throw new CliError('--all works only on list commands.');
    return fetchAll(req);
  }
  return call(req);
}

async function runOperation(o, args) {
  const options = { ...COMMON };
  for (const p of o.queryParams) options[p.name] = { type: p.schema?.type === 'boolean' ? 'boolean' : 'string' };
  const { values, positionals } = parse(args, options);
  if (values.help) return describe(o);
  if (positionals.length !== o.pathParams.length) {
    throw new CliError(`Usage: mai-wbp ${o.group} ${o.action}${o.pathParams.map((p) => ` <${p.name}>`).join('')}. See --help.`);
  }
  let route = o.route;
  o.pathParams.forEach((p, i) => {
    route = route.replace(`{${p.name}}`, encodeURIComponent(positionals[i]));
  });
  const query = Object.fromEntries(o.queryParams.filter((p) => values[p.name] !== undefined).map((p) => [p.name, values[p.name]]));
  return execute(o, { route, query, values });
}

async function runApi(args, ops) {
  const { values, positionals } = parse(args, COMMON);
  const [rawMethod, rawPath] = positionals;
  if (values.help || !rawMethod || !rawPath || positionals.length > 2) {
    return 'Usage: mai-wbp api <GET|POST|PATCH|DELETE> <path> [--json ...] [-d field=value] [--yes] [--dry-run]\nThe path may leave out /api/v1, e.g. mai-wbp api GET "/contacts?tag=vip".';
  }
  const method = rawMethod.toUpperCase();
  const parsed = new URL(rawPath.startsWith('/api/') ? rawPath : `/api/v1/${rawPath.replace(/^\//, '')}`, 'http://placeholder');
  const known = matchRoute(ops, method, parsed.pathname);
  const o = { ...(known ?? { method, confirm: method !== 'GET', queryParams: [] }), raw: true, group: 'api', action: method };
  return execute(o, { route: parsed.pathname, query: Object.fromEntries(parsed.searchParams), values });
}

async function readSecret(prompt) {
  if (!process.stdin.isTTY) {
    // Piped keys arrive at once; if nothing comes, say why it looks stuck instead of waiting silently.
    const hint = setTimeout(() => process.stderr.write(
      'No terminal here, so there is no hidden prompt: waiting for the key on stdin, and anything typed is NOT masked.\n' +
      'Press Ctrl+C, then pipe it in (pbpaste | mai-wbp login ...) or run `mai-wbp login` in a normal terminal window.\n'), 1500);
    hint.unref();
    try {
      return (await readStdin()).trim();
    } finally {
      clearTimeout(hint);
    }
  }
  const rl = readline.createInterface({ input: process.stdin, output: process.stderr, terminal: true });
  process.stderr.write(prompt);
  rl._writeToOutput = () => {};
  const answer = await rl.question('');
  rl.close();
  process.stderr.write('\n');
  return answer.trim();
}

const LOGIN_USAGE = [
  'Usage: mai-wbp login [--profile <name>] [--read-only] [--api-url <url>]',
  '',
  'In a terminal: paste the key at the hidden prompt and press Enter.',
  'Without a terminal (scripts, agents, editor shells): pipe it in, e.g. pbpaste | mai-wbp login --profile client-a',
  'The key is checked against the API before it is saved.',
].join('\n');

const TOP_LEVEL = ['login', 'logout', 'whoami', 'profile', 'api', 'schema', 'prime', 'skill', 'help'];

// Edit distance, for "did you mean" on a mistyped command.
function distance(a, b) {
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) row[j] = Math.min(prev[j] + 1, row[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = row;
  }
  return prev[b.length];
}

const didYouMean = (word, names) => {
  const best = names.map((n) => [n, distance(word ?? '', n)]).sort((x, y) => x[1] - y[1])[0];
  return best && best[1] <= 2 ? ` Did you mean \`mai-wbp ${best[0]}\`?` : '';
};

async function login(args) {
  const { values } = parse(args, { profile: COMMON.profile, 'api-url': COMMON['api-url'], 'read-only': COMMON['read-only'], help: COMMON.help });
  if (values.help) return LOGIN_USAGE;
  const name = values.profile || 'default';
  const apiUrl = checkApiUrl(values['api-url'] || DEFAULT_API_URL);
  const apiKey = await readSecret('Paste your API key (Settings → API Keys), then press Enter: ');
  if (!apiKey) {
    throw new CliError(
      process.stdin.isTTY
        ? 'No API key given: the line was empty. Run `mai-wbp login` again and paste the key before pressing Enter.'
        : 'No API key given: nothing arrived on stdin (there is no hidden prompt without a terminal). ' +
          'Pipe the key in (pbpaste | mai-wbp login --profile <name>), run `mai-wbp login` in a normal terminal window, or set MAI_WBP_API_KEY.',
      2,
      { code: 'NO_KEY_GIVEN' },
    );
  }
  if (process.stderr.isTTY) process.stderr.write(`Got ${maskKey(apiKey)}, checking it...\n`);
  const me = await call({ apiUrl, apiKey, method: 'GET', path: '/api/v1/me' });
  const config = loadConfig();
  config.profiles[name] = { apiKey, ...(apiUrl !== DEFAULT_API_URL ? { apiUrl } : {}), ...(values['read-only'] ? { readOnly: true } : {}) };
  config.current = name;
  saveConfig(config);
  return { loggedIn: true, profile: name, organization: me?.organization?.name, plan: me?.plan?.name, scopes: me?.apiKey?.scopes, readOnly: Boolean(values['read-only']), savedTo: configPath() };
}

function profileCommand(args) {
  const [sub, name] = args;
  const config = loadConfig();
  if (sub === 'use') {
    if (!config.profiles[name]) throw new CliError(`No profile "${name}". Run \`mai-wbp login --profile ${name ?? '<name>'}\`.`);
    config.current = name;
    saveConfig(config);
    return { current: name };
  }
  if (sub === 'remove') {
    if (!config.profiles[name]) throw new CliError(`No profile "${name}".`);
    delete config.profiles[name];
    if (config.current === name) config.current = null;
    saveConfig(config);
    return { removed: name };
  }
  if (sub && sub !== 'list') throw new CliError('Usage: mai-wbp profile [list | use <name> | remove <name>]');
  return Object.entries(config.profiles).map(([n, p]) => ({ name: n, current: n === config.current, key: maskKey(p.apiKey), apiUrl: p.apiUrl ?? DEFAULT_API_URL, readOnly: Boolean(p.readOnly) }));
}

const SKILL_USAGE = [
  'Usage: mai-wbp skill install [-a <agent>]... [-y]   pick agents (Claude Code, Codex, Cursor, Gemini CLI, ...) and install',
  '       mai-wbp skill install --dir <skills folder>   copy the skill into one folder yourself',
  '',
  'Uses the standard installer for Agent Skills (npx skills, https://skills.sh): it asks which agents to install for.',
  'Without a terminal, name them: mai-wbp skill install -a claude-code -a codex -y',
  'Agent names: https://github.com/vercel-labs/skills/blob/main/docs/agents.md',
].join('\n');

function installSkill(args) {
  const [sub, ...rest] = args;
  if (sub !== 'install' || rest.includes('--help') || rest.includes('-h')) {
    if (sub === 'install') return SKILL_USAGE;
    throw new CliError(SKILL_USAGE);
  }
  const src = path.join(ROOT, 'skills', 'mai-wbp');
  const dirAt = rest.indexOf('--dir');
  if (dirAt !== -1) {
    if (!rest[dirAt + 1]) throw new CliError(SKILL_USAGE);
    const dest = path.join(rest[dirAt + 1].replace(/^~(?=$|\/)/, os.homedir()), 'mai-wbp');
    fs.cpSync(src, dest, { recursive: true });
    return { installed: dest };
  }
  if (!process.stdin.isTTY && !rest.includes('-y') && !rest.includes('--yes')) {
    throw new CliError('Picking agents needs a terminal. Without one, name them: mai-wbp skill install -a claude-code -a codex -y', 2, { code: 'NEEDS_TERMINAL' });
  }
  const r = spawnSync('npx', ['-y', 'skills@1', 'add', src, '-g', ...rest], { stdio: 'inherit', shell: process.platform === 'win32' });
  if (r.error) throw new CliError(`Could not run npx skills (${r.error.message}). Copy it yourself instead: mai-wbp skill install --dir ~/.claude/skills`);
  if (r.status) throw new CliError('The skills installer stopped (see above).', r.status, { code: 'SKILL_INSTALL_FAILED' });
  return { installed: true, from: src };
}

function usage(ops) {
  const groups = new Map();
  for (const o of ops) groups.set(o.group, [...(groups.get(o.group) ?? []), o]);
  const lines = [`mai-wbp ${VERSION}: the Mindlytics WhatsApp Business API from the terminal`, '', 'Usage: mai-wbp <group> <action> [args] [options]   (add --help to any command)', ''];
  for (const [group, list] of groups) {
    lines.push(group);
    for (const o of list) lines.push(`  ${`${o.action}${o.pathParams.map((p) => ` <${p.name}>`).join('')}`.padEnd(34)} ${o.op.summary ?? ''}${o.confirm ? '  [confirm]' : ''}`);
  }
  lines.push(
    '',
    'Other commands',
    '  login [--profile n] [--read-only] [--api-url u]   save an API key (read from a hidden prompt or stdin)',
    '  whoami                                          organization, plan, key scopes, calls left today',
    '  profile [list | use <n> | remove <n>]            saved keys',
    '  api <METHOD> <path>                             any endpoint, e.g. api GET "/contacts?tag=vip"',
    '  schema <group> <action>                         parameters, body fields and an example',
    '  prime                                           a short guide for AI agents',
    '  skill install [-a agent]... [--dir d]           install the agent skill for Claude Code, Codex, Cursor and others',
    '',
    'Output is JSON (add --table for a table). Errors go to stderr as JSON {"error": {...}}.',
    'Exit codes: 0 ok, 1 API error, 2 usage, 3 key or permission, 6 needs --yes or cancelled, 7 read-only profile.',
  );
  return lines.join('\n');
}

async function dispatch(argv) {
  const [command, ...rest] = argv;
  if (command === '--version' || command === '-v' || command === 'version') return VERSION;
  if (command === 'login') return login(rest);
  if (command === 'logout') return profileCommand(['remove', parse(rest, { profile: COMMON.profile }).values.profile || loadConfig().current || 'default']);
  if (command === 'profile') return profileCommand(rest);
  if (command === 'prime') return fs.readFileSync(path.join(ROOT, 'PRIME.md'), 'utf8').trimEnd();
  if (command === 'skill') return installSkill(rest);

  const { values: flags } = parseArgs({ args: argv, options: { profile: COMMON.profile, 'api-url': COMMON['api-url'], 'read-only': COMMON['read-only'] }, allowPositionals: true, strict: false });
  const profile = resolveProfile(flags, { needKey: command === 'whoami' });
  if (command === 'whoami') {
    const me = await call({ apiUrl: profile.apiUrl, apiKey: profile.apiKey, method: 'GET', path: '/api/v1/me' });
    return { profile: profile.name, apiUrl: profile.apiUrl, key: maskKey(profile.apiKey), readOnly: profile.readOnly, ...me };
  }
  const ops = operations(await loadSpec(profile.apiUrl));
  if (!command || command === '--help' || command === '-h' || command === 'help') return usage(ops);
  if (command === 'api') return runApi(rest, ops);
  const [group, action, ...args] = command === 'schema' ? rest : argv;
  const inGroup = ops.filter((o) => o.group === group);
  if (!inGroup.length) throw new CliError(`Unknown command "${group ?? ''}".${didYouMean(group, [...TOP_LEVEL, ...new Set(ops.map((o) => o.group))])} Run \`mai-wbp --help\`.`);
  const o = inGroup.find((x) => x.action === action);
  if (!o) throw new CliError(`${group} has: ${inGroup.map((x) => x.action).join(', ')}. Run \`mai-wbp ${group} <action> --help\`.`);
  if (command === 'schema') return describe(o);
  return runOperation(o, args);
}

function wantsTable(argv) {
  return argv.includes('--table');
}

function print(result, table) {
  if (typeof result === 'string') return process.stdout.write(`${result}\n`);
  const rows = Array.isArray(result) ? result : Object.values(result ?? {}).find(Array.isArray);
  if (table && rows) {
    const cell = (v) => {
      const raw = v && typeof v === 'object' ? JSON.stringify(v) : v;
      const text = typeof raw === 'string' ? raw.replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ') : raw;
      return typeof text === 'string' && text.length > 60 ? `${text.slice(0, 59)}…` : text;
    };
    console.table(rows.map((row) => Object.fromEntries(Object.entries(row).map(([k, v]) => [k, cell(v)]))));
    return;
  }
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
}

export async function main(argv) {
  try {
    print(await dispatch(argv), wantsTable(argv));
    return 0;
  } catch (error) {
    if (!(error instanceof CliError)) {
      process.stderr.write(`${JSON.stringify({ error: { code: 'CLI_ERROR', message: error.message } }, null, 2)}\n`);
      return 1;
    }
    process.stderr.write(`${JSON.stringify({ error: { code: error.extra.code ?? 'USAGE', message: error.message, ...error.extra } }, null, 2)}\n`);
    return error.exitCode;
  }
}
