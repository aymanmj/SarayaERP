// src/commission/commission.module.ts
import { Module } from '@nestjs/common';
import { CommissionService } from './commission.service';
import { CommissionController } from './commission.controller';
import { DoctorSettlementService } from './doctor-settlement.service';
import { DoctorSettlementController } from './doctor-settlement.controller';
import { PrismaModule } from '../prisma/prisma.module';
import { AccountingModule } from '../accounting/accounting.module';

@Module({
  imports: [PrismaModule, AccountingModule],
  controllers: [CommissionController, DoctorSettlementController],
  providers: [CommissionService, DoctorSettlementService],
  exports: [CommissionService, DoctorSettlementService],
})
export class CommissionModule {}
