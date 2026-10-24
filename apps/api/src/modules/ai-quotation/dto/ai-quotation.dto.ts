import { IsOptional, IsString, MaxLength } from 'class-validator';
import { BookingPresetDto } from '../../bookings/dto/booking-preset.dto';

export class AiQuotationDraftDto {
  @IsString()
  @MaxLength(200)
  customerId: string;
}

/**
 * What the admin confirmed in the AI quotation form: the package fields of a booking preset
 * (priced by the same code as the booking page) plus the customer / venue / billing details.
 * `note` is an internal note for the team, not a message to the customer.
 */
export class AiQuotationCreateDto extends BookingPresetDto {
  @IsString()
  @MaxLength(150)
  customerName: string;

  @IsString()
  @MaxLength(30)
  phone: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  venue?: string;

  @IsOptional()
  @IsString()
  @MaxLength(50)
  floor?: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  tambon?: string;

  @IsOptional()
  @IsString()
  @MaxLength(10)
  zip?: string;

  /** company / person the quotation is issued to (empty = customerName) */
  @IsOptional()
  @IsString()
  @MaxLength(200)
  billingName?: string;

  @IsOptional()
  @IsString()
  @MaxLength(20)
  taxId?: string;

  /** billing address printed on the quotation (empty = the venue address) */
  @IsOptional()
  @IsString()
  @MaxLength(500)
  billingAddress?: string;
}
