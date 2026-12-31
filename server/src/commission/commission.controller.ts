// src/commission/commission.controller.ts

import {
  Controller,
  Get,
  Post,
  Delete,
  Body,
  Param,
  Put,
  Req,
  UseGuards,
  ParseIntPipe,
} from '@nestjs/common';
import { CommissionService } from './commission.service';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { PermissionsGuard } from '../auth/permissions.guard';
import { Permissions } from '../auth/permissions.decorator';
import { AuditInTransaction } from '../audit/audit.decorator';
import type { JwtPayload } from '../auth/jwt-payload.type';
import type { CommissionBasisMode, ServiceType } from '@prisma/client';

interface AuthenticatedRequest {
  user: JwtPayload;
}

interface UpsertCommissionRuleBody {
  serviceType: ServiceType;
  doctorId?: number | null;
  doctorRate: string | number;
}

@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('commission-rules')
export class CommissionController {
  constructor(private readonly commissionService: CommissionService) {}

  private readRateInput(value: unknown): string | number {
    if (typeof value === 'number' || typeof value === 'string') {
      return value;
    }
    return '';
  }

  /**
   * GET /commission-rules/basis — جلب وضع احتساب العمولات المعتمد للمؤسسة
   */
  @Permissions('commission:view', 'payroll:view')
  @Get('basis')
  async getBasisMode(@Req() req: AuthenticatedRequest) {
    return this.commissionService.getCommissionBasisMode(req.user.hospitalId);
  }

  /**
   * PUT /commission-rules/basis — تحديث وضع احتساب العمولات المعتمد للمؤسسة
   */
  @AuditInTransaction()
  @Permissions('commission:manage', 'payroll:approve', 'payroll:manage')
  @Put('basis')
  async setBasisMode(
    @Req() req: AuthenticatedRequest,
    @Body() body: { commissionBasisMode: CommissionBasisMode },
  ) {
    return this.commissionService.setCommissionBasisMode(
      req.user.hospitalId,
      req.user.sub,
      body.commissionBasisMode,
    );
  }

  /**
   * GET /commission-rules — جلب جميع القواعد
   */
  @Permissions('commission:view')
  @Get()
  async findAll(@Req() req: AuthenticatedRequest) {
    return this.commissionService.findAll(req.user.hospitalId);
  }

  /**
   * POST /commission-rules — إنشاء/تحديث قاعدة
   */
  @Permissions('commission:manage')
  @Post()
  async upsert(
    @Req() req: AuthenticatedRequest,
    @Body() body: UpsertCommissionRuleBody,
  ) {
    return this.commissionService.upsert(req.user.hospitalId, {
      serviceType: body.serviceType,
      doctorId: body.doctorId || null,
      doctorRate: this.readRateInput(body.doctorRate),
    });
  }

  /**
   * POST /commission-rules/bulk — تحديث مجموعة قواعد
   */
  @Permissions('commission:manage')
  @Post('bulk')
  async bulkUpsert(
    @Req() req: AuthenticatedRequest,
    @Body() body: { rules: UpsertCommissionRuleBody[] },
  ) {
    return this.commissionService.bulkUpsert(req.user.hospitalId, body.rules);
  }

  /**
   * DELETE /commission-rules/:id — حذف قاعدة
   */
  @Permissions('commission:manage')
  @Delete(':id')
  async remove(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.commissionService.remove(req.user.hospitalId, id);
  }
}
