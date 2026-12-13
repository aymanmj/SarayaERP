# دليل التكامل الرسمي للمنصات والأنظمة الخارجية مع المنصة الوطنية للتأمين الصحي (NCHIC External Integration Kit)

> **الإصدار الموثّق:** المرحلة الثالثة (`NCHIC Phase 3`) — متوافق مع [`clearinghouse-server`](../clearinghouse-server/package.json) و[`fhir-r4.service.ts`](../clearinghouse-server/src/fhir/fhir-r4.service.ts) و[`clearinghouse-nginx.conf`](../docker/clearinghouse-nginx.conf).

---

## 1. عنوان الأساس واكتشاف القدرات (`Base URL & FHIR Metadata`)

- **بيئة الديمو/الاعتماد الميداني:** `https://clearinghouse.alsarayatech.ly/api/v1`
- **ملف قدرات FHIR R4 العام (`CapabilityStatement`):**
  ```http
  GET /api/v1/fhir/metadata
  Accept: application/fhir+json
  ```
  يصف المورد نقطة اكتشاف القدرات. تُتبادل موارد R4 عبر مسارات المقدم والضامن المسردة في القسم 4. يمكن تعيين `CLEARINGHOUSE_PUBLIC_ORIGIN` إلى أصل HTTPS العام لنشر عنوان قانوني ثابت داخل المورد.


---

## 2. المصادقة وطبقة النقل (`OAuth2 client_credentials + mTLS`)

### أ. استخراج رمز الوصول (`Bearer JWT`)
```http
POST /api/v1/oauth/token
Content-Type: application/json
```
يقدم الشريك شهادة العميل أثناء مصافحة TLS مع مستمع Nginx المجهز بشهادة الخادم ومرجع الثقة. يستخرج المستمع نتيجة التحقق واسم الشهادة من المصافحة نفسها. مسار نفق HTTP العادي يدعم حسابات البوابة وعملاء OAuth المهيئين للعمل من دون شهادة. العملاء المرتبطون بشهادة يحتاجون إلى عنوان المستمع المخصص وإلى مطابقة DN المسجّل.

```json
{
  "client_id": "cli_ext_hosp_01",
  "client_secret": "<client_secret>",
  "grant_type": "client_credentials",
  "scope": "fhir/*.read fhir/*.write"
}
```
> **تنبيه حصص الطلبات (`Rate Limiting`):** مسار `POST /api/v1/oauth/token` محمي بحد **`120` طلبًا/دقيقة لكل IP** و**`10` طلبات/دقيقة لكل `client_id`**؛ لذلك **خزّن الـ Token وأعد استخدامه حتى قرب انتهاء صلاحيته (`3600s`)** ولا تطلبه مع كل استعلام! عند التجاوز يرجع الخادم `HTTP 429` مع ترويسة `Retry-After` بالثواني.

---

## 3. أوضاع استلام الأحداث (`Webhook Push` أو `Polling Pull`)

تدعم المنصة وضعين رسميين لكل من مقدمي الخدمة (`PROVIDER`) والضامنين (`PAYER`):

| الوضع | متى يُستخدم؟ | كيف يعمل؟ |
| :--- | :--- | :--- |
| **`WEBHOOK`** | الأنظمة التي تملك نقطة `HTTPS` عامة ثابتة | يرسل `OutboxService` طلب `POST` بـ `Content-Type: application/fhir+json` مع إعادة المحاولة تلقائيًا بتراجع أسي حتى `DEAD_LETTER`. |
| **`POLL_ONLY`** | المستشفيات خلف جدران حماية/NAT أو بدون IP ثابت (`webhookUrl = null`) | تُحفظ الأحداث بحالة `AWAITING_POLL` دون إرسال HTTP خارجي، ويسحبها النظام دوريًا ثم يؤكد استلامها (`Ack`). |

