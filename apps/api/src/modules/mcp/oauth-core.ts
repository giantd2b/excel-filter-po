import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

/**
 * OAuth 2.1 สำหรับ MCP (ตามสเปก authorization ของ MCP): authorization code + PKCE (S256),
 * dynamic client registration, refresh token แบบหมุน — ส่วนนี้เป็นตรรกะล้วน ไม่แตะ DB/HTTP
 * (แนวทางเดียวกับ MCP ของ Iris Job / Cost IRIS)
 *
 * client และ authorization code ไม่เก็บใน DB: เป็นข้อความที่เซ็นด้วย HMAC (ปลอมไม่ได้ หมดอายุเอง)
 * ที่เก็บใน DB มีแค่ token (hash) — ดู oauth-tokens.service.ts
 */

export const SCOPE_CRM_READ = 'crm:read';
export const SUPPORTED_SCOPES = [SCOPE_CRM_READ];
export const CODE_TTL_S = 120;
export const ACCESS_TTL_S = 60 * 60;
export const REFRESH_TTL_S = 60 * 24 * 60 * 60;
const DEFAULT_REDIRECT_HOSTS = ['claude.ai', 'claude.com'];

export interface OAuthConfig {
  /** origin สาธารณะของ backend เช่น https://crm.example.com — เป็น issuer */
  baseUrl: string;
  /** URL ของ MCP endpoint = resource ที่ token นี้ใช้ได้ */
  resource: string;
  secret: Buffer;
  redirectHosts: string[];
  /** Firebase Web API key (ตัวระบุโปรเจกต์ฝั่ง client) — ใช้ตรวจรหัสผ่านบนหน้ายืนยันเท่านั้น */
  firebaseApiKey: string;
}

/** null = ยังไม่เปิดใช้ (ต้องมี MCP_OAUTH_ENABLED=true, MCP_PUBLIC_URL, MCP_OAUTH_SECRET ≥ 32 ตัวอักษร และ FIREBASE_WEB_API_KEY) — ปิดไว้เป็นค่าเริ่มต้น */
export function oauthConfig(env: NodeJS.ProcessEnv = process.env): OAuthConfig | null {
  if (env.MCP_OAUTH_ENABLED !== 'true') return null;
  const raw = (env.MCP_PUBLIC_URL || '').trim().replace(/\/+$/, '');
  const master = env.MCP_OAUTH_SECRET;
  const firebaseApiKey = (env.FIREBASE_WEB_API_KEY || '').trim();
  if (!raw || !master || master.length < 32 || !firebaseApiKey) return null;
  let origin: string;
  try {
    const u = new URL(raw);
    if (u.protocol !== 'https:' && u.hostname !== 'localhost' && u.hostname !== '127.0.0.1') return null;
    origin = u.origin;
  } catch {
    return null;
  }
  const hosts = (env.MCP_OAUTH_REDIRECT_HOSTS || '')
    .split(/[,\s]+/)
    .map((h) => h.trim().toLowerCase())
    .filter(Boolean);
  return {
    baseUrl: origin,
    resource: `${origin}/api/mcp`,
    // ไม่ใช้ค่าจาก env ตรงๆ เป็นกุญแจเซ็น: เปลี่ยนเวอร์ชัน (v1) เพื่อยกเลิก client/code ทั้งหมดได้
    secret: createHmac('sha256', master).update('iris-crm-mcp-oauth-v1').digest(),
    redirectHosts: hosts.length ? hosts : DEFAULT_REDIRECT_HOSTS,
    firebaseApiKey,
  };
}

export const protectedResourceMetadata = (c: OAuthConfig) => ({
  resource: c.resource,
  authorization_servers: [c.baseUrl],
  scopes_supported: SUPPORTED_SCOPES,
  bearer_methods_supported: ['header'],
  resource_name: 'IRIS CRM',
});

export const authorizationServerMetadata = (c: OAuthConfig) => ({
  issuer: c.baseUrl,
  authorization_endpoint: `${c.baseUrl}/api/oauth/authorize`,
  token_endpoint: `${c.baseUrl}/api/oauth/token`,
  registration_endpoint: `${c.baseUrl}/api/oauth/register`,
  revocation_endpoint: `${c.baseUrl}/api/oauth/revoke`,
  response_types_supported: ['code'],
  grant_types_supported: ['authorization_code', 'refresh_token'],
  code_challenge_methods_supported: ['S256'],
  token_endpoint_auth_methods_supported: ['none'],
  scopes_supported: SUPPORTED_SCOPES,
});

export const resourceMetadataUrl = (c: OAuthConfig) => `${c.baseUrl}/.well-known/oauth-protected-resource/api/mcp`;

// ───────── ข้อความที่เซ็นแล้ว ─────────

const b64 = (b: Buffer | string) => Buffer.from(b).toString('base64url');
export const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

