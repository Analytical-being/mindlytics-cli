import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { operations } from '../src/spec.js';
import { call } from '../src/http.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const SPEC = JSON.parse(fs.readFileSync(path.join(ROOT, 'spec/openapi.json'), 'utf8'));
const KEY = 'wbp_test_0123456789abcdef';
const seen = [];
let server;
let apiUrl;
let home;

const contacts = Array.from({ length: 130 }, (_, i) => ({ id: `c${i}`, phoneNumber: `+9190000${String(i).padStart(5, '0')}` }));

before(async () => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'mai-wbp-test-'));
  server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      const url = new URL(req.url, 'http://x');
      seen.push({ method: req.method, path: url.pathname, query: Object.fromEntries(url.searchParams), headers: req.headers, body: body ? JSON.parse(body) : null });
      const send = (status, json) => { res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(json)); };
      if (url.pathname === '/api/v1/openapi.json') return send(200, SPEC);
      if (req.headers.authorization !== `Bearer ${KEY}`) return send(401, { success: false, error: { code: 'INVALID_API_KEY', message: 'The key is wrong.', request_id: 'req-1', retryable: false } });
      if (url.pathname === '/api/v1/me') return send(200, { success: true, data: { organization: { name: 'Test Org' }, plan: { name: 'Dominate' }, apiKey: { scopes: ['messages:send'] } } });
      if (url.pathname === '/api/v1/contacts' && req.method === 'GET') {
        const limit = Number(url.searchParams.get('limit') ?? 20);
        const offset = Number(url.searchParams.get('offset') ?? 0);
        const page = contacts.slice(offset, offset + limit);
        return send(200, { success: true, data: { contacts: page, pagination: { limit, offset, total: contacts.length, hasMore: offset + limit < contacts.length } } });
      }
      if (url.pathname === '/api/v1/contacts' && req.method === 'POST') return send(201, { success: true, data: { id: 'new' } });
      if (url.pathname === '/api/v1/messages/template') return send(200, { success: true, data: { dryRun: url.searchParams.get('dry_run') === 'true' } });
      if (url.pathname.startsWith('/api/v1/conversations/')) return send(200, { success: true, data: { sent: true } });
      return send(404, { success: false, error: { code: 'NOT_FOUND', message: 'No such endpoint.' } });
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  apiUrl = `http://127.0.0.1:${server.address().port}`;
});

after(() => {
  server.close();
  fs.rmSync(home, { recursive: true, force: true });
});

function run(args, { env = {}, input } = {}) {
  return new Promise((resolve) => {
    const child = execFile(process.execPath, [path.join(ROOT, 'bin/mai-wbp.js'), ...args], {
      env: { PATH: process.env.PATH, XDG_CONFIG_HOME: path.join(home, 'config'), XDG_CACHE_HOME: path.join(home, 'cache'), MAI_WBP_API_URL: apiUrl, MAI_WBP_API_KEY: KEY, ...env },
    }, (error, stdout, stderr) => {
      resolve({ code: error ? error.code : 0, stdout, stderr, json: (() => { try { return JSON.parse(stdout); } catch { return null; } })(), err: (() => { try { return JSON.parse(stderr).error; } catch { return null; } })() });
    });
    child.stdin.end(input ?? '');
  });
}

const last = (p) => seen.filter((r) => r.path === p).at(-1);

test('every operation in the spec gets a unique, readable command', () => {
  const ops = operations(SPEC);
  const names = ops.map((o) => `${o.group} ${o.action}`);
  assert.equal(new Set(names).size, names.length);
  for (const name of ['contacts list', 'conversations send-reply', 'messages send-template', 'webhooks get-delivery', 'contacts bulk-create', 'templates get', 'templates create', 'contacts opt-out', 'contacts opt-in', 'broadcasts update']) assert.ok(names.includes(name), name);
  assert.deepEqual(ops.filter((o) => o.confirm).map((o) => o.op.operationId).sort(), [
    'createBroadcast', 'createTemplate', 'deleteBroadcast', 'deleteContact', 'deleteWebhook', 'optInContact', 'retryMessage', 'rotateWebhookSecret', 'sendReply', 'sendTemplateMessage', 'updateBroadcast',
  ]);
});