### أ. ترويسات الـ `Webhook` والتحقق من `HMAC-SHA256`
تحمل كل رسالة واردة عبر Webhook الترويسات الدقيقة التالية (المعرّفة في [`outbox.service.ts`](../clearinghouse-server/src/outbox/outbox.service.ts)):
- `Content-Type: application/fhir+json`
- `X-Saraya-Delivery-Id`: معرف فريد للرسالة (UUID — استخدمه أيضًا لمنع التكرار `Idempotency`)
- `X-Saraya-Timestamp`: الطابع الزمني ISO-8601 (حد الانحراف المسموح: `±5` دقائق في [`crypto.util.ts`](../clearinghouse-server/src/common/utils/crypto.util.ts))
- `X-Saraya-Payload-Sha256`: بصمة `SHA-256` السداسية عشريّة للنص الخام `rawBody`
- `X-Saraya-Signature`: بالصيغة `sha256=<hex>` المحسوبة على السلسلة:
  ```text
  {X-Saraya-Timestamp}.{X-Saraya-Delivery-Id (lowercase)}.{sha256Hex(rawBody)}
  ```
- `X-Saraya-Event-Type`: نوع الحدث (`PING_HEALTHCHECK`, `PREAUTH_REQUESTED`, `PREAUTH_DECISION`, `PREAUTH_EXPIRED`, `CLAIM_BATCH_ROUTED`, `CLAIM_BATCH_ADJUDICATED`, `CLAIM_APPEAL_SUBMITTED`, `CLAIM_APPEAL_DECIDED`, `CLAIM_BATCH_SETTLED`, `COMMUNICATION_REQUESTED`, `COMMUNICATION_RESPONDED`).

#### أمثلة تحقق التوقيع (الجاهزة للنسخ):

**Node.js:**
```js
import crypto from 'node:crypto';

export function verifyNchicWebhook(rawBody, headers, hmacSecret) {
  const deliveryId = String(headers['x-saraya-delivery-id'] || '').toLowerCase();
  const timestamp = String(headers['x-saraya-timestamp'] || '');
  const signature = String(headers['x-saraya-signature'] || '').trim().toLowerCase();

  const ageMs = Math.abs(Date.now() - new Date(timestamp).getTime());
  if (!Number.isFinite(ageMs) || ageMs > 5 * 60 * 1000) return false;

  const bodySha = crypto.createHash('sha256').update(rawBody, 'utf8').digest('hex');
  const expected = 'sha256=' + crypto
    .createHmac('sha256', hmacSecret)
    .update(`${timestamp}.${deliveryId}.${bodySha}`, 'utf8')
    .digest('hex')
    .toLowerCase();

  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(signature, 'utf8');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
```

**Python:**
```python
import hashlib, hmac
from datetime import datetime, timezone

def verify_nchic_webhook(raw_body: bytes, headers: dict, hmac_secret: str) -> bool:
    delivery_id = headers.get("X-Saraya-Delivery-Id", "").lower()
    timestamp = headers.get("X-Saraya-Timestamp", "")
    signature = headers.get("X-Saraya-Signature", "").strip().lower()

    ts = datetime.fromisoformat(timestamp.replace("Z", "+00:00"))
    if abs((datetime.now(timezone.utc) - ts).total_seconds()) > 300:
        return False

    body_sha = hashlib.sha256(raw_body).hexdigest()
    signing_input = f"{timestamp}.{delivery_id}.{body_sha}".encode("utf-8")
    expected = "sha256=" + hmac.new(hmac_secret.encode("utf-8"), signing_input, hashlib.sha256).hexdigest().lower()
    return hmac.compare_digest(expected, signature)
```

**C# (.NET):**
```csharp
using System.Security.Cryptography;
using System.Text;

public static bool VerifyNchicWebhook(string rawBody, string deliveryId, string timestamp, string signature, string secret)
{
    if (!DateTimeOffset.TryParse(timestamp, out var ts) ||
        Math.Abs((DateTimeOffset.UtcNow - ts).TotalSeconds) > 300) return false;

    var bodySha = Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(rawBody))).ToLowerInvariant();
    var signingInput = $"{timestamp}.{deliveryId.ToLowerInvariant()}.{bodySha}";
    var mac = HMACSHA256.HashData(Encoding.UTF8.GetBytes(secret), Encoding.UTF8.GetBytes(signingInput));
    var expected = "sha256=" + Convert.ToHexString(mac).ToLowerInvariant();

    return CryptographicOperations.FixedTimeEquals(
        Encoding.UTF8.GetBytes(expected),
        Encoding.UTF8.GetBytes(signature.Trim().ToLowerInvariant()));
}
```

### ب. نقاط السحب والتأكيد (`Polling API`)
- **لمقدمي الخدمة (`PROVIDER`):**
  - سحب الأحداث: `GET /api/v1/provider/events/poll?limit=25` (اختياري `includeAll=true` لإظهار المؤجلة/المنتهية في الطابور).
  - تأكيد الاستلام (`Idempotent Ack`): `POST /api/v1/provider/events/{deliveryId}/ack`
