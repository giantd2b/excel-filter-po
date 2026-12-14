import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../common/providers/prisma.service';
import { ACCESS_TTL_S, OAuthError, REFRESH_TTL_S, newToken, sha256 } from './oauth-core';

/** ผู้เรียก MCP ที่ผ่านการยืนยันแล้ว */
export interface McpAuth {
  adminId: string;
  name: string;
  /** role ปัจจุบันของบัญชี (อ่านจาก DB ทุก request ไม่ใช่ค่าตอนเชื่อมต่อ) */
  role: string;
  scopes: string[];
  connectionId: string;
}

export interface TokenPair {
  access_token: string;
  token_type: 'Bearer';
  expires_in: number;
  refresh_token: string;
  scope: string;
}

export interface McpConnection {
  id: string;
  adminId: string;
  adminName: string;
  clientName: string;
  scope: string;
  createdAt: Date;
  lastUsedAt: Date | null;
  expiresAt: Date;
}

export const MCP_ROLES = ['ADMIN', 'SUPER_ADMIN'];

/** บัญชีที่เชื่อมต่อ MCP ได้: ยังใช้งานอยู่ และเป็น ADMIN / SUPER_ADMIN (AGENT เชื่อมต่อไม่ได้) */
export const mayUseMcp = (a: { isActive: boolean; role: string } | null | undefined): boolean => !!a && a.isActive && MCP_ROLES.includes(a.role);

const pair = (access: string, refresh: string, scope: string): TokenPair => ({
  access_token: access,
  token_type: 'Bearer',
  expires_in: ACCESS_TTL_S,
  refresh_token: refresh,
  scope,
});
const inSeconds = (s: number) => new Date(Date.now() + s * 1000);

/**
 * token ของ MCP (ตาราง mcp_oauth_tokens)
 * 1 แถว = 1 การเชื่อมต่อ: access token อายุ 1 ชม., refresh token อายุ 60 วันและหมุนทุกครั้งที่ใช้
 * เก็บเฉพาะ sha256 ของ token; ยกเลิก = ตั้ง revokedAt
 * บัญชีที่ถูกปิด หรือถูกลดระดับเป็น AGENT ใช้ token ไม่ได้ทันที (ตรวจกับ DB ทุกครั้ง)
 */
@Injectable()
export class OAuthTokensService {
  constructor(private readonly prisma: PrismaService) {}

  private admin(id: string) {
    return this.prisma.admin.findUnique({ where: { id }, select: { name: true, isActive: true, role: true } });
  }

  async issue(p: { adminId: string; clientName: string; clientIdHash: string; scope: string }): Promise<TokenPair> {
    if (!mayUseMcp(await this.admin(p.adminId))) throw new OAuthError('invalid_grant', 'account is not allowed to use this connector');
    const access = newToken('mcpa');
    const refresh = newToken('mcpr');
    await this.prisma.mcpOAuthToken.create({
      data: {
        adminId: p.adminId,
        clientName: p.clientName,
        clientIdHash: p.clientIdHash,
        scope: p.scope,
        accessHash: sha256(access),
        accessExpiresAt: inSeconds(ACCESS_TTL_S),
        refreshHash: sha256(refresh),
        refreshExpiresAt: inSeconds(REFRESH_TTL_S),
      },
    });
    return pair(access, refresh, p.scope);
  }

