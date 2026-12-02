# تقرير تأهيل النسخة المرشحة للإطلاق — المرحلة الخامسة (`Phase 5 RC Qualification`)

**التاريخ:** 2026-12-02  
**مرجع خط الأساس (Commit Baseline):** `d876a8a423fd338c60142e065ac6aefbc05fd1e4` (الفرع `main` بعد إغلاق المسار 1 — المرحلة الرابعة)  
**المرجع الحاكم:** [سجل المعالجة الموحد](REMEDIATION_REGISTER_2026-11-07_AR.md)  
**نطاق المسار 2:** تنفيذ البنود المؤهلة للنسخة المرشحة للإطلاق عبر أربعة محاور منضبطة:
1. تدقيق واحتواء ثغرات اعتماديات الإنتاج (`DEP01`).
2. خفض دين `ESLint` — الموجة الرابعة في متحكمات ومعترضات الخادم وتشديد خط الأساس (`QA01`).
3. تنفيذ بروفة التعافي الكاملة المعزولة للطبقات الثلاث (`PostgreSQL + Uploads` و`Orthanc PACS` و`HashiCorp Vault KMS`) عبر [dr-rc-stack-drill.cjs](../scripts/dr-rc-stack-drill.cjs) (`OPS09`).
4. تثبيت بوابات البناء والحوكمة والتهيئة والاختبار المعزول (`OPS06/QA01`)، مع فصل واضح بين ما أُثبت آليًا وما يتطلب تحققًا موقعيًا/بشريًا قبل الإطلاق الفعلي.

---

## 1. ملخص تنفيذي وحالة البنود

| المحور | البند | الحالة بعد التنفيذ | الملخص التنفيذي |
|---|---|---|---|
| **تدقيق اعتماديات الإنتاج والاحتواء** | `DEP01` | جزئي — خُفّضت ثغرات الإنتاج غير الكاسرة واحتُوي خطر `xlsx`؛ وتبقى الترقيات الرئيسية المؤجلة | صفر ثغرات حرجة في الحزم الأربع (`server=53`, `client=15`, `clearinghouse-server=4`, `clearinghouse-client=0` مع `--omit=dev`)، وإضافة قيد حجم `5 MB` وامتدادات `.xlsx/.xls/.csv` في [BulkImportEmployeesModal.tsx](../client/src/components/hr/BulkImportEmployeesModal.tsx). |
| **خفض دين `ESLint` — الموجة 4** | `QA01` | جزئي — تصفير 9 ملفات إنتاجية وتشديد خط الأساس؛ ويبقى الدين التاريخي المتبقي (`2104`) | خفض `eslint-baseline.json` نزولًا من `2381` خطأً و`484` تحذيرًا إلى **`2104` خطأً و`417` تحذيرًا** عبر `775` ملفًا (**`-277` خطأً** و**`-67` تحذيرًا**) مع صفر انحدار في البناء والاختبارات. |
| **بروفة التعافي الكاملة المعزولة** | `OPS09` | جزئي — إثبات Docker محلي شامل للطبقات الثلاث بزمن `8.36s`؛ وتبقى بروفة المضيف المستقل و`WAL RPO` | اجتاز [dr-rc-stack-drill.cjs](../scripts/dr-rc-stack-drill.cjs) طبقات PostgreSQL (`6194 ms`) وOrthanc PACS (`1549.15 ms`) وVault KV-v2 (`617.42 ms`) بزمن مركّب **`8360.57 ms` (`8.36` ثانية)** ضمن هدف `15` دقيقة (`withinRtoTarget: true`). |
| **بوابات البناء والحوكمة والتهيئة** | `OPS06` | منفذ ضمن نطاق التهيئة والتحقق الآلي؛ ويبقى النشر والتنبيه الميدانيان | اجتازت جميع فحوص الحوكمة الساكنة و`preflight:prod` و`docker compose config -q` للملفات الثلاثة، واجتازت اختبارات وحدة الخادم والواجهة والانحدار الأمني المعزول `SEC03`. |

