import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { FhirModule } from '../fhir/fhir.module';
import {
  DeveloperPortalController,
  OperatorOnboardingController,
} from './onboarding.controller';
import { OnboardingService } from './onboarding.service';

@Module({
  imports: [AuthModule, FhirModule],
  controllers: [DeveloperPortalController, OperatorOnboardingController],
  providers: [OnboardingService],
  exports: [OnboardingService],
})
export class OnboardingModule {}
