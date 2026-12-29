import { RequireFeature } from '../licensing/license.decorator';
import { SystemFeature } from '../licensing/enums/system-features.enum';
import {
  Controller,
  Post,
  Body,
  Param,
  Get,
  Query,
  Req,
  UseGuards,
  ParseIntPipe,
  Put,
  UnauthorizedException,
} from '@nestjs/common';
import { IcuService } from './icu.service';
import { RecordVitalsDto } from './dto/icu.dto';
import { DailyAssessmentDto } from './dto/icu-assessment.dto';
import { CreateMedicationDripDto, TitrateDripDto } from './dto/icu-drip.dto';
import { CreateEquipmentUsageDto } from './dto/icu-equipment.dto';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { PermissionsGuard } from '../auth/permissions.guard';
import { Permissions } from '../auth/permissions.decorator';
import type { JwtPayload } from '../auth/jwt-payload.type';

interface AuthenticatedRequest {
  user?: JwtPayload;
}

@RequireFeature(SystemFeature.ICU)
@Controller('icu')
@UseGuards(JwtAuthGuard, PermissionsGuard)
export class IcuController {
  constructor(private readonly icuService: IcuService) {}

  private requireHospitalId(req: AuthenticatedRequest): number {
    const hospitalId = Number(req?.user?.hospitalId);
    if (!Number.isInteger(hospitalId) || hospitalId <= 0) {
      throw new UnauthorizedException('معرّف المنشأة مفقود من جلسة المستخدم');
    }
    return hospitalId;
  }

  private requireUserId(req: AuthenticatedRequest): number {
    const userId = Number(req?.user?.sub);
    if (!Number.isInteger(userId) || userId <= 0) {
      throw new UnauthorizedException('معرّف المستخدم مفقود من جلسة الدخول');
    }
    return userId;
  }

  // ==========================================
  // DASHBOARD
  // ==========================================
  @Permissions('icu:view')
  @Get('dashboard/stats')
  async getDashboardStats(@Req() req: AuthenticatedRequest) {
    const hospitalId = this.requireHospitalId(req);
    return this.icuService.getIcuDashboardStats(hospitalId);
  }

  @Permissions('icu:view')
  @Get('patients')
  async getIcuPatients(@Req() req: AuthenticatedRequest) {
    const hospitalId = this.requireHospitalId(req);
    return this.icuService.getIcuPatients(hospitalId);
  }

  // ==========================================
  // FLOWSHEET
  // ==========================================
  @Permissions('icu:manage')
  @Post('flowsheet')
  async recordEntry(
    @Req() req: AuthenticatedRequest,
    @Body() dto: RecordVitalsDto,
  ) {
    const hospitalId = this.requireHospitalId(req);
    const userId = this.requireUserId(req);
    return this.icuService.recordFlowsheetEntry(hospitalId, userId, dto);
  }

  @Permissions('icu:view')
  @Get('flowsheet/:encounterId')
  async getFlowsheet(
    @Req() req: AuthenticatedRequest,
    @Param('encounterId', ParseIntPipe) encounterId: number,
    @Query('date') date: string,
  ) {
    const hospitalId = this.requireHospitalId(req);
    return this.icuService.getFlowsheet(
      hospitalId,
      encounterId,
      date || new Date().toISOString(),
    );
  }

  @Permissions('icu:view')
  @Get('io-balance/:encounterId')
  async getIOBalance(
    @Req() req: AuthenticatedRequest,
    @Param('encounterId', ParseIntPipe) encounterId: number,
    @Query('date') date: string,
  ) {
    const hospitalId = this.requireHospitalId(req);
    return this.icuService.getCumulativeIO(
      hospitalId,
      encounterId,
      date || new Date().toISOString(),
    );
  }

  // ==========================================
  // DAILY CLINICAL ASSESSMENTS
  // ==========================================
  @Permissions('icu:manage')
  @Post('assessments')
  async createDailyAssessment(
    @Req() req: AuthenticatedRequest,
    @Body() dto: DailyAssessmentDto,
  ) {
    const hospitalId = this.requireHospitalId(req);
    const userId = this.requireUserId(req);
    return this.icuService.createDailyAssessment(hospitalId, userId, dto);
  }

  @Permissions('icu:view')
  @Get('assessments/:encounterId')
  async getDailyAssessments(
    @Req() req: AuthenticatedRequest,
    @Param('encounterId', ParseIntPipe) encounterId: number,
  ) {
    const hospitalId = this.requireHospitalId(req);
    return this.icuService.getDailyAssessments(hospitalId, encounterId);
  }

