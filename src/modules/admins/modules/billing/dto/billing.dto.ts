import { Type } from 'class-transformer';
import {
  IsBoolean, IsDateString, IsIn, IsNotEmpty, IsNumber, IsOptional, IsString, Length, Matches, MaxLength, Min, NotEquals,
  ValidateIf,
} from 'class-validator';
import { PaginationDto } from 'src/shared/dto/pagination.dto';
import { TRANSACTION_TYPES } from 'src/shared/services/billing.service';

export class CreateCurrencyDto {
  @Matches(/^[A-Z]{3}$/, { message: 'code must be 3 capital letters, e.g. UZS' })
  code: string;

  @IsString() @IsNotEmpty() @MaxLength(60)
  name: string;

  @IsString() @IsNotEmpty() @MaxLength(10)
  symbol: string;
}

export class UpdateCurrencyDto {
  @IsOptional() @IsString() @IsNotEmpty() @MaxLength(60)
  name?: string;

  @IsOptional() @IsString() @IsNotEmpty() @MaxLength(10)
  symbol?: string;

  @IsOptional() @IsBoolean()
  is_active?: boolean;
}

/**
 * The agency's currency and price for one pilgrim. Changing the currency needs `balance`: the
 * agency's balance written again in the new currency (the admin converts it; 0 is fine).
 */
export class SetAgencyPricingDto {
  @IsOptional() @Matches(/^[A-Z]{3}$/)
  currency_code?: string;

  /** Price of one pilgrim trip in the agency's currency; 0 = free. Already paid pilgrims keep their price. */
  @IsOptional() @Type(() => Number) @IsNumber({ maxDecimalPlaces: 2 }) @Min(0)
  pilgrim_price?: number;

  @IsOptional() @Type(() => Number) @IsNumber({ maxDecimalPlaces: 2 }) @Min(0)
  balance?: number;

  @IsOptional() @IsString() @MaxLength(1000)
  note?: string;
}

export class SetAgencyTrialDto {
  /** Last free day, inclusive (YYYY-MM-DD). null ends a running test period now (last day = yesterday). */
  @ValidateIf((_, v) => v !== null)
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'trial_until must be a date like 2026-12-31' })
  @IsDateString({ strict: true })
  trial_until: string | null;
}

export class TopupDto {
  /** Money added to the balance, in the agency's currency. */
  @Type(() => Number) @IsNumber({ maxDecimalPlaces: 2 }) @Min(0.01)
  amount: number;

  @IsOptional() @IsString() @MaxLength(100)
  reference?: string;

  @IsOptional() @IsString() @MaxLength(1000)
  note?: string;
}

export class AdjustDto {
  /** Positive adds, negative takes (never below 0), in the agency's currency. */
  @Type(() => Number) @IsNumber({ maxDecimalPlaces: 2 }) @NotEquals(0)
  amount: number;

  @IsString() @Length(3, 1000)
  note: string;
}

export class TransactionsQueryDto extends PaginationDto {
  @IsOptional() @IsIn(TRANSACTION_TYPES as unknown as string[])
  type?: string;
}

export class RefundRequestsQueryDto extends PaginationDto {
  @IsOptional() @IsIn(['PENDING', 'APPROVED', 'REJECTED'])
  status?: string;

  @IsOptional() @IsString()
  agency_id?: string;
}

export class DecideRefundDto {
  @IsOptional() @IsString() @MaxLength(1000)
  admin_comment?: string;
}
