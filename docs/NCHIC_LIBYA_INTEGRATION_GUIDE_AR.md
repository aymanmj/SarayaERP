# دليل التكامل الوطني الليبي — المنصة الوطنية للتأمين الصحي والمقاصة (`NCHIC` `v1.0.0`)

- **إصدار دليل التطبيق (`IG Version`):** `1.0.0` (يُعاد في ترويسة `X-NCHIC-IG-Version`)
- **معيار التبادل المعتمد:** `HL7 FHIR R4 (4.0.1)` بصيغة `application/fhir+json`
- **القاعدة المعيارية (`Canonical Base`):** `https://nchic.gov.ly/fhir`
- **سياسة العملة الوطنية:** الدينار الليبي (`LYD`) بدقة **3 خانات عشرية** وتقريب مصرفي `ROUND_HALF_EVEN`

---

## 1. نموذج الأطراف والأدوار

| الطرف | رمز الدور (`ActorType`) | الوظيفة الرئيسية |
|---|---|---|
| **مقدم الخدمة الطبية** (`SARAYA_ERP` أو `EXTERNAL_HIS`) | `PROVIDER` | التحقق من الأهلية، طلب الموافقات المسبقة، إرسال المطالبات والرد على الاستيضاحات، ومراجعة التسويات المالية `ERA` |
| **الضامن / شركة التأمين / صندوق التأمين** | `PAYER` | مراجعة الموافقات المسبقة والمطالبات، طلب الاستيضاحات، البت وإصدار قرارات التسوية البنكية |
| **مشغّل المنصة الوطنية** | `CLEARINGHOUSE_OPERATOR` | تأهيل المنشآت والضامنين، إدارة العقود وشهادات `mTLS` وعملاء `OAuth2`، ومراقبة طوابير التسليم `Outbox` |
| **الجهة الرقابية** | `REGULATOR` | متابعة المؤشرات الوطنية وسلسلة التدقيق غير القابلة للتعديل |

---

## 2. الأمن والمصادقة

1. **المصادقة (`OAuth2 client_credentials`):** عبر `POST /api/v1/oauth/token` للحصول على رمز `Bearer` محصور بنطاق الجهة (`PROVIDER` أو `PAYER`).
2. **شهادات `mTLS`:** العملاء المربوطون بشهادة يتطلبون تقديم شهادة عميل صالحة ومطابقة للبصمة المسجّلة لدى المشغّل.
3. **التحقق من إشعارات `Webhook`:** كل إشعار صادر من المنصة يوقّع بترويسة `X-Saraya-Signature` (`HMAC-SHA256`) ويجب التحقق منه زمنيًا وبثابت الزمن قبل المعالجة.

---

## 3. نقاط النهاية المعيارية للتوافق والتحقق (`Interoperability & Discovery`)

| الطريقة والمسار | الوظيفة |
|---|---|
| `GET /api/v1/fhir/metadata` | بيان قدرات المنصة `CapabilityStatement` (`FHIR R4 4.0.1`) |
| `GET /api/v1/fhir/ig` | ملخص دليل التطبيق الوطني (`ImplementationGuide`) وإصداره وسياسة الإلغاء |
| `GET /api/v1/fhir/profiles` | حزمة `Bundle` تضم جميع ملفات التعريف الوطنية الـ **7** (`StructureDefinition`) |
| `GET /api/v1/fhir/profiles/:id` | ملف تعريف وطني محدد (مثل `LibyaNationalClaim`) |
| `GET /api/v1/fhir/codesystems` | حزمة `Bundle` تضم جميع قواميس الأكواد الوطنية الـ **5** (`CodeSystem`) |
| `GET /api/v1/fhir/codesystems/:id` | قاموس أكواد محدد (مثل `nchic-error-codes` أو `nchic-denial-reasons`) |
| `GET /api/v1/fhir/examples` | فهرس الأمثلة الذهبية (المقبولة والمرفوضة عمدًا) |
| `GET /api/v1/fhir/examples/:name` | استرجاع حمولة مثال قياسي (مثل `claim-valid` أو `claim-invalid-sum-mismatch`) |
| `POST /api/v1/fhir/$validate` | **أداة التحقق الآلي للمطورين الخارجيين** — تعيد `OperationOutcome` قياسي مع أكواد `NCHIC-ERR-*` ورسائل ثنائية اللغة (عربي/إنجليزي) |

---

## 4. ملفات التعريف الوطنية (`StructureDefinitions`)

