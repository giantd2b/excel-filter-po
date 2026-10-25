import { Global, Module } from '@nestjs/common';
import { JobScheduleController } from './job-schedule.controller';
import { JobScheduleService } from './job-schedule.service';
import { JobScheduleAiService } from './job-schedule-ai.service';

/** Global so the iris-job webhook can invalidate the schedule cache */
@Global()
@Module({
  controllers: [JobScheduleController],
  providers: [JobScheduleService, JobScheduleAiService],
  exports: [JobScheduleService],
})
export class JobScheduleModule {}
