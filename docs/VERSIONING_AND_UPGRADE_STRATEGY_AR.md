# استراتيجية إدارة الإصدارات والترقية الآمنة لـ Saraya Medical ERP (`v2.0.0+`)

**تاريخ الاعتماد:** 2026-12-06  
**الحالة:** مرجع هندسي وتشغيلي معتمد للبند (#2) في خارطة المرحلة التالية  

---

## 1. القاعدة الحاكمة: قاعدة كود واحدة (`Single Codebase`)
يُمنع منعاً باتاً إنشاء فروع Git مخصصة لكل مستشفى (`hospital-a`, `hospital-b`). جميع المؤسسات الطبية تُشغّل من نفس قاعدة الكود (`main` / `release/X.Y.x`) وتُدار اختلافات العملاء حصراً عبر:
1. **مستوى الباقة (`Edition`):** `STANDARD` أو `ENTERPRISE` (عبر الترخيص الموقّع رقمياً).
2. **أعلام المزايا (`SystemFeature Flags`):** تفعيل أو حجب الوحدات التخصصية لكل عميل بدون تعديل الكود.
3. **إعدادات المنشأة (`SystemSettings`):** مثل التكامل المحاسبي، العملة، وخيارات الموارد البشرية (مثل `hr.altamamIntegrationEnabled`).
4. **بيانات المستأجر (`Tenant Data`):** الترويسة، الشعار، الأقسام، والأسعار في قاعدة بيانات المنشأة.

---

## 2. الترقيم القياسي وقنوات الإطلاق (`SemVer 2.0 + Release Channels`)
يعتمد النظام ترقيماً دلالياً ثلاثياً صارماً `MAJOR.MINOR.PATCH` عبر 3 قنوات إطلاق موثّقة في [release-manifest.json](../release-manifest.json):

| القناة | وسم Docker في GHCR | المصدر | الاستخدام المعتمد |
| :--- | :--- | :--- | :--- |
| **`canary`** | `sha-<commit>` | الدفع على `main` | بيئة العرض (`demo.alsarayatech.ly`) والاختبار الداخلي فقط |
| **`stable`** | `vX.Y.Z`, `X.Y.Z`, `X.Y` | وسم Git رسمي `v*.*.*` | المستشفيات المعتمدة على التحديثات المستقرة الدورية |
| **`lts`** | `v2.0.1`, `v2.0.2` | فرع دعم `release/X.Y.x` | المستشفيات الحساسة: تتلقى تصحيحات أمنية وطبية حرجة فقط دون تغيير المخطط |

### أدوات التزامن والرفع القياسية
- **تحديث الإصدار عبر جميع المصادر بضغطة واحدة:**
  ```bash
  node scripts/bump-version.cjs 2.1.0 --channel stable --min-upgrade-from 2.0.0
  ```
- **بوابة التزامن الإلزامية (`CI Gate`):**
  ```bash
  node scripts/check-version-sync.cjs
  ```
  يتحقق السكربت آلياً من تطابق الإصدار عبر ملفات الحزم (`server/package.json`, `client/package.json`, وأقفالها)، و`Dockerfile`، وثوابت الواجهة والخادم، و[release-manifest.json](../release-manifest.json)، وتطابق `schemaMigrationHead` مع آخر ترحيل Prisma فعلي.

---

## 3. قواعد الترحيل والتوافق بين إصدارات العملاء
1. **منهجية `Expand-and-Contract`:**
   - يُمنع تعديل أو حذف أي ترحيل منشور تحت `server/prisma/migrations/*`.
   - تُضاف الأعمدة والجداول الجديدة بأمان متوافق مع الكود السابق، وتُؤجل أي إزالة مدمرة إلى إصدار `MAJOR` لاحق.
2. **حرس الترقيات ومسارات القفز (`minUpgradeFrom` & `requiredIntermediateReleases`):**
   - يحتفظ [release-manifest.json](../release-manifest.json) بالحد الأدنى للترقية المباشرة وأي محطات وسيطة إلزامية تفحصها دالة `evaluateUpgradePath` في [release-version-utils.cjs](../scripts/release-version-utils.cjs).
   - **حظر التراجع العشوائي للكود (`Downgrade Guard`):** لا يُسمح بالرجوع لإصدار أقدم بعد تطبيق ترحيلات مخطط قاعدة البيانات إلا باستعادة النسخة الاحتياطية المأخوذة قبيل الترقية.

---

## 4. سياسة منع Watchtower وإجراءات الترقية الآمنة (`OPS06`)
- **حالة Watchtower:** محظورة رسمياً في الإنتاج الطبي (`OPS06` في [production-preflight.cjs](../scripts/production-preflight.cjs))، ولا تعتمدها قوالب الإنتاج أو [health-check.sh](../scripts/health-check.sh) أو وثائق التثبيت. التحديثات الصامتة غير المراقبة تشكّل خطراً سريرياً عند فشل أو تعارض الترحيلات.
- **الترقية المحكومة لبيئة متصلة (`Online Hospital Upgrade`):**
  ```bash
  bash scripts/upgrade-release.sh --to v2.1.0 --compose-file docker-compose.production.yml --env-file .env.production
  ```
  يقوم السكربت تلقائياً بالتحقق من خلو الوسم من `:latest`، وفحص مساحة القرص (`>= 2 GB`)، وحفظ آخر وسم صالح في `.last-known-good-tag` ونسخ ملف البيئة، وتنفيذ نسخة احتياطية قبل الترقية، وسحب الصورتين المتطابقتين، ثم الانتظار والتحقق من `/api/health/ready`.
- **التراجع المنظم (`Controlled Rollback`):**
  ```bash
  # 1) إذا كانت الترحيلات قد طُبقت: استعد النسخة الاحتياطية المأخوذة قبل الترقية أولاً
  sudo bash scripts/restore.sh /opt/saraya-erp/backups/<pre-upgrade-backup>.tar.gz.enc
  # 2) استعد الحاويات للوسم السابق
  bash scripts/upgrade-release.sh --rollback
  ```
- **الحزم للمستشفيات المعزولة (`Air-Gapped / Offline`):**
  ```bash
  bash scripts/export-offline-release.sh v2.1.0 aymanmj ./offline-releases
  ```

---

## 5. التوصيف التشغيلي لباقات النظام (التمهيد للبند #3: لوحة اشتراكات المورّد)
لتحقيق أفضل مرونة تجارية وتقنية بدون تشتيت الكود، يُوصى بالنموذج الهجين (**النواة الأساسية الأدنى + باقات جاهزة + إضافات اختيارية `Add-ons`**) بالاعتماد المباشر على `SystemEdition` و`SystemFeature`:

1. **أقل باقة تشغيلية صالحة (`CORE_CLINIC` / `STANDARD`):**
   - تشمل فقط: `RECEPTION`, `BILLING` (الفوترة الأساسية/الخزينة بدون تأمين معقّد) + السجل الطبي الأساسي OPD/ER والوصفة، مع قابلية تشغيل الصيدلية (`PHARMACY`) أو المختبر (`LAB`) أو الأشعة (`RADIOLOGY`) حسب حجم العيادة.
   - تعمل دون الحاجة إلى: `CDSS_ENGINE`, `FHIR_INTEGRATION`, `OBGYN`, `INSURANCE_INTEGRATION`, `ASSETS`, `HR`, `ADVANCED_ANALYTICS`, `TELEMETRY`.
2. **باقات قياسية مقترحة للعملاء:**
   - **باقة العيادات والمجمعات (`CLINIC`):** الاستقبال، الفوترة والخزينة، OPD، المختبر والأشعة والصيدلية.
   - **باقة المستشفيات المتكاملة (`HOSPITAL`):** تشمل ما سبق + الإيواء (IPD/ADT)، التمريض والباركود، العمليات الجراحية، العناية المركزة، وبنك الدم.
   - **باقة المجموعات والمؤسسات (`ENTERPRISE`):** تشمل ما سبق + تعدد الفروع، المحاسبة العامة (`ACCOUNTS`)، الموارد البشرية (`HR`)، الأصول (`ASSETS`)، الأرشيف، التكامل الوطني (`FHIR_INTEGRATION`, `INSURANCE_INTEGRATION`)، و`CDSS_ENGINE`.
3. **إضافات انتقائية (`Add-on Features`):** أي عميل على `CLINIC` أو `HOSPITAL` يمكنه تفعيل ميزة واحدة إضافية (مثلاً `OBGYN` أو `HR` أو `INSURANCE_INTEGRATION`) عبر حقل `modules[]` في الترخيص دون الحاجة لترقية الباقة كاملة.

---

## 6. نبض التعريف التلغرافي للإصدار (تمهيد البند #3)
يكشف الخادم بيانات الإصدار القياسية عبر `getReleaseMetadata()` في [version.ts](../server/src/common/version.ts) و`/api/health` و`/api/health/detailed` (`version`, `channel`, `gitSha`, `buildDate`, `schemaMigrationHead`) لتغذية **لوحة تحكم المورّد والاشتراكات** لاحقاً.
