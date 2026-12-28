import {
  BadRequestException,
  Controller,
  Get,
  Query,
  UseGuards,
} from '@nestjs/common';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { PermissionsGuard } from '../auth/permissions.guard';
import { Permissions } from '../auth/permissions.decorator';
import { CurrentUser } from '../auth/current-user.decorator';
import type { JwtPayload } from '../auth/jwt-payload.type';
import { InvoiceRefundsService } from './invoice-refunds.service';
@Controller('cashier/refund-worklist')
@UseGuards(JwtAuthGuard, PermissionsGuard)
export class RefundWorklistController {
  constructor(private readonly service: InvoiceRefundsService) {}
  @Get()
  @Permissions(
    'cashier:refunds:request',
    'cashier:refunds:approve',
    'cashier:refunds:execute',
  )
  list(@CurrentUser() user: JwtPayload) {
    return this.service.worklist(user.hospitalId);
  }

  @Get('history')
  @Permissions(
    'billing:view',
    'cashier:view',
    'cashier:refunds:request',
    'cashier:refunds:approve',
    'cashier:refunds:execute',
  )
  history(
    @CurrentUser() user: JwtPayload,
    @Query('status') status?: string,
    @Query('method') method?: string,
    @Query('search') search?: string,
    @Query('fromDate') fromDate?: string,
    @Query('toDate') toDate?: string,
    @Query('page') page?: string,
    @Query('limit') limit?: string,
  ) {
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
    return this.service.listAll(user.hospitalId, {
      status: status || undefined,
      method: method || undefined,
      search: search || undefined,
      fromDate: fromDate || undefined,
      toDate: toDate || undefined,
      page: parsedPage,
      limit: parsedLimit,
    });
  }
}
