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
import { CreateDeliveryDto } from '../dto/create-delivery.dto';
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
  constructor(private readonly deliveryService: DeliveryService) {}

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
}