test('a list prints the data as JSON and sends the key as a bearer header', async () => {
  const r = await run(['contacts', 'list', '--limit', '5']);
  assert.equal(r.code, 0, r.stderr);
  assert.equal(r.json.contacts.length, 5);
  assert.equal(last('/api/v1/contacts').headers.authorization, `Bearer ${KEY}`);
  assert.match(last('/api/v1/contacts').headers['user-agent'], /^mai-wbp\//);
});

test('--all follows pagination to the end', async () => {
  const r = await run(['contacts', 'list', '--all']);
  assert.equal(r.code, 0, r.stderr);
  assert.equal(r.json.contacts.length, 130);
  assert.equal(new Set(r.json.contacts.map((c) => c.id)).size, 130);
});

test('a send without --yes stops before calling the API, with exit code 6 and the request', async () => {
  const before = seen.length;
  const r = await run(['conversations', 'send-reply', 'conv-1', '-d', 'text=Hello']);
  assert.equal(r.code, 6);
  assert.equal(r.err.code, 'CONFIRMATION_REQUIRED');
  assert.deepEqual(r.err.request.body, { text: 'Hello' });
  assert.equal(seen.slice(before).filter((s) => s.path.startsWith('/api/v1/conversations')).length, 0);
});

test('a send with --yes goes through, once', async () => {
  const r = await run(['conversations', 'send-reply', 'conv-1', '-d', 'text=Hello', '--yes']);
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(last('/api/v1/conversations/conv-1/messages').body, { text: 'Hello' });
});

test('--dry-run uses the server dry run where it exists, and sends nothing elsewhere', async () => {
  const r = await run(['messages', 'send-template', '-d', 'phoneNumber=919876543210', '-d', 'templateName=order_update', '--dry-run']);
  assert.equal(r.code, 0, r.stderr);
  assert.equal(last('/api/v1/messages/template').query.dry_run, 'true');
  assert.equal(r.json.dryRun, true);

  const before = seen.length;
  const local = await run(['conversations', 'send-reply', 'conv-2', '-d', 'text=Hi', '--dry-run']);
  assert.equal(local.code, 0);
  assert.equal(local.json.sent, false);
  assert.equal(seen.slice(before).filter((s) => s.path.startsWith('/api/v1/conversations')).length, 0);
});

test('creates get an Idempotency-Key, and -d keeps phone numbers as text while := takes JSON', async () => {
  const r = await run(['contacts', 'create', '-d', 'phoneNumber=919876543210', '-d', 'tags:=["vip"]']);
  assert.equal(r.code, 0, r.stderr);
  const req = last('/api/v1/contacts');
  assert.deepEqual(req.body, { phoneNumber: '919876543210', tags: ['vip'] });
  assert.match(req.headers['idempotency-key'], /^[0-9a-f-]{36}$/);
});

test('the raw api command applies the same confirmation to a known send route', async () => {
  const r = await run(['api', 'POST', '/conversations/conv-3/messages', '-d', 'text=Hi']);
  assert.equal(r.code, 6);
  const unknown = await run(['api', 'POST', '/something-new', '-d', 'a=1']);
  assert.equal(unknown.code, 6);
  const read = await run(['api', 'GET', '/contacts?limit=2']);
  assert.equal(read.code, 0, read.stderr);
  assert.equal(read.json.contacts.length, 2);
});

test('API errors go to stderr as JSON with the request_id, and a bad key exits 3', async () => {
  const r = await run(['contacts', 'list'], { env: { MAI_WBP_API_KEY: 'zz_bad_key_zz' } });
  assert.equal(r.code, 3);
  assert.equal(r.err.code, 'INVALID_API_KEY');
  assert.equal(r.err.request_id, 'req-1');
  assert.equal(r.stdout, '');
  assert.ok(!r.stderr.includes('zz_bad_key_zz'));
});

test('plain http is refused except for localhost', async () => {
  const r = await run(['contacts', 'list'], { env: { MAI_WBP_API_URL: 'http://wbp-api.example.com' } });
  assert.equal(r.code, 2);
  assert.match(r.err.message, /https/);
});

test('login saves the key with owner-only permissions, never prints it, and a read-only profile refuses writes', async () => {
  const r = await run(['login', '--profile', 'ro', '--read-only', '--api-url', apiUrl], { env: { MAI_WBP_API_KEY: '' }, input: `${KEY}\n` });
  assert.equal(r.code, 0, r.stderr);
  assert.equal(r.json.organization, 'Test Org');
  assert.ok(!r.stdout.includes(KEY));
  const file = path.join(home, 'config', 'mai-wbp', 'config.json');
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);

  const list = await run(['profile', 'list'], { env: { MAI_WBP_API_KEY: '' } });
  assert.ok(!list.stdout.includes(KEY));
  assert.equal(list.json[0].key, `${KEY.slice(0, 12)}…${KEY.slice(-4)}`);

  const write = await run(['contacts', 'create', '-d', 'phoneNumber=919800000000'], { env: { MAI_WBP_API_KEY: '' } });
  assert.equal(write.code, 7);
  const read = await run(['contacts', 'list', '--limit', '1'], { env: { MAI_WBP_API_KEY: '' } });
  assert.equal(read.code, 0, read.stderr);
});

