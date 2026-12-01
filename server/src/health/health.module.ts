// src/health/health.module.ts
import { Module } from '@nestjs/common';
import { HealthService } from './health.service';
import { HealthController } from './health.controller';
import { PrismaService } from '../prisma/prisma.service';

import { ConfigModule } from '@nestjs/config';
import { BackupModule } from '../backup/backup.module';

@Module({
  imports: [ConfigModule, BackupModule],
  controllers: [HealthController],
  providers: [HealthService, PrismaService],
})
export class HealthModule {}
