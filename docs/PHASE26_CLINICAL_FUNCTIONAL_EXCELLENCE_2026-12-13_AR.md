# تقرير المراجعة والتحصين السريري والوظيفي — المرحلة 26 (2026-12-13)

- **المسار:** المسار A (إطلاق المؤسسة الطبية الأولى — مراجعة جميع الوحدات السريرية والإدارية والمالية وفق مسار المريض الفعلي).
- **الالتزام المرجعي السابق:** `0fcc642` (التثبيت المحلي للمرحلة 25 — دون دفع إلى `origin/main` أو تعديل خوادم العرض/الإنتاج).
- **التمييز المنهجي:** يفرّق هذا التقرير بدقة بين **ما نُفّذ وتحقق آليًا بعد آخر تعديل برمجي**، و**ما ثبت بالفحص الساكن للكود**، و**ما يبقى بانتظار التكامل العتادي (المرحلة 27) أو القبول الميداني البشري (`UAT01`)**.

---

## أولًا — حزم التحصين البرمجي المنفّذة في المرحلة 26

### 1. تحصين سلامة دعم القرار السريري (`CDSS`) للفئات العمرية الحرجة وعزل المنشآت
إغلاقًا للملاحظة السريرية العاجلة في [مراجعة 11 ديسمبر](SYSTEM_AND_NCHIC_GO_LIVE_REVIEW_2026-12-11_AR.md)، جرى تطوير [cdss.service.ts](../server/src/cdss/cdss.service.ts) وتغطيته في [cdss.service.spec.ts](../server/src/cdss/cdss.service.spec.ts):
- **أولوية الفئات العمرية السريرية (`resolveAgeGroupPrecedence` + `computePatientAge`):**
  - تمرير العمر بالأيام (`patientAgeDays`) مع العمر بالسنوات، وترتيب الأولوية بدقة من الأخص للأعم: **`NEONATE` (≤ 28 يومًا) ← `INFANT` (< 365 يومًا) ← `CHILD` (< 18 سنة)**، و**`ELDERLY` (≥ 65 سنة) ← `ADULT` (≥ 18 سنة)**، مع سقوط آمن لقواعد العموم (`ageGroup = null`) عند غياب القاعدة التخصصية.
  - تطبيق اختيار باريتو `(ageRank, genderRank)` على تنبيهات القيم المخبرية الحرجة (`checkLabCriticalValue`) وعلى العلامات الحيوية (`checkVitalCriticalValue` عبر `findMany` وترتيب التطابق بدل `findFirst` غير الحتمي، مع تصعيد `AMBIGUOUS_RULE` للمراجعة البشرية عند تعادل قاعدتين).
- **احترام حدود الصفر الفعلي وعزل المنشأة في العلامات الحيوية:**
  - استبدال المقارنة `!= null` بدل اختبارات الحقيقة الزائفة (`if (rule.criticalLow)`) لضمان عدم إهمال الحد الصفري `criticalLow: 0`.
  - إضافة فحص `patient.findFirst({ where: { id: patientId, hospitalId } })` في `checkVitalsAndAlert` مع طرح `NotFoundException` عند غياب المريض أو تبعيته لمنشأة أخرى، وحساب عمره وتمرير `patientAgeYears` / `patientAgeDays` / `patientGender` مباشرةً، وإدراج `ruleId` و`ageGroup` في سياق التنبيه `CDSSAlert.context`.
  - معالجة استدعاءي `checkLabCriticalValue` / `checkLabResultAndAlert` لتمرير عمر المريض باليوم أيضًا واستخدام `String(...)` في نصوص القيم العشرية دون أخطاء ESLint جديدة.

