import { HttpError } from './validate.js';

// Second layer behind Cloudflare Access for direct Cloudflare deployments. Off unless
// AUTH_MODE is set; once it is set, anything missing or unexpected refuses the request.
// Tokens, claims and key material are never logged or echoed.

const ACCESS_MODE = 'cloudflare-access';
const ACCESS_TOKEN_HEADER = 'cf-access-jwt-assertion';
const ACCESS_TEAM_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.cloudflareaccess\.com$/;
const ACCESS_AUDIENCE_PATTERN = /^[0-9a-f]{64}$/;
const BASE64URL_PATTERN = /^[A-Za-z0-9_-]+$/;
const MAX_TOKEN_LENGTH = 16 * 1024;

const KEY_LIFETIME_MS = 60 * 60 * 1000;
// An unknown key id may mean a rotation, but made-up ids must not cause a fetch each time.
const KEY_REFRESH_COOLDOWN_MS = 60 * 1000;
const KEY_FETCH_TIMEOUT_MS = 5000;
const CLOCK_SKEW_SECONDS = 60;

const RSA_ALGORITHM = { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' };

function readAccessConfig(env) {
  const refuse = () => {
    throw new HttpError(503, 'access_misconfigured', 'Access protection is not configured correctly.');
  };
  const { AUTH_MODE: mode, ACCESS_TEAM_DOMAIN: teamDomain, ACCESS_AUD: audience, APP_ORIGIN: origin } = env;
  if (mode !== ACCESS_MODE) refuse();
  if (typeof teamDomain !== 'string' || !ACCESS_TEAM_PATTERN.test(teamDomain)) refuse();
  if (typeof audience !== 'string' || !ACCESS_AUDIENCE_PATTERN.test(audience)) refuse();
  if (typeof origin !== 'string' || !URL.canParse(origin)) refuse();
  const parsed = new URL(origin);
  if (parsed.protocol !== 'https:' || parsed.origin !== origin) refuse();
  return { issuer: `https://${teamDomain}`, audience, origin };
}

function invalidToken() {
  return new HttpError(401, 'access_token_invalid', 'The Access token is not valid.');
}

function decodeBase64Url(text) {
  if (!BASE64URL_PATTERN.test(text)) throw invalidToken();
  let binary;
  try {
    binary = atob(text.replaceAll('-', '+').replaceAll('_', '/'));
  } catch {
    throw invalidToken();
  }
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

function decodeTokenPart(text) {
  const bytes = decodeBase64Url(text);
  let value;
  try {
    value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    throw invalidToken();
  }
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw invalidToken();
  return value;
}

/** Identity claims are not required: service tokens have no email. Access policies decide who may enter. */
function assertClaims(claims, { issuer, audience }, nowMs) {
  const now = nowMs / 1000;
  const audiences = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (claims.iss !== issuer || !audiences.includes(audience)) throw invalidToken();
  if (!Number.isFinite(claims.exp) || claims.exp <= now) throw invalidToken();
  for (const start of [claims.nbf, claims.iat]) {
    if (start !== undefined && (!Number.isFinite(start) || start > now + CLOCK_SKEW_SECONDS)) throw invalidToken();
  }
}

/** Returns `authorize(request, env, url)`, which throws an HttpError unless the request may proceed. */
export function createAccessGuard({ fetchKeys = (...args) => fetch(...args), now = Date.now } = {}) {
  // Only finished results are shared between requests: a Worker request must not await
  // I/O that was started by another one.
  let cache = null;

  async function loadKeys(issuer) {
    try {
      // workerd has no redirect: 'error'. With 'manual', a redirect fails the status check.
      const response = await fetchKeys(`${issuer}/cdn-cgi/access/certs`, {
        redirect: 'manual',
        headers: { accept: 'application/json' },
        signal: AbortSignal.timeout(KEY_FETCH_TIMEOUT_MS),
      });
      if (response.status !== 200) throw new Error('unexpected status');
      const { keys: published } = await response.json();
      const keys = new Map();
      for (const { kty, kid, alg, use, n, e } of published) {
        if (kty !== 'RSA' || typeof kid !== 'string') continue;
        if ((alg !== undefined && alg !== 'RS256') || (use !== undefined && use !== 'sig')) continue;
        keys.set(kid, await crypto.subtle.importKey('jwk', { kty, n, e }, RSA_ALGORITHM, false, ['verify']));
      }
      if (keys.size === 0) throw new Error('no usable keys');
      cache = { issuer, keys, loadedAt: now() };
      return cache;
    } catch {
      throw new HttpError(503, 'access_keys_unavailable', 'The Access signing keys could not be loaded. Try again.');
    }
  }

  async function findKey(issuer, kid) {
    let current = cache;
    if (current?.issuer !== issuer || now() - current.loadedAt >= KEY_LIFETIME_MS) current = await loadKeys(issuer);
    if (!current.keys.has(kid) && now() - current.loadedAt >= KEY_REFRESH_COOLDOWN_MS) current = await loadKeys(issuer);
    const key = current.keys.get(kid);
    if (!key) throw invalidToken();
    return key;
  }

  return async function authorize(request, env, url) {
    // Only a truly absent AUTH_MODE means "the host authenticates"; '' or a typo is refused.
    if (env.AUTH_MODE === undefined) return;
    const config = readAccessConfig(env);
    if (url.origin !== config.origin) {
      throw new HttpError(403, 'unexpected_host', 'This address is not served.');
    }

    const token = request.headers.get(ACCESS_TOKEN_HEADER);
    if (!token) throw new HttpError(401, 'access_token_missing', 'Sign in through Cloudflare Access.');
    const parts = token.split('.');
    if (token.length > MAX_TOKEN_LENGTH || parts.length !== 3) throw invalidToken();

    const header = decodeTokenPart(parts[0]);
    if (header.alg !== 'RS256' || typeof header.kid !== 'string' || header.crit !== undefined) throw invalidToken();
    const claims = decodeTokenPart(parts[1]);
    const signature = decodeBase64Url(parts[2]);
    // Checked before the signature so that a hopeless token never causes a key fetch.
    assertClaims(claims, config, now());

    const key = await findKey(config.issuer, header.kid);
    const signed = new TextEncoder().encode(`${parts[0]}.${parts[1]}`);
    if (!(await crypto.subtle.verify(RSA_ALGORITHM, key, signature, signed))) throw invalidToken();
  };
}
