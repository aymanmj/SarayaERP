// src/reports/reports.controller.ts

import {
  BadRequestException,
  Controller,
  Get,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ProductType } from '@prisma/client';
import { ReportsService } from './reports.service';
import { InventoryReportsService } from './inventory-reports.service';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import type { JwtPayload } from '../auth/jwt-payload.type';
import { PermissionsGuard } from '../auth/permissions.guard';
import { Permissions } from '../auth/permissions.decorator';

@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('reports')
@Permissions('reports:manage')
export class ReportsController {
  constructor(
    private readonly reportsService: ReportsService,
    private readonly inventoryReportsService: InventoryReportsService,
  ) {}

  private parseOptionalInt(
    raw: string | undefined,
    label: string,
  ): number | undefined {
    if (raw === undefined || raw === '') return undefined;
    const parsed = Number(raw);
    if (!Number.isInteger(parsed) || parsed < 1 || parsed > 2147483647) {
      throw new BadRequestException(`${label} غير صحيح`);
    }
    return parsed;
  }

  private parseOptionalDate(
    raw: string | undefined,
    label: string,
  ): Date | undefined {
    if (!raw) return undefined;
    const d = new Date(raw);
    if (isNaN(d.getTime())) {
      throw new BadRequestException(`${label} غير صحيح`);
    }
    return d;
  }

  private parseOptionalProductType(
    raw: string | undefined,
  ): ProductType | undefined {
    if (!raw || raw === 'ALL') return undefined;
    if (!Object.values(ProductType).includes(raw as ProductType)) {
      throw new BadRequestException('نوع الصنف غير صحيح');
    }
    return raw as ProductType;
  }

  /**
   * 1. تحليل نمو الدخل والمصروفات (Cash Basis: مرضى + تأمين)
   * GET /reports/financial-summary?year=2026
   */
  @Get('financial-summary')
  async getFinancialSummary(
    @Req() req: { user: JwtPayload },
    @Query('year') year?: string,
  ) {
    const y = year ? Number(year) : new Date().getFullYear();
    if (!Number.isInteger(y) || y < 2000 || y > 2100) {
      throw new BadRequestException('السنة المالية غير صحيحة');
    }
    return this.reportsService.getFinancialSummary(req.user.hospitalId, y);
  }

  /**
   * 2. كفاءة الأقسام (الرسم البياني الدائري)
   * GET /reports/operational-stats
   */
  @Get('operational-stats')
  async getOperationalStats(@Req() req: { user: JwtPayload }) {
    return this.reportsService.getOperationalStats(req.user.hospitalId);
  }

  /**
   * 3. مؤشرات الأداء التشغيلي
   * GET /reports/operational-kpis
   */
  @Get('operational-kpis')
  async getOperationalKPIs(@Req() req: { user: JwtPayload }) {
    return this.reportsService.getOperationalKPIs(req.user.hospitalId);
  }

  /**
   * 4. الأطباء الأكثر نشاطاً
   * GET /reports/top-performing
   */
  @Get('top-performing')
  async getTopPerforming(@Req() req: { user: JwtPayload }) {
    return this.reportsService.getTopPerforming(req.user.hospitalId);
  }

  /**
   * 5. تقرير أداء الأطباء التفصيلي
   * GET /reports/doctor-performance?from=2026-01-01&to=2026-03-01
   */
  @Get('doctor-performance')
  async getDoctorPerformance(
    @Req() req: { user: JwtPayload },
    @Query('from') from?: string,
    @Query('to') to?: string,
  ) {
    const dateFrom = from ? new Date(from) : undefined;
    const dateTo = to ? new Date(to) : undefined;
    return this.reportsService.getDoctorPerformance(
      req.user.hospitalId,
      dateFrom,
      dateTo,
    );
  }

  /**
   * 6. تقرير الإيرادات حسب القسم/التخصص
   * GET /reports/revenue-by-department?from=2026-01-01&to=2026-03-01
   */
  @Get('revenue-by-department')
  async getRevenueByDepartment(
    @Req() req: { user: JwtPayload },
    @Query('from') from?: string,
    @Query('to') to?: string,
  ) {
    const dateFrom = from ? new Date(from) : undefined;
    const dateTo = to ? new Date(to) : undefined;
    return this.reportsService.getRevenueByDepartment(
      req.user.hospitalId,
      dateFrom,
      dateTo,
    );
  }

