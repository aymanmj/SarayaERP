import { Controller, Get, UseGuards, Req } from '@nestjs/common';
import {
  ApiTags,
  ApiOperation,
  ApiResponse,
  ApiBearerAuth,
} from '@nestjs/swagger';
import { AnalyticsService } from './analytics.service';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { PermissionsGuard } from '../auth/permissions.guard';
import { Permissions } from '../auth/permissions.decorator';
import { CurrentUser } from '../auth/current-user.decorator';
import type { JwtPayload } from '../auth/jwt-payload.type';
import { RequireFeature } from '../licensing/license.decorator';
import { SystemFeature } from '../licensing/enums/system-features.enum';

type AnalyticsUserContext = Pick<JwtPayload, 'hospitalId'>;

interface AnalyticsDateRangeRequest {
  query?: {
    startDate?: unknown;
    endDate?: unknown;
  };
}

@ApiTags('analytics')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@RequireFeature(SystemFeature.ADVANCED_ANALYTICS)
@Controller('analytics')
export class AnalyticsController {
  constructor(private analyticsService: AnalyticsService) {}

  private parseDateRange(query?: AnalyticsDateRangeRequest['query']): {
    startDate: Date;
    endDate: Date;
  } {
    const parseDateValue = (value: unknown): Date | undefined => {
      if (typeof value === 'string' && value.trim().length > 0) {
        return new Date(value);
      }
      if (Array.isArray(value) && typeof value[0] === 'string') {
        return new Date(value[0]);
      }
      return undefined;
    };

    const endDate = parseDateValue(query?.endDate) ?? new Date();
    const startDate =
      parseDateValue(query?.startDate) ??
      new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);

    return { startDate, endDate };
  }

  @ApiOperation({ summary: 'Get executive dashboard statistics' })
  @ApiResponse({
    status: 200,
    description: 'Executive stats retrieved successfully.',
  })
  @Get('executive')
  @Permissions('analytics:manage')
  async getExecutiveStats(@CurrentUser() user: AnalyticsUserContext) {
    return this.analyticsService.getExecutiveStats(user.hospitalId);
  }

  @ApiOperation({ summary: 'Get clinical variance report for pathways' })
  @ApiResponse({
    status: 200,
    description: 'Clinical variance report retrieved successfully.',
  })
  @Get('clinical-variance')
  @Permissions('analytics:manage')
  async getClinicalVarianceReport(
    @CurrentUser() user: AnalyticsUserContext,
    @Req() req: AnalyticsDateRangeRequest,
  ) {
    // Default to last 30 days if not provided
    const { startDate, endDate } = this.parseDateRange(req?.query);

    return this.analyticsService.getClinicalVarianceReport(
      user.hospitalId,
      startDate,
      endDate,
    );
  }

  @ApiOperation({ summary: 'Get clinical KPIs and HIMSS tracking metrics' })
  @ApiResponse({
    status: 200,
    description: 'Clinical KPIs retrieved successfully.',
  })
  @Get('clinical-kpis')
  @Permissions('analytics:manage')
  async getClinicalKPIs(
    @CurrentUser() user: AnalyticsUserContext,
    @Req() req: AnalyticsDateRangeRequest,
  ) {
    // Default to last 30 days if not provided
    const { startDate, endDate } = this.parseDateRange(req?.query);

    return this.analyticsService.getClinicalKPIs(
      user.hospitalId,
      startDate,
      endDate,
    );
  }
}
