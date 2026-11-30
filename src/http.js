import { CliError } from './config.js';
import { VERSION } from './version.js';

const TIMEOUT_MS = 30_000;

export async function call({ apiUrl, apiKey, method, path, query = {}, body, form, headers = {} }) {
  if (!apiKey) throw new CliError('No API key. Run `mai-wbp login`, or set MAI_WBP_API_KEY.', 3, { code: 'NO_API_KEY' });
  const url = new URL(path, apiUrl);
  if (url.origin !== new URL(apiUrl).origin) throw new CliError(`Refusing to send the API key to ${url.origin}.`, 2, { code: 'OTHER_HOST' });
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined && value !== null && value !== '') url.searchParams.set(key, String(value));
  }
  let res;
  try {
    res = await fetch(url, {
      method,
      redirect: 'error',
      signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: {
        Authorization: `Bearer ${apiKey}`,
        Accept: 'application/json',
        'User-Agent': `mai-wbp/${VERSION}`,
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...headers,
      },
      body: form ?? (body !== undefined ? JSON.stringify(body) : undefined),
    });
  } catch (error) {
    const reason = error.name === 'TimeoutError' ? `no answer within ${TIMEOUT_MS / 1000} seconds` : (error.cause?.code ?? error.message);
    throw new CliError(`Could not reach ${url.origin}: ${reason}`, 1, { code: 'NETWORK_ERROR', retryable: true });
  }
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  if (!res.ok) {
    const error = json?.error && typeof json.error === 'object' ? json.error : { code: `HTTP_${res.status}`, message: `The API answered ${res.status}.` };
    const retryAfter = res.headers.get('retry-after');
    throw new CliError(error.message ?? `The API answered ${res.status}.`, res.status === 401 || res.status === 403 ? 3 : 1, {
      status: res.status,
      ...error,
      ...(retryAfter ? { retryAfterSeconds: Number(retryAfter) } : {}),
    });
  }
  return json && typeof json === 'object' && 'data' in json ? json.data : json;
}
