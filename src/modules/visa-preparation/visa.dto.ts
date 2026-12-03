import { ArrayMaxSize, ArrayUnique, IsArray, IsIn, IsInt, IsOptional, IsString, IsUUID, Matches, MaxLength, Min } from 'class-validator';
import { ERRORS, FIELDS, STATUSES, Status } from './visa-policy';
export class CreateVisaDto {
  @IsUUID() pilgrim_id: string;
  @IsIn(['MOFA_UNVERIFIED', 'FIXTURE_V1']) workflow: string;
}
export class PairVisaDto {
  @Matches(/^[a-f0-9]{64}$/) challenge: string;
}
export class ExchangeVisaDto {
  @Matches(/^[a-f0-9]{64}$/) code: string;
  @Matches(/^[a-f0-9]{64}$/) verifier: string;
}
export class ProgressVisaDto {
  @IsIn(STATUSES) status: Status;
  @IsInt() @Min(0) version: number;
  @IsOptional() @IsIn(ERRORS) error_code?: string;
  @IsOptional() @IsArray() @ArrayMaxSize(10) @ArrayUnique() @IsIn(FIELDS, { each: true }) filled_fields?: string[];
}
export class ExternalVisaDto {
  @IsString() @MaxLength(120) @Matches(/^[A-Za-z0-9 /._-]{1,120}$/) reference: string;
  @IsIn(['UNKNOWN', 'SUBMITTED', 'ISSUED', 'REJECTED']) status: string;
  // No verified production adapter currently supplies observed evidence.
  @IsIn(['MANUAL']) source: 'MANUAL';
}
