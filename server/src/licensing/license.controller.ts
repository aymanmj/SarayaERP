// server/src/licensing/license.controller.ts
// Professional Licensing System 4.1 - Smart Renewal & Remote Lease Sync

import {
  Controller,
  Get,
  Post,
  Body,
  BadRequestException,
  HttpCode,
  HttpStatus,
  UseGuards,
} from '@nestjs/common';
import { LicenseService } from './license.service';
import { Public } from './license.decorator';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { PermissionsGuard } from '../auth/permissions.guard';
import { Permissions } from '../auth/permissions.decorator';

@Controller('license')
export class LicenseController {
  constructor(private readonly licenseService: LicenseService) {}

  @Public()
  @Get('status')
  getStatus() {
    const status = this.licenseService.getStatus(true);
    const {
      isValid,
      licenseId,
      plan,
      hospitalName,
      expiryDate,
      maxUsers,
      maxWorkstations,
      modules,
      isGracePeriod,
      isExpired,
      daysRemaining,
      graceDaysRemaining,
      subscriptionState,
      enforcementMode,
      isReadOnly,
      reason,
      offlineMode,
      lastSyncedAt,
      error,
      machineId,
    } = status;
    return {
      isValid,
      ...(licenseId !== undefined ? { licenseId } : {}),
      ...(plan !== undefined ? { plan } : {}),
      ...(hospitalName !== undefined ? { hospitalName } : {}),
      ...(expiryDate !== undefined ? { expiryDate } : {}),
      ...(maxUsers !== undefined ? { maxUsers } : {}),
      ...(maxWorkstations !== undefined ? { maxWorkstations } : {}),
      ...(modules !== undefined ? { modules } : {}),
      ...(isGracePeriod !== undefined ? { isGracePeriod } : {}),
      ...(isExpired !== undefined ? { isExpired } : {}),
      ...(daysRemaining !== undefined ? { daysRemaining } : {}),
      ...(graceDaysRemaining !== undefined ? { graceDaysRemaining } : {}),
      ...(subscriptionState !== undefined ? { subscriptionState } : {}),
      ...(enforcementMode !== undefined ? { enforcementMode } : {}),
      ...(isReadOnly !== undefined ? { isReadOnly } : {}),
      ...(reason !== undefined ? { reason } : {}),
      ...(offlineMode !== undefined ? { offlineMode } : {}),
      ...(lastSyncedAt !== undefined ? { lastSyncedAt } : {}),
      ...(error !== undefined ? { error } : {}),
      ...(isValid && !isGracePeriod && !isReadOnly ? {} : { machineId }),
    };
  }

  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @Permissions('admin:view')
  @Get('machine-id')
  getMachineId() {
    return {
      machineId: this.licenseService.getMachineId(),
    };
  }

  @Public()
  @Get('features')
  getFeatures() {
    return this.licenseService.getActiveEditionAndFeatures();
  }

  @Public()
  @Post('activate')
  @HttpCode(HttpStatus.OK)
  activate(@Body() body: { key: string }) {
    if (!body.key || typeof body.key !== 'string') {
      throw new BadRequestException('يرجى إدخال مفتاح الترخيص.');
    }

    const result = this.licenseService.activateLicense(body.key.trim());

    if (!result.success) {
      throw new BadRequestException(result.message);
    }

    return result;
  }

  @Public()
  @Post('renew')
  @HttpCode(HttpStatus.OK)
  renew(@Body() body: { key: string }) {
    if (!body.key || typeof body.key !== 'string') {
      throw new BadRequestException('يرجى إدخال مفتاح التجديد.');
    }

    const result = this.licenseService.renewLicense(body.key.trim());

    if (!result.success) {
      throw new BadRequestException(result.message);
    }

    return result;
  }

  @Public()
  @Post('sync')
  @HttpCode(HttpStatus.OK)
  async sync() {
    return this.licenseService.syncWithControlPlane();
  }

  @Public()
  @Get('info')
  getInfo() {
    const status = this.licenseService.getStatus();
    return {
      ...(status.isValid && !status.isGracePeriod && !status.isReadOnly
        ? {}
        : { machineId: status.machineId }),
      isValid: status.isValid,
      details: status.isValid
        ? {
            licenseId: status.licenseId,
            plan: status.plan,
            hospitalName: status.hospitalName,
            expiryDate: status.expiryDate,
            maxUsers: status.maxUsers,
            modules: status.modules,
            isGracePeriod: status.isGracePeriod,
            isExpired: status.isExpired,
            daysRemaining: status.daysRemaining,
            graceDaysRemaining: status.graceDaysRemaining,
            subscriptionState: status.subscriptionState,
            enforcementMode: status.enforcementMode,
            isReadOnly: status.isReadOnly,
            reason: status.reason,
            lastSyncedAt: status.lastSyncedAt,
          }
        : null,
    };
  }
}
