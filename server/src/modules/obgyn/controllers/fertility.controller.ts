import { CustodyService } from '../services/custody.service';
import {
  Controller,
  Post,
  Get,
  Patch,
  Body,
  Param,
  ParseIntPipe,
  Query,
  UseGuards,
} from '@nestjs/common';
import { FertilityService } from '../services/fertility.service';
import {
  CreateFertilityCaseDto,
  CreateIVFCycleDto,
  UpdateIVFCycleDto,
  CreateEmbryoDto,
  CreateFertilityMedicationDto,
  CreateSemenAnalysisDto,
  CreateAndrologyVisitDto,
  CreateCryoTankDto,
  CreateCryoCanisterDto,
  CreateCryoItemDto,
  ConfirmCustodyDto,
  ThawCryoItemDto,
  DiscardCryoItemDto,
  RenewCryoStorageDto,
  VerifyCryoWitnessEventDto,
  CreateHormoneTestDto,
  CreateAndrologySurgeryDto,
  CreateAndrologyMedicationDto,
  CreateAndrologyInvestigationDto,
} from '../dto/fertility.dto';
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
@Controller('obgyn/fertility')
export class FertilityController {
  constructor(
    private readonly custody: CustodyService,
    private readonly fertilityService: FertilityService,
  ) {}

  // ===================== Fertility Cases (Couple-Centric) =====================

  @AuditInTransaction()
  @Permissions('obgyn:manage')
  @Post('cases')
  async createCase(
    @Body() dto: CreateFertilityCaseDto,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.fertilityService.createCase(user.hospitalId, dto);
  }

  @Permissions('obgyn:view')
  @Get('cases')
  async getActiveCases(@CurrentUser() user: JwtPayload) {
    return this.fertilityService.findActiveCases(user.hospitalId);
  }

  @Permissions('obgyn:view')
  @Get('cases/patient/:patientId')
  async getByPatient(
    @Param('patientId', ParseIntPipe) patientId: number,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.fertilityService.findCasesByPatient(user.hospitalId, patientId);
  }

  @Permissions('obgyn:view')
  @Get('cases/:id')
  async getCase(
    @Param('id', ParseIntPipe) id: number,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.fertilityService.findCase(user.hospitalId, id);
  }

  @AuditInTransaction()
  @Permissions('obgyn:manage')
  @Patch('cases/:id/status')
  async updateCaseStatus(
    @Param('id', ParseIntPipe) id: number,
    @Body('status') status: string,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.fertilityService.updateCaseStatus(user.hospitalId, id, status);
  }

  @AuditInTransaction()
  @Permissions('obgyn:manage')
  @Patch('cases/:id/link-male')
  async linkMalePatient(
    @Param('id', ParseIntPipe) id: number,
    @Body('malePatientId', ParseIntPipe) malePatientId: number,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.fertilityService.linkMalePatient(
      user.hospitalId,
      id,
      malePatientId,
    );
  }

  // ===================== IVF Cycles =====================

  @AuditInTransaction()
  @Permissions('obgyn:manage')
  @Post('cycles')
  async createCycle(
    @Body() dto: CreateIVFCycleDto,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.fertilityService.createCycle(user.hospitalId, dto, user.sub);
  }

  @Permissions('obgyn:view')
  @Get('cycles/:id')
  async getCycle(
    @Param('id', ParseIntPipe) id: number,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.fertilityService.getCycle(user.hospitalId, id);
  }

  @AuditInTransaction()
  @Permissions('obgyn:manage')
  @Patch('cycles/:id')
  async updateCycle(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdateIVFCycleDto,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.fertilityService.updateCycle(
      user.hospitalId,
      id,
      dto,
      user.sub,
    );
  }

  // ===================== Embryos =====================

  @AuditInTransaction()
  @Post('embryos')
  @Permissions('obgyn:manage')
  async addEmbryo(
    @Body() dto: CreateEmbryoDto,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.fertilityService.addEmbryo(user.hospitalId, dto);
  }

  @AuditInTransaction()
  @Patch('embryos/:id/status')
  @Permissions('obgyn:manage')
  async updateEmbryoStatus(
    @Param('id', ParseIntPipe) id: number,
    @Body('status') status: string,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.fertilityService.updateEmbryoStatus(
      user.hospitalId,
      id,
      status,
      user.sub,
    );
  }

