import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { Sensitive } from '../audit/audit.decorator';

import { EncountersService } from './encounters.service';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { Permissions } from '../auth/permissions.decorator';
import { PermissionsGuard } from '../auth/permissions.guard';
import { CurrentUser } from '../auth/current-user.decorator';
import type { JwtPayload } from '../auth/jwt-payload.type';
import { EncounterType, EncounterStatus, Gender } from '@prisma/client';
import { IsEnum, IsInt, IsOptional, IsString, Min } from 'class-validator';

class CreateEncounterDto {
  @IsInt()
  @Min(1)
  patientId: number;

  @IsEnum(['OPD', 'ER', 'IPD', 'VIRTUAL', 'HOME'])
  type: EncounterType;

  @IsOptional()
  @IsInt()
  @Min(1)
  departmentId?: number;

  @IsOptional()
  @IsInt()
  @Min(1)
  doctorId?: number;

  @IsOptional()
  @IsString()
  chiefComplaint?: string;
}

@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('encounters')
export class EncountersController {
  constructor(private readonly encountersService: EncountersService) {}

  // الاستقبال أو الادمن يفتح Encounter
  @Post()
  @Permissions('encounters:manage')
  create(@Body() dto: CreateEncounterDto, @CurrentUser() user: JwtPayload) {
    return this.encountersService.createEncounter(user.hospitalId, {
      patientId: dto.patientId,
      type: dto.type,
      departmentId: dto.departmentId,
      doctorId: dto.doctorId,
      chiefComplaint: dto.chiefComplaint,
    });
  }

  @Get(':id')
  @Permissions('encounters:view')
  @Sensitive('VIEW_ENCOUNTER_DETAILS')
  async getOne(@Param('id') id: string, @CurrentUser() user: JwtPayload) {
    const encId = Number(id);
    if (!encId) throw new BadRequestException('رقم Encounter غير صحيح');

    const encounter = await this.encountersService.getEncounterById(
      user.hospitalId,
      encId,
    );

    // ✅ التعديل الأمني: التحقق من ملكية الملف
    // جلب Encounter واحد بتفاصيله
    const isDoctor = user.roles.includes('DOCTOR');
    const isAdmin = user.roles.includes('ADMIN');

    // إذا كان طبيباً، والملف ليس له، ولم يتم تحويله إليه -> نمنع الوصول
    // ملاحظة: قد نحتاج لسماحية في حالات الطوارئ، لكن هذا تطبيق صارم حسب طلبك
    if (isDoctor && !isAdmin) {
      if (encounter.doctorId && encounter.doctorId !== user.sub) {
        // يمكن إضافة استثناء هنا لو الطبيب استشاري أو رئيس قسم
        throw new BadRequestException(
          'لا تملك صلاحية الاطلاع على ملف مريض يتابع مع طبيب آخر.',
        );
      }
    }

    return encounter;
  }

  // إغلاق Encounter
  @Patch(':id/close')
  @Permissions('encounters:manage')
  close(@Param('id') id: string, @CurrentUser() user: JwtPayload) {
    const encId = Number(id);
    if (!encId || Number.isNaN(encId)) {
      throw new BadRequestException('رقم Encounter غير صحيح');
    }

    return this.encountersService.closeEncounter(user.hospitalId, encId);
  }

  @Delete(':id')
  @Permissions('encounters:manage')
  async softDelete(@Param('id') id: string, @CurrentUser() user: JwtPayload) {
    const encId = Number(id);
    if (!encId || Number.isNaN(encId)) {
      throw new BadRequestException('رقم الزيارة غير صحيح');
    }

    return this.encountersService.softDelete(user.hospitalId, encId, user.sub);
  }

  @Get('list/active-inpatients')
  @Permissions('encounters:view')
  async listActiveInpatients(
    @CurrentUser() user: JwtPayload,
    @Query('includeEr') includeEr?: string,
  ) {
    return this.encountersService.listActiveInpatients(
      user.hospitalId,
      includeEr === 'true',
    );
  }

  @Patch(':id/discharge')
  @Permissions('encounters:manage')
  async discharge(@Param('id') id: string, @CurrentUser() user: JwtPayload) {
    const encId = Number(id);
    if (!encId || Number.isNaN(encId)) {
      throw new BadRequestException('رقم الحالة غير صحيح');
    }

    return this.encountersService.dischargePatient(user.hospitalId, encId);
  }

  @Patch(':id/assign-doctor')
  @Permissions('encounters:manage')
  async assignDoctor(
    @Param('id', ParseIntPipe) id: number,
    @Body() body: { doctorId: number },
    @CurrentUser() user: JwtPayload,
  ) {
    return this.encountersService.assignDoctor(
      user.hospitalId,
      id,
      body.doctorId,
    );
  }

  @Patch(':id/admit')
  @Permissions('encounters:manage')
  admitFromER(
    @Param('id', ParseIntPipe) id: number,
    @Body() body: { departmentId?: number },
    @CurrentUser() user: JwtPayload,
  ) {
    return this.encountersService.admitPatientFromER(
      user.hospitalId,
      id,
      body.departmentId,
    );
  }

  @Get()
  @Permissions('encounters:view')
  async list(
    @CurrentUser() user: JwtPayload,
    @Query('patientId') patientId?: string,
    @Query('type') type?: EncounterType,
    @Query('status') status?: EncounterStatus,
    @Query('search') search?: string,
    @Query('page') page?: string,
    @Query('patientGender') patientGender?: string,
  ) {
    let parsedPatientGender: Gender | undefined;
    if (patientGender !== undefined && patientGender !== '') {
      const upper = patientGender.trim().toUpperCase();
      if (upper !== Gender.MALE && upper !== Gender.FEMALE) {
        throw new BadRequestException('قيمة الجنس غير صالحة (MALE أو FEMALE).');
      }
      parsedPatientGender = upper as Gender;
    }
    return this.encountersService.findAll({
      hospitalId: user.hospitalId,
      patientId: patientId ? Number(patientId) : undefined,
      type,
      status,
      search,
      page: page ? Number(page) : 1,
      patientGender: parsedPatientGender,
    });
  }
}
