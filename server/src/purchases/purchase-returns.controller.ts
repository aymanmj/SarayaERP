import { RequireFeature } from '../licensing/license.decorator';
import { SystemFeature } from '../licensing/enums/system-features.enum';
import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Param,
  ParseIntPipe,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { PurchaseReturnStatus } from '@prisma/client';
import { CreatePurchaseReturnDto } from './dto/create-purchase-return.dto';
import { PurchaseReturnsService } from './purchase-returns.service';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { PermissionsGuard } from '../auth/permissions.guard';
import { Permissions } from '../auth/permissions.decorator';
import { CurrentUser } from '../auth/current-user.decorator';
import type { JwtPayload } from '../auth/jwt-payload.type';
import { AuditInTransaction } from '../audit/audit.decorator';

const RETURN_STATUS_VALUES = new Set<string>(
  Object.values(PurchaseReturnStatus),
);

@RequireFeature(SystemFeature.INVENTORY_PROCUREMENT)
@Controller('purchases/returns')
@UseGuards(JwtAuthGuard, PermissionsGuard)
export class PurchaseReturnsController {
  constructor(private readonly service: PurchaseReturnsService) {}

  @Get()
  @Permissions(
    'purchases:manage',
    'purchases:invoices:manage',
    'purchases:dashboard:view',
    'inventory:view',
  )
  list(
    @CurrentUser() user: JwtPayload,
    @Query('search') search?: string,
    @Query('supplierId') supplierId?: string,
    @Query('status') status?: string,
    @Query('fromDate') fromDate?: string,
    @Query('toDate') toDate?: string,
    @Query('page') page?: string,
    @Query('limit') limit?: string,
  ) {
    let parsedSupplierId: number | undefined;
    if (supplierId !== undefined && supplierId !== '') {
      parsedSupplierId = Number(supplierId);
      if (!Number.isSafeInteger(parsedSupplierId) || parsedSupplierId <= 0) {
        throw new BadRequestException('معرّف المورد غير صالح');
      }
    }

    let parsedStatus: PurchaseReturnStatus | undefined;
    if (status !== undefined && status !== '' && status !== 'ALL') {
      if (!RETURN_STATUS_VALUES.has(status)) {
        throw new BadRequestException('حالة المرتجع غير صالحة');
      }
      parsedStatus = status as PurchaseReturnStatus;
    }

    const parsedPage = page ? Number(page) : undefined;
    const parsedLimit = limit ? Number(limit) : undefined;
    if (
      (parsedPage !== undefined &&
        (!Number.isSafeInteger(parsedPage) || parsedPage < 1)) ||
      (parsedLimit !== undefined &&
        (!Number.isSafeInteger(parsedLimit) || parsedLimit < 1))
    ) {
      throw new BadRequestException('معاملات التصفح غير صالحة');
    }

    return this.service.listReturns(user.hospitalId, {
      search,
      supplierId: parsedSupplierId,
      status: parsedStatus,
      fromDate: fromDate || undefined,
      toDate: toDate || undefined,
      page: parsedPage,
      limit: parsedLimit,
    });
  }

  @Get(':id')
  @Permissions(
    'purchases:manage',
    'purchases:invoices:manage',
    'purchases:dashboard:view',
    'inventory:view',
  )
  getById(
    @CurrentUser() user: JwtPayload,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.service.getReturnById(user.hospitalId, id);
  }

  @Permissions('purchases:manage')
  @Post()
  @AuditInTransaction()
  create(
    @CurrentUser() user: JwtPayload,
    @Body() dto: CreatePurchaseReturnDto,
  ) {
    return this.service.createReturn(user.hospitalId, user.sub, dto);
  }
}