- **للجهات الضامنة (`PAYER`):**
  - سحب الأحداث: `GET /api/v1/payer/events/poll?limit=25`
  - تأكيد الاستلام: `POST /api/v1/payer/events/{deliveryId}/ack`

---

## 4. دورة المعاملات الكاملة (`APIs & HL7 FHIR R4`)

| الخطوة | المسار والطريقة | الملاحظات وضوابط القبول |
| :--- | :--- | :--- |
| 1. فحص الأهلية | `POST /api/v1/provider/eligibility/check` | يتحقق من سريان العقد والوثيقة والرصيد العابر للمستشفيات. |
| 2. الموافقة المسبقة | `POST /api/v1/provider/pre-auths` | حجز ذري في السقف الوطني عبر `pg_advisory_xact_lock`. |
| 3. بتّ الموافقة (ضامن) | `POST /api/v1/payer/pre-auths/{id}/decision` | يبني `FHIR ClaimResponse` ويرسل حدث `PREAUTH_DECISION`. |
| 4. الفحص المسبق (`Scrub`) | `POST /api/v1/provider/claim-batches/validate` | فحص دون حفظ DB: `ICD-10`، الموافقة، وتكرار 24 ساعة (`DUPLICATE_SERVICE_24H`). |
| 5. تقديم دفعة المطالبات | `POST /api/v1/provider/claim-batches` | يدعم `claims[]` أو `fhirBundle` (`Bundle` + `Claim` + `Money` الرقمي). حد الدفعة الافتراضي `100` مطالبة؛ رصيد `Token Bucket` الافتراضي `200` بمعدل `10/sec`. |
| 6. مراجعة فردية + بت نهائي | `POST /api/v1/payer/claim-batches/{id}/claims/{claimId}/review`<br>`POST /api/v1/payer/claim-batches/{id}/adjudicate` | يستهلك الحجز، يحدّث الدفتر، ويرسل `CLAIM_BATCH_ADJUDICATED`. |
| 7. **طلب استيضاح طبي (`FHIR CommunicationRequest`)** | `POST /api/v1/payer/communications` | `targetType`: `PRE_AUTH` أو `CLAIM` أو `APPEAL` + `category` + `questionText`. يبث `COMMUNICATION_REQUESTED`. |
| 8. **الرد مع مرفق (`FHIR Communication`)** | `POST /api/v1/provider/communications/{id}/respond` | يقبل حتى `5` مرفقات بصيغ: `application/pdf`, `image/png`, `image/jpeg`, `application/dicom`, `text/plain` وبحجم أقصى `2MB` مع التحقق الإلزامي من تطابق `sha256` والروابط عبر `https://`. يبث `COMMUNICATION_RESPONDED`. |
| 9. إغلاق الاستيضاح (ضامن) | `POST /api/v1/payer/communications/{id}/close` | يقفل المحادثة (`CLOSED`). |
| 10. الطعون التأمينية | `POST /api/v1/provider/appeals`<br>`POST /api/v1/payer/appeals/{id}/decision` | للمطالبات `REJECTED` أو `PARTIALLY_APPROVED` ضمن دفعة `ADJUDICATED` قبل التسوية. يحجز النظام حق المراجعة لطعن واحد مفتوح لكل مطالبة ويقفل السقف عند اعتماد الزيادة. |
| 11. التسوية البنكية (`PaymentReconciliation`) | `POST /api/v1/payer/claim-batches/{id}/settle` | يحسب الصافي بعد عمولة المقاصة، يصدر `FHIR PaymentReconciliation` ويبث `CLAIM_BATCH_SETTLED`. |

### ربط المطالبة بالموافقة الوطنية في الإصدار التالي

في حزمة FHIR استخدم رقم الحالة `caseNumber` الصادر من المنصة بعد قرار الموافقة. اكتب الرقم في `Claim.insurance[0].preAuthRef` كمصفوفة نصية بعنصر واحد. تستخدم الطلبات المباشرة عبر `claims[]` الحقل الرقمي `preAuthCaseId` من المنصة. لا تُرسل رقم سجل المستشفى المحلي مكان رقم الحالة الوطنية.

