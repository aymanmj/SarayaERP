import 'reflect-metadata';
import { REQUIRED_FEATURE_KEY } from './license.decorator';
import { SystemFeature } from './enums/system-features.enum';

import { CDSSController } from '../cdss/cdss.controller';
import { CdsHooksController } from '../cdss/cds-hooks.controller';
import { AntenatalCareController } from '../modules/obgyn/controllers/antenatal-care.controller';
import { DeliveryController } from '../modules/obgyn/controllers/delivery.controller';
import { FertilityController } from '../modules/obgyn/controllers/fertility.controller';
import { ObstetricHistoryController } from '../modules/obgyn/controllers/obstetric-history.controller';
import { HrController } from '../hr/hr.controller';
import { HrFinancialController } from '../hr/hr-financial.controller';
import { MyHrController } from '../hr/my-hr.controller';
import { DoctorSettlementController } from '../commission/doctor-settlement.controller';
import { AttendanceController } from '../attendance/attendance.controller';
import { PayrollController } from '../payroll/payroll.controller';
import { AccountingController } from '../accounting/accounting.controller';
import { BudgetsCashFlowController } from '../accounting/budgets-cashflow.controller';
import { VouchersController } from '../accounting/vouchers/vouchers.controller';
import { FinancialYearsController } from '../financial-years/financial-years.controller';
import { InsuranceController } from '../insurance/insurance.controller';
import { ClaimController } from '../rcm/claim.controller';
import { NphiesController } from '../integration/nphies/nphies.controller';
import { FhirController } from '../integration/fhir/fhir.controller';
import { DeveloperController } from '../integration/developer/developer.controller';
import { AnalyticsController } from '../analytics/analytics.controller';
import { LabController } from '../labs/labs.controller';
import { RadiologyController } from '../radiology/radiology.controller';
import { PharmacyController } from '../pharmacy/pharmacy.controller';
import { AssetsController } from '../assets/assets.controller';
import { PaymentGatewayController } from '../payment-gateway/payment-gateway.controller';
import { PatientsController } from '../patients/patients.controller';
import { BillingController } from '../billing/billing.controller';
import { EncountersController } from '../encounters/encounters.controller';
import { CashierController } from '../cashier/cashier.controller';
import { AdmissionController } from '../admission/admission.controller';
import { BedsController } from '../beds/beds.controller';
import { NursingController } from '../nursing/nursing.controller';
import { TransfersController } from '../transfers/transfers.controller';
import { DischargeSummaryController } from '../discharge-summary/discharge-summary.controller';
import { InpatientRoundsController } from '../clinical/inpatient/inpatient-rounds.controller';
import { IcuController } from '../icu/icu.controller';
import { SurgeryController } from '../surgery/surgery.controller';
import { SurgicalPackageController } from '../surgery/surgical-package.controller';
import { SurgicalSafetyController } from '../surgery/surgical-safety.controller';
import { BloodBankController } from '../blood-bank/blood-bank.controller';
import { InventoryController } from '../inventory/inventory.controller';
import { WarehouseController } from '../inventory/warehouse.controller';
import { InventoryCountController } from '../inventory/inventory-count.controller';
import { ConsumptionOperationsController } from '../inventory/consumption-operations.controller';
import { ControlledConsignmentController } from '../inventory/controlled-consignment.controller';
import { RecallDisposalController } from '../inventory/recall-disposal.controller';
import { PurchasesController } from '../purchases/purchases.controller';
import { ProcurementController } from '../purchases/procurement.controller';
import { PurchaseReturnsController } from '../purchases/purchase-returns.controller';
import { SuppliersController } from '../suppliers/suppliers.controller';
import { ArchiveController } from '../archive/archive.controller';
import { ReferralController } from '../referral/referral.controller';
import { QualityController } from '../quality/quality.controller';
import { IntegrationController } from '../integration/integration.controller';
import { ThermalLabelsController } from '../integration/thermal-labels.controller';
import { MessagingHubController } from '../notifications/messaging-hub.controller';