test('a wrong key at login is not saved', async () => {
  const r = await run(['login', '--profile', 'bad', '--api-url', apiUrl], { env: { MAI_WBP_API_KEY: '' }, input: 'nope\n' });
  assert.equal(r.code, 3);
  const config = JSON.parse(fs.readFileSync(path.join(home, 'config', 'mai-wbp', 'config.json'), 'utf8'));
  assert.equal(config.profiles.bad, undefined);
});

test('the key is never sent to a host other than the configured API', async () => {
  await assert.rejects(call({ apiUrl, apiKey: KEY, method: 'GET', path: '//evil.example.com/steal' }), /Refusing to send the API key/);
});

test('no key at all is its own error code', async () => {
  const r = await run(['contacts', 'list'], { env: { MAI_WBP_API_KEY: '', XDG_CONFIG_HOME: path.join(home, 'empty-config') } });
  assert.equal(r.code, 3);
  assert.equal(r.err.code, 'NO_API_KEY');
});

test('a missing profile names the saved ones instead of claiming there is no key', async () => {
  const r = await run(['whoami', '--profile', 'r0'], { env: { MAI_WBP_API_KEY: '' } });
  assert.equal(r.code, 3);
  assert.equal(r.err.code, 'NO_PROFILE');
  assert.ok(r.err.profiles.includes('ro'));
  const help = await run(['--help', '--profile', 'r0'], { env: { MAI_WBP_API_KEY: '' } });
  assert.equal(help.code, 0, help.stderr);
});

test('login with nothing on stdin explains why, and login --help works', async () => {
  const r = await run(['login', '--profile', 'x', '--api-url', apiUrl], { env: { MAI_WBP_API_KEY: '' }, input: '\n' });
  assert.equal(r.err.code, 'NO_KEY_GIVEN');
  assert.match(r.err.message, /pbpaste \| mai-wbp login/);
  const help = await run(['login', '--help']);
  assert.equal(help.code, 0);
  assert.match(help.stdout, /pipe it in/);
});

test('a mistyped command suggests the right one', async () => {
  const r = await run(['whomi']);
  assert.match(r.err.message, /Did you mean `mai-wbp whoami`\?/);
});

test('skill install: a local npm install leaves agents alone, --dir copies, no terminal asks for -a and -y', async () => {
  const fakeHome = path.join(home, 'home');
  fs.mkdirSync(fakeHome, { recursive: true });
  await new Promise((resolve) => execFile(process.execPath, [path.join(ROOT, 'src/postinstall.js')], { env: { PATH: process.env.PATH, HOME: fakeHome } }, resolve));
  assert.deepEqual(fs.readdirSync(fakeHome), []);

  const dir = path.join(home, 'my-skills');
  const copy = await run(['skill', 'install', '--dir', dir]);
  assert.equal(copy.code, 0, copy.stderr);
  assert.match(fs.readFileSync(path.join(dir, 'mai-wbp', 'SKILL.md'), 'utf8'), /^---\nname: mai-wbp\n/);

  const pick = await run(['skill', 'install']);
  assert.equal(pick.err.code, 'NEEDS_TERMINAL');
  assert.match(pick.err.message, /-a claude-code -a codex -y/);
});

test('a cached spec older than the bundled one is replaced, so an upgrade shows new commands at once', async () => {
  const cacheDir = path.join(home, 'cache', 'mai-wbp');
  fs.mkdirSync(cacheDir, { recursive: true });
  const host = new URL(apiUrl).host.replace(/[^a-z0-9.-]/gi, '_');
  fs.writeFileSync(path.join(cacheDir, `openapi-${host}.json`), JSON.stringify({ ...SPEC, info: { ...SPEC.info, version: '0.0.1' }, paths: {} }));
  const r = await run(['--help']);
  assert.match(r.stdout, /opt-out <id>/);
});
