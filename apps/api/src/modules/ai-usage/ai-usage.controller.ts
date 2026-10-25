import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { FirebaseAuthGuard } from '../../common/guards/auth.guard';
import { RolesGuard, Roles } from '../../common/guards/roles.guard';
import { AiUsageService } from './ai-usage.service';

@Controller('ai-usage')
@UseGuards(FirebaseAuthGuard, RolesGuard)
export class AiUsageController {
  constructor(private readonly aiUsage: AiUsageService) {}

  /** AI cost per day and feature; from / to are Bangkok dates (YYYY-MM-DD, inclusive) */
  @Get()
  @Roles('SUPER_ADMIN', 'ADMIN')
  report(@Query('from') from: string, @Query('to') to: string) {
    return this.aiUsage.report(from, to);
  }
}
