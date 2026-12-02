# توثيق المرحلة الثانية للمنصة الوطنية للتأمين الصحي والمقاصة (`NCHIC Phase 2: Appeals, Bank Settlement, Scrubbing & Expiry Sweeper`)

**التاريخ:** 2026-12-03  
**خط الأساس السابق:** `fff87b1c5b1778277af1a5e7e9f4f5021996d808` (الفرع `main` بعد إغلاق تأهيل المرحلة الخامسة — المسار 2)  
**المرجع الحاكم:** [سجل المعالجة الموحد](REMEDIATION_REGISTER_2026-11-07_AR.md)  
**النطاق:** استكمال دورة المقاصة الوطنية المغلقة بين خادم المستشفى (`SarayaERP`) والمنصة الوطنية المستقلة (`clearinghouse-server` + `clearinghouse-client`) بدقة مكتبة `Money` (`decimal.js`، `3` منازل عشرية مالية، `ROUND_HALF_EVEN`) وسلسلة التدقيق المشفرة `ChainedAuditLog`.

---

## 1. القدرات المنفذة

1. **قاعدة البيانات والترحيل `0002` ([schema.prisma](../clearinghouse-server/prisma/schema.prisma) و[0002_nchic_phase2_appeals_settlement_scrubbing](../clearinghouse-server/prisma/migrations/0002_nchic_phase2_appeals_settlement_scrubbing/migration.sql)):**
   - إضافة التعدادين `AppealStatus` (`SUBMITTED`, `UNDER_REVIEW`, `APPROVED`, `PARTIALLY_APPROVED`, `REJECTED`) و`SettlementChannel` (`RTGS`, `SWIFT`, `LOCAL_CLEARING`, `BANK_TRANSFER`).
   - إضافة جدول `ClaimAppeal` مرتبطًا بـ`ClaimEnvelope` و`ClaimBatchEnvelope` و`ProviderOrganization` و`PayerOrganization` و`NationalBeneficiaryPolicy` و`ClearinghouseUser` مع تفرد `(providerOrgId, externalAppealId)`.
   - إضافة جدول `SettlementDisbursement` (`1:1` لكل `ClaimBatchEnvelope` عبر `batchId @unique`) لحفظ `grossApprovedAmount` و`clearingFeeAmount` و`netPayableAmount` ومرجع التحويل البنكي وقناة الصرف وحمولة `fhirPaymentReconciliation`.

2. **الفحص المسبق للمطالبات (`Claim Scrubbing`) وكشف التكرار عبر المنشآت ([clearing.service.ts](../clearinghouse-server/src/clearing/clearing.service.ts) و[provider.controller.ts](../clearinghouse-server/src/clearing/provider.controller.ts)):**
   - إتاحة نقطة الفحص المسبق دون تعديل البيانات عبر `POST /api/v1/provider/claim-batches/validate` وإرجاع `{ valid, errorCount, warningCount, findings, totalClaimedAmount, estimatedClearingFee }`.
   - فحص صيغة `ICD-10` (`/^[A-Z][0-9]{2}(\.[0-9A-Z]{1,4})?$/i`)، ورموز الخدمات الطبية، وصلاحية وحالة `PreAuthCase` المرتبطة (`REJECTED`/`EXPIRED`/`CANCELLED` تُمنع قسريًا في الإرسال الفعلي)، وتنبيه تجاوز مبلغ الموافقة المسبقة أو السقف الوطني المتبقي، واكتشاف التكرار المحتمل خلال 24 ساعة عبر المستشفيات (`DUPLICATE_SERVICE_24H`) لنفس `policyId` والتشخيص والمبلغ والخدمة.

