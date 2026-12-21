import { IsString, Matches } from 'class-validator';

export class CreateRelaySessionDto {
  /** End-to-end session id generated on the guide's phone (16 random bytes, hex). */
  @IsString()
  @Matches(/^[0-9a-f]{32}$/)
  sid!: string;
}

export class JoinRelaySessionDto {
  /** Code from the guide's QR. */
  @IsString()
  @Matches(/^[A-Za-z2-9]{10}$/)
  code!: string;
}
