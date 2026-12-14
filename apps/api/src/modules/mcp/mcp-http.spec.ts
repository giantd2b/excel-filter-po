import { createHash } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { ValidationPipe, type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { FirebaseAuthGuard } from '../../common/guards/auth.guard';
import { PrismaService } from '../../common/providers/prisma.service';
import { FlowAccountClient } from '../quotations/flowaccount.client';
import { QuotationsService } from '../quotations/quotations.service';
import { McpController } from './mcp.controller';
import { McpConnectionsController, OAuthController, OAuthWellKnownController, PASSWORD_VERIFIER, WELL_KNOWN_PATHS } from './oauth.controller';
import { OAuthTokensService } from './oauth-tokens.service';

/** Prisma ปลอมในหน่วยความจำ — เฉพาะส่วนที่ MCP ใช้ */
function fakePrisma() {
  const tokens: any[] = [];
  const admins: any[] = [
    { id: 'uid-admin', email: 'admin@example.com', name: 'แอดมิน เอ', role: 'ADMIN', isActive: true },
    { id: 'uid-agent', email: 'agent@example.com', name: 'เอเจนต์', role: 'AGENT', isActive: true },
    { id: 'uid-off', email: 'off@example.com', name: 'ปิดแล้ว', role: 'SUPER_ADMIN', isActive: false },
  ];
  const authLogs: any[] = [];
  const match = (row: any, where: any): boolean =>
    Object.entries(where ?? {}).every(([k, v]: [string, any]) => {
      if (k === 'OR') return v.some((w: any) => match(row, w));
      if (v && typeof v === 'object' && !(v instanceof Date)) {
        if ('gt' in v) return row[k] > v.gt;
        if ('in' in v) return v.in.includes(row[k]);
      }
      return row[k] === v;
    });
  return {
    tokens,
    admins,
    authLogs,
    admin: {
      findUnique: async ({ where }: any) => admins.find((a) => a.id === where.id) ?? null,
      findMany: async ({ where }: any) => admins.filter((a) => match(a, where)),
    },
    authLog: { create: async ({ data }: any) => void authLogs.push(data) },
    mcpOAuthToken: {
      create: async ({ data }: any) => {
        const row = { id: `tok-${tokens.length + 1}`, lastUsedAt: null, revokedAt: null, createdAt: new Date(), ...data };
        tokens.push(row);
        return row;
      },
      findFirst: async ({ where }: any) => tokens.find((t) => match(t, where)) ?? null,
      findMany: async ({ where }: any) => tokens.filter((t) => match(t, where)),
      update: async ({ where, data }: any) => Object.assign(tokens.find((t) => t.id === where.id), data),
      updateMany: async ({ where, data }: any) => {
        const rows = tokens.filter((t) => match(t, where));
        rows.forEach((t) => Object.assign(t, data));
        return { count: rows.length };
      },
    },
    customer: {
      findMany: async () => [{ id: 'c1', displayName: 'Somchai', nickname: null, channel: 'Line_IRIS', channelType: 'LINE', phoneClean: '0812345678', tags: [] }],
      findUnique: async () => null,
    },
  };
}

const ENV = { MCP_OAUTH_ENABLED: 'true', MCP_PUBLIC_URL: 'https://crm.example.com', MCP_OAUTH_SECRET: 'test-only-'.repeat(5), FIREBASE_WEB_API_KEY: 'test-web-key' };
const CALLBACK = 'https://claude.ai/api/mcp/auth_callback';
const verifier = 'v'.repeat(64);
const challenge = createHash('sha256').update(verifier).digest('base64url');
const PASSWORDS: Record<string, [string, string]> = {
  'admin@example.com': ['pw-admin', 'uid-admin'],
  'agent@example.com': ['pw-agent', 'uid-agent'],
  'off@example.com': ['pw-off', 'uid-off'],
  'ghost@example.com': ['pw-ghost', 'uid-not-in-crm'],
};

describe('MCP over HTTP', () => {
  let app: INestApplication;
  let base: string;
  let prisma: ReturnType<typeof fakePrisma>;
  const saved: Record<string, string | undefined> = {};

  const form = (path: string, body: Record<string, string>, headers: Record<string, string> = {}) =>
    fetch(base + path, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded', ...headers }, body: new URLSearchParams(body) });
  const json = (path: string, body: unknown, headers: Record<string, string> = {}) =>
    fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...headers }, body: JSON.stringify(body) });
  const rpc = (token: string | null, method: string, params: unknown = {}) =>
    json('/api/mcp', { jsonrpc: '2.0', id: 1, method, params }, token ? { authorization: `Bearer ${token}` } : {});

  async function register() {
    const r = await json('/api/oauth/register', { client_name: 'Claude', redirect_uris: [CALLBACK] });
    expect(r.status).toBe(201);
    return (await r.json()).client_id as string;
  }
  const authParams = (clientId: string) => ({ client_id: clientId, redirect_uri: CALLBACK, response_type: 'code', code_challenge: challenge, code_challenge_method: 'S256', state: 'st-1', scope: 'crm:read' });
  const login = (clientId: string, email: string, password: string, ip = '10.0.0.1') =>
    form('/api/oauth/authorize', { ...authParams(clientId), action: 'allow', email, password }, { 'x-forwarded-for': ip });
  async function connectAs(email: string) {
    const clientId = await register();
    const r = await login(clientId, email, PASSWORDS[email][0]);
    expect(r.status).toBe(303);
    const code = new URL(r.headers.get('location')!).searchParams.get('code')!;
    const t = await form('/api/oauth/token', { grant_type: 'authorization_code', code, client_id: clientId, redirect_uri: CALLBACK, code_verifier: verifier });
    expect(t.status).toBe(200);
    return { clientId, code, ...((await t.json()) as { access_token: string; refresh_token: string; expires_in: number }) };
  }

  beforeAll(async () => {
    for (const [k, v] of Object.entries(ENV)) {
      saved[k] = process.env[k];
      process.env[k] = v;
    }
    prisma = fakePrisma();
    const mod = await Test.createTestingModule({
      controllers: [McpController, OAuthController, OAuthWellKnownController, McpConnectionsController],
      providers: [
        OAuthTokensService,
        { provide: PrismaService, useValue: prisma },
        { provide: QuotationsService, useValue: { getPipeline: async () => ({ data: [], updatedAt: 0 }) } },
        { provide: FlowAccountClient, useValue: { getQuotation: async () => null } },
        { provide: PASSWORD_VERIFIER, useValue: async (email: string, password: string) => (PASSWORDS[email]?.[0] === password ? PASSWORDS[email][1] : null) },
      ],
    })
      .overrideGuard(FirebaseAuthGuard)
      .useValue({ canActivate: () => false })
      .compile();
    app = mod.createNestApplication();
    // เหมือน main.ts
    app.setGlobalPrefix('api', { exclude: WELL_KNOWN_PATHS });
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
    await app.listen(0, '127.0.0.1');
    base = `http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    await app.close();
    for (const k of Object.keys(ENV)) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  });

  it('serves discovery metadata at the origin root', async () => {
    for (const p of ['/.well-known/oauth-protected-resource', '/.well-known/oauth-protected-resource/api/mcp']) {
      const r = await fetch(base + p);
      expect(r.status).toBe(200);
      expect(await r.json()).toMatchObject({ resource: 'https://crm.example.com/api/mcp', authorization_servers: ['https://crm.example.com'], bearer_methods_supported: ['header'] });
    }
    const as = await (await fetch(`${base}/.well-known/oauth-authorization-server`)).json();
    expect(as).toMatchObject({ token_endpoint: 'https://crm.example.com/api/oauth/token', code_challenge_methods_supported: ['S256'], token_endpoint_auth_methods_supported: ['none'] });
  });

  it('rejects calls without a valid bearer token and points at the metadata', async () => {
    const r = await rpc(null, 'tools/list');
    expect(r.status).toBe(401);
    expect(r.headers.get('www-authenticate')).toBe('Bearer resource_metadata="https://crm.example.com/.well-known/oauth-protected-resource/api/mcp"');
    expect((await rpc('mcpa_' + 'x'.repeat(43), 'tools/list')).status).toBe(401);
  });

  it('never accepts a token from the URL or the body', async () => {
    const { access_token } = await connectAs('admin@example.com');
    const body = { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {}, access_token };
    expect((await json(`/api/mcp?access_token=${access_token}&token=${access_token}`, body)).status).toBe(401);
  });

  it('only registers clients that redirect to an allowed host', async () => {
    const r = await json('/api/oauth/register', { client_name: 'Evil', redirect_uris: ['https://evil.example.com/cb'] });
    expect(r.status).toBe(400);
    expect((await r.json()).error).toBe('invalid_redirect_uri');
  });

  it('shows a locked-down consent page and requires PKCE S256', async () => {
    const clientId = await register();
    const page = await fetch(`${base}/api/oauth/authorize?${new URLSearchParams(authParams(clientId))}`);
    expect(page.status).toBe(200);
    expect(page.headers.get('content-security-policy')).toContain("default-src 'none'");
    expect(page.headers.get('x-frame-options')).toBe('DENY');
    expect(page.headers.get('cache-control')).toBe('no-store');
    expect(await page.text()).toContain('IRIS CRM');
    const { code_challenge: _c, ...noPkce } = authParams(clientId);
    const r = await fetch(`${base}/api/oauth/authorize?${new URLSearchParams(noPkce)}`, { redirect: 'manual' });
    expect(r.status).toBe(302);
    expect(new URL(r.headers.get('location')!).searchParams.get('error')).toBe('invalid_request');
    const plain = await fetch(`${base}/api/oauth/authorize?${new URLSearchParams({ ...authParams(clientId), code_challenge_method: 'plain' })}`, { redirect: 'manual' });
    expect(new URL(plain.headers.get('location')!).searchParams.get('error')).toBe('invalid_request');
  });

  it('refuses wrong passwords, agents, deactivated admins and accounts unknown to the CRM', async () => {
    const clientId = await register();
    const wrong = await login(clientId, 'admin@example.com', 'nope');
    expect(wrong.status).toBe(401);
    expect(await wrong.text()).not.toContain('nope');
    for (const email of ['agent@example.com', 'off@example.com', 'ghost@example.com']) {
      const r = await login(clientId, email, PASSWORDS[email][0]);
      expect(r.status).toBe(403);
      expect(r.headers.get('location')).toBeNull();
    }
    expect(prisma.authLogs.filter((l) => l.action === 'mcp_connect_denied').map((l) => l.adminId).sort()).toEqual(['uid-agent', 'uid-off']);
    expect(prisma.admins.find((a) => a.id === 'uid-not-in-crm')).toBeUndefined(); // ไม่สร้างบัญชีใหม่จากหน้านี้
    const deny = await form('/api/oauth/authorize', { ...authParams(clientId), action: 'deny' });
    expect(new URL(deny.headers.get('location')!).searchParams.get('error')).toBe('access_denied');
  });

  it('slows down password guessing', async () => {
    const clientId = await register();
    PASSWORDS['guessed@example.com'] = ['pw-right', 'uid-admin'];
    for (let i = 0; i < 8; i++) expect((await login(clientId, 'guessed@example.com', `guess-${i}`, '10.9.9.9')).status).toBe(401);
    expect((await login(clientId, 'guessed@example.com', 'pw-right', '10.9.9.9')).status).toBe(429);
    // เปลี่ยน IP ก็ยังถูกพัก (นับต่ออีเมลด้วย) และ IP เดิมลองอีเมลอื่นก็ถูกพัก
    expect((await login(clientId, 'guessed@example.com', 'pw-right', '10.8.8.8')).status).toBe(429);
    expect((await login(clientId, 'agent@example.com', 'pw-agent', '10.9.9.9')).status).toBe(429);
  });

  it('runs the whole flow: login → code → tokens (stored hashed) → tool call → refresh → revoke', async () => {
    prisma.admins.push({ id: 'uid-owner', email: 'owner@example.com', name: 'เจ้าของ', role: 'SUPER_ADMIN', isActive: true });
    PASSWORDS['owner@example.com'] = ['pw-owner', 'uid-owner'];
    const { clientId, code, access_token, refresh_token, expires_in } = await connectAs('owner@example.com');
    expect(expires_in).toBe(3600);
    expect(access_token).toMatch(/^mcpa_/);

    // DB ไม่มี token ตัวจริง มีแต่ hash
    const stored = JSON.stringify(prisma.tokens);
    expect(stored).not.toContain(access_token);
    expect(stored).not.toContain(refresh_token);
    expect(prisma.tokens.at(-1)).toMatchObject({ adminId: 'uid-owner', clientName: 'Claude', scope: 'crm:read', accessHash: createHash('sha256').update(access_token).digest('hex') });

    // code ใช้ซ้ำไม่ได้ และ verifier ผิดใช้ไม่ได้
    const again = await form('/api/oauth/token', { grant_type: 'authorization_code', code, client_id: clientId, redirect_uri: CALLBACK, code_verifier: verifier });
    expect(again.status).toBe(400);

    const init = await rpc(access_token, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } });
    expect(init.status).toBe(200);
    expect((await init.json()).result.serverInfo.name).toBe('iris-crm');
    const tools = await (await rpc(access_token, 'tools/list')).json();
    expect(tools.result.tools).toHaveLength(9);
    const who = await (await rpc(access_token, 'tools/call', { name: 'whoami', arguments: {} })).json();
    expect(JSON.parse(who.result.content[0].text)).toEqual({ name: 'เจ้าของ', role: 'SUPER_ADMIN', access: 'read-only' });
    const found = await (await rpc(access_token, 'tools/call', { name: 'search_customers', arguments: {} })).json();
    expect(JSON.parse(found.result.content[0].text).customers[0]).toMatchObject({ id: 'c1', phone: 'xxx-xxx-5678' });
    expect((await fetch(`${base}/api/mcp`, { headers: { authorization: `Bearer ${access_token}` } })).status).toBe(405);

    // refresh หมุน token: ตัวเก่าทั้งคู่ใช้ไม่ได้อีก
    const refreshed = await form('/api/oauth/token', { grant_type: 'refresh_token', refresh_token, client_id: clientId });
    expect(refreshed.status).toBe(200);
    const next = (await refreshed.json()) as { access_token: string; refresh_token: string };
    expect((await rpc(access_token, 'tools/list')).status).toBe(401);
    expect((await form('/api/oauth/token', { grant_type: 'refresh_token', refresh_token, client_id: clientId })).status).toBe(400);
    expect((await rpc(next.access_token, 'tools/list')).status).toBe(200);

    // ลดระดับเป็น AGENT → token ใช้ไม่ได้ทันที; คืนสิทธิ์แล้วใช้ได้อีก
    const owner = prisma.admins.find((a) => a.id === 'uid-owner');
    owner.role = 'AGENT';
    expect((await rpc(next.access_token, 'tools/list')).status).toBe(401);
    expect((await form('/api/oauth/token', { grant_type: 'refresh_token', refresh_token: next.refresh_token, client_id: clientId })).status).toBe(400);
    owner.role = 'SUPER_ADMIN';
    owner.isActive = false;
    expect((await rpc(next.access_token, 'tools/list')).status).toBe(401);
    owner.isActive = true;
    expect((await rpc(next.access_token, 'tools/list')).status).toBe(200);

    expect((await form('/api/oauth/revoke', { token: next.refresh_token })).status).toBe(200);
    expect((await rpc(next.access_token, 'tools/list')).status).toBe(401);
  });

  it('keeps the connections list behind the normal app login', async () => {
    expect((await fetch(`${base}/api/mcp-connections`)).status).toBe(403);
  });

  it('is switched off (404) until every setting is present', async () => {
    const key = process.env.MCP_OAUTH_SECRET;
    delete process.env.MCP_OAUTH_SECRET;
    try {
      expect((await rpc(null, 'tools/list')).status).toBe(404);
      expect((await fetch(`${base}/.well-known/oauth-authorization-server`)).status).toBe(404);
      expect((await json('/api/oauth/register', { redirect_uris: [CALLBACK] })).status).toBe(404);
      expect((await fetch(`${base}/api/oauth/authorize`)).status).toBe(404);
    } finally {
      process.env.MCP_OAUTH_SECRET = key;
    }
  });
});
