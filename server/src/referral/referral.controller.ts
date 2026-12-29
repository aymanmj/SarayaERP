import { RequireFeature } from '../licensing/license.decorator';
import { SystemFeature } from '../licensing/enums/system-features.enum';
// src/referral/referral.controller.ts

import {
  Controller,
  Get,
  Post,
  Patch,
  Param,
  Body,
  Req,
  ParseIntPipe,
  UseGuards,
} from '@nestjs/common';
import { ReferralService } from './referral.service';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { PermissionsGuard } from '../auth/permissions.guard';
import { Permissions } from '../auth/permissions.decorator';
import type { JwtPayload } from '../auth/jwt-payload.type';

interface AuthenticatedRequest {
  user: JwtPayload;
}

type CreateReferralBody = Parameters<ReferralService['create']>[2];

@UseGuards(JwtAuthGuard, PermissionsGuard)
@RequireFeature(SystemFeature.ARCHIVE_DMS)
@Controller('referrals')
export class ReferralController {
  constructor(private readonly referralService: ReferralService) {}

  @Post()
  @Permissions('referral:manage')
  async create(
    @Req() req: AuthenticatedRequest,
    @Body() body: CreateReferralBody,
  ) {
    return this.referralService.create(req.user.hospitalId, req.user.sub, body);
  }

  @Get('sent')
  @Permissions('referral:manage')
  async findSent(@Req() req: AuthenticatedRequest) {
    return this.referralService.findSent(req.user.hospitalId, req.user.sub);
  }

  @Get('received')
  @Permissions('referral:manage')
  async findReceived(@Req() req: AuthenticatedRequest) {
    return this.referralService.findReceived(req.user.hospitalId, req.user.sub);
  }

  @Get()
  @Permissions('referral:manage')
  async findAll(@Req() req: AuthenticatedRequest) {
    return this.referralService.findAll(req.user.hospitalId);
  }

  @Patch(':id/accept')
  @Permissions('referral:manage')
  async accept(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.referralService.accept(req.user.hospitalId, id, req.user.sub);
  }

  @Patch(':id/complete')
  @Permissions('referral:manage')
  async complete(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseIntPipe) id: number,
    @Body() body: { notes?: string },
  ) {
    return this.referralService.complete(
      req.user.hospitalId,
      id,
      req.user.sub,
      body.notes,
    );
  }

  @Patch(':id/reject')
  @Permissions('referral:manage')
  async reject(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseIntPipe) id: number,
    @Body() body: { notes?: string },
  ) {
    return this.referralService.reject(
      req.user.hospitalId,
      id,
      req.user.sub,
      body.notes,
    );
  }

  @Patch(':id/cancel')
  @Permissions('referral:manage')
  async cancel(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.referralService.cancel(req.user.hospitalId, id, req.user.sub);
  }
}