---

## 2. تدقيق واحتواء اعتماديات الإنتاج (`DEP01`)

نُفّذ فحص `npm audit --omit=dev` عبر جميع حزم النظام الأربع بعد إبقاء إصدارات التجميع والأنواع الحساسة (`prisma@6.19.3` و`@prisma/client@6.19.3` و`@typescript-eslint@8.47.0`) دون ترقيات كاسرة:

| الحزمة | الوضع قبل/بعد `--omit=dev` | الحرجة (`critical`) | العالية (`high`) | المتوسطة (`moderate`) | المنخفضة (`low`) | الإجراء المطبّق وسبب التأجيل |
|---|---|---:|---:|---:|---:|---|
| `server` | انخفضت `55 -> 53` | `0` | `20` | `33` | `0` | تطبيق `npm audit fix --omit=dev --ignore-scripts` (تحديث `ws` داخل `engine.io` و`socket.io-adapter` دون كسر العقود)، وإبقاء الترقيات الرئيسية (`semver-major`) لحزم مثل `prisma@7` و`@opentelemetry/*` و`nodemailer` و`puppeteer` لدورة توافق مستقلة. |
| `client` | `15` | `0` | `5` | `10` | `0` | تضم العالية `socket.io-client@4.x` (يتطلب ترقية رئيسية) و`xlsx` و`js-yaml`؛ فُرِض احتواء صريح لملفات الاستيراد في [BulkImportEmployeesModal.tsx](../client/src/components/hr/BulkImportEmployeesModal.tsx) (`MAX_IMPORT_SPREADSHEET_BYTES = 5 * 1024 * 1024` و`ALLOWED_SPREADSHEET_EXTENSIONS` لـ `.xlsx` و`.xls` و`.csv`). |
| `clearinghouse-server` | `4` | `0` | `4` | `0` | `0` | تتركز في سلسلة اعتماديات `prisma@7` (`@prisma/config` / `deepmerge-ts` / `effect`) وتتطلب مواءمة ترحيل رئيسية لاحقة. |
| `clearinghouse-client` | `0` | `0` | `0` | `0` | `0` | خالية من الثغرات المسجلة في فحص الإنتاج. |

---

## 3. خفض دين `ESLint` — الموجة الرابعة وتثبيت الجودة (`QA01`)

