import { RequireFeature } from '../licensing/license.decorator';
import { SystemFeature } from '../licensing/enums/system-features.enum';
import {
  Controller,
  Get,
  Post,
  Body,
  Param,
  ParseIntPipe,
  UseGuards,
} from '@nestjs/common';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { PermissionsGuard } from '../auth/permissions.guard';
import { Permissions } from '../auth/permissions.decorator';
import { CurrentUser } from '../auth/current-user.decorator';
import type { JwtPayload } from '../auth/jwt-payload.type';
import { DischargeSummaryService } from './discharge-summary.service';
import { CreateDischargeSummaryDto } from './dto/discharge-summary.dto';

@RequireFeature(SystemFeature.INPATIENT_ADT)
@Controller('discharge-summary')
@UseGuards(JwtAuthGuard, PermissionsGuard)
export class DischargeSummaryController {
  constructor(
    private readonly dischargeSummaryService: DischargeSummaryService,
  ) {}

  @Permissions('discharge:view')
  @Get('admission/:admissionId')
  getOrCreateDraft(
    @Param('admissionId', ParseIntPipe) admissionId: number,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.dischargeSummaryService.getOrCreateDraft(
      admissionId,
      user.hospitalId,
    );
  }

  @Permissions('discharge:manage')
  @Post()
  saveSummary(
    @Body() dto: CreateDischargeSummaryDto,
    @CurrentUser() user: JwtPayload,
  ) {
    if (dto.hospitalId !== user.hospitalId) {
      throw new Error('Hospital ID mismatch');
    }
    return this.dischargeSummaryService.saveSummary(user.sub, dto);
  }

  @Permissions('discharge:manage')
  @Post(':id/sign')
  signOff(
    @Param('id', ParseIntPipe) id: number,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.dischargeSummaryService.signOff(id, user.hospitalId);
  }
}
