import { Module } from '@nestjs/common';
import { ClaimService } from './claim.service';
import { ClaimScrubberService } from './scrubber/claim-scrubber.service';
import { DenialManagementService } from './denials/denial-management.service';
import { ClaimController } from './claim.controller';

import { EraProcessingService } from './era-processing.service';
import { InsuranceContractService } from './insurance-contract.service';
import { BatchSubmissionService } from './batch-submission.service';
import { GatewayClearingLedgerService } from './gateway-clearing-ledger.service';
import { PayerFhirGatewayService } from './payer-fhir-gateway.service';
import { NationalClearinghouseConnectorService } from './national-clearinghouse-connector.service';
import { ClearinghouseHmacGuard } from './clearinghouse-hmac.guard';
import { ClearinghouseWebhookController } from './clearinghouse-webhook.controller';
import { NphiesModule } from '../integration/nphies/nphies.module';
import { AccountingModule } from '../accounting/accounting.module';

/**
 * وحدة إدارة دورة الإيرادات (Revenue Cycle Management)
 *
 * تشمل:
 * - إدارة المطالبات التأمينية (Claims)
 * - محرك فحص المطالبات (Claims Scrubbing)
 * - إدارة المرفوضات والاستئناف (Denial Management)
 * - إدارة العقود التأمينية (Contract Modeling)
 * - معالجة ملفات التحويل الإلكتروني (ERA Processing)
 * - تجميع وإرسال الدفعات (Batch Submission)
 */
@Module({
  imports: [NphiesModule, AccountingModule],
  controllers: [ClaimController, ClearinghouseWebhookController],
  providers: [
    ClaimService,
    ClaimScrubberService,
    DenialManagementService,
    EraProcessingService,
    InsuranceContractService,
    BatchSubmissionService,
    GatewayClearingLedgerService,
    PayerFhirGatewayService,
    NationalClearinghouseConnectorService,
    ClearinghouseHmacGuard,
  ],
  exports: [
    ClaimService,
    ClaimScrubberService,
    DenialManagementService,
    EraProcessingService,
    InsuranceContractService,
    BatchSubmissionService,
    GatewayClearingLedgerService,
    PayerFhirGatewayService,
    NationalClearinghouseConnectorService,
  ],
})
export class RcmModule {}