  /** แลก refresh token เป็นคู่ใหม่ (ตัวเก่าใช้ซ้ำไม่ได้) — updateMany ที่มีเงื่อนไข hash เดิมกันการแลกพร้อมกันสองครั้ง */
  async refresh(p: { refreshToken: unknown; clientIdHash: string }): Promise<TokenPair> {
    const bad = () => new OAuthError('invalid_grant', 'refresh token is invalid, expired or revoked');
    if (typeof p.refreshToken !== 'string' || !p.refreshToken) throw new OAuthError('invalid_grant', 'refresh_token is required');
    const oldHash = sha256(p.refreshToken);
    const row = await this.prisma.mcpOAuthToken.findFirst({
      where: { refreshHash: oldHash, clientIdHash: p.clientIdHash, revokedAt: null, refreshExpiresAt: { gt: new Date() } },
      select: { id: true, adminId: true, scope: true },
    });
    if (!row) throw bad();
    if (!mayUseMcp(await this.admin(row.adminId))) throw bad();

    const access = newToken('mcpa');
    const refresh = newToken('mcpr');
    const { count } = await this.prisma.mcpOAuthToken.updateMany({
      where: { id: row.id, refreshHash: oldHash, revokedAt: null },
      data: {
        accessHash: sha256(access),
        accessExpiresAt: inSeconds(ACCESS_TTL_S),
        refreshHash: sha256(refresh),
        refreshExpiresAt: inSeconds(REFRESH_TTL_S),
        lastUsedAt: new Date(),
      },
    });
    if (count !== 1) throw bad();
    return pair(access, refresh, row.scope);
  }

  async verifyAccess(token: string): Promise<McpAuth | null> {
    const row = await this.prisma.mcpOAuthToken.findFirst({
      where: { accessHash: sha256(token), revokedAt: null, accessExpiresAt: { gt: new Date() } },
      select: { id: true, adminId: true, scope: true, lastUsedAt: true },
    });
    if (!row) return null;
    const admin = await this.admin(row.adminId);
    if (!admin || !mayUseMcp(admin)) return null;
    // บันทึกเวลาใช้ล่าสุดไม่เกิน 5 นาทีครั้ง — ไม่ให้ทุกการเรียก tool กลายเป็นการเขียน DB
    if (!row.lastUsedAt || Date.now() - row.lastUsedAt.getTime() > 5 * 60_000) {
      void this.prisma.mcpOAuthToken.update({ where: { id: row.id }, data: { lastUsedAt: new Date() } }).catch(() => undefined);
    }
    return { adminId: row.adminId, name: admin.name, role: admin.role, scopes: row.scope.split(' ').filter(Boolean), connectionId: row.id };
  }

  /** RFC 7009: รับได้ทั้ง access และ refresh token; ไม่บอกว่าเจอหรือไม่ */
  async revokeToken(token: unknown): Promise<void> {
    if (typeof token !== 'string' || !token) return;
    const h = sha256(token);
    await this.prisma.mcpOAuthToken.updateMany({
      where: { revokedAt: null, OR: [{ accessHash: h }, { refreshHash: h }] },
      data: { revokedAt: new Date() },
    });
  }

  /** การเชื่อมต่อที่ยังใช้ได้ — adminId = null คือทุกคน (สำหรับ Super Admin) */
  async list(adminId: string | null): Promise<McpConnection[]> {
    const rows = await this.prisma.mcpOAuthToken.findMany({
      where: { revokedAt: null, refreshExpiresAt: { gt: new Date() }, ...(adminId ? { adminId } : {}) },
      orderBy: { createdAt: 'desc' },
      select: { id: true, adminId: true, clientName: true, scope: true, createdAt: true, lastUsedAt: true, refreshExpiresAt: true },
    });
    const admins = rows.length
      ? await this.prisma.admin.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.adminId))] } }, select: { id: true, name: true } })
      : [];
    const names = new Map(admins.map((a) => [a.id, a.name]));
    return rows.map((r) => ({
      id: r.id,
      adminId: r.adminId,
      adminName: names.get(r.adminId) ?? '',
      clientName: r.clientName,
      scope: r.scope,
      createdAt: r.createdAt,
      lastUsedAt: r.lastUsedAt,
      expiresAt: r.refreshExpiresAt,
    }));
  }

  /** ยกเลิกการเชื่อมต่อ — ownerId = null คือยกเลิกของใครก็ได้ (Super Admin) */
  async revokeConnection(id: string, ownerId: string | null): Promise<boolean> {
    const { count } = await this.prisma.mcpOAuthToken.updateMany({
      where: { id, revokedAt: null, ...(ownerId ? { adminId: ownerId } : {}) },
      data: { revokedAt: new Date() },
    });
    return count > 0;
  }
}
