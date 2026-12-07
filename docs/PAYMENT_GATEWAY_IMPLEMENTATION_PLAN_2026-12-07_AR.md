# خطة التنفيذ الهندسية الكاملة: منظومة بوابات الدفع الإلكتروني الليبية (`PAYMENT_GATEWAY`)

- **التاريخ:** 2026-12-07
- **الحالة:** معتمد معمارياً — جاهز للتنفيذ المرحلي (`WP-1` حتى `WP-6`)
- **المرجع التجاري والباقات:** ميزة إضافية مستقلة `SystemFeature.PAYMENT_GATEWAY` في [system-features.enum.ts](../server/src/licensing/enums/system-features.enum.ts) و[catalog.cjs](../control-plane/src/catalog.cjs)
- **التوافق المالي والمعماري:** مكتبة الأموال [money.util.ts](../server/src/common/utils/money.util.ts) (`Decimal(18, 3)` للدرهم الليبي)، [EncryptionService](../server/src/common/encryption/encryption.service.ts) (`enc:v2` + `AAD`)، [body-parsers.config.ts](../server/src/common/http/body-parsers.config.ts) (`req.rawBody`)، [CashierService](../server/src/cashier/cashier.service.ts)، و[AccountingService](../server/src/accounting/accounting.service.ts)

---

## 1. النطاق والجدوى التجارية والتقسيم المرحلي

