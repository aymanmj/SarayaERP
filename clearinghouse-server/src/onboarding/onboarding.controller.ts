import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseIntPipe,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ActorType, OnboardingStatus } from '@prisma/client';
import {
  ActorScopes,
  ClearinghouseAuthGuard,
  CurrentActor,
} from '../auth/auth.guard';
import type { ClearinghouseJwtPayload } from '../auth/auth.types';
import {
  CertifyApplicationDto,
  RejectApplicationDto,
  RunConformanceSuiteDto,
  SubmitOnboardingApplicationDto,
  TriggerRecertificationDto,
} from './onboarding.dto';
import { OnboardingService } from './onboarding.service';

@Controller('developer')
export class DeveloperPortalController {
  constructor(private readonly onboarding: OnboardingService) {}

  @Post('applications')
  submitApplication(@Body() dto: SubmitOnboardingApplicationDto) {
    return this.onboarding.submitApplication(dto);
  }

  @Get('applications/:applicationNumber')
  getApplicationStatus(@Param('applicationNumber') applicationNumber: string) {
    return this.onboarding.getApplicationStatus(applicationNumber);
  }

  @Post('sandbox/conformance')
  @HttpCode(200)
  runConformance(@Body() dto: RunConformanceSuiteDto) {
    return this.onboarding.runConformanceSuite(dto, 'SANDBOX_DEVELOPER');
  }
}

@Controller('operator/onboarding')
@UseGuards(ClearinghouseAuthGuard)
@ActorScopes(ActorType.CLEARINGHOUSE_OPERATOR)
export class OperatorOnboardingController {
  constructor(private readonly onboarding: OnboardingService) {}

  @Get('applications')
  listApplications(@Query('status') status?: OnboardingStatus) {
    return this.onboarding.listApplications(status);
  }

  @Post('applications/:id/certify')
  certifyApplication(
    @CurrentActor() actor: ClearinghouseJwtPayload,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: CertifyApplicationDto,
  ) {
    return this.onboarding.certifyApplication(actor, id, dto);
  }

  @Post('applications/:id/reject')
  rejectApplication(
    @CurrentActor() actor: ClearinghouseJwtPayload,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: RejectApplicationDto,
  ) {
    return this.onboarding.rejectApplication(actor, id, dto);
  }

  @Post('recertify-outdated')
  triggerRecertification(
    @CurrentActor() actor: ClearinghouseJwtPayload,
    @Body() dto: TriggerRecertificationDto,
  ) {
    return this.onboarding.triggerRecertificationForOutdated(actor, dto);
  }

  @Get('partner-health')
  getPartnerHealth() {
    return this.onboarding.getPartnerConnectionHealth();
  }
}
