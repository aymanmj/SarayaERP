// src/cdss/cdss.controller.ts
// =====================================================================
// واجهة برمجة التطبيقات لنظام دعم القرار السريري
// =====================================================================

import {
  Controller,
  Get,
  Post,
  Body,
  Param,
  Query,
  ParseIntPipe,
  UseGuards,
} from '@nestjs/common';
import { CDSSService } from './cdss.service';
import type { PrescriptionCheckInput } from './cdss.service';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { PermissionsGuard } from '../auth/permissions.guard';
import { Permissions } from '../auth/permissions.decorator';
import { CurrentUser } from '../auth/current-user.decorator';
import type { JwtPayload } from '../auth/jwt-payload.type';
import {
  ApiTags,
  ApiOperation,
  ApiBearerAuth,
  ApiParam,
} from '@nestjs/swagger';
import { RequireFeature } from '../licensing/license.decorator';
import { SystemFeature } from '../licensing/enums/system-features.enum';
import {
  CheckLabResultDto,
  CheckVitalsDto,
  OverrideAlertDto,
  PrescriptionCheckDto,
} from './cdss.dto';

@ApiTags('CDSS')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('cdss')
@RequireFeature(SystemFeature.CDSS_ENGINE)
export class CDSSController {
  constructor(private readonly cdssService: CDSSService) {}

  // ======================== السياق السريري ========================

  @ApiOperation({ summary: 'جلب السياق السريري الكامل للمريض' })
  @ApiParam({ name: 'patientId', description: 'معرف المريض' })
  @Permissions('cdss:view')
  @Get('context/:patientId')
  async getPatientClinicalContext(
    @CurrentUser() user: JwtPayload,
    @Param('patientId', ParseIntPipe) patientId: number,
  ) {
    return this.cdssService.getPatientClinicalContext(
      user.hospitalId,
      patientId,
    );
  }

  @ApiOperation({ summary: 'جلب الأدوية الحالية للمريض' })
  @ApiParam({ name: 'patientId', description: 'معرف المريض' })
  @Permissions('cdss:view')
  @Get('patient/:patientId/medications')
  async getPatientMedications(
    @CurrentUser() user: JwtPayload,
    @Param('patientId', ParseIntPipe) patientId: number,
  ) {
    return this.cdssService.getPatientCurrentMedications(
      user.hospitalId,
      patientId,
    );
  }

  // ======================== فحص الوصفات ========================

  @ApiOperation({ summary: 'فحص شامل للوصفة الطبية قبل الحفظ' })
  @Permissions('cdss:manage')
  @Post('check-prescription')
  async checkPrescription(
    @CurrentUser() user: JwtPayload,
    @Body() input: PrescriptionCheckDto,
  ) {
    const checkInput: PrescriptionCheckInput = {
      ...input,
      hospitalId: user.hospitalId,
      userId: user.sub,
    };
    return this.cdssService.checkPrescription(checkInput);
  }

  @ApiOperation({ summary: 'فحص التفاعلات الدوائية فقط' })
  @Permissions('cdss:manage')
  @Post('check-interactions')
  async checkDrugInteractions(@Body() body: { drugs: string[] }) {
    return this.cdssService.checkDrugInteractions(body.drugs);
  }

  // ======================== فحص نتائج المختبر ========================

  @ApiOperation({ summary: 'فحص نتيجة مختبرية وإنشاء تنبيه إذا كانت حرجة' })
  @Permissions('cdss:manage')
  @Post('check-lab-result')
  async checkLabResult(
    @CurrentUser() user: JwtPayload,
    @Body() input: CheckLabResultDto,
  ) {
    return this.cdssService.checkLabResultAndAlert({
      ...input,
      hospitalId: user.hospitalId,
    });
  }

  // ======================== فحص العلامات الحيوية ========================

  @ApiOperation({
    summary: 'فحص العلامات الحيوية وإنشاء تنبيهات إذا كانت حرجة',
  })
  @Permissions('cdss:manage')
  @Post('check-vitals')
  async checkVitals(
    @CurrentUser() user: JwtPayload,
    @Body() input: CheckVitalsDto,
  ) {
    return this.cdssService.checkVitalsAndAlert({
      ...input,
      hospitalId: user.hospitalId,
    });
  }

  // ======================== التنبيهات ========================

  @ApiOperation({ summary: 'جلب تنبيهات المريض النشطة' })
  @ApiParam({ name: 'patientId', description: 'معرف المريض' })
  @Permissions('cdss:view')
  @Get('alerts/patient/:patientId')
  async getPatientAlerts(
    @CurrentUser() user: JwtPayload,
    @Param('patientId', ParseIntPipe) patientId: number,
  ) {
    return this.cdssService.getPatientActiveAlerts(user.hospitalId, patientId);
  }

  @ApiOperation({ summary: 'الاعتراف بالتنبيه' })
  @ApiParam({ name: 'id', description: 'معرف التنبيه' })
  @Permissions('cdss:manage')
  @Post('alerts/:id/acknowledge')
  async acknowledgeAlert(
    @CurrentUser() user: JwtPayload,
    @Param('id', ParseIntPipe) alertId: number,
  ) {
    return this.cdssService.acknowledgeAlert(alertId, user.sub);
  }

  @ApiOperation({ summary: 'تجاوز التنبيه مع سبب' })
  @ApiParam({ name: 'id', description: 'معرف التنبيه' })
  @Permissions('cdss:manage')
  @Post('alerts/:id/override')
  async overrideAlert(
    @CurrentUser() user: JwtPayload,
    @Param('id', ParseIntPipe) alertId: number,
    @Body() body: OverrideAlertDto,
  ) {
    return this.cdssService.overrideAlert(alertId, user.sub, body.reason);
  }

  // ======================== قاعدة المعرفة ========================

  @ApiOperation({ summary: 'البحث في التفاعلات الدوائية' })
  @Permissions('cdss:view')
  @Get('interactions')
  async searchInteractions(
    @Query('drug') drug: string,
    @Query('limit') limit = '20',
  ) {
    const parsedLimit = Math.min(parseInt(limit) || 20, 100);

    if (!drug || drug.trim().length < 2) {
      return { results: [], total: 0 };
    }

    const interactions = await this.cdssService.searchDrugInteractions(
      drug.trim(),
      parsedLimit,
    );

    return {
      drug: drug.trim(),
      total: interactions.length,
      results: interactions,
    };
  }

  @ApiOperation({
    summary: 'حساب eGFR لمريض بناءً على آخر كرياتينين',
    description:
      'يحسب معدل الترشيح الكلوي المقدر (eGFR) باستخدام معادلة Cockcroft-Gault',
  })
  @ApiParam({ name: 'patientId', description: 'معرف المريض' })
  @Permissions('cdss:view')
  @Get('renal/egfr/:patientId')
  async computePatientEGFR(
    @CurrentUser() user: JwtPayload,
    @Param('patientId', ParseIntPipe) patientId: number,
  ) {
    return this.cdssService.computePatientEGFR(user.hospitalId, patientId);
  }
}
