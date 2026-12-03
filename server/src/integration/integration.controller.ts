// src/integration/integration.controller.ts

import {
  Body,
  Controller,
  Get,
  Post,
  Param,
  Delete,
  Patch,
  UseGuards,
  Req,
  ParseIntPipe,
  Query,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { PermissionsGuard } from '../auth/permissions.guard';
import { Permissions } from '../auth/permissions.decorator';
import { IntegrationProtocol, Prisma } from '@prisma/client';
import type { JwtPayload } from '../auth/jwt-payload.type';
import { OutboundQueueService } from './outbound-queue.service';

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
  ipAddress?: string;
  port?: number | string;
  isActive?: boolean;
}

interface CreateMappingBody {
  labTestId: number | string;
  deviceCode: string;
}

@UseGuards(JwtAuthGuard, PermissionsGuard)
@Permissions('integration:manage') // صلاحية للأدمن أو مسؤول الـ IT
@Controller('integration')
export class IntegrationController {
  constructor(
    private prisma: PrismaService,
    private outboundQueue: OutboundQueueService,
  ) {}

  // 1. إدارة الأجهزة (Devices)
  @Get('devices')
  async listDevices(@Req() req: AuthenticatedRequest) {
    return this.prisma.medicalDevice.findMany({
      where: { hospitalId: req.user.hospitalId },
      include: {
        _count: { select: { mappings: true } }, // عدد التحاليل المربوطة
      },
    });
  }

  @Post('devices')
  async createDevice(
    @Req() req: AuthenticatedRequest,
    @Body() body: CreateDeviceBody,
  ) {
    return this.prisma.medicalDevice.create({
      data: {
        hospitalId: req.user.hospitalId,
        name: body.name,
        type: body.type, // LAB or RADIOLOGY
        protocol: body.protocol ?? IntegrationProtocol.HL7_V2,
        ipAddress: body.ipAddress,
        port: Number(body.port),
        isActive: true,
      },
    });
  }

  @Patch('devices/:id')
  async updateDevice(
    @Param('id', ParseIntPipe) id: number,
    @Body() body: UpdateDeviceBody,
  ) {
    return this.prisma.medicalDevice.update({
      where: { id },
      data: {
        name: body.name,
        ipAddress: body.ipAddress,
        port: body.port !== undefined ? Number(body.port) : undefined,
        isActive: body.isActive,
      },
    });
  }

  @Delete('devices/:id')
  async deleteDevice(@Param('id', ParseIntPipe) id: number) {
    // حذف المابينج والسجلات أولاً إذا أردت، أو الاعتماد على Cascade في الداتابيس
    return this.prisma.medicalDevice.delete({ where: { id } });
  }

  // 2. إدارة الـ Mapping (ربط الأكواد)
  @Get('devices/:id/mappings')
  async getMappings(@Param('id', ParseIntPipe) id: number) {
    return this.prisma.testMapping.findMany({
      where: { deviceId: id },
      include: {
        labTest: true,
      },
    });
  }

  @Post('devices/:id/mappings')
  async createMapping(
    @Param('id', ParseIntPipe) deviceId: number,
    @Body() body: CreateMappingBody,
  ) {
    // body: { labTestId: 1, deviceCode: 'GLU' }
    return this.prisma.testMapping.create({
      data: {
        deviceId,
        labTestId: Number(body.labTestId),
        deviceTestCode: body.deviceCode,
      },
    });
  }

  //   @Delete('mappings/:id')
  //   async deleteMapping(@Param('id', ParseIntPipe) id: number) {
  //     return this.prisma.testMapping.delete({ where: { id } });
  //   }

  @Delete('mappings/:id')
  async deleteMapping(@Param('id', ParseIntPipe) id: number) {
    return this.prisma.testMapping.delete({
      where: { id }, // تأكد أن الجدول هو TestMapping
    });
  }

  // 3. سجلات التكامل (Logs) - للمراقبة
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
      include: { device: { select: { name: true } } },
      orderBy: { createdAt: 'desc' },
      take: 100, // آخر 100 سجل
    });
  }

  // ============================================
  // 4. حالة الطابور الخارجي (Outbound Queue)
  // ============================================

  /**
   * GET /api/integration/queue/status
   * عرض حالة الطابور والاتصال — للوحة تحكم المسؤول
   */
  @Get('queue/status')
  async getQueueStatus() {
    return this.outboundQueue.getQueueStatus();
  }
}
