import {
  Body,
  Controller,
  Get,
  Param,
  ParseIntPipe,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import type { Request } from 'express';
import type { JwtPayload } from '../auth/jwt-payload.type';
import { PriceListsService } from './price-lists.service';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { PermissionsGuard } from '../auth/permissions.guard';
import { Permissions } from '../auth/permissions.decorator';

interface AuthenticatedRequest extends Request {
  user: JwtPayload;
}

@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('price-lists')
export class PriceListsController {
  constructor(private readonly service: PriceListsService) {}

  @Permissions('price-lists:view', 'price-lists:manage')
  @Get()
  async findAll(@Req() req: AuthenticatedRequest) {
    return this.service.findAll(req.user.hospitalId);
  }

  @Post()
  @Permissions('price-lists:manage')
  async create(
    @Req() req: AuthenticatedRequest,
    @Body() body: { name: string; code?: string; isDefault?: boolean },
  ) {
    return this.service.create(req.user.hospitalId, body);
  }

  // إضافة/تحديث سعر خدمة داخل قائمة
  @Post(':id/items')
  @Permissions('price-lists:manage')
  async upsertItem(
    @Param('id', ParseIntPipe) listId: number,
    @Body() body: { serviceItemId: number; price: number },
  ) {
    return this.service.upsertServicePrice(
      listId,
      body.serviceItemId,
      body.price,
    );
  }

  @Permissions('price-lists:view', 'price-lists:manage')
  @Get(':id/items')
  async getItems(@Param('id', ParseIntPipe) listId: number) {
    return this.service.getListItems(listId);
  }
}
