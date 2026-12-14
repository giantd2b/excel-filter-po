import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { QuotationsModule } from '../quotations/quotations.module';
import { McpController } from './mcp.controller';
import { McpConnectionsController, OAuthController, OAuthWellKnownController } from './oauth.controller';
import { OAuthTokensService } from './oauth-tokens.service';

/** MCP server แบบอ่านอย่างเดียวสำหรับ Claude (custom connector) — ดู mcp.controller.ts */
@Module({
  imports: [AuthModule, QuotationsModule],
  controllers: [McpController, OAuthController, OAuthWellKnownController, McpConnectionsController],
  providers: [OAuthTokensService],
})
export class McpModule {}
