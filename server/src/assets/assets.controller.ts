import {
  Body,
  Controller,
  Get,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { AssetsService } from './assets.service';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { PermissionsGuard } from '../auth/permissions.guard';
import { Permissions } from '../auth/permissions.decorator';
import { TicketStatus, MaintenanceType } from '@prisma/client';
import { RequireFeature } from '../licensing/license.decorator';
import type { JwtPayload } from '../auth/jwt-payload.type';

interface AuthenticatedRequest {
  user: JwtPayload;
}

interface CreateAssetBody {
  name: string;
  tagNumber: string;
  serialNumber?: string;
  purchaseDate: string | Date;
  purchaseCost: string | number;
  usefulLifeYears: string | number;
  salvageValue?: string | number;
  departmentId?: string | number | null;
}

interface CreateMaintenanceTicketBody {
  assetId: string | number;
  type: MaintenanceType;
  priority: string;
  issueDescription: string;
}

interface ResolveMaintenanceTicketBody {
  notes: string;
  cost?: string | number;
  status: TicketStatus;
}

@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('assets')
@RequireFeature('ASSETS')
export class AssetsController {
  constructor(private readonly assetsService: AssetsService) {}

  private readMoneyInput(
    value: unknown,
    fallback?: string | number,
  ): string | number {
    if (typeof value === 'number' || typeof value === 'string') {
      return value;
    }
    return fallback ?? '';
  }

  // --- Assets CRUD ---
  @Post()
  @Permissions('assets:manage')
  async createAsset(
    @Req() req: AuthenticatedRequest,
    @Body() body: CreateAssetBody,
  ) {
    return this.assetsService.registerAsset({
      hospitalId: req.user.hospitalId,
      name: body.name,
      tagNumber: body.tagNumber,
      serialNumber: body.serialNumber,
      purchaseDate: new Date(body.purchaseDate),
      purchaseCost: this.readMoneyInput(body.purchaseCost),
      usefulLifeYears: Number(body.usefulLifeYears),
      salvageValue: this.readMoneyInput(body.salvageValue, 0),
      departmentId: body.departmentId ? Number(body.departmentId) : undefined,
    });
  }

  @Get()
  @Permissions(
    'assets:view',
    'assets:dashboard:view',
    'assets:manage',
    'assets:maintenance:manage',
  )
  async listAssets(@Req() req: AuthenticatedRequest, @Query('q') q?: string) {
    return this.assetsService.getAssets(req.user.hospitalId, q);
  }

  // --- Depreciation ---
  @Post('depreciation/run')
  @Permissions('assets:manage')
  async runDepreciation(
    @Req() req: AuthenticatedRequest,
    @Body() body: { date: string },
  ) {
    // تشغيل الإهلاك لتاريخ معين (عادة نهاية الشهر)
    return this.assetsService.runDepreciationForPeriod(
      req.user.hospitalId,
      req.user.sub,
      new Date(body.date),
    );
  }

  // --- Maintenance ---
  @Post('maintenance')
  @Permissions(
    'assets:manage',
    'assets:maintenance:manage',
    'assets:maintenance:report',
  )
  async createTicket(
    @Req() req: AuthenticatedRequest,
    @Body() body: CreateMaintenanceTicketBody,
  ) {
    return this.assetsService.createMaintenanceTicket({
      hospitalId: req.user.hospitalId,
      userId: req.user.sub,
      assetId: Number(body.assetId),
      type: body.type,
      priority: body.priority,
      issueDescription: body.issueDescription,
    });
  }

  @Get('maintenance')
  @Permissions(
    'assets:view',
    'assets:dashboard:view',
    'assets:manage',
    'assets:maintenance:manage',
  )
  async getTickets(
    @Req() req: AuthenticatedRequest,
    @Query('status') status?: string,
  ) {
    return this.assetsService.getTickets(
      req.user.hospitalId,
      status as TicketStatus,
    );
  }

  @Patch('maintenance/:id/resolve')
  @Permissions('assets:manage')
  async resolveTicket(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseIntPipe) id: number,
    @Body() body: ResolveMaintenanceTicketBody,
  ) {
    return this.assetsService.resolveTicket({
      hospitalId: req.user.hospitalId,
      userId: req.user.sub,
      ticketId: id,
      notes: body.notes,
      cost: this.readMoneyInput(body.cost, 0),
      newStatus: body.status,
    });
  }
}
