import { RequireFeature } from '../licensing/license.decorator';
import { SystemFeature } from '../licensing/enums/system-features.enum';
import {
  Body,
  Controller,
  Get,
  Param,
  ParseIntPipe,
  Post,
  UseGuards,
} from '@nestjs/common';
import { IsInt, IsOptional, IsString, Max, Min } from 'class-validator';
import { CurrentUser } from '../auth/current-user.decorator';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import type { JwtPayload } from '../auth/jwt-payload.type';
import { Permissions } from '../auth/permissions.decorator';
import { PermissionsGuard } from '../auth/permissions.guard';
import { ThermalLabelsService } from './thermal-labels.service';

class SendRawZplDto {
  @IsString()
  printerIp!: string;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(65535)
  port?: number;

  @IsString()
  zpl!: string;
}

@RequireFeature(SystemFeature.DEVICE_INTEGRATION)
@Controller('integration/labels')
@UseGuards(JwtAuthGuard, PermissionsGuard)
export class ThermalLabelsController {
  constructor(private readonly labels: ThermalLabelsService) {}

  @Get('specimen/:id')
  @Permissions(
    'labs:view',
    'lab:requests:view',
    'lab:specimens:collect',
    'labs:manage',
  )
  getSpecimenLabel(
    @CurrentUser() user: JwtPayload,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.labels.getSpecimenLabel(user.hospitalId, id);
  }

  @Get('wristband/:patientId')
  @Permissions(
    'patients:view',
    'patients:manage',
    'adt:admissions:create',
    'obgyn:view',
    'obgyn:manage',
  )
  getPatientWristband(
    @CurrentUser() user: JwtPayload,
    @Param('patientId', ParseIntPipe) patientId: number,
  ) {
    return this.labels.getPatientWristband(user.hospitalId, patientId);
  }

  @Get('pharmacy/:prescriptionItemId')
  @Permissions('pharmacy:view', 'pharmacy:manage')
  getPharmacyLabel(
    @CurrentUser() user: JwtPayload,
    @Param('prescriptionItemId', ParseIntPipe) prescriptionItemId: number,
  ) {
    return this.labels.getPharmacyLabel(user.hospitalId, prescriptionItemId);
  }

  @Get('cryo-straw/:cryoItemId')
  @Permissions('obgyn:view', 'obgyn:manage')
  getCryoStrawLabel(
    @CurrentUser() user: JwtPayload,
    @Param('cryoItemId', ParseIntPipe) cryoItemId: number,
  ) {
    return this.labels.getCryoStrawLabel(user.hospitalId, cryoItemId);
  }

  @Post('send-raw')
  @Permissions(
    'integration:manage',
    'labs:manage',
    'pharmacy:manage',
    'adt:admissions:create',
    'patients:manage',
    'obgyn:manage',
  )
  sendRawZpl(@CurrentUser() user: JwtPayload, @Body() dto: SendRawZplDto) {
    return this.labels.sendRawZplToNetworkPrinter(user.hospitalId, dto);
  }
}
