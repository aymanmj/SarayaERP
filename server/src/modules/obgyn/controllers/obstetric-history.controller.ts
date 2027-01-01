import {
  Controller,
  Get,
  Post,
  Body,
  Param,
  ParseIntPipe,
  Put,
  UseGuards,
} from '@nestjs/common';
import { ObstetricHistoryService } from '../services/obstetric-history.service';
import { CreateObstetricHistoryDto } from '../dto/create-obstetric-history.dto';
import { UpdateObstetricHistoryDto } from '../dto/update-obstetric-history.dto';
import { JwtAuthGuard } from '../../../auth/jwt-auth.guard';
import { PermissionsGuard } from '../../../auth/permissions.guard';
import { Permissions } from '../../../auth/permissions.decorator';
import { CurrentUser } from '../../../auth/current-user.decorator';
import type { JwtPayload } from '../../../auth/jwt-payload.type';
import { AuditInTransaction } from '../../../audit/audit.decorator';
import { RequireFeature } from '../../../licensing/license.decorator';
import { SystemFeature } from '../../../licensing/enums/system-features.enum';

@UseGuards(JwtAuthGuard, PermissionsGuard)
@RequireFeature(SystemFeature.OBGYN)
@Controller('obgyn/history')
export class ObstetricHistoryController {
  constructor(private readonly historyService: ObstetricHistoryService) {}

  @AuditInTransaction()
  @Permissions('obgyn:manage')
  @Post()
  create(
    @CurrentUser() user: JwtPayload,
    @Body() dto: CreateObstetricHistoryDto,
  ) {
    return this.historyService.create(user.hospitalId, dto);
  }

  @Permissions('obgyn:view')
  @Get(':patientId')
  findOne(
    @CurrentUser() user: JwtPayload,
    @Param('patientId', ParseIntPipe) patientId: number,
  ) {
    return this.historyService.findOneByPatientId(user.hospitalId, patientId);
  }

  @AuditInTransaction()
  @Permissions('obgyn:manage')
  @Put('patient/:patientId')
  update(
    @CurrentUser() user: JwtPayload,
    @Param('patientId', ParseIntPipe) patientId: number,
    @Body() dto: UpdateObstetricHistoryDto,
  ) {
    return this.historyService.updateByPatientId(
      user.hospitalId,
      patientId,
      dto,
    );
  }
}
