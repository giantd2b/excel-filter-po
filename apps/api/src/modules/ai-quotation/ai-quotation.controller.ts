import { Body, Controller, Param, Post, Req, UseGuards } from '@nestjs/common';
import { FirebaseAuthGuard } from '../../common/guards/auth.guard';
import { AiQuotationService } from './ai-quotation.service';
import { AiQuotationCreateDto, AiQuotationDraftDto } from './dto/ai-quotation.dto';

const adminOf = (req: any) => ({ id: req.admin?.id || req.user?.uid, name: req.admin?.name || req.user?.name || req.user?.email });

@Controller('ai-quotation')
@UseGuards(FirebaseAuthGuard)
export class AiQuotationController {
  constructor(private readonly aiQuotation: AiQuotationService) {}

  /** AI reads the chat and fills the order form (+ questions for the admin). Nothing is created yet. */
  @Post('draft')
  draft(@Body() dto: AiQuotationDraftDto, @Req() req: any) {
    return this.aiQuotation.draft(dto.customerId, adminOf(req));
  }

  /** Admin confirmed the form → quotation in IRIS Quotation (idempotent per draft). Not sent to the customer. */
  @Post(':draftId/create')
  create(@Param('draftId') draftId: string, @Body() dto: AiQuotationCreateDto, @Req() req: any) {
    return this.aiQuotation.create(draftId, dto, adminOf(req));
  }
}
