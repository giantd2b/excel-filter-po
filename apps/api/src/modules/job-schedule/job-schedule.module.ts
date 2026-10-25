import { Global, Module } from '@nestjs/common';
import { JobScheduleController } from './job-schedule.controller';
import { JobScheduleService } from './job-schedule.service';
import { JobScheduleAiService } from './job-schedule-ai.service';
import { InboxGatewayModule } from '../inbox-gateway/inbox-gateway.module';

/** Global so the iris-job webhook can invalidate the schedule cache */
@Global()
@Module({
  imports: [InboxGatewayModule],
  controllers: [JobScheduleController],
  providers: [JobScheduleService, JobScheduleAiService],
  exports: [JobScheduleService],
})
export class JobScheduleModule {}
