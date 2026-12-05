import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { cacheDir } from './config.js';

const BUNDLED = fileURLToPath(new URL('../spec/openapi.json', import.meta.url));
const FRESH_MS = 24 * 3600 * 1000;
const METHODS = ['get', 'post', 'put', 'patch', 'delete'];

// Operations that reach a customer's phone (or change what will, and when), re-subscribe a customer, send a template to Meta for review, or break an existing integration. DELETEs are added by method,
// and the server can mark any other operation with "x-confirm": true.
const CONFIRM = new Set(['createTemplate', 'sendTemplateMessage', 'sendReply', 'createBroadcast', 'updateBroadcast', 'retryMessage', 'rotateWebhookSecret', 'optInContact']);

const versionOf = (spec) => (spec?.info?.version ?? '0').split('.').map(Number);
const olderThan = (a, b) => {
  const [x, y] = [versionOf(a), versionOf(b)];
  for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) < (y[i] ?? 0);
  return false;
};

export async function loadSpec(apiUrl) {
  const file = path.join(cacheDir(), `openapi-${new URL(apiUrl).host.replace(/[^a-z0-9.-]/gi, '_')}.json`);
  const cached = readJson(file);
  const bundled = readJson(BUNDLED);
  // A cache older than the spec shipped with this version is refetched, so an upgrade shows new commands at once
  const fresh = cached && Date.now() - fs.statSync(file).mtimeMs < FRESH_MS && !olderThan(cached, bundled);
  if (fresh && !process.env.MAI_WBP_REFRESH_SPEC) return cached;
  try {
    const res = await fetch(new URL('/api/v1/openapi.json', apiUrl), { redirect: 'error', signal: AbortSignal.timeout(10_000) });
    const spec = res.ok ? await res.json() : null;
    if (spec?.paths) {
      fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
      fs.writeFileSync(file, JSON.stringify(spec));
      return spec;
    }
  } catch {
    // offline or the API is down: fall back to the last copy, then the one shipped with the package
  }
  return cached && !olderThan(cached, bundled) ? cached : bundled;
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

const words = (id) => id.replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase().split(' ');

export function operations(spec) {
  const ops = [];
  for (const [route, item] of Object.entries(spec.paths)) {
    for (const method of METHODS) {
      const op = item[method];
      if (!op?.operationId) continue;
      const group = (op.tags?.[0] ?? 'other').replace(/\s*api$/i, '').trim().toLowerCase().replace(/\s+/g, '-');
      const noun = new Set([group, group.replace(/s$/, '')]);
      const action = words(op.operationId).filter((w) => !noun.has(w)).join('-') || method;
      const params = [...(item.parameters ?? []), ...(op.parameters ?? [])];
      const content = op.requestBody?.content ?? {};
      ops.push({
        group,
        action,
        method: method.toUpperCase(),
        route,
        op,
        pathParams: params.filter((p) => p.in === 'path'),
        queryParams: params.filter((p) => p.in === 'query' && p.name !== 'dry_run'),
        serverDryRun: params.some((p) => p.in === 'query' && p.name === 'dry_run'),
        idempotent: params.some((p) => p.in === 'header' && p.name === 'Idempotency-Key'),
        jsonBody: content['application/json'] ? resolve(spec, content['application/json'].schema) : null,
        formBody: content['multipart/form-data'] ? resolve(spec, content['multipart/form-data'].schema) : null,
        confirm: method === 'delete' || CONFIRM.has(op.operationId) || op['x-confirm'] === true,
      });
    }
  }
  return ops;
}

// Matches a raw `mai-wbp api METHOD /path` call to its operation, so `api` gets the same confirmation rules.
export function matchRoute(ops, method, pathname) {
  return ops.find((o) => o.method === method && new RegExp(`^${o.route.replace(/\{[^}]+\}/g, '[^/]+')}$`).test(pathname)) ?? null;
}

export function resolve(spec, schema, seen = new Set()) {
  if (!schema || typeof schema !== 'object') return schema;
  if (schema.$ref) {
    if (seen.has(schema.$ref)) return {};
    const target = schema.$ref.replace(/^#\//, '').split('/').reduce((node, key) => node?.[key], spec);
    return resolve(spec, target, new Set([...seen, schema.$ref]));
  }
  if (Array.isArray(schema)) return schema.map((s) => resolve(spec, s, seen));
  return Object.fromEntries(Object.entries(schema).map(([k, v]) => [k, typeof v === 'object' ? resolve(spec, v, seen) : v]));
}

const typeOf = (s = {}) => {
  if (s.enum) return s.enum.map((v) => JSON.stringify(v)).join(' | ');
  if (s.type === 'array') return `${typeOf(s.items)}[]`;
  if (s.oneOf || s.anyOf) return (s.oneOf ?? s.anyOf).map(typeOf).join(' | ');
  return s.type ?? 'any';
};

function fieldLines(schema, indent = '  ', depth = 0) {
  const lines = [];
  const required = new Set(schema?.required ?? []);
  for (const [name, field] of Object.entries(schema?.properties ?? {})) {
    const desc = field.description ? `  ${field.description.split('\n')[0]}` : '';
    lines.push(`${indent}${name}${required.has(name) ? ' (required)' : ''}: ${typeOf(field)}${desc}`);
    const inner = field.type === 'array' ? field.items : field;
    if (depth < 2 && inner?.properties) lines.push(...fieldLines(inner, `${indent}  `, depth + 1));
  }
  return lines;
}

export function describe(o) {
  const out = [`mai-wbp ${o.group} ${o.action}${o.pathParams.map((p) => ` <${p.name}>`).join('')}`, ''];
  out.push(`${o.method} ${o.route}  (operationId: ${o.op.operationId})`);
  if (o.op.summary) out.push(o.op.summary);
  if (o.op.description) out.push('', o.op.description.trim());
  if (o.confirm) out.push('', 'Needs confirmation: in a terminal it asks [y/N]; without one it stops with exit code 6 unless --yes is passed. Pass --yes only after the user approved this exact request.');
  if (o.pathParams.length) out.push('', 'Arguments:', ...o.pathParams.map((p) => `  <${p.name}>  ${p.description ?? ''}`.trimEnd()));
  if (o.queryParams.length) {
    out.push('', 'Options:');
    for (const p of o.queryParams) out.push(`  --${p.name} ${typeOf(p.schema)}${p.description ? `  ${p.description}` : ''}`);
  }
  if (o.jsonBody) {
    out.push('', 'Body (--json \'{...}\', --json @file.json, --json - for stdin, or -d field=text / -d field:=json):', ...fieldLines(o.jsonBody));
    const example = Object.values(o.op.requestBody.content)[0]?.example;
    if (example) out.push('', 'Example body:', JSON.stringify(example, null, 2));
  }
  if (o.formBody) out.push('', 'Upload: --file <path>');
  out.push('', 'Common: --dry-run, --yes, --all (lists), --table, --profile <name>');
  return out.join('\n');
}