  // ==========================================
  // MEDICATION DRIPS
  // ==========================================
  @Permissions('icu:manage')
  @Post('drips')
  async createMedicationDrip(
    @Req() req: AuthenticatedRequest,
    @Body() dto: CreateMedicationDripDto,
  ) {
    const hospitalId = this.requireHospitalId(req);
    const userId = this.requireUserId(req);
    return this.icuService.createMedicationDrip(hospitalId, userId, dto);
  }

  @Permissions('icu:manage')
  @Put('drips/:dripId/titrate')
  async titrateDrip(
    @Req() req: AuthenticatedRequest,
    @Param('dripId', ParseIntPipe) dripId: number,
    @Body() dto: TitrateDripDto,
  ) {
    const hospitalId = this.requireHospitalId(req);
    const userId = this.requireUserId(req);
    return this.icuService.titrateDrip(hospitalId, dripId, userId, dto);
  }

  @Permissions('icu:manage')
  @Put('drips/:dripId/stop')
  async stopDrip(
    @Req() req: AuthenticatedRequest,
    @Param('dripId', ParseIntPipe) dripId: number,
    @Body() body: { reason?: string },
  ) {
    const hospitalId = this.requireHospitalId(req);
    const userId = this.requireUserId(req);
    return this.icuService.stopDrip(hospitalId, dripId, userId, body.reason);
  }

  @Permissions('icu:view')
  @Get('drips/:encounterId')
  async getActiveDrips(
    @Req() req: AuthenticatedRequest,
    @Param('encounterId', ParseIntPipe) encounterId: number,
  ) {
    const hospitalId = this.requireHospitalId(req);
    return this.icuService.getActiveDrips(hospitalId, encounterId);
  }

  // ==========================================
  // EQUIPMENT USAGE
  // ==========================================
  @Permissions('icu:manage')
  @Post('equipment')
  async createEquipmentUsage(
    @Req() req: AuthenticatedRequest,
    @Body() dto: CreateEquipmentUsageDto,
  ) {
    const hospitalId = this.requireHospitalId(req);
    return this.icuService.createEquipmentUsage(hospitalId, dto);
  }

  @Permissions('icu:manage')
  @Put('equipment/:usageId/stop')
  async stopEquipmentUsage(
    @Req() req: AuthenticatedRequest,
    @Param('usageId', ParseIntPipe) usageId: number,
  ) {
    const hospitalId = this.requireHospitalId(req);
    return this.icuService.stopEquipmentUsage(hospitalId, usageId);
  }

  @Permissions('icu:view')
  @Get('equipment/:encounterId')
  async getEquipmentUsage(
    @Req() req: AuthenticatedRequest,
    @Param('encounterId', ParseIntPipe) encounterId: number,
  ) {
    const hospitalId = this.requireHospitalId(req);
    return this.icuService.getEquipmentUsage(hospitalId, encounterId);
  }

  // ==========================================
  // FLUID BALANCE TRENDING
  // ==========================================
  @Permissions('icu:view')
  @Get('fluid-balance/trend/:encounterId')
  async getFluidBalanceTrend(
    @Req() req: AuthenticatedRequest,
    @Param('encounterId', ParseIntPipe) encounterId: number,
    @Query('days') days?: string,
  ) {
    const hospitalId = this.requireHospitalId(req);
    return this.icuService.getFluidBalanceTrend(
      hospitalId,
      encounterId,
      days ? parseInt(days, 10) : 7,
    );
  }

  // ==========================================
  // VENTILATOR SETTINGS
  // ==========================================
  @Permissions('icu:manage')
  @Post('ventilator/settings')
  async recordVentilatorSettings(
    @Req() req: AuthenticatedRequest,
    @Body() dto: Parameters<IcuService['recordVentilatorSettings']>[2],
  ) {
    const hospitalId = this.requireHospitalId(req);
    const userId = this.requireUserId(req);
    return this.icuService.recordVentilatorSettings(hospitalId, userId, dto);
  }

  @Permissions('icu:view')
  @Get('ventilator/history/:encounterId')
  async getVentilatorHistory(
    @Req() req: AuthenticatedRequest,
    @Param('encounterId', ParseIntPipe) encounterId: number,
  ) {
    const hospitalId = this.requireHospitalId(req);
    return this.icuService.getVentilatorHistory(hospitalId, encounterId);
  }

  // ==========================================
  // NICU SEPARATION
  // ==========================================
  @Permissions('icu:manage')
  @Post('nicu/separate/:motherId')
  async separateNewborn(
    @Req() req: AuthenticatedRequest,
    @Param('motherId', ParseIntPipe) motherId: number,
    @Body() details: Parameters<IcuService['separateNewbornPatient']>[3],
  ) {
    const hospitalId = this.requireHospitalId(req);
    const userId = this.requireUserId(req);
    return this.icuService.separateNewbornPatient(
      hospitalId,
      userId,
      motherId,
      details,
    );
  }
}
