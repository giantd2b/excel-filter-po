import { Module } from '@nestjs/common';
import { AiQuotationController } from './ai-quotation.controller';
import { AiQuotationService } from './ai-quotation.service';
import { BookingsModule } from '../bookings/bookings.module';
import { QuotationsModule } from '../quotations/quotations.module';
import { AiShadowModule } from '../ai-shadow/ai-shadow.module';

@Module({
  imports: [BookingsModule, QuotationsModule, AiShadowModule],
  controllers: [AiQuotationController],
  providers: [AiQuotationService],
})
export class AiQuotationModule {}
