import { DeliveryBillingService } from '../services/delivery-billing.service';
import {
  Controller,
  Post,
  Body,
  UseGuards,
  Get,
  Param,
  ParseIntPipe,
} from '@nestjs/common';
import { DeliveryService } from '../services/delivery.service';
import {
  CreateCtgPointDto,
  CreateDeliveryDto,
  CreatePartogramEntryDto,
  CreatePostnatalVisitDto,
  SignObDeliverySafetyDto,
} from '../dto/create-delivery.dto';
import { SurgicalSafetyService } from '../../../surgery/surgical-safety.service';
import { JwtAuthGuard } from '../../../auth/jwt-auth.guard';
import type { JwtPayload } from '../../../auth/jwt-payload.type';
import { PermissionsGuard } from '../../../auth/permissions.guard';
import { Permissions } from '../../../auth/permissions.decorator';
import { CurrentUser } from '../../../auth/current-user.decorator';
import { AuditInTransaction } from '../../../audit/audit.decorator';
import { RequireFeature } from '../../../licensing/license.decorator';
import { SystemFeature } from '../../../licensing/enums/system-features.enum';

@UseGuards(JwtAuthGuard, PermissionsGuard)
@RequireFeature(SystemFeature.OBGYN)
@Controller('obgyn/deliveries')
export class DeliveryController {
  constructor(
    private readonly billing: DeliveryBillingService,
    private readonly deliveryService: DeliveryService,
    private readonly surgicalSafetyService: SurgicalSafetyService,
  ) {}

  @Get('billing/review')
  @Permissions('billing:manage')
  billingReview(@CurrentUser() user: JwtPayload) {
    return this.billing.queue(user.hospitalId);
  }

  @Post(':id/billing/retry')
  @Permissions('billing:manage')
  @AuditInTransaction()
  retry(
    @CurrentUser() user: JwtPayload,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.billing.settle(user.hospitalId, id, user.sub, true);
  }

  @Get('alerts/unrouted')
  @Permissions('obgyn:manage')
  unrouted(@CurrentUser() user: JwtPayload) {
    return this.deliveryService.routingIssues(user.hospitalId);
  }

  @Get('alerts/:encounterId')
  @Permissions('obgyn:view', 'obgyn:manage')
  alerts(
    @CurrentUser() user: JwtPayload,
    @Param('encounterId', ParseIntPipe) id: number,
  ) {
    return this.deliveryService.alerts(user.hospitalId, user.sub, id);
  }

  @Post('alerts/:id/ack')
  @Permissions('obgyn:view', 'obgyn:manage')
  @AuditInTransaction()
  ack(@CurrentUser() user: JwtPayload, @Param('id', ParseIntPipe) id: number) {
    return this.deliveryService.acknowledge(user.hospitalId, user.sub, id);
  }

  @AuditInTransaction()
  @Permissions('obgyn:manage')
  @Post()
  async create(
    @Body() dto: CreateDeliveryDto,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.deliveryService.create(user.hospitalId, dto, user.sub);
  }

  @Permissions('obgyn:view')
  @Get('patient/:patientId')
  async getByPatient(
    @Param('patientId', ParseIntPipe) patientId: number,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.deliveryService.findAllByPatient(user.hospitalId, patientId);
  }

  @Permissions('obgyn:view')
  @Get('partogram/:encounterId')
  async getPartogram(
    @Param('encounterId', ParseIntPipe) encounterId: number,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.deliveryService.getPartogram(user.hospitalId, encounterId);
  }

  @AuditInTransaction()
  @Permissions('obgyn:manage')
  @Post('partogram/:encounterId')
  async addPartogramEntry(
    @Param('encounterId', ParseIntPipe) encounterId: number,
    @Body() dto: CreatePartogramEntryDto,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.deliveryService.addPartogramEntry(
      user.hospitalId,
      encounterId,
      dto,
      user.sub,
    );
  }

  @Permissions('obgyn:view')
  @Get(':deliveryId/postnatal')
  async getPostnatalVisits(
    @Param('deliveryId', ParseIntPipe) deliveryId: number,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.deliveryService.getPostnatalVisits(user.hospitalId, deliveryId);
  }

  @AuditInTransaction()
  @Permissions('obgyn:manage')
  @Post(':deliveryId/postnatal')
  async addPostnatalVisit(
    @Param('deliveryId', ParseIntPipe) deliveryId: number,
    @Body() dto: CreatePostnatalVisitDto,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.deliveryService.addPostnatalVisit(
      user.hospitalId,
      deliveryId,
      dto,
      user.sub,
    );
  }

  @AuditInTransaction()
  @Permissions('obgyn:manage')
  @Post(':deliveryId/safety-sign')
  async signDeliverySafety(
    @Param('deliveryId', ParseIntPipe) deliveryId: number,
    @Body() dto: SignObDeliverySafetyDto,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.surgicalSafetyService.signDeliverySafety(
      user.hospitalId,
      deliveryId,
      user.sub,
      dto,
    );
  }

  @Permissions('obgyn:view')
  @Get('ctg/:encounterId')
  async getCtgTelemetry(
    @Param('encounterId', ParseIntPipe) encounterId: number,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.deliveryService.getCtgTelemetry(user.hospitalId, encounterId);
  }

  @AuditInTransaction()
  @Permissions('obgyn:manage')
  @Post('ctg/:encounterId')
  async addCtgPoint(
    @Param('encounterId', ParseIntPipe) encounterId: number,
    @Body() dto: CreateCtgPointDto,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.deliveryService.addCtgPoint(
      user.hospitalId,
      encounterId,
      dto,
      user.sub,
    );
  }

  @Permissions('obgyn:view')
  @Get(':deliveryId')
  async getById(
    @Param('deliveryId', ParseIntPipe) deliveryId: number,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.deliveryService.findById(user.hospitalId, deliveryId);
  }
}