3. **دورة الطعون التأمينية بالاتجاهين (`Claim Appeals`):**
   - مقدم الخدمة: `POST /api/v1/provider/appeals` و`GET /api/v1/provider/appeals` مع التحقق من ملكية المطالبة وحالة الدفعة (`ADJUDICATED`/`SETTLED`) وحالة المطالبة (`REJECTED`/`PARTIALLY_APPROVED`) وعدم وجود طعن نشط وملاءمة `disputedAmount` للرصيد غير المعتمد، وبث حدث `CLAIM_APPEAL_SUBMITTED` عند توفر رابط Webhook للضامن.
   - الضامن: `GET /api/v1/payer/appeals` و`POST /api/v1/payer/appeals/:id/decision` بعزل صارم بين الضامنين (`403 ForbiddenException`) وقفل السقف الوطني (`pg_advisory_xact_lock`)؛ وعند القبول الكلي أو الجزئي تُضاف `approvedDeltaAmount` ذريًا إلى `NationalCoverageLedger.usedAmount`/`settledAmount` و`ClaimEnvelope.approvedAmount` و`ClaimBatchEnvelope.totalApprovedAmount` مع توليد `FHIR ClaimResponse` وبث إشعار `CLAIM_APPEAL_DECIDED` موقّع بـ`HMAC-SHA256` عبر `OutboxService`.

4. **التسوية البنكية وصرف الدفعات عبر `HL7 FHIR R4 PaymentReconciliation` ([fhir-r4.service.ts](../clearinghouse-server/src/fhir/fhir-r4.service.ts) و[payer.controller.ts](../clearinghouse-server/src/clearing/payer.controller.ts)):**
   - إضافة مُنشئ `buildPaymentReconciliationResource` لإصدار `PaymentReconciliation` بصيغة FHIR R4 متضمنًا صافي التحويل وتفصيل إجمالي المعتمد وعمولة المقاصة.
   - مسارا `POST /api/v1/payer/claim-batches/:id/settle` و`GET /api/v1/payer/settlements` (و`GET /api/v1/provider/settlements` لمقدم الخدمة): يتحققان من أن حالة الدفعة `ADJUDICATED` وأن إجمالي المعتمد موجب (مع رفض تكرار التسوية بـ`409 ConflictException` وعزل الضامنين بـ`403`)، ويحسبان `netPayableAmount = Money.subtractDecimal(totalApprovedAmount, clearingFeeAmount)`، وينقلان حالة الدفعة إلى `SETTLED`، ويبثان إشعار `CLAIM_BATCH_SETTLED` الموقّع بـ`HMAC-SHA256`.

5. **محرّر حجوزات السقف المنتهية (`PreAuth Reservation Expiry Sweeper`):**
   - مسار المشغّل `POST /api/v1/operator/reservations/expire-stale` ومجدول خلفي اختياري (مُعطّل تلقائيًا في `NODE_ENV=test` وعند `RESERVATION_SWEEP_ENABLED=false`) لتحرير حجوزات `CoverageReservation` المنتهية بسلامة التزامن عبر `lockPolicyCoverage`، وإنقاص `NationalCoverageLedger.reservedAmount`، وتحديث `PreAuthCase.status = EXPIRED`، وبث حدث `PREAUTH_EXPIRED` لمقدم الخدمة وتقييده في `ChainedAuditLog`.

6. **لوحة `LISA` الرقابية وتكامل `SarayaERP` والواجهات:**
   - توسيع `GET /api/v1/regulator/overview` بمؤشرات التسويات البنكية (`claimsTotalSettledAmount`, `claimsTotalNetDisbursedAmount`) والطعون (`appealsMetrics`) والحجوزات (`reservationMetrics`).
   - في نظام السرايا (`server/src/rcm/`): إضافة `dispatchClaimAppealToClearinghouse` والمسار `POST /api/rcm/claims/:id/clearinghouse/appeal` في [claim.controller.ts](../server/src/rcm/claim.controller.ts)، وتوسيع مستقبل الويب هوك الآلي [clearinghouse-webhook.controller.ts](../server/src/rcm/clearinghouse-webhook.controller.ts) عبر [national-clearinghouse-connector.service.ts](../server/src/rcm/national-clearinghouse-connector.service.ts) لمعالجة `CLAIM_APPEAL_DECIDED` (تحديث `Claim.status` إلى `APPEAL_ACCEPTED`/`APPEAL_DENIED` و`ClaimHistory`)، و`CLAIM_BATCH_SETTLED` (تحديث `bankReference` و`checkNumber` و`paymentDate` في `ERATransaction`)، و`PREAUTH_EXPIRED` (تحديث `PreAuthorization.status = 'EXPIRED'`).
   - في بوابة المقاصة [clearinghouse-client](../clearinghouse-client/package.json): ترقية [ProviderPortalPage.tsx](../clearinghouse-client/src/pages/ProviderPortalPage.tsx) و[PayerPortalPage.tsx](../clearinghouse-client/src/pages/PayerPortalPage.tsx) و[OperatorConsolePage.tsx](../clearinghouse-client/src/pages/OperatorConsolePage.tsx) و[RegulatorPortalPage.tsx](../clearinghouse-client/src/pages/RegulatorPortalPage.tsx) لدعم الفحص المسبق وتقديم/حسم الطعون والتسوية البنكية وتحرير الحجوزات المنتهية ومؤشرات المرحلة الثانية.