### أ) المرحلة الأولى (النطاق المعتمد للبدء): مستشفيات ومراكز `Saraya ERP` (`B2C / Co-Pay`)
تستهدف المرحلة الأولى تمكين المستشفى من تحصيل التزامات المريض إلكترونياً عبر البوابات الليبية مع الإقفال المحاسبي والفوري دون ازدواج فوترة:
1. **تحصيل حصة المريض (`Co-Pay / Deductible`) والفواتير المباشرة ([Invoice](../server/prisma/schema.prisma#L395)):** سواءً من شباك الخزينة (`CashierPage`) أو عن بُعد من بوابة المريض وتطبيق الهاتف (`Patient Portal / Mobile`).
2. **شحن أمانات الإيواء والدفعات المقدمة (`PatientDeposit`)** مستقبلاً على نفس النواة.
3. **الباقة التجارية:** تفعيل الميزة كـ **Add-On مدفوع** باسم `PAYMENT_GATEWAY` داخل لوحة تحكم المورّد بحيث يُباع أو يُفعّل لكل منشأة بشكل مستقل ومقيّد بالخادم عبر `@RequireFeature(SystemFeature.PAYMENT_GATEWAY)` وبالواجهة عبر `<FeatureRoute>`.

### ب) المرحلة الثانية (بعد استقرار المرحلة الأولى): المنصة الوطنية للتأمين (`NCHIC`)
- **فواتير اشتراكات المنصة ورسوم المقاصة ([PlatformBillingInvoice](../clearinghouse-server/prisma/schema.prisma#L540)):** تتيح للعيادات والمراكز الصغرى سداد رسوم الاشتراك أو المقاصة إلكترونياً.
- **حدود التصميم B2B:** التسويات المالية الكبيرة بين شركات التأمين والمستشفيات ([SettlementDisbursement](../clearinghouse-server/prisma/schema.prisma#L453)) **لا تمر ببوابات التجزئة** بسبب سقوف البطاقات/المحافظ والعمولات، وتظل عبر التحويلات المصرفية المباشرة (`BANK_TRANSFER / RTGS`).

---

## 2. المعمارية العامة والتدفقان المعتمدان (`Strategy Pattern + ACID`)

بدلاً من إنشاء جدول فواتير موازٍ (`MedicalInvoice`) يسبب تضارباً مع الفواتير القائمة، ترتبط منظومة الدفع الإلكتروني **مباشرةً** بـ `Invoice` و`Payment` الحاليين وتُعيد استخدام آليات العزل والتشفير والتدقيق والترحيل المحاسبي القائمة في السرايا.

```mermaid
flowchart TD
    UI["الواجهة: CashierPage / بوابة المريض / تطبيق المريض"] --> API["PaymentGatewayController / PortalFinancialController"]
    API --> Guard["JwtAuthGuard / PatientAuthGuard + PermissionsGuard + LicenseGuard (PAYMENT_GATEWAY)"]
    Guard --> Orchestrator["PaymentGatewayService (Orchestrator + Idempotency + ACID Tx)"]
    Orchestrator --> Vault["EncryptionService v2 (فك تشفير مفاتيح المستشفى)"]
    Orchestrator --> Strategy{"IPaymentProvider Strategy"}
    Strategy --> Mock["MockSandboxProvider (تجارب وE2E)"]
    Strategy --> Plutu["PlutuProvider (Sadad / Edfali OTP + Cards / T-Lync)"]
    Strategy --> DPay["DpayProvider (Hosted Checkout v2 + Reconcile)"]
    Webhook["POST /api/webhooks/payments/:provider/:hospitalId (@Public + HMAC RawBody)"] --> Orchestrator
    Orchestrator --> DB[("PostgreSQL: TenantPaymentConfig + PaymentTransaction + Payment + Invoice + AccountingEntry + AuditLog")]
    Orchestrator --> WS["EventsGateway (تحديث لحظي) -> TanStack Query invalidateQueries"]
```

### تدفقا التنفيذ الفعليان للوسائل الليبية

```mermaid
sequenceDiagram
    actor StaffOrPatient as الكاشير / المريض
    participant API as Saraya Backend
    participant GW as بوابة الدفع (Plutu / DPay)
    participant DB as PostgreSQL (ACID)
    participant GL as المحاسبة + WebSocket

    alt نمط OTP خطوتين (Plutu: سداد / ادفع لي)
        StaffOrPatient->>API: POST /api/payment-gateways/initiate (invoiceId, method, mobileNumber, birthYear)
        API->>GW: POST /api/v1/transaction/{sadadapi|edfali}/verify
        GW-->>API: process_id (إرسال SMS OTP لهاتف المريض)
        API-->>StaffOrPatient: { transactionId, status: AWAITING_OTP }
        StaffOrPatient->>API: POST /api/payment-gateways/{txId}/confirm-otp (code)
        API->>GW: POST /api/v1/transaction/{sadadapi|edfali}/confirm
        GW-->>API: approved / transaction_id
        API->>DB: قفل Invoice FOR UPDATE + إنشاء Payment + تحديث Transaction=SUCCEEDED
        API->>GL: قيد على حساب تسوية البنك (ليس 100100 النقدي) + بث WebSocket
    else نمط جلسة مستضافة (DPay Checkout v2 / Plutu Cards & T-Lync)
        StaffOrPatient->>API: POST /api/payment-gateways/initiate
        API->>GW: POST /v2/checkout-sessions (DPay) أو confirm (Plutu)
        GW-->>API: { sessionId, checkoutUrl }
        API-->>StaffOrPatient: { transactionId, checkoutUrl / QR }
        Note over StaffOrPatient,GW: المريض يدفع عبر المتصفح أو WebView
        GW->>API: Webhook (X-DPAY-Signature + Timestamp أو Plutu hashed HMAC)
        opt عند تأخر الويبهوك (التحقق النشط أو Cron)
            StaffOrPatient->>API: POST /api/payment-gateways/{txId}/verify
            API->>GW: GET /v2/checkout-sessions/{id}
        end
        API->>DB: قفل Invoice FOR UPDATE + RequestKey Idempotent Payment + Transaction=SUCCEEDED
        API->>GL: قيد تسوية بنكي + إبطال كاش TanStack Query بالواجهة
    end
```

---

## 3. تصميم قاعدة البيانات (`Prisma Schema` + الترحيل)

تُضاف التعدادات والنماذج التالية إلى [schema.prisma](../server/prisma/schema.prisma) مع علاقاتها داخل `Hospital` و`Invoice` و`Payment` و`BankAccount`:

### أ) التعدادات (`Enums`)
- `PaymentGatewayProvider`: `SANDBOX_MOCK`, `PLUTU`, `DPAY`, `TLYNC`
- `PaymentGatewayMode`: `SANDBOX`, `LIVE`
- `PaymentFlowType`: `OTP_2STEP`, `REDIRECT`
- `PaymentTransactionStatus`: `PENDING`, `AWAITING_OTP`, `PROCESSING`, `SUCCEEDED`, `FAILED`, `CANCELLED`, `EXPIRED`
- ملاحظة على `PaymentMethod` القائم (`CASH | CARD | TRANSFER | INSURANCE | OTHER`): يبقى متوافقاً، وتُسجّل مدفوعات البطاقات بـ `CARD` والمحافظ بـ `TRANSFER` أو إضافة قيمة `ELECTRONIC_GATEWAY` لاحقاً ضمن الترحيل نفسه مع مراجعة `AccountingService.postPayment` لضمان توجيهها لحساب التسوية البنكي.

### ب) النماذج (`Models`)

1. **`TenantPaymentConfig`** (إعدادات البوابة المعزولة لكل مستشفى):
   - `id: Int @id @default(autoincrement())`
   - `hospitalId: Int` (`@relation` إلى `Hospital`)
   - `provider: PaymentGatewayProvider`
   - `mode: PaymentGatewayMode @default(SANDBOX)`
   - `isActive: Boolean @default(false)`
   - `encryptedCredentials: String` (JSON مشفر عبر `EncryptionService.encrypt` بصيغة `enc:v2` مع AAD مرتبط بـ `hospitalId:provider`)
   - `credentialsMask: String?` (آخر 4 محارف أو ملخص آمن للعرض في الواجهة دون كشف الأسرار)
   - `enabledMethods: String[]` (مثل `["SADAD", "EDFALI", "LOCAL_CARD", "TLYNC"]`)
   - `settlementBankAccountId: Int?` (ربط بحساب `BankAccount` لتسجيل التحصيل الإلكتروني عليه ومطابقته في `BankReconciliationSession`)
   - `createdById: Int?`, `updatedById: Int?`, `createdAt`, `updatedAt`
   - القيود: `@@unique([hospitalId, provider])`, `@@index([hospitalId, isActive])`

2. **`PaymentTransaction`** (دفتر محاولات الدفع الإلكتروني ومنع التكرار):
   - `id: Int @id @default(autoincrement())`
   - `hospitalId: Int`
   - `invoiceId: Int` (`@relation` إلى `Invoice`)
   - `paymentId: Int? @unique` (`@relation` إلى `Payment` — يُربط عند النجاح فقط)
   - `configId: Int` (`@relation` إلى `TenantPaymentConfig`)
   - `provider: PaymentGatewayProvider`
   - `methodCode: String` (`SADAD | EDFALI | LOCAL_CARD | TLYNC | HOSTED_CHECKOUT`)
   - `flowType: PaymentFlowType`
   - `amount: Decimal @db.Decimal(18, 3)` *(مطابق لسياسة دقة المال في السرايا)*
   - `currency: String @default("LYD")`
   - `status: PaymentTransactionStatus @default(PENDING)`
   - `idempotencyKey: String @unique`
   - `providerSessionId: String?` (`process_id` في Plutu أو `cs_...` في DPay)
   - `gatewayReference: String?` (رقم العملية النهائي لدى البوابة)
   - `checkoutUrl: String?`
   - `failureCode: String?`, `failureReason: String?`
   - `initiatedByUserId: Int?`, `initiatedByPatientId: Int?`
   - `expiresAt: DateTime?`, `completedAt: DateTime?`
   - `rawWebhookPayload: Json?` (مُنقّى من أي حقول حساسة أو OTP)
   - `createdAt`, `updatedAt`
   - القيود والفهارس:
     - `@@unique([hospitalId, provider, gatewayReference])` (عند غير NULL في Postgres، لمنع معالجة مرجع بوابة واحد مرتين)
     - `@@index([hospitalId, invoiceId, status])`
     - `@@index([status, createdAt])` (لتسريع مهمة التسوية الدورية)

---

## 4. عقود `IPaymentProvider` ومواصفات الموصلات الرسمية

توضع الطبقة تحت `server/src/payment-gateway/providers/`:

```typescript
export interface IPaymentProvider {
  readonly provider: PaymentGatewayProvider;
  readonly supportsActiveVerify: boolean;
  readonly supportsRefund: boolean;

  initiate(ctx: InitiatePaymentContext): Promise<InitiatePaymentResult>;
  confirmOtp?(ctx: ConfirmOtpContext): Promise<ConfirmPaymentOutcome>;
  verifyTransaction?(ctx: VerifyTransactionContext): Promise<VerifyTransactionOutcome>;
  parseAndVerifyWebhook(ctx: WebhookVerificationContext): Promise<ParsedWebhookEvent>;
}
```

### أ) `MockSandboxProvider` (للعرض الفوري والاختبارات)
- يتيح اختبار كامل الدورة داخل الديمو وبيئة `vitest/jest` دون مفاتيح حية:
  - في وضع `OTP_2STEP`: الرمز `111111` ينجح العملية، والرمز `000000` يرفضها برمز `INSUFFICIENT_FUNDS`.
  - في وضع `REDIRECT`: يولد صفحة محاكاة داخلية موقّعة + زر «محاكاة Webhook ناجح/فاشل» بالـ Sandbox.

### ب) `PlutuProvider` (وفق `https://docs.plutu.ly/`)
- **نقطة الأساس:** `https://api.plutus.ly/api/v1/transaction`
- **المصادقة:** ترويستا `Authorization: Bearer <accessToken>` و`X-API-KEY: <apiKey>` مع إرسال `multipart/form-data` / `URLSearchParams`.
- **تحويل المبلغ:** يُمرر من `Money` بصيغة نصية مضبوطة حسب الوسيلة دون `Number` عشوائي.
- **طرق الدفع المدعومة:**
  1. `SADAD` (`sadadapi`):
     - `initiate`: استدعاء `POST /sadadapi/verify` بالحقول `mobile_number`, `birth_year`, `amount` ← استخراج وحفظ `process_id` في `providerSessionId`.
     - `confirmOtp`: استدعاء `POST /sadadapi/confirm` بالحقول `process_id`, `code`, `amount`, `invoice_no`.
  2. `EDFALI` (`edfali`):
     - `initiate`: استدعاء `POST /edfali/verify` ← استخراج `process_id`.
     - `confirmOtp`: استدعاء `POST /edfali/confirm` بالحقول `process_id`, `code`, `amount`.
  3. `LOCAL_CARD` و`TLYNC`:
     - `initiate`: استدعاء `POST /localbankcards/confirm` أو `POST /tlync/confirm` مع `invoice_no`, `amount`, `return_url`, `callback_url` ← إرجاع `checkoutUrl`.
- **تحقق Webhook / Callback:**
  - استخراج جميع معاملات الـ Callback عدا `hashed`، وحساب `HMAC-SHA256` باستخدام `secretKey` وتحويله إلى `.toUpperCase()` ومقارنته عبر `crypto.timingSafeEqual` مقابل `hashed` والتحقق من `approved=1`.

### ج) `DpayProvider` (وفق `https://dpay.ly/docs/api`)
- **نقطة الأساس:** `https://dpay.ly/api/v2`
- **المصادقة:** `Authorization: Bearer <token>` (`sb_tk_...` للـ Sandbox) + ترويسة `Idempotency-Key` + `Content-Type: application/json`.
- **الإنشاء (`initiate`):**
  - استدعاء `POST /v2/checkout-sessions` بـ `{ amount, currency: "LYD", reference, return_url, cancel_url, customer }` ← حفظ `data.id` (`cs_...`) في `providerSessionId` وإرجاع `data.url`.
- **التحقق النشط (`verifyTransaction`):**
  - استدعاء `GET /v2/checkout-sessions/{providerSessionId}` والتأكد من `data.status === "paid"` ومطابقة المبلغ والعملة (`LYD`) قبل أي اعتماد مالي (عدم الوثوق بمعاملات `return_url` وحدها).
- **تحقق Webhook:**
  - القراءة الحتمية لـ `req.rawBody` (مُفعّلة مسبقاً في [body-parsers.config.ts](../server/src/common/http/body-parsers.config.ts#L24-L26)).
  - التحقق من ترويسة `X-DPAY-Timestamp` (رفض أي طلب يتجاوز فارق التوقيت `> 300` ثانية).
  - حساب `HMAC-SHA256` على `${timestamp}.${rawBody}` بمفتاح `webhookSecret` والمقارنة بـ `crypto.timingSafeEqual` مع `X-DPAY-Signature`.
  - **حماية البيئة:** رفض أي حدث يحمل `live: false` إذا كانت إعدادات المستشفى مضبوطة على `mode = LIVE`.

---

## 5. نقاط النهاية والصلاحيات والعزل (`API Contracts + ABAC`)

1. **إدارة البوابات (لوحة الإعدادات — `@RequireFeature(SystemFeature.PAYMENT_GATEWAY)`):**
   - `GET /api/payment-gateways/configs` (`@Permissions('admin:settings:manage')`): عرض الإعدادات مع إخفاء الأسرار (`credentialsMask` فقط).
   - `PUT /api/payment-gateways/configs/:provider` (`@Permissions('admin:settings:manage')`): حفظ/تحديث الإعدادات وتشفيرها بـ `EncryptionService` وربط `settlementBankAccountId`.
   - `POST /api/payment-gateways/configs/:provider/test` (`@Permissions('admin:settings:manage')`): فحص صيغة المفاتيح/الاتصال دون كشف الأسرار.
2. **عمليات الكاشير (`@RequireFeature(SystemFeature.PAYMENT_GATEWAY)` + `@Permissions('billing:payments:collect')`):**
   - `GET /api/payment-gateways/available`: البوابات والوسائل المفعّلة للمنشأة الحالية + تعبئة مساعدة لسنة ميلاد المريض عند سداد.
   - `POST /api/payment-gateways/initiate`: بدء عملية دفع لفاتورة (`invoiceId`, `provider`, `methodCode`, `amount`, `mobileNumber?`, `birthYear?`, `idempotencyKey?`).
   - `POST /api/payment-gateways/transactions/:txId/confirm-otp`: تأكيد رمز OTP.
   - `POST /api/payment-gateways/transactions/:txId/verify`: تحقق نشط من البوابة (`Reconcile / Verify`).
   - `GET /api/payment-gateways/invoices/:invoiceId/transactions`: سجل محاولات الدفع الإلكتروني للفاتورة.
3. **بوابة المريض (`PatientAuthGuard` + قيد ملكية المريض للفاتورة + `@RequireFeature(SystemFeature.PAYMENT_GATEWAY)`):**
   - `POST /api/patient-portal/v1/financial/invoices/:id/pay-online`
   - `POST /api/patient-portal/v1/financial/payment-transactions/:txId/confirm-otp`
   - `POST /api/patient-portal/v1/financial/payment-transactions/:txId/verify`
4. **استقبال الإشعارات (`@Public()` + تحقق توقيع HMAC صارم):**
   - `POST /api/webhooks/payments/:provider/:hospitalId`
   - *(ملاحظة لـ `Plutu` عند الاعتماد على `GET callback`: دعم `GET /api/webhooks/payments/plutu/:hospitalId` مع تحقق `hashed` قبل التوجيه لصفحة النتيجة، دون الاعتماد على توجيه المتصفح غير الموقّع).*

---

## 6. الضمانات المالية والمحاسبية والأمنية (`ACID` + `Money`)

1. **منع الدفع المزدوج والتسابق بين `Webhook` و`Verify`:**
   - داخل `prisma.$transaction`: تنفيذ `SELECT ... FROM "Invoice" WHERE id = $1 AND "hospitalId" = $2 FOR UPDATE` + قفل صف `PaymentTransaction` (`FOR UPDATE`).
   - إذا كانت الحالة `SUCCEEDED` مسبقاً أو `paymentId !== null`، يعيد النظام النتيجة السابقة فوراً (**Idempotent No-Op**) دون إنشاء `Payment` ثانٍ.
   - استخدام `requestKey = gateway:${tx.id}` على جدول `Payment` كطبقة حماية ثانية فريدة في PostgreSQL.
2. **الأثر المحاسبي وجلسة الكاشير:**
   - احتساب المتبقي الفعلي على حصة المريض باستخدام `Money` (مقارنة `tx.amount <= duePatientShare`) ورفض أي سداد متجاوز للمستحق.
   - توجيه القيد المحاسبي عبر `AccountingService.recordPaymentEntry` إلى حساب تسوية الدفع الإلكتروني/البنك (`settlementBankAccountId` أو `BANK_MAIN 101100`) **وليس الصندوق النقدي (`100100`)**، مع ترك `sessionId = null` لدفعات بوابة المريض كي لا يظهر عجز في عهدة الكاشير النقدي عند إغلاق الشفت.
   - في `Billing` / `Order`: تنفيذ `updateRelatedOrdersPaymentStatus` فور اكتمال السداد ليتاح تحرير أوامر المختبر/الأشعة/الصيدلية تلقائياً كما في التحصيل اليدوي.
3. **أمن الأسرار والبيانات والخصوصية:**
   - **عدم تخزين رمز OTP** في قاعدة البيانات أو في سجلات Winston/Console مطلقاً.
   - إخفاء المفاتيح في استجابات API، وفرض HTTPS لعناوين الويبهوك في وضع `LIVE`.
   - حماية مسارات بوابة المريض بـ `@SensitiveThrottle` لمنع تخمين OTP أو إغراق جلسات الدفع.
4. **مهمة تسوية العمليات المعلقة (`Reconciliation Cron`):**
   - فحص العمليات العالقة في `PENDING / AWAITING_OTP / PROCESSING` (التي مرّ عليها أكثر من دقيقتين وأقل من 24 ساعة) ضد `verifyTransaction()` وإغلاق المنتهية صلاحيتها (`EXPIRED`).

---

## 7. واجهات المستخدم وتحديث الحالة لحظياً

1. **إدارة البوابات (`/settings/payment-gateways` في [AdminRoutes.tsx](../client/src/routes/AdminRoutes.tsx) و[MainLayout.tsx](../client/src/layout/MainLayout.tsx)):**
   - تفعيل/تعطيل المزود، التبديل بين `SANDBOX` و`LIVE`، إدخال مفاتيح `Plutu` (`API Key`, `Access Token`, `Secret Key`) أو `DPay` (`API Token`, `Webhook Secret`)، اختيار حساب البنك للتسوية، وزر «نسخ رابط الويبهوك».
2. **نافذة الدفع الإلكتروني في الكاشير ([CashierPage.tsx](../client/src/pages/CashierPage.tsx)):**
   - تدعم تبويبَي **OTP المباشر** (سداد مع تعبئة `birthYear` تلقائياً إن توفر في سجل المريض / ادفع لي) و**رابط دفع / QR** (DPay أو Plutu Cards/T-Lync أو Sandbox) مع زر «تحقق من حالة العملية» واستماع WebSocket يطلق `queryClient.invalidateQueries({ queryKey: queryKeys.cashier.worklist })` فور تأكيد الدفع.
3. **بوابة المريض (`Patient Portal`) وتطبيق الجوال (`mobile/`):**
   - عرض الفواتير المستحقة، الدفع بالـ OTP أو بفتح `checkoutUrl` (ومراقبة `return_url` في `WebView` على الجوال ثم استدعاء `verify` والتحقق الحقيقي من الخادم).

---

## 8. حزم العمل المرحلية (`Work Packages`) وخطة الاختبارات

| الحزمة | المكونات والملفات الرئيسية | معيار الإنجاز والاختبار |
| :--- | :--- | :--- |
| **`WP-1` العقود والنموذج والترخيص** | `system-features.enum.ts`, `control-plane/src/catalog.cjs`, `schema.prisma` + Migration جديد, `EncryptionService` helper | تطابق `prisma migrate diff = 0`، تمرير اختبارات التراخيص + تحديث مفاتيح الترجمة `check-i18n.js` |
| **`WP-2` المحرك وموصلات الدفع** | `PaymentGatewayModule`, `IPaymentProvider`, `MockSandboxProvider`, `PlutuProvider`, `DpayProvider`, `WebhookController`, `ReconcileCron` | اختبارات وحدة شاملة: HMAC (صحيح/مزوّر/منتهي الصلاحية `>300s`)، `live: false` في `LIVE`، منطق `Plutu` `sadadapi/verify+confirm` و`DPay` `v2`، واختبارات التشفير بـ `enc:v2` |
| **`WP-3` التكامل المالي والمحاسبي (`E2E`)** | ربط `CashierService` و`AccountingService` و`EventsGateway` و`PatientPortal` | اختبارات تكامل معزولة (`PostgreSQL + Redis` عبر `test-isolated-repair.ps1`): ذرية الدفع، التسابق المتزامن بين `Webhook` و`Verify` بدون ازدواج `Payment`، منع تجاوز المتبقي، دقة `Money`، وتوجيه القيد لحساب التسوية البنكي، وفحص `verify-tenant-isolation.js` + `generate-audit-report.cjs --check` (`100%`) |
| **`WP-4` واجهة الإعدادات والكاشير** | `PaymentGatewaySettingsPage.tsx`, `OnlinePaymentModal.tsx`, دمج `CashierPage.tsx`, `<FeatureRoute feature="PAYMENT_GATEWAY">` | اختبارات `Vitest` بالواجهة لتدفق OTP (نجاح/فشل) وتدفق Checkout + تحقق `FeatureRoute` وبناء `vite build` النظيف |
| **`WP-5` بوابة المريض والجوال** | ربط الفواتير في بوابة المريض + `WebView` + `Verify` في `mobile/` | اختبار `Vitest` لبوابة المريض + `tsc --noEmit` للجوال وتحديث `check-i18n.js` |
| **`WP-6` بروفة Sandbox والقبول الميداني** | اختبار حيّ بمفاتيح `Plutu` و`DPay` Sandbox على `demo.alsarayatech.ly` | إثبات دفع سداد/ادفع لي/Checkout حقيقية في Sandbox + مراجعة قيود دفتر الأستاذ وإغلاق شفت الكاشير + توقيع القبول التشغيلي |
