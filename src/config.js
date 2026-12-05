import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const DEFAULT_API_URL = 'https://wbp-api.mindlytics.in';
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

export class CliError extends Error {
  constructor(message, exitCode = 2, extra = {}) {
    super(message);
    this.exitCode = exitCode;
    this.extra = extra;
  }
}

const configDir = () => path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'mai-wbp');
export const cacheDir = () => path.join(process.env.XDG_CACHE_HOME || path.join(os.homedir(), '.cache'), 'mai-wbp');
export const configPath = () => path.join(configDir(), 'config.json');

export function loadConfig() {
  try {
    return JSON.parse(fs.readFileSync(configPath(), 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return { current: null, profiles: {} };
    throw new CliError(`Could not read ${configPath()}: ${error.message}`);
  }
}

export function saveConfig(config) {
  fs.mkdirSync(configDir(), { recursive: true, mode: 0o700 });
  const file = configPath();
  fs.writeFileSync(`${file}.tmp`, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
  fs.renameSync(`${file}.tmp`, file);
  fs.chmodSync(file, 0o600);
}

export function checkApiUrl(raw) {
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new CliError(`Not a valid API URL: ${raw}`);
  }
  if (url.protocol === 'https:' || (url.protocol === 'http:' && LOCAL_HOSTS.has(url.hostname))) return url.origin;
  throw new CliError(`The API URL must use https (http is allowed only for localhost): ${raw}`);
}

export const maskKey = (key) => (key ? `${key.slice(0, 12)}…${key.slice(-4)}` : null);

export function resolveProfile(flags, { needKey = true } = {}) {
  const config = loadConfig();
  const name = flags.profile || process.env.MAI_WBP_PROFILE || config.current || 'default';
  const saved = config.profiles[name] ?? {};
  const names = Object.keys(config.profiles);
  if (needKey && !saved.apiKey && !process.env.MAI_WBP_API_KEY && names.length) {
    throw new CliError(`No profile "${name}". Saved profiles: ${names.join(', ')}. Use --profile <name>, or \`mai-wbp login --profile ${name}\` to add it.`, 3, { code: 'NO_PROFILE', profiles: names });
  }
  return {
    name,
    apiKey: process.env.MAI_WBP_API_KEY || saved.apiKey || null,
    apiUrl: checkApiUrl(flags['api-url'] || process.env.MAI_WBP_API_URL || saved.apiUrl || DEFAULT_API_URL),
    readOnly: Boolean(flags['read-only'] || saved.readOnly || process.env.MAI_WBP_READ_ONLY === '1'),
  };
}
