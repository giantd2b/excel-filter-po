import { Body, Controller, Delete, Get, HttpCode, Inject, NotFoundException, Optional, Param, Post, Query, Req, Res, UseGuards } from '@nestjs/common';
import type { Request, Response } from 'express';
import { FirebaseAuthGuard } from '../../common/guards/auth.guard';
import { PrismaService } from '../../common/providers/prisma.service';
import { verifyFirebasePassword, type PasswordVerifier } from './firebase-login';
import {
  OAuthError,
  authorizationServerMetadata,
  issueCode,
  oauthConfig,
  parseAuthorize,
  protectedResourceMetadata,
  readClient,
  redeemCode,
  redirectWith,
  registerClient,
  sha256,
  type AuthorizeRequest,
  type OAuthConfig,
} from './oauth-core';
import { consentPage, errorPage } from './oauth-page';
import { OAuthTokensService, mayUseMcp } from './oauth-tokens.service';

/** เส้นทางที่ต้องอยู่นอก prefix /api — client ของ MCP มองหาที่ราก origin ตาม RFC 9728 / RFC 8414 */
export const WELL_KNOWN_PATHS = [
  '.well-known/oauth-protected-resource',
  '.well-known/oauth-protected-resource/api/mcp',
  '.well-known/oauth-authorization-server',
];

/** token สำหรับแทนที่ตัวตรวจรหัสผ่านในเทสต์ */
export const PASSWORD_VERIFIER = 'MCP_PASSWORD_VERIFIER';

/** กันเดารหัสผ่านผ่านหน้ายืนยัน: ผิดเกิน 8 ครั้งใน 15 นาที (ต่อ IP หรือต่ออีเมล) ต้องรอ */
export class LoginLimiter {
  private fails = new Map<string, number[]>();
  constructor(
    private max = 8,
    private windowMs = 15 * 60_000,
  ) {}

  private recent(key: string, now: number) {
    const list = (this.fails.get(key) ?? []).filter((t) => now - t < this.windowMs);
    if (list.length) this.fails.set(key, list);
    else this.fails.delete(key);
    return list;
  }
  blocked(keys: string[], now = Date.now()) {
    return keys.some((k) => this.recent(k, now).length >= this.max);
  }
  fail(keys: string[], now = Date.now()) {
    for (const k of keys) this.fails.set(k, [...this.recent(k, now), now]);
    if (this.fails.size > 5000) this.fails.clear();
  }
  clear(key: string) {
    this.fails.delete(key);
  }
}

function config(): OAuthConfig {
  const c = oauthConfig();
  if (!c) throw new NotFoundException();
  return c;
}

const clientIp = (req: Request) => String(req.headers['x-forwarded-for'] ?? '').split(',')[0].trim() || req.ip || 'unknown';

function sendPage(res: Response, status: number, html: string, formTarget?: string) {
  // form-action ต้องรวม origin ปลายทาง เพราะ browser ตรวจ redirect หลัง submit ด้วย
  const formAction = formTarget ? `'self' ${new URL(formTarget).origin}` : `'none'`;
  res
    .status(status)
    .setHeader('Content-Type', 'text/html; charset=utf-8')
    .setHeader('Cache-Control', 'no-store')
    .setHeader('X-Frame-Options', 'DENY')
    .setHeader('X-Content-Type-Options', 'nosniff')
    .setHeader('Referrer-Policy', 'no-referrer')
    .setHeader('Content-Security-Policy', `default-src 'none'; style-src 'unsafe-inline'; form-action ${formAction}; frame-ancestors 'none'; base-uri 'none'`)
    .send(html);
}

function sendOAuthError(res: Response, e: unknown) {
  res.setHeader('Cache-Control', 'no-store');
  if (e instanceof OAuthError) return res.status(e.status).json({ error: e.code, error_description: e.message });
  console.error('[mcp-oauth] request failed:', (e as any)?.message ?? e);
  return res.status(500).json({ error: 'server_error' });
}