```json
{
  "sequence": 1,
  "focal": true,
  "coverage": { "reference": "Coverage/POL-REF" },
  "preAuthRef": ["PA-LY-EXAMPLE"]
}
```

يوضح المثال عنصر التأمين داخل المطالبة. يقبل الربط تغطية واحدة ومرجعًا واحدًا ورمز خدمة واحدًا للمطالبة. تتحقق المنصة من المنشأة والضامن والوثيقة والعضوية والعملة والحجز الساري. تظل الموافقة الأحادية أو التاريخية بلا بنود مرتبطة بمطالبة واحدة. عند إعادة التسليم احتفظ برقم الدفعة ومعرّفات المطالبات ورموز الخدمات والمبالغ والمراجع وهوية التغطية. لا يكرر التسليم المطابق التخصيص.

#### الموافقة متعددة الخدمات في 21.2

أرسل من بندين إلى 50 في `fhirClaim.item` مع `use=preauthorization`. يبدأ `sequence` بالعدد 1 ويتتابع وفق ترتيب المصفوفة. استخدم رمزًا فريدًا في `productOrService.coding[0].code` لكل بند. يطابق الرمز الأول `serviceCode`. يجب أن يكون `net.value` موجبًا بدقة لا تتجاوز ثلاث منازل، وأن يتطابق مجموع البنود مع `total.value` و`requestedAmount` وبعملة الوثيقة. عند إرسال الكمية وسعر الوحدة معًا، يسمح السعر بأربع منازل قبل تقريب حاصل الضرب. استخدم الكمية لتكرار الخدمة.

يستلم الضامن البنود في `serviceLines`. يرسل مثلًا القرار الآتي لطلب من ثلاث خدمات قيمها بالترتيب 150 و10 و25 د.ل. الصفر يرفض الخدمة. يلزم كل رقم تسلسلي مرة واحدة، ويجوز حذف المصفوفة عند رفض الطلب كله. تستنتج المنصة الحالة والإجمالي من البنود وتتحقق من توافقهما مع القرار.

```json
{
  "decision": "PARTIALLY_APPROVED",
  "decisionReason": "اعتماد الخدمة الأولى وجزء من الثانية وفق الوثيقة",
  "approvedAmount": "155.000",
  "serviceDecisions": [
    { "sequence": 1, "approvedAmount": "150.000" },
    { "sequence": 2, "approvedAmount": "5.000" },
    { "sequence": 3, "approvedAmount": "0.000" }
  ]
}
```

يتضمن حدث `PREAUTH_DECISION` الموقّع `serviceLines` مع الرقم والرمز والمبلغ المطلوب والمبلغ المعتمد لكل خدمة. يتضمن `ClaimResponse.item` المبلغين حسب `itemSequence`. يعرض السرايا القرار الجزئي مع تفاصيل البنود ويحتفظ بحالة الطلب المحلي `APPROVED` عند اعتماد مبلغ موجب.

يمكن مشاركة المرجع بين مطالبات منفصلة في دفعة أو عدة دفعات. لا يقسّم النظام مبلغ مطالبة واحدة على رموز مختلفة تلقائيًا. الفحص المسبق لا يخصّص رصيدًا. عند القبول تزداد `allocatedAmount` بقيمة المطالبة على الخدمة وحدها. المتاح لتقديم مطالبات جديدة أثناء سريان الحجز هو المعتمد للبند مطروحًا منه ما خُصص له. عند البت يُرفع مبلغ المطالبة من الحجز ويُضاف المقبول فعليًا إلى المستخدم. يعود الفرق إلى المتاح في الوثيقة ولا يعيد فتح البند للصرف. يعالج الاعتراض عبر الطعن. عند انتهاء الصلاحية يتحرر المتبقي من الحجز فقط.

في السرايا افتح قسم ربط الموافقات في نافذة المقاصة، وأدخل رقم الحالة الوطنية بجوار المطالبة المعنية. يمرر المسار `POST /rcm/claims/batches/:id/clearinghouse-dispatch` الربط في `approvals: [{ claimId, caseNumber }]`. يبقى الحقل اختياريًا للدفعات غير المرتبطة بموافقات. لا تُدرج موافقة لخدمة مختلفة لتسوية دفعة متعددة الخدمات. راجع [بروفة الطرفين](NCHIC_PARTNER_ROUNDTRIP_2026-12-12_AR.md) قبل نشر الإصدار.