function sign(c: OAuthConfig, kind: string, payload: object): string {
  const body = b64(JSON.stringify(payload));
  const mac = createHmac('sha256', c.secret).update(`${kind}.${body}`).digest();
  return `${body}.${b64(mac)}`;
}

function unsign<T>(c: OAuthConfig, kind: string, token: unknown): T | null {
  if (typeof token !== 'string' || token.length > 4000) return null;
  const [body, mac, extra] = token.split('.');
  if (!body || !mac || extra !== undefined) return null;
  const expected = createHmac('sha256', c.secret).update(`${kind}.${body}`).digest();
  const given = Buffer.from(mac, 'base64url');
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  try {
    return JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as T;
  } catch {
    return null;
  }
}

// ───────── client (dynamic registration แบบไม่เก็บ state) ─────────

export interface OAuthClient {
  /** ชื่อที่ client แจ้งมา — แสดงบนหน้ายืนยัน */
  name: string;
  redirectUris: string[];
  issuedAt: number;
}

export class OAuthError extends Error {
  constructor(
    public code: string,
    message: string,
    public status = 400,
  ) {
    super(message);
  }
}

/**
 * redirect URI ที่ยอมรับ: https ของ host ที่อนุญาตเท่านั้น (ค่าเริ่มต้น claude.ai / claude.com)
 * — ถ้าเปิดรับทุก host ใครก็ลงทะเบียน client แล้วส่งลิงก์ให้ admin กดอนุญาต เพื่อรับ token ไปที่เว็บตัวเองได้
 * http ใช้ได้เฉพาะ localhost/127.0.0.1 และต้องใส่ host นั้นใน MCP_OAUTH_REDIRECT_HOSTS เอง
 */
export function redirectAllowed(c: OAuthConfig, uri: unknown): uri is string {
  if (typeof uri !== 'string' || uri.length > 500) return false;
  let u: URL;
  try {
    u = new URL(uri);
  } catch {
    return false;
  }
  if (u.hash || u.username || u.password) return false;
  const host = u.hostname.toLowerCase();
  if (!c.redirectHosts.includes(host)) return false;
  if (u.protocol === 'https:') return true;
  return u.protocol === 'http:' && (host === 'localhost' || host === '127.0.0.1');
}

export function registerClient(c: OAuthConfig, body: any, now = Date.now()) {
  const uris: unknown = body?.redirect_uris;
  if (!Array.isArray(uris) || !uris.length || uris.length > 5) throw new OAuthError('invalid_redirect_uri', 'redirect_uris must list 1-5 URIs');
  for (const u of uris) {
    if (!redirectAllowed(c, u)) throw new OAuthError('invalid_redirect_uri', 'redirect_uri is not allowed for this server');
  }
  const method = body?.token_endpoint_auth_method;
  if (method !== undefined && method !== 'none') throw new OAuthError('invalid_client_metadata', 'only public clients (token_endpoint_auth_method "none") are supported');
  const name = typeof body?.client_name === 'string' && body.client_name.trim() ? body.client_name.trim().slice(0, 80) : 'MCP client';
  const client: OAuthClient = { name, redirectUris: uris as string[], issuedAt: Math.floor(now / 1000) };
  return {
    client_id: sign(c, 'client', client),
    client_id_issued_at: client.issuedAt,
    client_name: name,
    redirect_uris: client.redirectUris,
    token_endpoint_auth_method: 'none',
    grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'],
  };
}

export function readClient(c: OAuthConfig, clientId: unknown): OAuthClient | null {
  const client = unsign<OAuthClient>(c, 'client', clientId);
  // host ที่เคยอนุญาตอาจถูกถอนออกจากรายการภายหลัง — ตรวจซ้ำทุกครั้ง
  if (!client || !Array.isArray(client.redirectUris) || !client.redirectUris.every((u) => redirectAllowed(c, u))) return null;
  return client;
}

// ───────── คำขอ authorize ─────────

export interface AuthorizeRequest {
  clientId: string;
  client: OAuthClient;
  redirectUri: string;
  state: string | null;
  codeChallenge: string;
  scope: string;
}

const one = (v: unknown) => (typeof v === 'string' ? v : undefined);

/**
 * ตรวจพารามิเตอร์ของ /authorize
 * - client_id / redirect_uri ผิด → โยน OAuthError (ห้าม redirect กลับ เพราะยังเชื่อปลายทางไม่ได้)
 * - อย่างอื่นผิด → คืน { redirectError } ให้ส่งกลับไปที่ redirect_uri
 */
