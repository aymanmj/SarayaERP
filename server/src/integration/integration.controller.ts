import { RequireFeature } from '../licensing/license.decorator';
import { SystemFeature } from '../licensing/enums/system-features.enum';
// src/integration/integration.controller.ts

import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  NotFoundException,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { IntegrationProtocol, Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { PermissionsGuard } from '../auth/permissions.guard';
import { Permissions } from '../auth/permissions.decorator';
import type { JwtPayload } from '../auth/jwt-payload.type';
import { OutboundQueueService } from './outbound-queue.service';
import { IntegrationService } from './integration.service';

interface AuthenticatedRequest {
  user: JwtPayload;
}

interface CreateDeviceBody {
  name: string;
  type: string;
  protocol?: IntegrationProtocol;
  ipAddress: string;
  port: number | string;
}

interface UpdateDeviceBody {
  name?: string;
  type?: string;
  protocol?: IntegrationProtocol;
  ipAddress?: string;
  port?: number | string;
  isActive?: boolean;
}

interface CreateMappingBody {
  labTestId: number | string;
  deviceCode: string;
}

interface SimulateMessageBody {
  rawMessage: string;
  protocol?: IntegrationProtocol;
}

@UseGuards(JwtAuthGuard, PermissionsGuard)
@Permissions('integration:manage')
@RequireFeature(SystemFeature.DEVICE_INTEGRATION)
@Controller('integration')
export class IntegrationController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly outboundQueue: OutboundQueueService,
    private readonly integrationService: IntegrationService,
  ) {}

  // 1. Device Registry (strictly tenant-isolated by hospitalId)
  @Get('devices')
  async listDevices(@Req() req: AuthenticatedRequest) {
    return this.prisma.medicalDevice.findMany({
      where: { hospitalId: req.user.hospitalId },
      include: {
        _count: { select: { mappings: true } },
      },
      orderBy: { id: 'desc' },
    });
  }

  @Post('devices')
  async createDevice(
    @Req() req: AuthenticatedRequest,
    @Body() body: CreateDeviceBody,
  ) {
    const port = Number(body.port);
    if (!body.name?.trim() || !Number.isInteger(port) || port <= 0) {
      throw new BadRequestException('اسم الجهاز ورقم المنفذ الصحيح مطلوبان.');
    }
    return this.prisma.medicalDevice.create({
      data: {
        hospitalId: req.user.hospitalId,
        name: body.name.trim(),
        type: body.type,
        protocol: body.protocol ?? IntegrationProtocol.HL7_V2,
        ipAddress: body.ipAddress.trim(),
        port,
        isActive: true,
      },
    });
  }

  @Patch('devices/:id')
  async updateDevice(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseIntPipe) id: number,
    @Body() body: UpdateDeviceBody,
  ) {
    const existing = await this.prisma.medicalDevice.findFirst({
      where: { id, hospitalId: req.user.hospitalId },
      select: { id: true },
    });
    if (!existing) {
      throw new NotFoundException('الجهاز غير موجود في هذه المؤسسة.');
    }

    return this.prisma.medicalDevice.update({
      where: { id: existing.id },
      data: {
        ...(body.name !== undefined ? { name: body.name.trim() } : {}),
        ...(body.type !== undefined ? { type: body.type } : {}),
        ...(body.protocol !== undefined ? { protocol: body.protocol } : {}),
        ...(body.ipAddress !== undefined
          ? { ipAddress: body.ipAddress.trim() }
          : {}),
        ...(body.port !== undefined ? { port: Number(body.port) } : {}),
        ...(body.isActive !== undefined ? { isActive: body.isActive } : {}),
      },
    });
  }

  @Delete('devices/:id')
  async deleteDevice(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseIntPipe) id: number,
  ) {
    const existing = await this.prisma.medicalDevice.findFirst({
      where: { id, hospitalId: req.user.hospitalId },
      select: { id: true },
    });
    if (!existing) {
      throw new NotFoundException('الجهاز غير موجود في هذه المؤسسة.');
    }

    return this.prisma.$transaction(async (tx) => {
      await tx.testMapping.deleteMany({ where: { deviceId: existing.id } });
      await tx.integrationLog.deleteMany({ where: { deviceId: existing.id } });
      return tx.medicalDevice.delete({ where: { id: existing.id } });
    });
  }

  // 2. Test Code Mapping (strictly tenant-isolated)
  @Get('devices/:id/mappings')
  async getMappings(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseIntPipe) id: number,
  ) {
    const device = await this.prisma.medicalDevice.findFirst({
      where: { id, hospitalId: req.user.hospitalId },
      select: { id: true },
    });
    if (!device) {
      throw new NotFoundException('الجهاز غير موجود في هذه المؤسسة.');
    }

    return this.prisma.testMapping.findMany({
      where: { deviceId: device.id },
      include: { labTest: true },
      orderBy: { id: 'desc' },
    });
  }

  @Post('devices/:id/mappings')
  async createMapping(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseIntPipe) deviceId: number,
    @Body() body: CreateMappingBody,
  ) {
    const labTestId = Number(body.labTestId);
    const deviceCode = body.deviceCode?.trim();
    if (!Number.isInteger(labTestId) || labTestId <= 0 || !deviceCode) {
      throw new BadRequestException('التحليل وكود الجهاز مطلوبان.');
    }

    const [device, labTest] = await Promise.all([
      this.prisma.medicalDevice.findFirst({
        where: { id: deviceId, hospitalId: req.user.hospitalId },
        select: { id: true },
      }),
      this.prisma.labTest.findFirst({
        where: { id: labTestId, hospitalId: req.user.hospitalId },
        select: { id: true },
      }),
    ]);

    if (!device) {
      throw new NotFoundException('الجهاز غير موجود في هذه المؤسسة.');
    }
    if (!labTest) {
      throw new NotFoundException('التحليل المخبري غير موجود في هذه المؤسسة.');
    }

    return this.prisma.testMapping.create({
      data: {
        deviceId: device.id,
        labTestId: labTest.id,
        deviceTestCode: deviceCode,
      },
      include: { labTest: true },
    });
  }

  @Delete('mappings/:id')
  async deleteMapping(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseIntPipe) id: number,
  ) {
    const mapping = await this.prisma.testMapping.findFirst({
      where: { id, device: { hospitalId: req.user.hospitalId } },
      select: { id: true },
    });
    if (!mapping) {
      throw new NotFoundException('ربط الكود غير موجود في هذه المؤسسة.');
    }

    return this.prisma.testMapping.delete({ where: { id: mapping.id } });
  }

  // 3. Integration Logs & Diagnostics
  @Get('logs')
  async getLogs(
    @Req() req: AuthenticatedRequest,
    @Query('deviceId') deviceId?: string,
    @Query('status') status?: string,
  ) {
    const where: Prisma.IntegrationLogWhereInput = {
      device: { hospitalId: req.user.hospitalId },
    };
    if (deviceId) where.deviceId = Number(deviceId);
    if (status) where.status = status;

    return this.prisma.integrationLog.findMany({
      where,
      include: { device: { select: { name: true, protocol: true } } },
      orderBy: { createdAt: 'desc' },
      take: 100,
    });
  }

  @Post('devices/:id/test-connection')
  async testConnection(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.integrationService.testDeviceConnection(
      req.user.hospitalId,
      id,
    );
  }

  @Post('devices/:id/simulate')
  async simulateMessage(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseIntPipe) id: number,
    @Body() body: SimulateMessageBody,
  ) {
    return this.integrationService.simulateInboundMessage(
      req.user.hospitalId,
      id,
      body.rawMessage,
      body.protocol,
    );
  }

  @Post('logs/:id/retry')
  async retryLog(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.integrationService.retryInboundLog(req.user.hospitalId, id);
  }

  // 4. Listener & Outbound Queue Status
  @Get('listener-status')
  async getListenerStatus() {
    const [listeners, queue] = await Promise.all([
      Promise.resolve(this.integrationService.getListenerStatus()),
      this.outboundQueue.getQueueStatus(),
    ]);
    return { listeners, queue };
  }

  @Get('queue/status')
  async getQueueStatus() {
    return this.outboundQueue.getQueueStatus();
  }
}