### الطعن قبل التسوية

- يبدأ الطعن على مطالبة السرايا من `POST /rcm/claims/:id/clearinghouse/appeal`. يعرض حقل `nationalAppealAvailableAmount` في قائمة المطالبات الرصيد غير المعتمد. يشترط وجود إشعار ERA أصلي موثّق برقم الدفعة الوطنية ورمز الضامن، دون استحقاق رسوم أو حوالة أو ترحيل. لا يُستنتج الرصيد من النقد المحصّل.
- أرسل `requestId` بصيغة UUID v4 و`justification` والمبلغ النصي الاختياري `disputedAmount` حتى ثلاث منازل. غياب المبلغ يعني كامل المتبقي عند إنشاء الطلب. كرر المعرف والمحتوى نفسيهما عند فقد الرد. يمكن لمن بدأ الطلب إعادة إرسال حجز `SENDING` من الشاشة. لا تُنشئ معرفًا آخر إلا لجولة جديدة بعد حسم السابقة. تغيير محتوى طلب محفوظ يعيد 409.
- يتضمن إشعار `CLAIM_APPEAL_DECIDED` الموقّع مراجع `appealNumber` و`externalAppealId` و`externalClaimId` و`externalBatchId` و`batchNumber` و`payerCode` والحالة وسبب القرار. أرسل `approvedDeltaAmount` و`newClaimApprovedAmount` كنصّين عشريين. يجب أن يساوي الإجمالي الجديد الاعتماد السابق مضافًا إليه فرق القرار. يقتضي الرفض فرقًا صفريًا، والقبول الجزئي فرقًا موجبًا دون قيمة الطعن، والكامل قيمة الطعن كلها.
- يُعاد تأكيد القرار المطابق دون إعادة تطبيقه. إذا وصل قرار موقّع قبل تأكيد التسجيل، يلزم وجود حجز محلي بالمعرّف نفسه وأن تتضمن الرسالة `appealId` كعدد صحيح موجب و`disputedAmount` كنص مطابق للقيمة المحجوزة. إذا غابت هذه البيانات يلزم تأكيد التسجيل قبل إعادة تسليم القرار. لا يطبّق السرايا تلقائيًا قرارات طعون أُنشئت من بوابة مستقلة دون طلب محلي مقابل.

### الطعن التكميلي بعد تسوية الدفعة في 21.3

يُستخدم هذا المسار لزيادة استحقاق مطالبة مرفوضة أو معتمدة جزئيًا ضمن دفعة وطنية سبق دفعها. يظل اعتماد الدفعة الأولى وإشعارها وحوالتها محفوظًا. لا تستخدم إشعار تصحيح رسوم المشغّل لإضافة استحقاق سريري جديد.

1. طبّق ترحيل المنصة `0008_appeal_supplements` وترحيل السرايا `20261212170000_national_appeal_supplements` مع تحديث الخادمين والواجهتين قبل إرسال أي طعن تكميلي. تحقّق من وصول نوع الحدث الجديد إلى المستقبل الموقّع. لا يتضمن الترحيل إنشاء حوالات من سجلات قديمة.
2. من شاشة مطالبات السرايا اختر «طعن تكميلي بعد التحصيل». يلزم أن تكون الحوالة الأصلية مرتبطة بإشعار وطني مُرحّل ومطابق لكشف البنك. يرسل المستشفى `originalDisbursementNumber` من `nationalAppealOriginalDisbursement` مع حقول الطعن السابقة. يستخدم الشريك المباشر الحقل نفسه في `POST /api/v1/provider/appeals`. يحتفظ طلب الإعادة بالمرجع والهوية والمبلغ والمبررات نفسها.
3. يبتّ الضامن عبر `POST /api/v1/payer/appeals/{id}/decision`. يعيد `CLAIM_APPEAL_DECIDED` رقم الصرف الأصلي والمبلغ التراكمي بعد القرار. لا يؤدي اعتماد الزيادة إلى تحصيل بنكي في السرايا. الرفض ينهي الطعن دون إنشاء حوالة.
4. بعد تنفيذ التحويل خارج النظام يسجّل الضامن تفاصيله في صندوق الطعون عبر `POST /api/v1/payer/appeals/{id}/settle`. يرسل مثلًا `{"bankTransferRef":"TEST-SUP-001","valueDate":"2026-12-12"}`. تحدد المنصة المبلغ من الزيادة المعتمدة. يقبل هذا الإصدار حوالة مصرفية واحدة مستقلة بكامل الزيادة بالدينار الليبي دون رسوم إضافية. المرجع من 5 إلى 200 حرف وتاريخ القيمة من تاريخ الحوالة الأصلية فصاعدًا. إعادة الطلب المطابق تعيد الحوالة نفسها.
5. يرسل الحدث الموقّع `CLAIM_APPEAL_SETTLED` مراجع الضامن والدفعة والمطالبة والطعن ورقمي الحوالة الأصلية والتكميلية و`amount` و`currency` و`bankTransferRef` و`valueDate`. عند وصول الحوالة قبل القرار يرد السرايا بـ503 لإعادة التسليم. ينشأ إشعار ERA مستقل بعد تطابق القرار والحوالة. لا يعتمد السرايا أمر دفع من المنصة كدليل على دخول النقد.
6. استورد كشف البنك وابدأ بالحركة التي تحمل مرجع الحوالة. طابقها مع معرّف الإشعار التكميلي الظاهر في شاشة ERA. عند تعدد الحركات اتبع خطوات 21.4 أدناه. ترفض الواجهة البرمجية الترحيل المباشر للإشعار التكميلي. راجع إيصال المطالبة وقيد البنك مقابل ذمم التأمين.

