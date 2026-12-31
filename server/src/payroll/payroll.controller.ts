// src/payroll/payroll.controller.ts

import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseIntPipe,
  Post,
  Put,
  Query,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { Response } from 'express';
import {
  PayrollService,
  type DisbursePayrollInput,
  type StatutoryPolicyUpsertInput,
} from './payroll.service';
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
@Controller('payroll')
export class PayrollController {
  constructor(private readonly payrollService: PayrollService) {}

  // --- Static Libyan Post-2025 Statutory Policy routes (MUST precede :id) ---
  @Get('statutory-policy')
  @Permissions('payroll:view')
  getStatutoryPolicy(@Req() req: AuthedReq) {
    return this.payrollService.getStatutoryPolicy(req.user.hospitalId);
  }

  @Put('statutory-policy')
  @AuditInTransaction()
  @Permissions('payroll:approve', 'payroll:manage')
  upsertStatutoryPolicy(
    @Req() req: AuthedReq,
    @Body() body: StatutoryPolicyUpsertInput,
  ) {
    return this.payrollService.upsertStatutoryPolicy(
      req.user.hospitalId,
      req.user.sub,
      body,
    );
  }

  @Post('statutory-policy/seed-libya-2025')
  @AuditInTransaction()
  @Permissions('payroll:approve', 'payroll:manage')
  seedLibya2025(@Req() req: AuthedReq) {
    return this.payrollService.seedLibya2025StatutoryPolicy(
      req.user.hospitalId,
      req.user.sub,
    );
  }

  @Post('generate')
  @AuditInTransaction()
  @Permissions('payroll:prepare', 'payroll:manage')
  async generate(
    @Req() req: AuthedReq,
    @Body()
    body: {
      month: number;
      year: number;
      runType?: 'REGULAR' | 'OFF_CYCLE' | 'SUPPLEMENTAL';
    },
  ) {
    return this.payrollService.generatePayroll(
      req.user.hospitalId,
      req.user.sub,
      body.month,
      body.year,
      body.runType ?? 'REGULAR',
    );
  }

  @Get()
  @Permissions('payroll:view')
  async findAll(@Req() req: AuthedReq) {
    return this.payrollService.findAll(req.user.hospitalId);
  }

  @Get(':id/bank-export')
  @Permissions(
    'payroll:disburse',
    'payroll:approve',
    'payroll:view',
    'payroll:manage',
  )
  async exportBankFile(
    @Req() req: AuthedReq,
    @Param('id', ParseIntPipe) id: number,
    @Query('format') format: string | undefined,
    @Res() res: Response,
  ) {
    const normalized = (format || 'csv').toLowerCase();
    if (normalized !== 'csv' && normalized !== 'json') {
      throw new BadRequestException('صيغة التصدير المدعومة: csv أو json.');
    }
    const result = await this.payrollService.exportBankSalaryFile(
      req.user.hospitalId,
      id,
      normalized,
    );
    if (normalized === 'json') {
      res.json(result);
      return;
    }
    const csvRes = result as { filename: string; buffer: Buffer };
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="${csvRes.filename}"`,
    );
    res.send(csvRes.buffer);
  }

  @Get(':id/slips/:slipId')
  @Permissions('payroll:view')
  async getSlipDetail(
    @Req() req: AuthedReq,
    @Param('id', ParseIntPipe) id: number,
    @Param('slipId', ParseIntPipe) slipId: number,
  ) {
    return this.payrollService.getSlipDetail(req.user.hospitalId, id, slipId);
  }

  @Get(':id')
  @Permissions('payroll:view')
  async findOne(@Req() req: AuthedReq, @Param('id', ParseIntPipe) id: number) {
    return this.payrollService.findOne(req.user.hospitalId, id);
  }

  @Post(':id/submit')
  @AuditInTransaction()
  @Permissions('payroll:prepare', 'payroll:manage')
  async submitForFinanceReview(
    @Req() req: AuthedReq,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.payrollService.submitPayrollForFinanceReview(
      req.user.hospitalId,
      id,
      req.user.sub,
    );
  }

  @Post(':id/return')
  @AuditInTransaction()
  @Permissions('payroll:approve', 'payroll:manage')
  async returnToHr(
    @Req() req: AuthedReq,
    @Param('id', ParseIntPipe) id: number,
    @Body() body: { reason: string },
  ) {
    return this.payrollService.returnPayrollToHr(
      req.user.hospitalId,
      id,
      req.user.sub,
      body?.reason ?? '',
    );
  }

  @Post(':id/approve')
  @AuditInTransaction()
  @Permissions('payroll:approve', 'payroll:manage')
  async approve(@Req() req: AuthedReq, @Param('id', ParseIntPipe) id: number) {
    return this.payrollService.approvePayroll(
      req.user.hospitalId,
      id,
      req.user.sub,
    );
  }

  @Post(':id/disburse')
  @AuditInTransaction()
  @Permissions('payroll:disburse', 'payroll:manage')
  async disburse(
    @Req() req: AuthedReq,
    @Param('id', ParseIntPipe) id: number,
    @Body() body: DisbursePayrollInput,
  ) {
    return this.payrollService.disbursePayroll(
      req.user.hospitalId,
      id,
      req.user.sub,
      body,
    );
  }

  @Post(':id/slips/:slipId/release-hold')
  @AuditInTransaction()
  @Permissions('payroll:hold:release', 'payroll:disburse', 'payroll:manage')
  async releaseSlipHold(
    @Req() req: AuthedReq,
    @Param('id', ParseIntPipe) id: number,
    @Param('slipId', ParseIntPipe) slipId: number,
    @Body() body: { paymentMethod?: 'BANK' | 'CASH' },
  ) {
    return this.payrollService.releaseSlipHold(
      req.user.hospitalId,
      id,
      slipId,
      req.user.sub,
      body?.paymentMethod ?? 'BANK',
    );
  }

  @Post(':id/close')
  @AuditInTransaction()
  @Permissions('payroll:close', 'payroll:approve', 'payroll:manage')
  async close(@Req() req: AuthedReq, @Param('id', ParseIntPipe) id: number) {
    return this.payrollService.closePayroll(
      req.user.hospitalId,
      id,
      req.user.sub,
    );
  }

  @Post(':id/reverse')
  @AuditInTransaction()
  @Permissions('payroll:reverse', 'payroll:manage')
  async reverse(
    @Req() req: AuthedReq,
    @Param('id', ParseIntPipe) id: number,
    @Body() body: { reason: string },
  ) {
    return this.payrollService.reversePayroll(
      req.user.hospitalId,
      id,
      req.user.sub,
      body?.reason ?? '',
    );
  }

  @Delete(':id')
  @Permissions('payroll:prepare', 'payroll:manage')
  async remove(@Req() req: AuthedReq, @Param('id', ParseIntPipe) id: number) {
    return this.payrollService.deletePayroll(req.user.hospitalId, id);
  }
}