  // =========================================================================
  // 7–12. منظومة تقارير المخزون وسلاسل الإمداد والصيدلية
  // =========================================================================

  @Get('inventory/valuation')
  @Permissions('reports:manage', 'inventory:view', 'pharmacy:view')
  async getInventoryValuation(
    @Req() req: { user: JwtPayload },
    @Query('warehouseId') warehouseId?: string,
    @Query('productType') productType?: string,
  ) {
    return this.inventoryReportsService.getInventoryValuation(
      req.user.hospitalId,
      {
        warehouseId: this.parseOptionalInt(warehouseId, 'معرف المخزن'),
        productType: this.parseOptionalProductType(productType),
      },
    );
  }

  @Get('inventory/stock-card')
  @Permissions('reports:manage', 'inventory:view', 'pharmacy:view')
  async getStockCard(
    @Req() req: { user: JwtPayload },
    @Query('productId') productId?: string,
    @Query('warehouseId') warehouseId?: string,
    @Query('from') from?: string,
    @Query('to') to?: string,
  ) {
    const pid = this.parseOptionalInt(productId, 'معرف الصنف');
    if (!pid) {
      throw new BadRequestException('يلزم تحديد الصنف لعرض بطاقة الحركة');
    }
    return this.inventoryReportsService.getStockCard(req.user.hospitalId, {
      productId: pid,
      warehouseId: this.parseOptionalInt(warehouseId, 'معرف المخزن'),
      from: this.parseOptionalDate(from, 'تاريخ البداية'),
      to: this.parseOptionalDate(to, 'تاريخ النهاية'),
    });
  }

  @Get('inventory/slow-moving')
  @Permissions('reports:manage', 'inventory:view', 'pharmacy:view')
  async getSlowMovingAndDeadStock(
    @Req() req: { user: JwtPayload },
    @Query('days') days?: string,
    @Query('warehouseId') warehouseId?: string,
    @Query('productType') productType?: string,
  ) {
    return this.inventoryReportsService.getSlowMovingAndDeadStock(
      req.user.hospitalId,
      {
        days: this.parseOptionalInt(days, 'فترة الركود'),
        warehouseId: this.parseOptionalInt(warehouseId, 'معرف المخزن'),
        productType: this.parseOptionalProductType(productType),
      },
    );
  }

  @Get('inventory/expiry-forecast')
  @Permissions('reports:manage', 'inventory:view', 'pharmacy:view')
  async getExpiryLossForecast(
    @Req() req: { user: JwtPayload },
    @Query('warehouseId') warehouseId?: string,
    @Query('productType') productType?: string,
  ) {
    return this.inventoryReportsService.getExpiryLossForecast(
      req.user.hospitalId,
      {
        warehouseId: this.parseOptionalInt(warehouseId, 'معرف المخزن'),
        productType: this.parseOptionalProductType(productType),
      },
    );
  }

  @Get('inventory/drug-consumption')
  @Permissions('reports:manage', 'inventory:view', 'pharmacy:view')
  async getDrugConsumptionReport(
    @Req() req: { user: JwtPayload },
    @Query('from') from?: string,
    @Query('to') to?: string,
  ) {
    return this.inventoryReportsService.getDrugConsumptionReport(
      req.user.hospitalId,
      {
        from: this.parseOptionalDate(from, 'تاريخ البداية'),
        to: this.parseOptionalDate(to, 'تاريخ النهاية'),
      },
    );
  }

  @Get('inventory/count-variances')
  @Permissions('reports:manage', 'inventory:view', 'pharmacy:view')
  async getCountVariancesAndAdjustments(
    @Req() req: { user: JwtPayload },
    @Query('from') from?: string,
    @Query('to') to?: string,
    @Query('warehouseId') warehouseId?: string,
  ) {
    return this.inventoryReportsService.getCountVariancesAndAdjustments(
      req.user.hospitalId,
      {
        from: this.parseOptionalDate(from, 'تاريخ البداية'),
        to: this.parseOptionalDate(to, 'تاريخ النهاية'),
        warehouseId: this.parseOptionalInt(warehouseId, 'معرف المخزن'),
      },
    );
  }
}
