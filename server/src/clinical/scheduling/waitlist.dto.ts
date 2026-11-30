import {
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

const notificationChannels = ['PHONE', 'SMS', 'EMAIL', 'IN_PERSON'] as const;

export class JoinWaitlistDto {
  @IsInt()
  @Min(1)
  patientId!: number;

  @IsOptional()
  @IsInt()
  @Min(1)
  resourceId?: number;

  @IsOptional()
  @IsInt()
  @Min(1)
  departmentId?: number;

  @IsOptional()
  @IsInt()
  @Min(1)
  doctorId?: number;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(3)
  priority?: number;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  notes?: string;
}

export class ConfirmWaitlistContactDto {
  @IsIn(notificationChannels)
  channel!: (typeof notificationChannels)[number];

  @IsString()
  @MaxLength(160)
  reference!: string;
}
