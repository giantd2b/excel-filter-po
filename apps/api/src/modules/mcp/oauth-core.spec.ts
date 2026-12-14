import { createHash } from 'node:crypto';
import {
  OAuthError,
  authorizationServerMetadata,
  issueCode,
  looksLikeAccessToken,
  newToken,
  oauthConfig,
  parseAuthorize,
  protectedResourceMetadata,
  readClient,
  redeemCode,
  redirectAllowed,
  registerClient,
} from './oauth-core';

const ENV = { MCP_OAUTH_ENABLED: 'true', MCP_PUBLIC_URL: 'https://crm.example.com/', MCP_OAUTH_SECRET: 's'.repeat(40), FIREBASE_WEB_API_KEY: 'web-key' } as NodeJS.ProcessEnv;
const CALLBACK = 'https://claude.ai/api/mcp/auth_callback';
const verifier = 'v'.repeat(64);
const challenge = createHash('sha256').update(verifier).digest('base64url');

describe('oauthConfig', () => {
  it('is off unless explicitly enabled with a public https URL and a real secret', () => {
    expect(oauthConfig({ ...ENV, MCP_OAUTH_ENABLED: undefined })).toBeNull();
    expect(oauthConfig({ ...ENV, MCP_OAUTH_ENABLED: '1' })).toBeNull();
    expect(oauthConfig({ ...ENV, MCP_PUBLIC_URL: '' })).toBeNull();
    expect(oauthConfig({ ...ENV, MCP_PUBLIC_URL: 'http://crm.example.com' })).toBeNull();
    expect(oauthConfig({ ...ENV, MCP_PUBLIC_URL: 'not a url' })).toBeNull();
    expect(oauthConfig({ ...ENV, MCP_OAUTH_SECRET: 'short' })).toBeNull();
    expect(oauthConfig({ ...ENV, MCP_OAUTH_SECRET: undefined })).toBeNull();
  });

  it('derives issuer, resource and a signing key that is not the app JWT secret', () => {
    const c = oauthConfig(ENV)!;
    expect(c.baseUrl).toBe('https://crm.example.com');
    expect(c.resource).toBe('https://crm.example.com/api/mcp');
    expect(c.redirectHosts).toEqual(['claude.ai', 'claude.com']);
    expect(c.secret.toString()).not.toContain(ENV.MCP_OAUTH_SECRET!);
    expect(oauthConfig({ ...ENV, MCP_OAUTH_REDIRECT_HOSTS: 'Localhost, claude.ai' })!.redirectHosts).toEqual(['localhost', 'claude.ai']);
  });

  it('publishes metadata that requires PKCE S256 and public clients only', () => {
    const c = oauthConfig(ENV)!;
    expect(protectedResourceMetadata(c)).toMatchObject({ resource: c.resource, authorization_servers: [c.baseUrl], scopes_supported: ['crm:read'] });
    expect(authorizationServerMetadata(c)).toMatchObject({
      issuer: c.baseUrl,
      authorization_endpoint: 'https://crm.example.com/api/oauth/authorize',
      token_endpoint: 'https://crm.example.com/api/oauth/token',
      registration_endpoint: 'https://crm.example.com/api/oauth/register',
      code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: ['none'],
    });
  });
});

describe('client registration', () => {
  const c = oauthConfig(ENV)!;

  it('only accepts https redirects on allowed hosts', () => {
    expect(redirectAllowed(c, CALLBACK)).toBe(true);
    expect(redirectAllowed(c, 'https://claude.com/cb')).toBe(true);
    expect(redirectAllowed(c, 'https://evil.example/cb')).toBe(false);
    expect(redirectAllowed(c, 'https://claude.ai.evil.example/cb')).toBe(false);
    expect(redirectAllowed(c, 'http://claude.ai/cb')).toBe(false);
    expect(redirectAllowed(c, 'https://user:pw@claude.ai/cb')).toBe(false);
    expect(redirectAllowed(c, 'https://claude.ai/cb#frag')).toBe(false);
    expect(redirectAllowed(c, 'http://localhost:3000/cb')).toBe(false);
    expect(redirectAllowed(c, 'javascript:alert(1)')).toBe(false);
    expect(redirectAllowed(c, 42)).toBe(false);
  });

  it('issues a signed client id that cannot be forged or altered', () => {
    const reg = registerClient(c, { client_name: 'Claude', redirect_uris: [CALLBACK] });
    expect(readClient(c, reg.client_id)).toMatchObject({ name: 'Claude', redirectUris: [CALLBACK] });
    expect(readClient(c, reg.client_id + 'x')).toBeNull();
    expect(readClient(c, 'made.up')).toBeNull();
    const other = oauthConfig({ ...ENV, MCP_OAUTH_SECRET: 't'.repeat(40) })!;
    expect(readClient(other, reg.client_id)).toBeNull();
  });

  it('rejects bad registrations', () => {
    expect(() => registerClient(c, {})).toThrow(OAuthError);
    expect(() => registerClient(c, { redirect_uris: ['https://evil.example/cb'] })).toThrow(OAuthError);
    expect(() => registerClient(c, { redirect_uris: [CALLBACK], token_endpoint_auth_method: 'client_secret_basic' })).toThrow(OAuthError);
  });
});