تعرض لوحة الرقابة الزيادة المعتمدة في `supplementalApprovedAmount` والحوالات المسجلة لدى الضامن في `supplementalSettledAmount`. هذه الحوالات جزء من إجمالي التسويات المعروض. إثبات وصول المبلغ إلى المستشفى متاح في سجل المطابقة المحلي. تظل سياسة الرسوم واسترداد الحوالات التكميلية وتوزيعها على عدة حركات بحاجة إلى اعتماد مستقل.

### مطابقة الحوالة التكميلية في 21.4

حدّث المنصة أولًا بترحيل `0009_supplement_results` ثم السرايا بترحيل `20261212190000_supplement_reconciliation` مع الخادمين والواجهتين. حضّر نسخة احتياطية وتحقق من قابلية استعادتها. احصر الحوالات التكميلية المطابقة مسبقًا، إذ يجهز الترحيل لكل منها نتيجة أولى للإرسال. راجع أعدادها قبل تشغيل عامل الإرسال.

1. من كشف البنك، اختر من حركة إلى 50 حركة دائنة متاحة من الحساب نفسه. يرسل السرايا إلى `POST /rcm/claims/bank-statements/{id}/reconcile` معرّف الحركة الرئيسية في المسار و`targetType=ERA` و`targetId` و`requestId` و`confirmed=true` في الجسم. الحقل الاختياري `additionalLineIds` يضم معرّفات الحركات الأخرى فقط. راجع مستندات الربط للحركات الإضافية، فاختيارها يدوي ولا يثبت تطابق الضامن تلقائيًا. يلزم تساوي المجموع مع الزيادة المعتمدة بالدقة الكاملة واعتماد موظف غير مقدّم الطعن وجميع المستوردين.
2. عند وجود مطابقة خاطئة اختر الإيصال التكميلي من سجل رد التحصيل وأرسل طلبًا بكامل المبلغ و`reverseMatch=true`. يجب أن يعيد العكس الرصيد إلى قيمته قبل الزيادة. راجع الحركات المحفوظة واعتمد الطلب من حساب مستقل عن الطالب ومنفذ المطابقة دون مرجع خصم. يُثبت قيد مقابل في الفترة المفتوحة ويعود الإشعار إلى `PROCESSING`. أعد المطابقة بمعرّف طلب جديد. يُحظر تعديل القيد السابق أو حذف الإيصال.
3. عند ردّ مال فعلي استخدم طلب الرد المعتاد دون تفعيل العكس. استورد حركة مدينة واعتمدها على حساب البنك الأصلي. يسمح المسار بجزء من الرصيد أو بكامله. لا يحرر الرد الحركات الدائنة ولا يعيد فتح الإشعار. يبقى تصحيح التغطية أو قرار الضامن خارج هذه العملية.
4. يرسل عامل السرايا كل دقيقة عبر OAuth وتوقيع HMAC إلى `POST /api/v1/provider/supplement-results`. يطابق رأس `x-saraya-delivery-id` قيمة `requestId`. ترتيب الحقول في الجسم الموقّع كما يلي، ويمثل `noticeDeliveryId` تسليم `CLAIM_APPEAL_SETTLED` الأصلي.