describe('Feature Gating Controller Metadata Matrix', () => {
  const expectedGatedControllers: Array<
    [new (...args: never[]) => unknown, SystemFeature]
  > = [
    [CDSSController, SystemFeature.CDSS_ENGINE],
    [CdsHooksController, SystemFeature.CDSS_ENGINE],
    [AntenatalCareController, SystemFeature.OBGYN],
    [DeliveryController, SystemFeature.OBGYN],
    [FertilityController, SystemFeature.OBGYN],
    [ObstetricHistoryController, SystemFeature.OBGYN],
    [HrController, SystemFeature.HR],
    [HrFinancialController, SystemFeature.HR],
    [MyHrController, SystemFeature.HR],
    [DoctorSettlementController, SystemFeature.HR],
    [AttendanceController, SystemFeature.HR],
    [PayrollController, SystemFeature.HR],
    [AccountingController, SystemFeature.ACCOUNTS],
    [BudgetsCashFlowController, SystemFeature.ACCOUNTS],
    [VouchersController, SystemFeature.ACCOUNTS],
    [FinancialYearsController, SystemFeature.ACCOUNTS],
    [InsuranceController, SystemFeature.INSURANCE_INTEGRATION],
    [ClaimController, SystemFeature.INSURANCE_INTEGRATION],
    [NphiesController, SystemFeature.INSURANCE_INTEGRATION],
    [FhirController, SystemFeature.FHIR_INTEGRATION],
    [DeveloperController, SystemFeature.API_GATEWAY],
    [AnalyticsController, SystemFeature.ADVANCED_ANALYTICS],
    [LabController, SystemFeature.LAB],
    [RadiologyController, SystemFeature.RADIOLOGY],
    [PharmacyController, SystemFeature.PHARMACY],
    [AssetsController, SystemFeature.ASSETS],
    [PaymentGatewayController, SystemFeature.PAYMENT_GATEWAY],
    // Wave 2A: 27 newly gated / decoupled controllers across 8 new SystemFeature keys
    [AdmissionController, SystemFeature.INPATIENT_ADT],
    [BedsController, SystemFeature.INPATIENT_ADT],
    [NursingController, SystemFeature.INPATIENT_ADT],
    [TransfersController, SystemFeature.INPATIENT_ADT],
    [DischargeSummaryController, SystemFeature.INPATIENT_ADT],
    [InpatientRoundsController, SystemFeature.INPATIENT_ADT],
    [IcuController, SystemFeature.ICU],
    [SurgeryController, SystemFeature.SURGERY],
    [SurgicalPackageController, SystemFeature.SURGERY],
    [SurgicalSafetyController, SystemFeature.SURGERY],
    [BloodBankController, SystemFeature.BLOOD_BANK],
    [InventoryController, SystemFeature.INVENTORY_PROCUREMENT],
    [WarehouseController, SystemFeature.INVENTORY_PROCUREMENT],
    [InventoryCountController, SystemFeature.INVENTORY_PROCUREMENT],
    [ConsumptionOperationsController, SystemFeature.INVENTORY_PROCUREMENT],
    [ControlledConsignmentController, SystemFeature.INVENTORY_PROCUREMENT],
    [RecallDisposalController, SystemFeature.INVENTORY_PROCUREMENT],
    [PurchasesController, SystemFeature.INVENTORY_PROCUREMENT],
    [ProcurementController, SystemFeature.INVENTORY_PROCUREMENT],
    [PurchaseReturnsController, SystemFeature.INVENTORY_PROCUREMENT],
    [SuppliersController, SystemFeature.INVENTORY_PROCUREMENT],
    [ArchiveController, SystemFeature.ARCHIVE_DMS],
    [ReferralController, SystemFeature.ARCHIVE_DMS],
    [QualityController, SystemFeature.QUALITY],
    [IntegrationController, SystemFeature.DEVICE_INTEGRATION],
    [ThermalLabelsController, SystemFeature.DEVICE_INTEGRATION],
    [MessagingHubController, SystemFeature.DEVICE_INTEGRATION],
  ];

  it.each(expectedGatedControllers)(
    '%p declares @RequireFeature(%s)',
    (ControllerClass, expectedFeature) => {
      const metadata = Reflect.getMetadata(
        REQUIRED_FEATURE_KEY,
        ControllerClass,
      ) as string | undefined;
      expect(metadata).toBe(expectedFeature);
    },
  );

  it('keeps minimal core reception, encounter, billing & cashier controllers ungated', () => {
    expect(
      Reflect.getMetadata(REQUIRED_FEATURE_KEY, PatientsController),
    ).toBeUndefined();
    expect(
      Reflect.getMetadata(REQUIRED_FEATURE_KEY, EncountersController),
    ).toBeUndefined();
    expect(
      Reflect.getMetadata(REQUIRED_FEATURE_KEY, BillingController),
    ).toBeUndefined();
    expect(
      Reflect.getMetadata(REQUIRED_FEATURE_KEY, CashierController),
    ).toBeUndefined();
  });
});