/** metadata ให้ client ค้นหาวิธีเข้าสู่ระบบเอง (ไม่มีข้อมูลลับ) */
@Controller()
export class OAuthWellKnownController {
  @Get(['.well-known/oauth-protected-resource', '.well-known/oauth-protected-resource/api/mcp'])
  resource() {
    return protectedResourceMetadata(config());
  }

  @Get('.well-known/oauth-authorization-server')
  server() {
    return authorizationServerMetadata(config());
  }
}

/**
 * OAuth ของ MCP: ลงทะเบียน client → หน้ายืนยัน (เข้าสู่ระบบด้วยบัญชี IRIS CRM) → แลก code เป็น token
 * ปิดทั้งชุด (404) จนกว่าจะตั้ง env ครบ (ดู oauthConfig)
 */
@Controller('oauth')
export class OAuthController {
  private limiter = new LoginLimiter();
  private readonly verifyPassword: PasswordVerifier;

  constructor(
    private readonly prisma: PrismaService,
    private readonly tokens: OAuthTokensService,
    @Optional() @Inject(PASSWORD_VERIFIER) verifier?: PasswordVerifier,
  ) {
    this.verifyPassword = verifier ?? verifyFirebasePassword;
  }

  private audit(adminId: string, email: string, action: string, req: Request) {
    void this.prisma.authLog
      .create({ data: { adminId, email, action, ip: clientIp(req), userAgent: String(req.headers['user-agent'] ?? '').slice(0, 300) || null, platform: 'mcp' } })
      .catch(() => undefined);
  }

  @Post('register')
  register(@Body() body: any, @Res() res: Response) {
    try {
      const c = config();
      res.setHeader('Cache-Control', 'no-store');
      return res.status(201).json(registerClient(c, body));
    } catch (e) {
      if (e instanceof NotFoundException) throw e;
      return sendOAuthError(res, e);
    }
  }

  @Get('authorize')
  authorizePage(@Query() q: Record<string, unknown>, @Res() res: Response) {
    const c = config();
    try {
      const parsed = parseAuthorize(c, q);
      if ('redirectError' in parsed) return res.redirect(302, parsed.redirectError);
      return sendPage(res, 200, consentPage(parsed.request), parsed.request.redirectUri);
    } catch (e) {
      return sendPage(res, 400, errorPage(e instanceof OAuthError ? e.message : 'คำขอไม่ถูกต้อง'));
    }
  }

  @Post('authorize')
  async authorizeSubmit(@Body() body: Record<string, unknown>, @Req() req: Request, @Res() res: Response) {
    const c = config();
    let request: AuthorizeRequest;
    try {
      const parsed = parseAuthorize(c, body ?? {});
      if ('redirectError' in parsed) return res.redirect(303, parsed.redirectError);
      request = parsed.request;
    } catch (e) {
      return sendPage(res, 400, errorPage(e instanceof OAuthError ? e.message : 'คำขอไม่ถูกต้อง'));
    }

    if (body.action !== 'allow') {
      return res.redirect(303, redirectWith(request.redirectUri, { error: 'access_denied', error_description: 'user denied the request', state: request.state }));
    }

    const email = typeof body.email === 'string' ? body.email.trim().toLowerCase().slice(0, 200) : '';
    const password = typeof body.password === 'string' ? body.password : '';
    const again = (status: number, error: string) => sendPage(res, status, consentPage(request, { error, email }), request.redirectUri);
    if (!email || !password || password.length > 500) return again(400, 'กรุณากรอกอีเมลและรหัสผ่าน');

    const keys = [`ip:${clientIp(req)}`, `email:${email}`];
    if (this.limiter.blocked(keys)) return again(429, 'ลองผิดหลายครั้งเกินไป กรุณารอ 15 นาทีแล้วลองใหม่');

    let uid: string | null;
    try {
      uid = await this.verifyPassword(email, password, c.firebaseApiKey);
    } catch (e: any) {
      console.error('[mcp-oauth] sign-in check failed:', e?.message ?? e);
      return again(503, 'ระบบยืนยันตัวตนขัดข้องชั่วคราว กรุณาลองใหม่อีกครั้ง');
    }
    if (!uid) {
      this.limiter.fail(keys);
      return again(401, 'อีเมลหรือรหัสผ่านไม่ถูกต้อง หรือบัญชีถูกปิดใช้งาน');
    }
    this.limiter.clear(keys[1]);

    // ต้องเป็นแอดมินที่มีอยู่แล้วในระบบ (ไม่สร้างบัญชีใหม่จากหน้านี้) ยังใช้งานอยู่ และเป็น Admin / Super Admin
    const admin = await this.prisma.admin.findUnique({ where: { id: uid }, select: { id: true, email: true, isActive: true, role: true } });
    if (!admin || !mayUseMcp(admin)) {
      if (admin) this.audit(admin.id, admin.email, 'mcp_connect_denied', req);
      return again(403, 'บัญชีนี้ไม่มีสิทธิ์เชื่อมต่อ — ใช้ได้เฉพาะบัญชีระดับ Admin หรือ Super Admin ที่ยังเปิดใช้งาน');
    }

    this.audit(admin.id, admin.email, 'mcp_connect', req);
    return res.redirect(303, redirectWith(request.redirectUri, { code: issueCode(c, request, admin.id), state: request.state }));
  }