```json
{"disbursementNumber":"SUP-LY-7c379c26-ec0b-4df5-87e4-fc86e9e25d6f","noticeDeliveryId":"210427f2-a23d-43f8-ae12-d38bc09807f5","sequence":1,"action":"MATCHED","amount":"50.000","requestId":"b6dd87a4-76fa-49d0-be18-049be9f353cd"}
```

يبدأ الترتيب من 1 لكل حوالة. تحمل `MATCHED` و`REVERSED` إجمالي الزيادة، وتحمل `REFUNDED` مبلغ الرد الحالي. تستقبل المنصة إعادة النتيجة المطابقة بالمعرّف نفسه وتعيد `acknowledged=true` مع `requestId`. يتلقى الضامن الحدث `SUPPLEMENT_RECONCILIATION_RESULT` ويظهر السجل في `GET /api/v1/payer/appeals` ضمن `supplement.results`. لا يتضمن الحدث معلومات المريض أو تفاصيل كشف الحساب.

### استعادة نتائج الحوالة التكميلية في السرايا

يتوقف التسليم الآلي بعد خمس محاولات. تظل النتائج اللاحقة للحوالة نفسها محجوبة حتى تؤكد المنصة النتيجة السابقة. تظهر الحالة في شاشة إشعارات التحويل ERA وفي `GET /rcm/claims/era` و`GET /rcm/claims/era/{id}` ضمن `supplementDelivery` للحوالات التكميلية.

| الحالة | ما يراجعه موظف التأمين |
|---|---|
| `AWAITING_MATCH` | لم تسجل أي نتيجة بعد. افحص كشف البنك قبل المطابقة. |
| `PENDING` | النتيجة الأولى تنتظر التسليم أو الإقرار. يعرض `head.nextAttemptAt` أقرب وقت لإعادة المحاولة أو المراجعة. |
| `STALLED` | استُنفدت المحاولات وانقضت المهلة. راجع الربط ومعرّف النتيجة قبل إعادة الجدولة. |
| `DELIVERED` | أكدت المنصة جميع النتائج المسجلة. راجع حالة ERA نفسها لمعرفة ما إذا كان عكس سابق يستلزم مطابقة جديدة. |

1. اختر «تحديث الإشعارات» ثم «الإشعارات المتعثرة فقط». تعرض الشاشة معرّف النتيجة الأولى ونوعها ومبلغها وعدد المحاولات وعدد النتائج المنتظرة خلفها.
2. تحقق من جاهزية الاتصال والهوية، وطابق معرّف النتيجة مع سجل المنصة. إذا فُقد الإقرار بعد الاستلام، فإن إعادة إرسال النتيجة بالمعرّف نفسه تحافظ على التسلسل وتمنع التكرار.
3. يحتاج الاطلاع إلى `claims:read` وإعادة الجدولة إلى `insurance:manage`. بعد التأكيد ترسل الشاشة `POST /rcm/claims/era/{id}/supplement-results/{resultId}/retry` بجسم يتضمن `confirmed=true` و`expectedNextAttemptAt` المطابق للقيمة المعروضة في آخر استعلام. يقبل الخادم أول نتيجة متعثرة للمنشأة والإشعار المعنيين فقط. عند تعارض الحالة `409` حدّث القائمة وتحقق منها مجددًا.
4. تعني `queued=true` أن عامل التسليم سيعاود المحاولة. يسجّل السرايا `REQUEUE_SUPPLEMENT_RESULT` في سجل التدقيق ويحتفظ بمعرّف النتيجة وتسلسلها. تحقق لاحقًا من الإقرار وتسليم النتائج اللاحقة. لا تعد إجراء المطابقة أو الرد المصرفي لمعالجة فشل الإرسال.

للمراجعة التشغيلية بقناة قاعدة البيانات المخوّلة يمكن حصر النتائج المتعثرة بالاستعلام التالي.

```sql
SELECT id, "supplementId", sequence, action, attempts, "nextAttemptAt"
FROM "SupplementResultDelivery"
WHERE "deliveredAt" IS NULL AND attempts >= 5 AND "nextAttemptAt" <= CURRENT_TIMESTAMP
ORDER BY "supplementId", sequence;
```