export function parseAuthorize(c: OAuthConfig, q: Record<string, unknown>): { request: AuthorizeRequest } | { redirectError: string } {
  const clientId = one(q.client_id);
  const client = readClient(c, clientId);
  if (!clientId || !client) throw new OAuthError('invalid_client', 'ไม่รู้จัก client นี้ กรุณาเพิ่ม connector ใหม่อีกครั้ง');
  const redirectUri = one(q.redirect_uri) ?? (client.redirectUris.length === 1 ? client.redirectUris[0] : undefined);
  if (!redirectUri || !client.redirectUris.includes(redirectUri)) throw new OAuthError('invalid_request', 'redirect_uri ไม่ตรงกับที่ client ลงทะเบียนไว้');

  const state = one(q.state) ?? null;
  const fail = (error: string, description: string) => ({ redirectError: redirectWith(redirectUri, { error, error_description: description, state }) });

  if (one(q.response_type) !== 'code') return fail('unsupported_response_type', 'response_type must be "code"');
  const challenge = one(q.code_challenge);
  if (!challenge || !/^[A-Za-z0-9_-]{43,128}$/.test(challenge)) return fail('invalid_request', 'code_challenge (PKCE) is required');
  if (one(q.code_challenge_method) !== 'S256') return fail('invalid_request', 'code_challenge_method must be S256');
  if (state && state.length > 500) return fail('invalid_request', 'state is too long');
  const resource = one(q.resource);
  if (resource && resource.replace(/\/+$/, '') !== c.resource) return fail('invalid_target', 'unknown resource');
  const asked = (one(q.scope) ?? '').split(/\s+/).filter(Boolean);
  if (asked.some((s) => !SUPPORTED_SCOPES.includes(s))) return fail('invalid_scope', 'unsupported scope');

  return { request: { clientId, client, redirectUri, state, codeChallenge: challenge, scope: SCOPE_CRM_READ } };
}

export function redirectWith(redirectUri: string, params: Record<string, string | null>): string {
  const u = new URL(redirectUri);
  for (const [k, v] of Object.entries(params)) if (v != null) u.searchParams.set(k, v);
  return u.toString();
}

// ───────── authorization code ─────────

interface CodePayload {
  jti: string;
  uid: string;
  cid: string;
  ru: string;
  cc: string;
  sc: string;
  exp: number;
}

export function issueCode(c: OAuthConfig, r: AuthorizeRequest, userId: string, now = Date.now()): string {
  const payload: CodePayload = {
    jti: randomBytes(12).toString('base64url'),
    uid: userId,
    cid: sha256(r.clientId),
    ru: r.redirectUri,
    cc: r.codeChallenge,
    sc: r.scope,
    exp: Math.floor(now / 1000) + CODE_TTL_S,
  };
  return sign(c, 'code', payload);
}

/** code ใช้ได้ครั้งเดียว: จำ jti ที่ใช้แล้วไว้จนหมดอายุ (ต่อ process — PKCE กันการใช้ซ้ำจากคนอื่นอยู่แล้ว) */
const usedCodes = new Map<string, number>();

export function redeemCode(
  c: OAuthConfig,
  p: { code: unknown; clientId: unknown; redirectUri: unknown; codeVerifier: unknown },
  now = Date.now(),
): { userId: string; scope: string; client: OAuthClient; clientIdHash: string } {
  const bad = (m: string) => new OAuthError('invalid_grant', m);
  const payload = unsign<CodePayload>(c, 'code', p.code);
  const nowS = Math.floor(now / 1000);
  if (!payload || typeof payload.uid !== 'string' || payload.exp < nowS) throw bad('authorization code is invalid or expired');
  const client = readClient(c, p.clientId);
  if (!client || sha256(p.clientId as string) !== payload.cid) throw bad('authorization code was issued to another client');
  if (p.redirectUri !== undefined && p.redirectUri !== payload.ru) throw bad('redirect_uri does not match');
  if (typeof p.codeVerifier !== 'string' || !/^[A-Za-z0-9._~-]{43,128}$/.test(p.codeVerifier)) throw bad('code_verifier is required');
  const challenge = createHash('sha256').update(p.codeVerifier).digest('base64url');
  if (challenge !== payload.cc) throw bad('code_verifier does not match');

  for (const [jti, exp] of usedCodes) if (exp < nowS) usedCodes.delete(jti);
  if (usedCodes.has(payload.jti)) throw bad('authorization code was already used');
  usedCodes.set(payload.jti, payload.exp);

  return { userId: payload.uid, scope: payload.sc, client, clientIdHash: payload.cid };
}

// ───────── token ─────────

/** token แบบสุ่ม (ไม่มีข้อมูลข้างใน) — DB เก็บแค่ sha256 จึงเอาไปใช้ต่อไม่ได้แม้ DB หลุด */
export const newToken = (prefix: 'mcpa' | 'mcpr') => `${prefix}_${randomBytes(32).toString('base64url')}`;
export const looksLikeAccessToken = (s: string | null | undefined): s is string => !!s && /^mcpa_[A-Za-z0-9_-]{40,}$/.test(s);