  // ===================== Medications =====================

  @Post('medications')
  @Permissions('obgyn:manage')
  async addMedication(
    @Body() dto: CreateFertilityMedicationDto,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.fertilityService.addMedication(user.hospitalId, dto);
  }

  // ===================== Semen Analysis (أمراض الذكورة) =====================

  @Post('semen-analysis')
  @Permissions('obgyn:manage')
  async createSemenAnalysis(
    @Body() dto: CreateSemenAnalysisDto,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.fertilityService.createSemenAnalysis(user.hospitalId, dto);
  }

  @Get('semen-analysis/patient/:patientId')
  @Permissions('obgyn:view')
  async getSemenAnalyses(
    @Param('patientId', ParseIntPipe) patientId: number,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.fertilityService.getSemenAnalyses(user.hospitalId, patientId);
  }

  // ===================== Andrology Visits =====================

  @Post('andrology')
  @Permissions('obgyn:manage')
  async createAndrologyVisit(
    @Body() dto: CreateAndrologyVisitDto,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.fertilityService.createAndrologyVisit(user.hospitalId, dto);
  }

  @Get('andrology/patient/:patientId')
  @Permissions('obgyn:view')
  async getAndrologyVisits(
    @Param('patientId', ParseIntPipe) patientId: number,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.fertilityService.getAndrologyVisits(user.hospitalId, patientId);
  }

  // ===================== Hormone Tests =====================

  @Post('hormone-tests')
  @Permissions('obgyn:manage')
  async createHormoneTest(
    @Body() dto: CreateHormoneTestDto,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.fertilityService.createHormoneTest(user.hospitalId, dto);
  }

  @Get('hormone-tests/patient/:patientId')
  @Permissions('obgyn:view')
  async getHormoneTests(
    @Param('patientId', ParseIntPipe) patientId: number,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.fertilityService.getHormoneTests(user.hospitalId, patientId);
  }

  // ===================== Andrology Surgeries =====================
  @Post('andrology/surgeries')
  @Permissions('obgyn:manage')
  async createAndrologySurgery(
    @Body() dto: CreateAndrologySurgeryDto,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.fertilityService.createAndrologySurgery(user.hospitalId, dto);
  }

  @Get('andrology/surgeries/patient/:patientId')
  @Permissions('obgyn:view')
  async getAndrologySurgeries(
    @Param('patientId', ParseIntPipe) patientId: number,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.fertilityService.getAndrologySurgeries(
      user.hospitalId,
      patientId,
    );
  }

  // ===================== Andrology Medications =====================
  @Post('andrology/medications')
  @Permissions('obgyn:manage')
  async createAndrologyMedication(
    @Body() dto: CreateAndrologyMedicationDto,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.fertilityService.createAndrologyMedication(
      user.hospitalId,
      dto,
    );
  }

  @Get('andrology/medications/patient/:patientId')
  @Permissions('obgyn:view')
  async getAndrologyMedications(
    @Param('patientId', ParseIntPipe) patientId: number,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.fertilityService.getAndrologyMedications(
      user.hospitalId,
      patientId,
    );
  }

  // ===================== Andrology Investigations =====================
  @Post('andrology/investigations')
  @Permissions('obgyn:manage')
  async createAndrologyInvestigation(
    @Body() dto: CreateAndrologyInvestigationDto,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.fertilityService.createAndrologyInvestigation(
      user.hospitalId,
      dto,
    );
  }

  @Get('andrology/investigations/patient/:patientId')
  @Permissions('obgyn:view')
  async getAndrologyInvestigations(
    @Param('patientId', ParseIntPipe) patientId: number,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.fertilityService.getAndrologyInvestigations(
      user.hospitalId,
      patientId,
    );
  }

  // ===================== Cryo Bank =====================

  @AuditInTransaction()
  @Post('cryo/tanks')
  @Permissions('obgyn:manage')
  async createCryoTank(
    @Body() dto: CreateCryoTankDto,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.fertilityService.createCryoTank(user.hospitalId, dto);
  }

