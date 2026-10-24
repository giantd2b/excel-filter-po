import { Type } from 'class-transformer';
import {
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsNumber,
  IsObject,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';

/**
 * Package configuration a sales admin fixes for one customer (quick booking link).
 * Everything the customer must fill in themselves (name, phone, addresses) is NOT here.
 */
export class BookingPresetDto {
  @IsOptional()
  @IsString()
  @MaxLength(100)
  occasion?: string;

  @IsOptional()
  @IsString()
  @MaxLength(10)
  eventDate?: string; // YYYY-MM-DD

  @IsOptional()
  @IsString()
  @MaxLength(60)
  timeSlot?: string;

  @IsString()
  @MaxLength(50)
  packageId: string;

  @IsIn(['buffet', 'table'])
  foodMode: string;

  @IsInt()
  @Min(0)
  @Max(5000)
  guests: number;

  @IsInt()
  @Min(0)
  @Max(500)
  tables: number;

  /** 0 for catering packages (no ceremony); merit packages need ≥ 1 (checked in the service per package) */
  @IsInt()
  @Min(0)
  @Max(99)
  monks: number;

  /** catering buffet only: savoury dishes 5–8 */
  @IsOptional()
  @IsInt()
  @Min(5)
  @Max(8)
  dishCount?: number;

  /** customer invites the monks themselves (no discount unless selfTransport too) */
  @IsOptional()
  @IsBoolean()
  selfInvite?: boolean;

  @IsBoolean()
  selfTransport: boolean;

  @IsArray()
  @IsString({ each: true })
  addons: string[];

  /** quantity per multi add-on (เต็นท์) bought more than once; absent = 1 */
  @IsOptional()
  @IsObject()
  addonQty?: Record<string, number>;

  /** VAT fixed by sales (true = 7%, false = none); omit to let the customer choose. */
  @IsOptional()
  @IsBoolean()
  wantVat?: boolean;

  /** Deposit fixed by the admin (บาท); omit to use flowaccount-app's stepped rule on the food cost. */
  @IsOptional()
  @IsNumber()
  @Min(0)
  depositAmount?: number;

  /** District / province of the EVENT VENUE when sales already knows it — only used for the travel fee. */
  @IsOptional()
  @IsString()
  @MaxLength(100)
  amphoe?: string;

  @IsOptional()
  @IsString()
  @MaxLength(50)
  province?: string;

  /** Message from sales shown to the customer above the summary. */
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
}

export class CreateBookingLinkDto {
  @IsString()
  @MaxLength(200)
  customerId: string;

  @IsOptional()
  @IsString()
  @MaxLength(50)
  packageId?: string;

  @IsOptional()
  @ValidateNested()
  @Type(() => BookingPresetDto)
  preset?: BookingPresetDto;
}

/** POST /bookings/menu/send — push a package's menu posters (+ caption) into the customer's chat */
export class SendMenuDto {
  @IsString()
  @MaxLength(200)
  customerId: string;

  @IsString()
  @MaxLength(50)
  packageId: string;

  @IsOptional()
  @IsIn(['buffet', 'table', 'all'])
  part?: 'buffet' | 'table' | 'all';

  /** append the storefront detail link to the caption (default true) */
  @IsOptional()
  @IsBoolean()
  withLink?: boolean;

  /** caption edited by sales; empty/absent = the composed default */
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  text?: string;
}
