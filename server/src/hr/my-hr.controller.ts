// src/hr/my-hr.controller.ts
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
import type { LeaveType } from '@prisma/client';
import { MyHrService } from './my-hr.service';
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
@Controller('hr/my')
export class MyHrController {
  constructor(private readonly myHrService: MyHrService) {}

  @Get('profile')
  @Permissions('hr:self:view')
  getProfile(@Req() req: AuthedReq) {
    return this.myHrService.getMyProfile(req.user.hospitalId, req.user.sub);
  }

  @Get('payslips')
  @Permissions('hr:self:view')
  getPayslips(@Req() req: AuthedReq) {
    return this.myHrService.getMyPayslips(req.user.hospitalId, req.user.sub);
  }

  @Get('payslips/:slipId')
  @Permissions('hr:self:view')
  getPayslipDetail(
    @Req() req: AuthedReq,
    @Param('slipId', ParseIntPipe) slipId: number,
  ) {
    return this.myHrService.getMyPayslipDetail(
      req.user.hospitalId,
      req.user.sub,
      slipId,
    );
  }

  @Get('leaves')
  @Permissions('hr:self:view')
  getLeaves(@Req() req: AuthedReq) {
    return this.myHrService.getMyLeaves(req.user.hospitalId, req.user.sub);
  }

  @Post('leaves')
  @AuditInTransaction()
  @Permissions('hr:self:view', 'hr:leaves:request')
  requestLeave(
    @Req() req: AuthedReq,
    @Body()
    body: {
      type: LeaveType;
      startDate: string;
      endDate: string;
      reason?: string;
    },
  ) {
    return this.myHrService.requestMyLeave(
      req.user.hospitalId,
      req.user.sub,
      body,
    );
  }

  @Get('roster')
  @Permissions('hr:self:view')
  getRoster(@Req() req: AuthedReq, @Query('month') month?: string) {
    return this.myHrService.getMyRoster(
      req.user.hospitalId,
      req.user.sub,
      month,
    );
  }

  @Get('attendance')
  @Permissions('hr:self:view')
  getAttendance(@Req() req: AuthedReq, @Query('month') month?: string) {
    return this.myHrService.getMyAttendance(
      req.user.hospitalId,
      req.user.sub,
      month,
    );
  }

  @Get('commissions')
  @Permissions('hr:self:view')
  getCommissions(@Req() req: AuthedReq) {
    return this.myHrService.getMyCommissions(req.user.hospitalId, req.user.sub);
  }
}