  @Post('token')
  @HttpCode(200)
  async token(@Body() body: Record<string, unknown>, @Res() res: Response) {
    const c = config();
    try {
      const b = body ?? {};
      let out;
      if (b.grant_type === 'authorization_code') {
        const grant = redeemCode(c, { code: b.code, clientId: b.client_id, redirectUri: b.redirect_uri, codeVerifier: b.code_verifier });
        out = await this.tokens.issue({ adminId: grant.userId, clientName: grant.client.name, clientIdHash: grant.clientIdHash, scope: grant.scope });
      } else if (b.grant_type === 'refresh_token') {
        if (typeof b.client_id !== 'string' || !readClient(c, b.client_id)) throw new OAuthError('invalid_client', 'unknown client', 401);
        out = await this.tokens.refresh({ refreshToken: b.refresh_token, clientIdHash: sha256(b.client_id) });
      } else {
        throw new OAuthError('unsupported_grant_type', 'grant_type must be authorization_code or refresh_token');
      }
      res.setHeader('Cache-Control', 'no-store').setHeader('Pragma', 'no-cache');
      return res.status(200).json(out);
    } catch (e) {
      return sendOAuthError(res, e);
    }
  }

  @Post('revoke')
  @HttpCode(200)
  async revoke(@Body() body: Record<string, unknown>) {
    config();
    await this.tokens.revokeToken(body?.token);
    return {};
  }
}

/** ดู/ยกเลิกการเชื่อมต่อ MCP ของตัวเอง (Super Admin เห็นและยกเลิกของทุกคนได้) — ใช้ login ปกติของแอป */
@Controller('mcp-connections')
@UseGuards(FirebaseAuthGuard)
export class McpConnectionsController {
  constructor(
    private readonly tokens: OAuthTokensService,
    private readonly prisma: PrismaService,
  ) {}

  @Get()
  async list(@Req() req: any) {
    config();
    return { connections: await this.tokens.list(req.admin.role === 'SUPER_ADMIN' ? null : req.admin.id) };
  }

  @Delete(':id')
  async revoke(@Param('id') id: string, @Req() req: any) {
    config();
    if (!(await this.tokens.revokeConnection(id, req.admin.role === 'SUPER_ADMIN' ? null : req.admin.id))) throw new NotFoundException('ไม่พบการเชื่อมต่อ');
    void this.prisma.authLog.create({ data: { adminId: req.admin.id, email: req.admin.email, action: 'mcp_revoke', platform: 'mcp' } }).catch(() => undefined);
    return { success: true };
  }
}
