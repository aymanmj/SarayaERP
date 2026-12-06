import type { JwtPayload } from '../auth/jwt-payload.type';
// src/attendance/attendance.controller.ts

import {
  Body,
  Controller,
  Get,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { AttendanceService } from './attendance.service';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { PermissionsGuard } from '../auth/permissions.guard';
import { Permissions } from '../auth/permissions.decorator';
import { RequireFeature } from '../licensing/license.decorator';
import { SystemFeature } from '../licensing/enums/system-features.enum';
import { BulkPunchDto, CreatePunchDto } from './dto/attendance.dto';

@UseGuards(JwtAuthGuard, PermissionsGuard)
@RequireFeature(SystemFeature.HR)
@Controller('attendance')
export class AttendanceController {
  constructor(private readonly attendanceService: AttendanceService) {}

  // تسجيل بصمة واحدة (Live API)
  @Post('punch')
  @Permissions('attendance:manage')
  async logPunch(
    @Req() req: { user: JwtPayload },
    @Body() dto: CreatePunchDto,
  ) {
    return this.attendanceService.processPunch(dto, req.user?.hospitalId);
  }

  // استيراد بصمات متعددة (من ملف أو جهاز)
  @Post('bulk-import')
  @Permissions('attendance:manage')
  async bulkImport(
    @Req() req: { user: JwtPayload },
    @Body() dto: BulkPunchDto,
  ) {
    return this.attendanceService.processBulkPunches(
      dto.punches,
      req.user?.hospitalId,
    );
  }

  // عرض السجلات
  @Get()
  @Permissions('attendance:manage')
  async list(
    @Req() req: { user: JwtPayload },
    @Query('from') from?: string,
    @Query('to') to?: string,
    @Query('userId') userId?: string,
  ) {
    const dateFrom = from ? new Date(from) : undefined;
    const dateTo = to ? new Date(to) : undefined;
    const uId = userId ? Number(userId) : undefined;

    return this.attendanceService.getRecords(
      req.user.hospitalId,
      dateFrom,
      dateTo,
      uId,
    );
  }

  @Post('upload')
  @Permissions('attendance:manage')
  async uploadAttendanceFile(
    @Req() req: { user: JwtPayload },
    @Body() body: { data: any[] },
  ) {
    // body.data متوقع أن تكون مصفوفة: [{ employeeId: 101, timestamp: '2025-02-01 08:00:00' }, ...]
    return this.attendanceService.processBulkPunches(
      body.data,
      req.user?.hospitalId,
    );
  }
}
