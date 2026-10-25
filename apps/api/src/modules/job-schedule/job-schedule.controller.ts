import { Body, Controller, Get, Param, Post, Put, Query, Req, UseGuards } from '@nestjs/common';
import { FirebaseAuthGuard } from '../../common/guards/auth.guard';
import { RolesGuard, Roles } from '../../common/guards/roles.guard';
import { JobScheduleService, JobCapacity } from './job-schedule.service';
import { JobScheduleAiService } from './job-schedule-ai.service';

const isAdmin = (req: any) => ['SUPER_ADMIN', 'ADMIN'].includes(req.admin?.role);

/** Strip job values for agents — counts only */
function hideRevenue<T>(data: T): T {
  return JSON.parse(JSON.stringify(data), (k, v) => (k === 'revenue' ? undefined : v));
}

@Controller('job-schedule')
@UseGuards(FirebaseAuthGuard, RolesGuard)
export class JobScheduleController {
  constructor(
    private readonly schedule: JobScheduleService,
    private readonly ai: JobScheduleAiService,
  ) {}

  /** Per-day job load between two Bangkok dates (YYYY-MM-DD, inclusive) */
  @Get()
  async report(@Req() req: any, @Query('from') from: string, @Query('to') to: string) {
    const data = await this.schedule.report(from, to);
    return isAdmin(req) ? data : hideRevenue(data);
  }

  @Get('day/:date')
  async day(@Req() req: any, @Param('date') date: string) {
    const data = await this.schedule.day(date);
    return isAdmin(req) ? data : hideRevenue(data);
  }

  @Get('capacity')
  capacity() {
    return this.schedule.getCapacity();
  }

  @Put('capacity')
  @Roles('SUPER_ADMIN', 'ADMIN')
  saveCapacity(@Body() body: Partial<JobCapacity>) {
    return this.schedule.saveCapacity(body || {});
  }

  @Post('ask')
  ask(@Req() req: any, @Body('question') question: string) {
    return this.ai.ask(question, isAdmin(req));
  }
}
