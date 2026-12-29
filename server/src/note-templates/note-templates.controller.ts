// src/note-templates/note-templates.controller.ts

import {
  Controller,
  Get,
  Post,
  Patch,
  Delete,
  Param,
  Body,
  Query,
  Req,
  ParseIntPipe,
  UseGuards,
} from '@nestjs/common';
import { NoteTemplatesService } from './note-templates.service';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { PermissionsGuard } from '../auth/permissions.guard';
import { Permissions } from '../auth/permissions.decorator';
import type { JwtPayload } from '../auth/jwt-payload.type';

type AuthenticatedRequest = { user: JwtPayload };
type NoteTemplateCreateBody = Parameters<NoteTemplatesService['create']>[2];
type NoteTemplateUpdateBody = Parameters<NoteTemplatesService['update']>[2];

@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('note-templates')
export class NoteTemplatesController {
  constructor(private readonly service: NoteTemplatesService) {}

  @Get()
  @Permissions('note-templates:view')
  async findAll(
    @Req() req: AuthenticatedRequest,
    @Query('specialty') specialty?: string,
  ) {
    return this.service.findAll(req.user.hospitalId, specialty);
  }

  @Post()
  @Permissions('note-templates:manage')
  async create(
    @Req() req: AuthenticatedRequest,
    @Body() body: NoteTemplateCreateBody,
  ) {
    return this.service.create(req.user.hospitalId, req.user.sub, body);
  }

  @Patch(':id')
  @Permissions('note-templates:manage')
  async update(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseIntPipe) id: number,
    @Body() body: NoteTemplateUpdateBody,
  ) {
    return this.service.update(req.user.hospitalId, id, body);
  }

  @Delete(':id')
  @Permissions('note-templates:manage')
  async remove(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.service.remove(req.user.hospitalId, id);
  }
}
