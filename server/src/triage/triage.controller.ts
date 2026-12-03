// src/triage/triage.controller.ts

import { Body, Controller, Get, Post, Req, UseGuards } from '@nestjs/common';
import { TriageService } from './triage.service';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { PermissionsGuard } from '../auth/permissions.guard';
import { Permissions } from '../auth/permissions.decorator';
import { TriageLevel } from '@prisma/client';
import type { JwtPayload } from '../auth/jwt-payload.type';

interface AuthenticatedRequest {
  user: JwtPayload;
}

interface CreateTriageAssessmentBody {
  encounterId: number | string;
  level: TriageLevel;
  chiefComplaint: string;
  vitals: Parameters<TriageService['createAssessment']>[0]['vitals'];
  notes?: string;
}

interface SuggestTriageBody {
  vitals: Parameters<TriageService['suggestTriageLevel']>[0];
}

@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('triage')
export class TriageController {
  constructor(private readonly triageService: TriageService) {}

  @Get('waiting')
  @Permissions(
    'triage:view',
    'nursing:triage:view',
    'triage:manage',
    'nursing:triage:manage',
  )
  async getWaiting(@Req() req: AuthenticatedRequest) {
    return this.triageService.getWaitingList(req.user.hospitalId);
  }

  @Post('assess')
  @Permissions('triage:manage', 'nursing:triage:manage')
  async createAssessment(
    @Req() req: AuthenticatedRequest,
    @Body() body: CreateTriageAssessmentBody,
  ) {
    return this.triageService.createAssessment({
      hospitalId: req.user.hospitalId,
      userId: req.user.sub,
      encounterId: Number(body.encounterId),
      level: body.level,
      chiefComplaint: body.chiefComplaint,
      vitals: body.vitals,
      notes: body.notes,
    });
  }
  @Post('suggest')
  @Permissions(
    'triage:view',
    'nursing:triage:view',
    'triage:manage',
    'nursing:triage:manage',
  )
  suggestLevel(@Body() body: SuggestTriageBody) {
    return {
      suggestedLevel: this.triageService.suggestTriageLevel(body.vitals),
    };
  }
}