describe('authorize + code', () => {
  const c = oauthConfig(ENV)!;
  const clientId = registerClient(c, { client_name: 'Claude', redirect_uris: [CALLBACK] }).client_id;
  const base = { client_id: clientId, redirect_uri: CALLBACK, response_type: 'code', code_challenge: challenge, code_challenge_method: 'S256', state: 'st' };
  const request = () => {
    const p = parseAuthorize(c, base);
    if (!('request' in p)) throw new Error('expected a request');
    return p.request;
  };

  it('never redirects when the client or redirect_uri is not trusted', () => {
    expect(() => parseAuthorize(c, { ...base, client_id: 'nope' })).toThrow(OAuthError);
    expect(() => parseAuthorize(c, { ...base, redirect_uri: 'https://claude.ai/other' })).toThrow(OAuthError);
  });

  it('requires PKCE S256, a known resource and a supported scope', () => {
    const err = (q: Record<string, unknown>) => {
      const p = parseAuthorize(c, q);
      return 'redirectError' in p ? new URL(p.redirectError).searchParams.get('error') : null;
    };
    expect(err({ ...base, code_challenge: undefined })).toBe('invalid_request');
    expect(err({ ...base, code_challenge_method: 'plain' })).toBe('invalid_request');
    expect(err({ ...base, response_type: 'token' })).toBe('unsupported_response_type');
    expect(err({ ...base, resource: 'https://other.example/api/mcp' })).toBe('invalid_target');
    expect(err({ ...base, scope: 'crm:write' })).toBe('invalid_scope');
    expect(err({ ...base, resource: 'https://crm.example.com/api/mcp', scope: 'crm:read' })).toBeNull();
  });

  it('redeems a code once, only with the matching verifier, client and redirect', () => {
    const args = (code: string) => ({ code, clientId, redirectUri: CALLBACK, codeVerifier: verifier });
    const code = issueCode(c, request(), 'user-1');
    expect(() => redeemCode(c, { ...args(code), codeVerifier: 'w'.repeat(64) })).toThrow(/code_verifier/);
    expect(() => redeemCode(c, { ...args(code), redirectUri: 'https://claude.ai/other' })).toThrow(/redirect_uri/);
    const otherClient = registerClient(c, { client_name: 'Other', redirect_uris: [CALLBACK] }, Date.now() + 5000).client_id;
    expect(() => redeemCode(c, { ...args(code), clientId: otherClient })).toThrow(/another client/);
    expect(redeemCode(c, args(code))).toMatchObject({ userId: 'user-1', scope: 'crm:read' });
    expect(() => redeemCode(c, args(code))).toThrow(/already used/);
  });

  it('rejects expired and tampered codes', () => {
    const old = issueCode(c, request(), 'user-1', Date.now() - 10 * 60_000);
    expect(() => redeemCode(c, { code: old, clientId, redirectUri: CALLBACK, codeVerifier: verifier })).toThrow(/invalid or expired/);
    const code = issueCode(c, request(), 'user-1');
    // แก้เนื้อหา (payload) และแก้ลายเซ็น — ต้องถูกปฏิเสธทั้งคู่
    const flip = (ch: string) => (ch === 'A' ? 'B' : 'A');
    const [body, mac] = code.split('.');
    for (const forged of [`${flip(body[0])}${body.slice(1)}.${mac}`, `${body}.${flip(mac[0])}${mac.slice(1)}`]) {
      expect(() => redeemCode(c, { code: forged, clientId, redirectUri: CALLBACK, codeVerifier: verifier })).toThrow(/invalid or expired/);
    }
    // client id ใช้เป็น code ไม่ได้ (เซ็นคนละชนิด)
    expect(() => redeemCode(c, { code: clientId, clientId, redirectUri: CALLBACK, codeVerifier: verifier })).toThrow(/invalid or expired/);
  });
});

describe('tokens', () => {
  it('are random and recognisable by prefix only', () => {
    const a = newToken('mcpa');
    expect(a).not.toBe(newToken('mcpa'));
    expect(looksLikeAccessToken(a)).toBe(true);
    expect(looksLikeAccessToken(newToken('mcpr'))).toBe(false);
    expect(looksLikeAccessToken('eyJhbGciOiJIUzI1NiJ9.e30.sig')).toBe(false);
    expect(looksLikeAccessToken(null)).toBe(false);
  });
});
