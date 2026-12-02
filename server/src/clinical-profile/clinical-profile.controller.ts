// src/clinical-profile/clinical-profile.controller.ts
// =====================================================================
// Patient Clinical Profile REST API
// =====================================================================

import {
  Controller,
  Get,
  Post,
  Put,
  Patch,
  Delete,
  Param,
  Body,
  ParseIntPipe,
  UseGuards,
  Request,
} from '@nestjs/common';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { PermissionsGuard } from '../auth/permissions.guard';
import { Permissions } from '../auth/permissions.decorator';
import type { JwtPayload } from '../auth/jwt-payload.type';
import { ClinicalProfileService } from './clinical-profile.service';
import {
  CreateProblemDto,
  UpdateProblemDto,
  UpsertMedicalHistoryDto,
  CreatePMHEntryDto,
  CreateSurgicalEntryDto,
  CreateFamilyHistoryDto,
  CreateHomeMedicationDto,
  UpdateHomeMedicationDto,
} from './dto/clinical-profile.dto';

interface AuthenticatedRequest {
  user: JwtPayload & { id?: number };
}

@Controller('patients/:patientId')
@UseGuards(JwtAuthGuard, PermissionsGuard)
export class ClinicalProfileController {
  constructor(private readonly service: ClinicalProfileService) {}

  private resolveUserId(req: AuthenticatedRequest): number {
    return req.user.id ?? req.user.sub;
  }

  // ======================== Clinical Summary ========================

  @Permissions('clinical-profile:view')
  @Get('clinical-summary')
  async getClinicalSummary(
    @Param('patientId', ParseIntPipe) patientId: number,
    @Request() req: AuthenticatedRequest,
  ) {
    return this.service.getClinicalSummary(patientId, req.user.hospitalId);
  }

  // ======================== Problem List ========================

  @Permissions('clinical-profile:view')
  @Get('problems')
  async getProblems(
    @Param('patientId', ParseIntPipe) patientId: number,
    @Request() req: AuthenticatedRequest,
  ) {
    return this.service.getProblems(patientId, req.user.hospitalId);
  }

  @Permissions('clinical-profile:manage')
  @Post('problems')
  async createProblem(
    @Param('patientId', ParseIntPipe) patientId: number,
    @Body() dto: CreateProblemDto,
    @Request() req: AuthenticatedRequest,
  ) {
    return this.service.createProblem(
      patientId,
      req.user.hospitalId,
      this.resolveUserId(req),
      dto,
    );
  }

  @Permissions('clinical-profile:manage')
  @Patch('problems/:problemId')
  async updateProblem(
    @Param('problemId', ParseIntPipe) problemId: number,
    @Body() dto: UpdateProblemDto,
    @Request() req: AuthenticatedRequest,
  ) {
    return this.service.updateProblem(problemId, req.user.hospitalId, dto);
  }

  @Permissions('clinical-profile:manage')
  @Delete('problems/:problemId')
  async deleteProblem(
    @Param('problemId', ParseIntPipe) problemId: number,
    @Request() req: AuthenticatedRequest,
  ) {
    return this.service.deleteProblem(problemId, req.user.hospitalId);
  }

  // ======================== Medical History ========================

  @Permissions('clinical-profile:view')
  @Get('medical-history')
  async getMedicalHistory(
    @Param('patientId', ParseIntPipe) patientId: number,
    @Request() req: AuthenticatedRequest,
  ) {
    return this.service.getMedicalHistory(patientId, req.user.hospitalId);
  }

  @Permissions('clinical-profile:manage')
  @Put('medical-history')
  async upsertMedicalHistory(
    @Param('patientId', ParseIntPipe) patientId: number,
    @Body() dto: UpsertMedicalHistoryDto,
    @Request() req: AuthenticatedRequest,
  ) {
    return this.service.upsertMedicalHistory(
      patientId,
      req.user.hospitalId,
      dto,
    );
  }

  // ======================== PMH Entries ========================