  @Get('cryo/tanks')
  @Permissions('obgyn:view')
  async getCryoTanks(@CurrentUser() user: JwtPayload) {
    return this.fertilityService.getCryoTanks(user.hospitalId);
  }

  @AuditInTransaction()
  @Post('cryo/canisters')
  @Permissions('obgyn:manage')
  async addCryoCanister(
    @Body() dto: CreateCryoCanisterDto,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.fertilityService.addCryoCanister(user.hospitalId, dto);
  }

  @AuditInTransaction()
  @Post('cryo/items')
  @Permissions('obgyn:manage')
  async addCryoItem(
    @Body() dto: CreateCryoItemDto,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.custody.request(user.hospitalId, user.sub, 'FREEZE', dto);
  }

  @AuditInTransaction()
  @Patch('cryo/items/:id/thaw')
  @Permissions('obgyn:manage')
  async thawCryoItem(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: ThawCryoItemDto,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.custody.request(user.hospitalId, user.sub, 'THAW', dto, id);
  }

  @AuditInTransaction()
  @Patch('cryo/items/:id/discard')
  @Permissions('obgyn:manage')
  async discardCryoItem(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: DiscardCryoItemDto,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.custody.request(user.hospitalId, user.sub, 'DISCARD', dto, id);
  }

  @AuditInTransaction()
  @Patch('cryo/items/:id/renew')
  @Permissions('obgyn:manage')
  async renewCryoStorage(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: RenewCryoStorageDto,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.fertilityService.renewCryoStorage(
      user.hospitalId,
      id,
      dto,
      user.sub,
    );
  }

  @Get('cryo/expiring')
  @Permissions('obgyn:view')
  async getExpiringCryoItems(
    @CurrentUser() user: JwtPayload,
    @Query('withinDays') withinDays?: string,
  ) {
    const parsed = withinDays ? Number(withinDays) : 60;
    const days =
      Number.isFinite(parsed) && parsed > 0 ? Math.min(parsed, 365) : 60;
    return this.fertilityService.getExpiringCryoItems(user.hospitalId, days);
  }

  @Get('cryo/requests')
  @Permissions('obgyn:witness')
  pending(@CurrentUser() u: JwtPayload) {
    return this.custody.pending(u.hospitalId, u.sub);
  }
  @Post('cryo/requests/:id/confirm')
  @Permissions('obgyn:witness')
  @AuditInTransaction()
  confirm(
    @CurrentUser() u: JwtPayload,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: ConfirmCustodyDto,
  ) {
    return this.custody.confirm(u.hospitalId, u.sub, id, dto);
  }
  @Post('cryo/requests/:id/reject')
  @Permissions('obgyn:witness')
  reject(@CurrentUser() u: JwtPayload, @Param('id', ParseIntPipe) id: number) {
    return this.custody.reject(u.hospitalId, u.sub, id);
  }

  @Get('staff/witnesses')
  @Permissions('obgyn:view')
  async listWitnesses(@CurrentUser() user: JwtPayload) {
    return this.fertilityService.listDistinctWitnessCandidates(
      user.hospitalId,
      user.sub,
    );
  }

  @Get('kpis/summary')
  @Permissions('obgyn:view')
  async getLabKpisSummary(@CurrentUser() user: JwtPayload) {
    return this.fertilityService.getLabKpisSummary(user.hospitalId);
  }

  @Get('consents/patient/:patientId')
  @Permissions('obgyn:view')
  async getSignedConsents(
    @Param('patientId', ParseIntPipe) patientId: number,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.fertilityService.getSignedConsentsForPatient(
      user.hospitalId,
      patientId,
    );
  }

  @AuditInTransaction()
  @Post('cryo/items/:id/witness-verify')
  @Permissions('obgyn:manage')
  async verifyCryoWitnessScan(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: VerifyCryoWitnessEventDto,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.fertilityService.verifyCryoWitnessScan(
      user.hospitalId,
      id,
      dto,
      user.sub,
    );
  }

  @Get('cryo/patient/:patientId')
  @Permissions('obgyn:view')
  async getCryoByPatient(
    @Param('patientId', ParseIntPipe) patientId: number,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.fertilityService.getCryoItemsByPatient(
      user.hospitalId,
      patientId,
    );
  }
}