### 2. تطبيق سياسة مكتبة `Money` وإزالة `<script>` المضمن في `InvoicePrintCleanPage`
- **المسح الساكن لتكرارات `parseFloat(` / `Number(` عبر وحدات الخادم المالية (غير اختبارات الوحدة — تشمل أيضًا تحويلات معرفات `ID` إلى أرقام وليست كلها حسابات مالية):**
  - `cashier`: **`133`** موضعًا · `accounting`: **`43`** · `rcm`: **`28`** · `pharmacy`: **`22`** · `purchases`: **`20`** · `insurance`: **`19`** · `billing`: **`10`** · `surgery`: **`10`** · `payment-gateway`: **`7`** · `payroll`: **`1`** · `commission`: **`0`** · `price-lists`: **`0`**.
  - **ملاحظة حوكمة:** تبقى مواضع الحسابات غير المرحّلة في المسح أعلاه مرشّحة للترحيل المستمر إلى `Money` ضمن المرحلة 23 بالتوازي مع فصل تحويلات المعرفات `Number(id)` عن العمليات النقدية.
- **المسح الساكن لـ `dangerouslySetInnerHTML|<script` في العميل:**
  - رُصدت 4 مواضع: [InvoicePrintCleanPage.tsx](../client/src/pages/InvoicePrintCleanPage.tsx) (في JSX نفسه — **تمت معالجته الآن**)، و3 مواضع داخل قوالب HTML مستقلة تُكتب في نافذة طباعة منبثقة (`window.open`): [PortalMedicalRecords.tsx](../client/src/pages/portal/PortalMedicalRecords.tsx#L151)، و[InsuranceClaimsPage.tsx](../client/src/pages/InsuranceClaimsPage.tsx#L767)، و[PrescriptionsTab.tsx](../client/src/components/encounter/PrescriptionsTab.tsx#L247) (**مفتوحة للمراجعة اللاحقة**).
- **إصلاح [InvoicePrintCleanPage.tsx](../client/src/pages/InvoicePrintCleanPage.tsx) وإضافة [InvoicePrintCleanPage.test.tsx](../client/src/pages/InvoicePrintCleanPage.test.tsx):**
  - استبدال حسابات `Number(...)` لحساب `subTotal` و`discount` و`netTotal` و`paid` و`remaining` وحصة التأمين ودالة `formatMoney` بدوال `Money.decimal` و`Money.sumDecimal` و`formatMoney` من [`client/src/utils/money.ts`](../client/src/utils/money.ts) بدقة 3 خانات عشرية.
  - استبدال وسم `<script dangerouslySetInnerHTML>` للطباعة التلقائية بخطاف `React.useEffect` مع تنظيف المؤقت (`clearTimeout`) التزامًا بـ CSP الصارم وخلو شجرة DOM للطباعة من وسوم `<script>`.

### 3. إصلاح وتشغيل رحلات المتصفح (`Cypress`) للأدوار الخمسة الحرجة (`5/5` — `6/6`)
كانت مراجعة 11 ديسمبر قد سجّلت فشل **5 من 6** حالات متصفح مقترنة بمحاكاة API. جرى تشخيص الأسباب الجذرية وإصلاحها دون إضعاف أي اشتراط سلامة سريرية أو مالية:
1. **[commands.js](../client/cypress/support/commands.js):** كان يتجاهل اعتراض المسار `GET **/api/license/features*` الذي يطلبه [`licenseStore.ts`](../client/src/stores/licenseStore.ts)، ما تسبّب في حجب مسارات `FeatureRoute` (`/pharmacy` و`/insurance/claims`)، إضافةً إلى استخدام أسماء صلاحيات قديمة بنقاط بدل `pharmacy:manage` و`cashier:manage`. أُضيفت قائمة المزايا الست عشرة كاملةً (`ALL_FEATURES`) واعتراض `@licenseFeatures` وصلاحيات RBAC الحقيقية.
2. **معرّفات اختبار ثابتة (`data-testid`) محايدة بصريًا:** أُضيفت في [AdmissionsPage.tsx](../client/src/pages/AdmissionsPage.tsx) (دعمًا لمعالج الدخول ذي المراحل الأربع) وفي [InsuranceClaimsPage.tsx](../client/src/pages/InsuranceClaimsPage.tsx).
3. **تحديث مواصفات المسارات الأربعة المتآكلة زمنيًا مع حفظ ضوابط `CAP03` و`RCM`:**
   - [admission-flow.cy.js](../client/cypress/e2e/admission-flow.cy.js): السير عبر خطوات المعالج الأربع الفعلية والبحث عن المريض واختيار الفريق الطبي والعنبر والسرير والتحقق من حمولة `POST /api/admissions` ورسالة النجاح (`"تم الدخول بنجاح."`).
   - [billing-flow.cy.js](../client/cypress/e2e/billing-flow.cy.js): التحويل إلى أزرار `UnifiedPaymentTerminal` (`cashier-channel-manual-CARD`) مع محاكاة استعلامات بوابة الدفع.
   - [pharmacy-dispense-flow.cy.js](../client/cypress/e2e/pharmacy-dispense-flow.cy.js): تثبيت قواعد `CAP03` الإلزامية (تعطيل تبديل الصنف غير المعتمد و`readonly` للكمية) + تنفيذ خطوة اعتماد الصيدلي (`POST /pharmacy/prescriptions/301/verify`) ثم التحصيل والصرف بقيمة `Money` الدقيقة `24.000`.
   - [insurance-claims-flow.cy.js](../client/cypress/e2e/insurance-claims-flow.cy.js): محاكاة `/insurance/claims/settlements*` وتضمين `insuranceProviderId: 11` لتمكين التحديد تحت حالة `SUBMITTED` وإثبات الرفع الجماعي والرفض الموثّق السبب.
   - [nursing-execution-flow.cy.js](../client/cypress/e2e/nursing-execution-flow.cy.js): نجح كما هو (`1/1`).
   - [er_full_flow.cy.ts](../client/cypress/e2e/er_full_flow.cy.ts): يتطلّب خادمًا خلفيًا حيًا متكاملًا (`/login` ببيانات تشغيلية)، ومُسجَّل كمسار متكامل حي منفصل عن التشغيل السريع المحاكي.

---

## ثانياً — المصفوفة الشاملة لجرد وتصنيف وحدات المستشفى الـ 16

يجمع الجدول أدناه **الجرد الفعلي من الشيفرة المصدرية** (`server/src` + `client/src`) مع حالة الاكتمال والتثبت:
- **إجمالي ملفات اختبارات وحدة الخادم المفحوصة بالقائمة:** `147` ملفًا (`jest --listTests`).
- **إجمالي ملفات تكامل E2E بالخادم (`server/test`):** `64` ملفًا.
- **ملاحظة UI:** شاشات بنك الدم ودعم القرار السريري مدمجة وظيفيًا داخل مكونات الزيارات والمختبر ولوحات السلامة (`BloodBankModal.tsx`, `LabResultEntryModal`, `PrescriptionsTab`, `EncounterDetailsPage`) وليست صفحات مسار مستقلة.

| # | الوحدة / القسم | وحدات الخادم (Ctrl / Svc / Spec) | ملفات الواجهة / الاختبارات | اختبارات تكامل E2E مرتبطة | التصنيف الحالي | المتبقي للاعتماد أو التشغيل |
|---:|---|---:|---:|---|---|---|
| 1 | **الاستقبال والتسجيل والملف الطبي (`MPI`)** | 9 / 9 / 12 | 15 / 2 | `patient-governance-cap06`, `patient-journeys-wave2`, `waitlist-isolation`, `app`, `auth` | **مكتمل برمجيًا — بانتظار UAT** | قبول ميداني `UAT-R01..R05` + طابعات الإسوارات؛ تصدير دمج `HL7 ADT A40` وشهادة الوفاة الرسمية مؤجل وفق `CAP06` |
| 2 | **العيادات الخارجية (`OPD/EMR/CPOE`)** | 14 / 16 / 10 | 6 / 1 | `clinical-notes-signature`, `cap03-five-rights-cln03-cdss`, `clinical-consumption` | **مكتمل برمجيًا — بانتظار UAT** | قبول ميداني `UAT-C01..C03` واختيار تمكين `AI Follow-up` بالسياسة |
| 3 | **الطوارئ والفرز (`ER & Triage`)** | 1 / 1 / 0 *(فحص وحدة مخصص في السيرفر غير موجود؛ مغطى في E2E والواجهة)* | 3 / 1 (`TriageDashboard.test.tsx`) | `patient-journeys-wave2`, `er_full_flow.cy.ts` | **جزئي (وحدة الخادم بدون Spec مستقل)** | إضافة اختبار وحدة مخصص لـ `TriageService` + تشغيل `er_full_flow.cy.ts` ضد خادم Staging حي + `UAT-C01` |
| 4 | **الإيواء والأسرة والتنظيف والخروج** | 4 / 4 / 6 | 9 / 0 *(مغطى بـ Cypress `admission-flow`)* | `bed-allocation`, `legacy-bed-workflows`, `patient-deposit-interim-billing`, `discharge-finance` | **مكتمل برمجيًا — بانتظار UAT** | إضافة اختبارات Vitest لـ `AdmissionsPage` / `BedManagement` + قبول `UAT-C06` |
| 5 | **التمريض و`CLMA` (`5 Rights`)** | 3 / 4 / 2 | 3 / 2 | `clma-websocket-integrity`, `cap03-five-rights-cln03-cdss`, `nursing-load` + Cypress `nursing-execution-flow` | **مكتمل برمجيًا ومُتحقق في المتصفح** | القبول الميداني بالقارئ الفعلي للباركود بجانب السرير (`UAT-N01..N07`) |
| 6 | **الصيدلية والحوكمة والمخدرات** | 1 / 1 / 2 | 6 / 3 | `pharmacy-dispense-integrity`, `controlled-consignment-ward-cap10`, `cap03-five-rights-cln03-cdss` + Cypress `pharmacy-dispense-flow` | **مكتمل برمجيًا ومُتحقق في المتصفح** | قبول ميداني `UAT-P01..P04` وإقفال جرد عُهد المخدرات |
| 7 | **المختبر و`QC` والمزارع** | 4 / 4 / 7 | 7 / 3 | `lab-specimen-culture-cap02`, `lab-modernization-p0`, `cap09-fx-reval-cap02-qc-cap13-rdsr` | **مكتمل برمجيًا — يحتاج المرحلة 27** | تحقق ميداني لأجهزة التحليل (`ASTM` / `HL7 MLLP`) وطابعات الملصقات `ZPL` + `UAT-L01..L03` |
| 8 | **الأشعة و`PACS / Orthanc / RDSR`** | 4 / 5 / 5 | 6 / 3 | `radiology-cap13`, `radiology-mwl`, `radiology-viewer`, `radiology-archive`, `radiology-modernization-p0` | **مكتمل برمجيًا — يحتاج المرحلة 27 وUAT** | تحقق ميداني لربط أجهزة التصوير `MWL`/`DICOM` وعارض `OHIF` + بروفة استعادة `Orthanc` بالمرحلة 25/27 + `UAT-L04..L05` |
| 9 | **بنك الدم ونقل الدم (`CAP04`)** | 1 / 1 / 1 | 2 *(Modal)* / 1 (`BloodBankModal.test.tsx`) | `blood-bank-cap04` | **مكتمل بنطاق التحقق الثنائي — يحتاج UAT** | `UAT-B01..B04`؛ ويبقى الصرف الإسعافي غير المطابق مسبقًا وسجل المتبرع الكامل مفتوحًا ضمن `CAP04` |
| 10 | **العمليات الجراحية والتخدير والولادة** | 3 / 3 / 2 | 8 / 4 | `surgical-safety-cap05`, `surgery-consumption-integrity`, `surgery-lifecycle-billing-integrity`, `cap08-drg-billing-cap10-consignment-ap` | **مكتمل برمجيًا — بانتظار UAT** | قبول ميداني `UAT-C04..C05`؛ ويبقى ربط مراقبات أجهزة التخدير وطباعة محاضرها مفتوحًا |
| 11 | **العناية المركزة (`ICU`)** | 1 / 1 / 1 | 4 / 1 | `patient-journeys-wave2` | **مكتمل برمجيًا — بانتظار UAT** | تكامل أجهزة المراقبة الحية إن اعتُمد في المرحلة 27 + اختبار سريري لنقل المريض و`Flowsheet` |
| 12 | **دعم القرار السريري (`CDSS`)** | 2 / 1 / 1 (`27/27`) | مدمج / 1 (`cdss.test.ts`) | `cap03-five-rights-cln03-cdss` | **مُحصّن ومكتمل برمجيًا (`NEONATE→ADULT/ELDERLY`)** | اعتماد قواعد الموقع السريرية وحدود القيم الحرجة من رئيس المختبر واللجنة الطبية |
| 13 | **الحسابات والصندوق والفوترة والتأمين** | 18 / 27 / 19 | 33 / 9 | `refunds-cash-control`, `insurance-claims-rcm-integrity`, `payment-gateway`, `treasury-fx-reconciliation-cap09`, `budgets-cashflow-surgical-packages-cap08`, `patient-deposit-interim-billing` + Cypress `billing-flow` & `insurance-claims-flow` | **جزئي / مستمر ضمن المرحلة 23** | استكمال ترحيل بقايا `Number()`/`parseFloat()` إلى `Money`، وحالة طلب الدفع الجزئي في البوابة مقابل الكاشير، والاعتماد المحاسبي وتجربة بوابات الدفع الفعلية (`UAT-F01..F05`) |
| 14 | **الموارد البشرية والرواتب والبصمة** | 7 / 7 / 8 | 11 / 1 | `hr-payroll-integrity`, `hr-loans-eos-payroll-cap11`, `biometric-adms-attendance-cap11`, `staff-credentialing-cap12`, `hr-employee-edit`, `hr-employees-rostering-batch45` | **مكتمل برمجيًا — يحتاج المرحلة 27** | اختبار جهاز بصمة `ZKTeco ADMS` فعلي على شبكة المنشأة + إقفال راتب مرجعي بشريًا |
| 15 | **المخزون والمشتريات والأصول** | 11 / 10 / 7 | 20 / 3 | `inventory-count-integrity`, `goods-receipt-integrity`, `purchase-returns`, `direct-purchase-approval-integrity`, `inventory-master-valuation-integrity`, `controlled-consignment-ward-cap10` | **مكتمل برمجيًا — بانتظار UAT** | مطابقة جرد فعلي تجريبي + أستاذ المخزون (`UAT-P05`) |
| 16 | **بوابة المريض (`Patient Portal`)** | 9 / 4 / 6 | 10 / 3 | `sec03-security-isolation-matrix`, `portal` tests | **مكتمل للويب — الجوال مؤجل** | إزالة `<script>` من نافذة الطباعة المنبثقة في `PortalMedicalRecords.tsx` + تجربة الهوية والدفع على أجهزة المستخدمين |

---

## ثالثًا — الأدلة التحققية المنفّذة بعد آخر تعديل برمجي

| الفحص / الحزمة | النطاق / الأمر المنفّذ | النتيجة المباشرة الملاحظة |
|---|---|---|
| **وحدات `CDSS` (`Jest`)** | `npx.cmd jest src/cdss/ --no-coverage` (في `server/`) | **`PASS`** — `1/1` مجموعة، **`27/27`** اختبارًا (`0` فاشل، `0` متخطى) |
| **التحقق من الأنواع (`TypeScript`) للخادم** | `npx.cmd tsc --noEmit` (في `server/`) | **`PASS`** — `0` أخطاء |
| **بناء الخادم (`NestJS`)** | `npx.cmd nest build` (في `server/`) | **`PASS`** — خروج برمز `0` |
| **جودة الكود بالخادم (`ESLint`)** | `npx.cmd eslint src/cdss/cdss.service.ts src/cdss/cdss.service.spec.ts` و`npm.cmd run lint:ci` | **`PASS`** — `819` ملفًا، **`446`** خطأً قديمًا (أقل بـ`2` من خط الأساس `448`)، `324` تحذيرًا، **صفر أخطاء جديدة** |
| **التكامل المعزول `PostgreSQL 15 + Redis 7`** | `scripts/test-isolated-repair.ps1 -LogPath scratch/phase26-20261213/cap03-cdss.log -TestPath test/e2e/cap03-five-rights-cln03-cdss.e2e-spec.ts` | **`PASS`** — تطبيق `107/107` ترحيلات، **`1/1`** حزمة ومختبر تكامل (`27.898s`) |
| **اختبارات واجهة العميل (`Vitest`)** | `npx.cmd vitest run` (في `client/`) | **`PASS`** — **`89/89`** ملفًا، **`388/388`** اختبارًا (`60.57s`) بما يشمل `InvoicePrintCleanPage.test.tsx` (`1/1`) |
| **جودة الكود وبناء العميل (`ESLint + Vite`)** | `npx.cmd eslint cypress/ ... InvoicePrintCleanPage* AdmissionsPage InsuranceClaimsPage` + `npm.cmd run build` | **`PASS`** — `0` أخطاء ESLint (`3` تحذيرات متغيرات غير مستخدمة سابقة)، وبناء `tsc -b && vite build` ناجح (`14.14s`) |
| **رحلات المتصفح الآلية (`Cypress Electron`)** | `cypress run --browser electron --config baseUrl=http://localhost:4173` للمسارات الخمسة على `vite preview` | **`PASS`** — **`5/5`** ملفات، **`6/6`** اختبارات ناجحة (`12s`)، `0` فشل |
| **التوازن والترجمة والعزل وجاهزية النشر** | `check-i18n.js`، `verify-tenant-isolation.js`، `generate-audit-report.cjs --check`، `check-version-sync.cjs`، `production-preflight.cjs` | **`PASS`** — `7866` مفتاحًا متوازنًا بالويب و`40` بالجوال، `118/118` متحكمًا، `104/104` فعليًا، `11/11` إصدارًا متزامنًا مع رأس الترحيلات `107`، و`preflight` ناجح |

---

## رابعًا — الخطوة التالية المعتمدة (المسار A)

1. استكمال **المرحلة 27 (التكامل العتادي والأنظمة الخارجية):** فحص ربط المختبر `ASTM / HL7`، الطابعات الحرارية/الباركود `ZPL`، أجهزة الأشعة `DICOM MWL / Orthanc`، أجهزة البصمة `ZKTeco ADMS`، وبوابات الدفع الفعليّة `Sandbox` في بيئة ممثّلة.
2. استكمال بنود **المرحلة 23** المفتوحة (توحيد ما تبقى من `Number()`/`parseFloat()` النقدي إلى `Money`، اتساق حالة الطلب مع الدفع الجزئي في البوابة مقابل الكاشير، ومعالجة `<script>` في نافذتي الطباعة المنبثقتين).
3. تنفيذ **المرحلة 22 (اختبار السعة والأحمال)** ثم **المرحلة 32 (`UAT01` — `8` مسارات / `42` حالة)** والتوقيع الميداني من فرق المستشفى قبل فتح بيانات أو أموال حقيقية.