### استعادة التسليم ومراجعة التعثر

- يفحص السرايا طعون `SENDING` المستحقة كل خمس ثوانٍ عند اكتمال إعدادات الربط والتوقيع. الحد خمس محاولات إجمالًا، وتشمل الإرسال الأول. تُحسب المواعيد من بداية كل محاولة بفواصل 10 و20 و40 و80 ثانية. تنتهي حيازة العامل بعد 90 ثانية إذا توقّف فجأة. يحرّر الإخفاق المعروف الحيازة فورًا مع حفظ موعد المحاولة التالية. عند التعثّر يستطيع منشئ الطلب إعادة المحاولة بالمعرّف والمحتوى الأصليين من شاشة المطالبات. لا تعيد المحاولة اليدوية عداد الطعن إلى الصفر.
- يتوقف الربط المؤقت للحوالة برمز 503 إذا كانت الدفعة تنتظر قرار طعن. يُعيد عامل المنصة التسليم بنفس معرّف الحوالة وتوقيع محدّث. عند بلوغ `DEAD_LETTER` تحقّق من قرارات الدفعة أولًا ثم استخدم إجراء المشغّل `POST /api/v1/operator/outbox/:id/replay`. يستهدف الإجراء الرسالة المختارة وحدها.
- يفحص السرايا نتائج المراجعة المالية كل دقيقة بحد خمس محاولات لكل دورة. عند ظهور `resultDelivery.retryRequired` تحقّق من الاتصال ثم اختر إعادة جدولة إرسال النتيجة. يستلزم `POST /rcm/claims/batches/:id/settlement-results/:reviewId/retry` صلاحية `insurance:manage` و`confirmed=true` و`expectedNextAttemptAt` مطابقًا لقيمة `nextAttemptAt` المعروضة. ينشئ نجاح العملية سجل `REQUEUE_SETTLEMENT_RESULT` ويعيد جدولة الإشعار بنفس معرّف القرار. يعيد تكرار الطلب القديم 409. لا تُعِد تسجيل القرار المالي.
- عند 401 من واجهة الشريك يجدد الموصل رمز OAuth مرة واحدة للطلب الموقّع ويحتفظ بالحمولة ومعرّف التسليم. إذا استمر الرفض راجع إعدادات عميل الربط قبل إعادة الجدولة.

---

عند إرفاق ملف يرسل الشريك أحد الحقلين `contentBase64` أو `referenceUrl`. يتحقق الخادم من الحجم وبصمة المحتوى المرسل ويخزنه مشفّرًا. يحصل الضامن على `fileId` ورابط تنزيل نسبي إلى أصل المنصة، ويستخدم رمز الضامن عند طلبه. الرابط الخارجي يتطلب HTTPS، ويتحقق المستلم من البصمة عند تنزيله دون إرسال رمز المنصة إلى المضيف الخارجي. المرفقات القديمة المسجلة ببيانات وصفية فقط تحتاج إلى إعادة تقديم الملف. يحتفظ المورد ببصمة SHA-256 في `Attachment.extension` بالعنوان `https://nchic.gov.ly/fhir/StructureDefinition/attachment-sha256` والنوع `valueBase64Binary` المحسوب من بايتات البصمة.

## 5. قائمة قبول الشريك الخارجي (`Sandbox Onboarding Checklist`)
1. نجاح `POST /api/v1/oauth/token` مع `mTLS DN` المطابق وإعادة استخدام التوكن دون تجاوز `Rate Limit`.
2. نجاح `GET /api/v1/fhir/metadata` والتحقق من `CapabilityStatement` (`4.0.1`).
3. إثبات استقبال الأحداث — إما عبر **`PING_HEALTHCHECK` + `HMAC-SHA256` Webhook** أو عبر **سحب `GET .../events/poll` وتأكيد `POST .../events/{deliveryId}/ack`**.
4. رفض مطالبة غير صالحة (`ICD-10` مفقود أو `total.value` كنص بدل رقم) واستلام `HTTP 422 OperationOutcome`.
5. إتمام دورة كاملة ببيانات اصطناعية: أهلية ← موافقة مسبقة ← طلب استيضاح ورد بمرفق `SHA-256` صحيح ← تقديم دفعة ← بت ← طعن ← تسوية بنكية `PaymentReconciliation`.