### 3.1 الملفات الإنتاجية المصفّاة (`0` أخطاء ESLint)
1. [icu.controller.ts](../server/src/icu/icu.controller.ts)
2. [services.controller.ts](../server/src/services/services.controller.ts)
3. [assets.controller.ts](../server/src/assets/assets.controller.ts)
4. [commission.controller.ts](../server/src/commission/commission.controller.ts)
5. [clinical-profile.controller.ts](../server/src/clinical-profile/clinical-profile.controller.ts)
6. [localization.interceptor.ts](../server/src/common/interceptors/localization.interceptor.ts) (مع مواءمة تصريح النوع في [localization.interceptor.spec.ts](../server/src/common/interceptors/localization.interceptor.spec.ts#L128-L132))
7. [request-lifecycle.interceptor.ts](../server/src/common/interceptors/request-lifecycle.interceptor.ts)
8. [portal-fhir-export.controller.ts](../server/src/patient-portal/controllers/portal-fhir-export.controller.ts)
9. [portal-telegram.controller.ts](../server/src/patient-portal/controllers/portal-telegram.controller.ts)

### 3.2 أرقام خط الأساس بعد التحديث (`--update-baseline`)
- نُفّذ توليد عميل Prisma (`v6.19.3`) ثم تشغيل `node scripts/check-lint-baseline.cjs --update-baseline` ([check-lint-baseline.cjs](../server/scripts/check-lint-baseline.cjs)).
- **الناتج المقاس:** `775` ملفًا، **`2104` خطأً**، **`417` تحذيرًا** (نزولًا من `2381` خطأً و`484` تحذيرًا المسجلة بنهاية المسار 1 — خفض **`-277` خطأً** و**`-67` تحذيرًا** دون إضافة أي خطأ جديد).

### 3.3 نتائج اختبارات البناء والوحدة والتكامل المنفّذة
- **فحص أنواع وبناء الخادم (`server`):** اجتياز `npx tsc --noEmit` و`npm run build`.
- **اختبارات وحدة الخادم (`server`):** اجتياز `npx jest --runInBand` بواقع **`137/137` مجموعة و`965/965` اختبارًا** (`63.479 s`)، متضمّنةً الاختبار المحدّث [localization.interceptor.spec.ts](../server/src/common/interceptors/localization.interceptor.spec.ts).
- **فحص جودة وبناء ووحدة الواجهة (`client`):** اجتياز `npm run lint` (`0` أخطاء)، و`npm run build` (`vite build`)، و`npx vitest run` بواقع **`76/76` ملفًا و`338/338` اختبارًا**.
- **اختبار التكامل المعزول (`PostgreSQL + Redis` عبر `scripts/test-isolated-repair.ps1`):** اجتياز [sec03-security-isolation-matrix.e2e-spec.ts](../server/test/e2e/sec03-security-isolation-matrix.e2e-spec.ts) بواقع **`1/1` مجموعة و`1/1` اختبار** (`11.173 s`) على قاعدة الاختبار المطبّق عليها `89/89` ترحيل Prisma للتحقق من عدم تأثر عزل المستأجر وسلسلة التدقيق وحواجز ABAC بعد تعديل المعترضات والمتحكمات.

---

## 4. بروفة التعافي الكاملة المعزولة (`OPS09`)

طُوّر ونُفّذ سكريبت [dr-rc-stack-drill.cjs](../scripts/dr-rc-stack-drill.cjs) لقياس الاستعادة المنسّقة عبر ثلاث طبقات معزولة ببيانات اصطناعية (`syntheticOnly: true` بتاريخ `2026-12-02T22:20:24.310Z`):

| الطبقة | الصورة / الأداة | الزمن المقاس للتعافي (`RTO`) | التحقق المنفَّذ |
|---|---|---:|---|
| **PostgreSQL + Uploads + Encrypted PII + AuditLog** | [dr-full-restore-drill.cjs](../scripts/dr-full-restore-drill.cjs) (`postgres:15-alpine`) | `6194 ms` (`6.19 s`) | تطابق `89/89` ترحيلًا، نجاح فك تشفير PII ورفض المفتاح الخاطئ، تطابق سلسلة `AuditLog` واستبعاد قيود ما بعد اللقطة، تطابق بصمة المرفقات واكتشاف العبث (`tamperDetectionPassed: true`). |
| **Orthanc PACS + DICOMweb** | `orthancteam/orthanc:latest` | `1549.15 ms` (`1.55 s`) | إنشاء وبث ملف DICOM اصطناعي (`patientId: DR-MRN-0001`, `studyUid: 1.2.826.0.1.3680043.10.543.1`)، تصديره ثم إتلاف الحاوية واستعادته في حاوية نظيفة بتطابق بصمة `SHA-256 = e130848fff034c8d2a5e9df91484c21cbd036fae4fe4b384a41bbe9ace035ebb` والتحقق عبر `DICOMweb QIDO`. |
| **HashiCorp Vault KMS** | `hashicorp/vault:1.15` (`SKIP_SETCAP=true`, `SKIP_CHOWN=true`) | `617.42 ms` (`0.62 s`) | حفظ حزمة أسرار `KV-v2`، إتلاف المصدر واستعادته في حاوية نظيفة ببصمة `SHA-256 = 1000abc31f831e6cbb38f315c0bd9c9e922c2b766576948f9c88d122bdb7f8d7`، وفك تشفير PII بـ `AES-256-GCM` ورفض المفتاح الخاطئ (`wrongKeyRejected: true`). |
| **الإجمالي المركّب (`combinedRtoMs`)** | الطبقات الثلاث متتابعة | **`8360.57 ms` (`8.36 s`)** | ضمن هدف التعافي المعتمد في [خطة التعافي](disaster_recovery_drill.md) (`15` دقيقة — `withinRtoTarget: true`). |

> [!NOTE]
> تشغيل حاويات `hashicorp/vault:1.15` على OverlayFS في بيئة Windows Docker Desktop استلزم تمرير `SKIP_SETCAP=true` و`SKIP_CHOWN=true` في حاوية البروفة المعزولة لتفادي نسخ ثنائي Vault داخل `setcap` أثناء الإقلاع السريع.

---

## 5. الفحوص الساكنة وبوابات تكوين النشر (`OPS06`)

| الفحص | الأمر المنفَّذ | النتيجة الفعلية |
|---|---|---|
| حوكمة المستأجرين والتدقيق (`ABAC/Tenant`) | `node generate-audit-report.cjs --check` | ناجح (`103/103` فعّالًا بنسبة `100%` عبر `116` متحكمًا). |
| اتساق مفاتيح الترجمة (`i18n`) | `node scripts/check-i18n.js` | ناجح (`7614` مفتاحًا للعميل + `40` للهاتف). |
| عزل المستأجر في الكود والوحدات | `node scripts/verify-tenant-isolation.js` | ناجح (`PASSED`). |
| الفحص الإنتاجي المسبق (`Preflight`) | `node scripts/production-preflight.cjs` | ناجح (`PASS` مع تنبيه استشاري `OPS07 Advisory` حول `tls_disable: 1` في الإعداد المحلي الافتراضي لـ Vault). |
| صلاحية ملفات Docker Compose | `docker compose config -q` | ناجح على [docker-compose.production.yml](../docker-compose.production.yml) و[docker-compose.demo.yml](../docker-compose.demo.yml) و[docker-compose.clearinghouse.vps.yml](../docker-compose.clearinghouse.vps.yml) (بمتغيرات بيئية اصطناعية). |

---

## 6. الفجوات المتبقية والخطوة التالية (فصل صريح)

1. **إثباتات موقعية وبشرية لا يغلقها التحقق المحلي (`OPS09/OPS07/UAT01`):**
   - تنفيذ استعادة فعلية على **مضيف VPS/فيزيائي مستقل** مع تفعيل **Vault TLS الفعلي** وقياس **`RPO < 5 min`** باستخدام أرشفة `PostgreSQL WAL` المستمرة (`PITR`) وبأحجام صور PACS تشغيلية.
   - التحقق الحي من وصول إشعارات **`Alertmanager`** إلى مستقبل المناوب الفعلي (`on-call receiver`) وليس نقطة اختبار محلية فقط.
   - تنفيذ القبول الميداني البشري لأدوار التشغيل (`UAT01`) واختبار حمل الذروة والأجهزة الفعلية (`ZKTeco`, محلّلات المختبر، طابعات ZPL).
2. **بنود تقنية مؤجلة عن عمد في المرحلة الخامسة (`DEP01/QA01`):**
   - ترقيات `semver-major` المؤجلة (`prisma@7`, `socket.io-client`, `@opentelemetry/*`, `nodemailer`, `puppeteer`, `xlsx`, `js-yaml`) وتقليص بقية دين `ESLint` التاريخي (`2104` خطأً، يتركز معظمها في وحدات التكامل و`NPHIES/FHIR`).
3. **المسار الثالث المقترح (`Track 3 — NCHIC Phase 2`):**
   - الانتقال الآن إلى المرحلة الثانية من المنصة الوطنية للتأمين الصحي (`NCHIC Phase 2`) استنادًا إلى هذه النسخة المؤهَّلة والخط الأساسي المشدد.