  @Permissions('clinical-profile:manage')
  @Post('pmh-entries')
  async createPMHEntry(
    @Param('patientId', ParseIntPipe) patientId: number,
    @Body() dto: CreatePMHEntryDto,
    @Request() req: AuthenticatedRequest,
  ) {
    return this.service.createPMHEntry(patientId, req.user.hospitalId, dto);
  }

  @Permissions('clinical-profile:manage')
  @Delete('pmh-entries/:entryId')
  async deletePMHEntry(
    @Param('entryId', ParseIntPipe) entryId: number,
    @Request() req: AuthenticatedRequest,
  ) {
    return this.service.deletePMHEntry(entryId, req.user.hospitalId);
  }

  // ======================== Surgical Entries ========================

  @Permissions('clinical-profile:manage')
  @Post('surgical-entries')
  async createSurgicalEntry(
    @Param('patientId', ParseIntPipe) patientId: number,
    @Body() dto: CreateSurgicalEntryDto,
    @Request() req: AuthenticatedRequest,
  ) {
    return this.service.createSurgicalEntry(
      patientId,
      req.user.hospitalId,
      dto,
    );
  }

  @Permissions('clinical-profile:manage')
  @Delete('surgical-entries/:entryId')
  async deleteSurgicalEntry(
    @Param('entryId', ParseIntPipe) entryId: number,
    @Request() req: AuthenticatedRequest,
  ) {
    return this.service.deleteSurgicalEntry(entryId, req.user.hospitalId);
  }

  // ======================== Family History ========================

  @Permissions('clinical-profile:manage')
  @Post('family-history')
  async createFamilyHistoryEntry(
    @Param('patientId', ParseIntPipe) patientId: number,
    @Body() dto: CreateFamilyHistoryDto,
    @Request() req: AuthenticatedRequest,
  ) {
    return this.service.createFamilyHistoryEntry(
      patientId,
      req.user.hospitalId,
      dto,
    );
  }

  @Permissions('clinical-profile:manage')
  @Delete('family-history/:entryId')
  async deleteFamilyHistoryEntry(
    @Param('entryId', ParseIntPipe) entryId: number,
    @Request() req: AuthenticatedRequest,
  ) {
    return this.service.deleteFamilyHistoryEntry(entryId, req.user.hospitalId);
  }

  // ======================== Home Medications ========================

  @Permissions('clinical-profile:view')
  @Get('home-medications')
  async getHomeMedications(
    @Param('patientId', ParseIntPipe) patientId: number,
    @Request() req: AuthenticatedRequest,
  ) {
    return this.service.getHomeMedications(patientId, req.user.hospitalId);
  }

  @Permissions('clinical-profile:manage')
  @Post('home-medications')
  async createHomeMedication(
    @Param('patientId', ParseIntPipe) patientId: number,
    @Body() dto: CreateHomeMedicationDto,
    @Request() req: AuthenticatedRequest,
  ) {
    return this.service.createHomeMedication(
      patientId,
      req.user.hospitalId,
      this.resolveUserId(req),
      dto,
    );
  }

  @Permissions('clinical-profile:manage')
  @Patch('home-medications/:medicationId')
  async updateHomeMedication(
    @Param('medicationId', ParseIntPipe) medicationId: number,
    @Body() dto: UpdateHomeMedicationDto,
    @Request() req: AuthenticatedRequest,
  ) {
    return this.service.updateHomeMedication(
      medicationId,
      req.user.hospitalId,
      dto,
    );
  }

  @Permissions('clinical-profile:manage')
  @Post('home-medications/:medicationId/verify')
  async verifyHomeMedication(
    @Param('medicationId', ParseIntPipe) medicationId: number,
    @Request() req: AuthenticatedRequest,
  ) {
    return this.service.verifyHomeMedication(
      medicationId,
      req.user.hospitalId,
      this.resolveUserId(req),
    );
  }

  @Permissions('clinical-profile:manage')
  @Delete('home-medications/:medicationId')
  async deleteHomeMedication(
    @Param('medicationId', ParseIntPipe) medicationId: number,
    @Request() req: AuthenticatedRequest,
  ) {
    return this.service.deleteHomeMedication(medicationId, req.user.hospitalId);
  }
}