1. `LibyaNationalClaim` (`Claim` — `use=claim`)
2. `LibyaNationalPreAuth` (`Claim` — `use=preauthorization`)
3. `LibyaNationalClaimResponse` (`ClaimResponse`)
4. `LibyaNationalCoverage` (`Coverage`)
5. `LibyaNationalPaymentReconciliation` (`PaymentReconciliation` / `ERA`)
6. `LibyaNationalCommunicationRequest` (`CommunicationRequest`)
7. `LibyaNationalCommunication` (`Communication` مع دعم بصمة المرفق `attachment-sha256`)

---

## 5. قواميس الأكواد الوطنية (`CodeSystems`)

1. `nchic-error-codes` — أكواد الأخطاء والتحقق القياسية (`NCHIC-ERR-001`..`NCHIC-ERR-015`).
2. `nchic-denial-reasons` — أسباب رفض المطالبات الموحدة (`DENY-NOT-COVERED`..`DENY-INVALID-BENEFICIARY`).
3. `nchic-service-categories` — تصنيفات الخدمات الطبية (`CONSULT`, `LAB`, `RAD`, `PHARM`, `SURG`, `IPD`, `ER`, `OBGYN`, `ICU`, `DENTAL`, `PHYSIO`).
4. `nchic-communication-categories` — تصنيفات الاستيضاحات والمراسلات (`CLINICAL_CLARIFICATION`, `BILLING_CLARIFICATION`, `PREAUTH_SUPPORT`, `APPEAL_EVIDENCE`, `DOCUMENT_REQUEST`).
5. `nchic-currency-policy` — سياسة دقة الدينار الليبي (`LYD`, 3 خانات عشرية، `ROUND_HALF_EVEN`).

---

## 6. جدول أكواد الأخطاء المعيارية (`nchic-error-codes`)

| الكود | المعنى بالعربية | رمز HTTP المقابل |
|---|---|---:|
| `NCHIC-ERR-001` | نوع المورد غير مدعوم أو مفقود | `422` |
| `NCHIC-ERR-002` | حقل إلزامي مفقود أو مرجع غير صالح | `422` |
| `NCHIC-ERR-003` | رمز التشخيص `ICD-10` غير صالح | `422` |
| `NCHIC-ERR-004` | قيمة مالية غير صالحة أو تتجاوز 3 خانات عشرية للدينار الليبي | `422` |
| `NCHIC-ERR-005` | إجمالي المطالبة لا يطابق مجموع صافي البنود | `422` |
| `NCHIC-ERR-006` | رمز العملة مفقود أو مختلف عن الدينار الليبي `LYD` | `422` / تحذير |
| `NCHIC-ERR-007` | بصمة `SHA-256` للمرفق غير صالحة (يجب أن تفك إلى 32 بايت) | `422` |
| `NCHIC-ERR-008` | رد المطالبة يفتقر لبيانات البت أو رمز الرفض | `422` |
| `NCHIC-ERR-009` | صافي التسوية `ERA` لا يساوي الإجمالي المعتمد ناقص رسوم المقاصة | `422` |
| `NCHIC-ERR-010` | بيانات المراسلة أو المرجع المرتبط غير مكتملة | `422` |
| `NCHIC-ERR-011` | بنية الحزمة `Bundle` غير صالحة | `422` |
| `NCHIC-ERR-012` | فشل التحقق من الهوية `OAuth2` أو شهادة `mTLS` | `401` |
| `NCHIC-ERR-013` | محاولة وصول غير مصرح بها لبيانات جهة أخرى | `403` |
| `NCHIC-ERR-014` | معرّف خارجي مكرر أو تعارض في مفتاح منع التكرار | `409` |
| `NCHIC-ERR-015` | المبلغ المطلوب يتجاوز السقف التأميني المتاح أو الحجز المعتمد | `400` |

---

## 7. مثال استخدام أداة التحقق قبل التأهيل (`POST /api/v1/fhir/$validate`)

```bash
# استرجاع مثال مطالبة قياسية والتحقق منها مباشرةً
curl -sS https://clearinghouse.alsarayatech.ly/api/v1/fhir/examples/claim-valid \
  | curl -sS -X POST https://clearinghouse.alsarayatech.ly/api/v1/fhir/\$validate \
      -H "Content-Type: application/fhir+json" \
      --data-binary @-
```

---

## 8. سياسة إدارة الإصدارات والإلغاء التدريجي (`Versioning & Deprecation`)

- يتبع الدليل نظام `SemVer 2.0.0` ويُعلَن في كل استجابة عبر `X-NCHIC-IG-Version` وداخل `CapabilityStatement.implementationGuide`.
- أي تغيير كاسر للتوافق (`Breaking Change`) يتطلب **إشعارًا مسبقًا لا يقل عن `180` يومًا** وإطلاق إصدار رئيسي جديد بالتوازي لإتاحة وقت إعادة الاعتماد للمنشآت والضامنين.
