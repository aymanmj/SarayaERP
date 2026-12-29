// server/src/departments/departments.controller.ts

import {
  Body,
  Controller,
  Get,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  Delete,
  UseGuards,
  Req,
} from '@nestjs/common';
import { DepartmentsService } from './departments.service';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { PermissionsGuard } from '../auth/permissions.guard';
import { Permissions } from '../auth/permissions.decorator';
import type { JwtPayload } from '../auth/jwt-payload.type';

type AuthenticatedRequest = { user: JwtPayload };
type DepartmentBody = Parameters<DepartmentsService['create']>[1];
type DepartmentUpdateBody = Parameters<DepartmentsService['update']>[2];

@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('departments')
@Permissions('departments:manage') // إدارة الأقسام للأدمن فقط
export class DepartmentsController {
  constructor(private readonly departmentsService: DepartmentsService) {}

  @Get()
  @Permissions('departments:view')
  async findAll(@Req() req: AuthenticatedRequest) {
    return this.departmentsService.findAll(req.user.hospitalId);
  }

  @Post()
  async create(@Req() req: AuthenticatedRequest, @Body() body: DepartmentBody) {
    return this.departmentsService.create(req.user.hospitalId, body);
  }

  @Patch(':id')
  async update(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseIntPipe) id: number,
    @Body() body: DepartmentUpdateBody,
  ) {
    return this.departmentsService.update(req.user.hospitalId, id, body);
  }

  @Delete(':id')
  async delete(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.departmentsService.delete(
      req.user.hospitalId,
      id,
      req.user.sub,
    );
  }
}