---

## 2. أدلة التحقق المنفَّذة

| الحزمة / الفحص | الأمر المنفَّذ | النتيجة الفعلية |
|---|---|---|
| حوكمة المستأجرين والتدقيق (`ABAC/Tenant`) | `node generate-audit-report.cjs --check` | ناجح: `116` متحكمًا، التغطية الفعّالة `103/103 (100%)` |
| عزل المستأجر والترجمة (`i18n`) | `node scripts/verify-tenant-isolation.js` + `node scripts/check-i18n.js` | ناجح (`Client: 7614`, `Mobile: 40`) |
| `clearinghouse-server` (الأنواع والبناء والوحدة) | `npx prisma validate`, `npx prisma generate`, `npm run typecheck`, `npm run build`, `npm test` | ناجح (`2/2` مجموعات، **`5/5`** اختبارات شاملة `PaymentReconciliation`) |
| تكامل PostgreSQL الفعلي للمقاصة + التطابق بدون انحراف | `scripts/test-clearinghouse-e2e.ps1` + `npx prisma migrate diff --exit-code` | ناجح: تطبيق `0001` و`0002` دون انحراف (`No difference detected`) واجتياز **`4/4` سيناريوهات E2E** في [national-clearinghouse.e2e-spec.ts](../clearinghouse-server/test/national-clearinghouse.e2e-spec.ts) |
| `clearinghouse-client` (الأنواع والبناء والوحدة) | `npx tsc --noEmit`, `npm run build`, `npx vitest run` | ناجح (`1/1` ملف، **`7/7` اختبارات Vitest** في [App.test.tsx](../clearinghouse-client/src/App.test.tsx)) |
| خادم السرايا (`server`: التدقيق والبناء والوحدة) | `npm run lint:ci`, `npm run typecheck`, `npm run build`, `jest src/rcm/national-clearinghouse-connector.service.spec.ts --runInBand` | ناجح (`0` أخطاء lint جديدة، ثبات خط الأساس `2104`، **`8/8` اختبارات** لموصل المقاصة والويب هوك) |
| تكامل PostgreSQL+Redis المعزول للسرايا (`RCM`) | `scripts/test-isolated-repair.ps1 -TestPath test/e2e/insurance-claims-rcm-integrity.e2e-spec.ts` | ناجح: **`1/1` مجموعة، `12/12` اختبارًا** في [insurance-claims-rcm-integrity.e2e-spec.ts](../server/test/e2e/insurance-claims-rcm-integrity.e2e-spec.ts) |

---

## 3. المتبقي بعد الترقية إلى الإنتاج الفعلي

- تطبيق الترقية على كلٍّ من حاويات المقاصة (`/opt/saraya-clearinghouse`: ترحيل `0002` + الخادم والواجهة) وخادم المستشفى (`/opt/saraya-demo`: صورة `backend` الجديدة).
- توثيق اختبار الربط الحي ثنائي الاتجاه للمرحلة الثانية على الـ VPS (إرسال طعن من السرايا، البت فيه من الضامن، تنفيذ تسوية بنكية `RTGS`/`BANK_TRANSFER` وعودتها تلقائيًا عبر Webhook)، والتحقق من القبول الميداني والتشغيلي (`UAT01`) وشهادات `mTLS` الفعلية مع الضامنين الخارجيين ومصارف التسوية الفعلية.
