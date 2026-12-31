// src/commission/doctor-settlement.controller.ts
import {
  Body,
  Controller,
  Get,
  Param,
  ParseIntPipe,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import type {
  CommissionBasisMode,
  DoctorSettlementStatus,
} from '@prisma/client';
import {
  DoctorSettlementService,
  type CreateDoctorSettlementInput,
  type DisburseDoctorSettlementInput,
} from './doctor-settlement.service';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { PermissionsGuard } from '../auth/permissions.guard';
import { Permissions } from '../auth/permissions.decorator';
import { AuditInTransaction } from '../audit/audit.decorator';
import { RequireFeature } from '../licensing/license.decorator';
import { SystemFeature } from '../licensing/enums/system-features.enum';
import type { JwtPayload } from '../auth/jwt-payload.type';

type AuthedReq = { user: JwtPayload };

@UseGuards(JwtAuthGuard, PermissionsGuard)
@RequireFeature(SystemFeature.HR)
@Controller('doctor-settlements')
export class DoctorSettlementController {
  constructor(private readonly service: DoctorSettlementService) {}

  @Get('preview')
  @Permissions('commission:view', 'payroll:view')
  preview(
    @Req() req: AuthedReq,
    @Query('doctorId', ParseIntPipe) doctorId: number,
    @Query('from') from: string,
    @Query('to') to: string,
    @Query('basisMode') basisMode?: CommissionBasisMode,
    @Query('withholdingTaxRate') withholdingTaxRate?: string,
  ) {
    return this.service.preview(req.user.hospitalId, {
      doctorId,
      from,
      to,
      basisMode,
      withholdingTaxRate,
    });
  }

  @Get()
  @Permissions('commission:view', 'payroll:view')
  findAll(
    @Req() req: AuthedReq,
    @Query('doctorId') doctorId?: string,
    @Query('status') status?: DoctorSettlementStatus,
  ) {
    return this.service.findAll(req.user.hospitalId, {
      doctorId: doctorId ? Number(doctorId) : undefined,
      status,
    });
  }

  @Get(':id')
  @Permissions('commission:view', 'payroll:view')
  findOne(@Req() req: AuthedReq, @Param('id', ParseIntPipe) id: number) {
    return this.service.findOne(req.user.hospitalId, id);
  }

  @Post()
  @AuditInTransaction()
  @Permissions('commission:manage', 'payroll:prepare', 'payroll:manage')
  createDraft(
    @Req() req: AuthedReq,
    @Body() body: CreateDoctorSettlementInput,
  ) {
    return this.service.createDraft(req.user.hospitalId, req.user.sub, body);
  }

  @Post(':id/submit')
  @AuditInTransaction()
  @Permissions('commission:manage', 'payroll:prepare', 'payroll:manage')
  submit(@Req() req: AuthedReq, @Param('id', ParseIntPipe) id: number) {
    return this.service.submit(req.user.hospitalId, id, req.user.sub);
  }

  @Post(':id/approve')
  @AuditInTransaction()
  @Permissions('payroll:approve', 'payroll:manage')
  approve(@Req() req: AuthedReq, @Param('id', ParseIntPipe) id: number) {
    return this.service.approve(req.user.hospitalId, id, req.user.sub);
  }

  @Post(':id/disburse')
  @AuditInTransaction()
  @Permissions('payroll:disburse', 'payroll:manage')
  disburse(
    @Req() req: AuthedReq,
    @Param('id', ParseIntPipe) id: number,
    @Body() body: DisburseDoctorSettlementInput,
  ) {
    return this.service.disburse(req.user.hospitalId, id, req.user.sub, body);
  }

  @Post(':id/reverse')
  @AuditInTransaction()
  @Permissions('payroll:reverse', 'payroll:manage')
  reverse(
    @Req() req: AuthedReq,
    @Param('id', ParseIntPipe) id: number,
    @Body() body: { reason: string },
  ) {
    return this.service.reverse(
      req.user.hospitalId,
      id,
      req.user.sub,
      body?.reason ?? '',
    );
  }
}
