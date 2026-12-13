# تقرير جاهزية استمرارية الأعمال والتعافي من الكوارث — المرحلة 25 (2026-12-13)

- **المسار:** المسار A (بوابة جاهزية التعافي للمؤسسة الطبية الأولى، مع التحقق من قاعدة المقاصة الوطنية أيضًا).
- **الأهداف المعتمدة:** زمن استعادة الخدمة **`RTO < 15 دقيقة`** (`900,000 ms`)، وحد فقدان البيانات **`RPO < 5 دقائق`** (`300 ثانية`).
- **التمييز المنهجي:** يفرّق هذا التقرير صراحةً بين **ما نُفّذ وقِيس آليًا على حاويات معزولة** وبين **ما يُستكمل ميدانيًا بأحجام البيانات الفعلية ومستضيف مستقل وقت التأسيس (`Cutover`)**.

---

## أولًا — ملخص الإنجاز وتصحيح خلل التنبيهات الإنتاجي

1. **اكتشاف وإصلاح خلل تحميل قواعد الإنذار في Prometheus الإنتاجي:**
   - **السبب الجذري:** في [docker-compose.production.yml](../docker-compose.production.yml#L408) يُركَّب مجلد المراقبة على `/etc/prometheus_config:ro`، بينما كان [prometheus.yml](../monitoring/prometheus.yml#L17) يشير إلى `"/etc/prometheus/alert.rules.yml"` — ما كان سيمنع تحميل قواعد الإنذار الـ11 في النشر الإنتاجي العام (بينما كان [prometheus.vps.yml](../monitoring/prometheus.vps.yml) متطابقًا مع تركيبه الخاص).
   - **الإصلاح والحارس الوقائي:** صُحّح المسار إلى `"/etc/prometheus_config/alert.rules.yml"` مع الحفاظ على `prometheus.vps.yml` كما هو، وأُضيف فحص `validatePrometheusConfig` في [production-preflight.cjs](../scripts/production-preflight.cjs) مع اختبار انحدار في [production-preflight.spec.ts](../server/src/common/security/production-preflight.spec.ts) لمنع تكرار الانحراف مستقبلًا.

2. **هندسة الأرشفة المستمرة لسجل المعاملات `WAL` والاستعادة اللحظية `PITR` (`RPO <= 5m`):**
   - أُنشئ ملف التراكب الإنتاجي [docker-compose.pitr.yml](../docker-compose.pitr.yml) لتمكين `wal_level=replica` و`archive_mode=on` و`archive_timeout=300` (سقف 5 دقائق) وأمر أرشفة ذري عبر `.tmp` إلى `/wal_archive`.
   - أُنشئت أداتا [pitr-basebackup.sh](../scripts/pitr-basebackup.sh) (عبر `pg_basebackup -Ft -z -X fetch` مع بصمات `.sha256` وبيان `metadata.json`) و[pitr-restore.sh](../scripts/pitr-restore.sh) (التحقق المسبق من البصمات وفك القاعدة إلى `PGDATA` نظيف وتكوين `recovery.signal` و`restore_command` مع دعم `recovery_target_time`).

---

## ثانيًا — نتائج البروفات الآلية المنفّذة (`RTO / RPO`)

### 1. بروفة الاستعادة المزدوجة المشفّرة (`scripts/dr-full-restore-drill.cjs`)
نُفّذت على حاويات `postgres:15-alpine` نظيفة ومعزولة عبر التقرير المحفوظ في `scratch/phase25-dr-20261213/dr-full-report.json`:

| عنصر التحقق | النتيجة المقاسة |
|---|---|
| زمن استعادة السرايا (`SROBK1` فك تشفير + تشغيل + استعادة 107 ترحيلات + تحقق) | **`6,491 ms`** (~6.5 ثانية) |
| زمن استعادة المقاصة الوطنية NCHIC (تشغيل + استعادة 9 ترحيلات + تحقق) | **`3,207 ms`** (~3.2 ثانية) |
| **إجمالي زمن التعافي المقاس (`totalRecoveryMs`)** | **`9,698 ms`** (~9.7 ثانية مقابل هدف `900,000 ms`) |
| ترحيلات السرايا وNCHIC بعد الاستعادة | **`107/107`** للسرايا · **`9/9`** لـNCHIC |
| فك تشفير بيانات المرضى (`PII`) بعد الاستعادة | نجح الإصداران **`v1 (k1)`** و**`enc:v2 (k2 + AAD)`**، ورُفض المفتاح الخاطئ |
| تكامل سلسلة التدقيق والأثر المالي | تطابق بصمة `AuditLog`، واستبعاد حركات ما بعد اللقطة، وتوازن ميزان المراجعة **`125.750 \| 125.750 \| 0.000`** |
| المرفقات وتغليف النقل الخارجي `SROBK1` (`AES-256-GCM`) | تطابق `SHA-256` للمرفقات، ورُفض الأرشيف المعبوث به (`SROBK1` و`manifest`) ورُفضت كلمة المرور الخاطئة |

### 2. بروفة `PITR/WAL` وتنبيهات المناوب `Alertmanager` (`scripts/dr-pitr-and-alerting-drill.cjs`)
نُفّذت عبر حاويات `postgres:15-alpine` و`prom/prometheus:v2.55.1` و`prom/alertmanager:v0.27.0` معزولة عبر التقرير `scratch/phase25-dr-20261213/dr-pitr-alerts-report.json`:

| عنصر التحقق | النتيجة المقاسة |
|---|---|
| أرشفة `WAL` واستعادة معاملات ما بعد النسخة (`PITR`) | أُرشفت **`5`** مقاطع `WAL`، وعادت المعاملتان **`TX_PRE_BASEBACKUP=100.000`** و**`TX_POST_BASEBACKUP=250.500`** بعد حذف الخادم الأساسي بالكامل (**0 معاملات مفقودة**). |
| زمن التعافي عبر `PITR` (`measuredPitrRtoMs`) | **`3,126 ms`** (~3.1 ثانية) ضمن تصميم `archive_timeout=300s` (`RPO <= 5m`). |
| فحص `promtool` لملفات Prometheus | اجتاز **`prometheus.yml`** (Production) و**`prometheus.vps.yml`** (VPS) بقواعد الإنذار الـ11 (`promtool check config`). |
| فحص `amtool` وتسليم تنبيه حي `FIRING -> RESOLVED` | اجتاز `amtool check-config`، واستقبل خادم Webhook المحلي تنبيه `BackupWorkerUnavailable (critical)` بحالة **`FIRING`** خلال **`10,117 ms`** ثم **`RESOLVED`** خلال **`1,049 ms`**. |
| جاهزية أرشيف الأشعة (`Orthanc PACS`) | تحقق تركيب [docker-compose.pacs.yml](../docker-compose.pacs.yml) وفحص صيغة [orthanc-archive.cjs](../scripts/orthanc-archive.cjs)، وتوفّر صورة `orthancteam/orthanc` المثبتة محليًا (مع ربط أدلة استعادة DX السابقة `35s` وتطابق البكسلات في [RADIOLOGY_CAP13_DICOM_PILOT_2026-11-19_AR.md](RADIOLOGY_CAP13_DICOM_PILOT_2026-11-19_AR.md)). |

---

## ثالثًا — الفحوص المرافقة المنفّذة بعد التعديلات

- `node scripts/production-preflight.cjs`: ناجح (`0` أخطاء).
- `docker compose --env-file .env.example -f docker-compose.production.yml -f docker-compose.pitr.yml config --quiet`: صالح (`PITR_COMPOSE_VALID=true`).
- وحدات النسخ الاحتياطي والجاهزية في الخادم (`jest src/backup/ src/common/security/production-preflight.spec.ts`): **`3/3` مجموعات (`19/19` اختبارًا ناجحًا)**.
- `eslint` للملف المعدّل (`0` أخطاء/تحذيرات)، و`npm run lint:ci` (`819` ملفًا، `448` خطأً سابقًا، `324` تحذيرًا دون أخطاء جديدة)، و`tsc --noEmit` (`0` أخطاء).
- التحقق من نظافة Docker بعد البروفتين: صفر حاويات أو أحجام مؤقتة متبقية.

---

## رابعًا — إجراءات الرجوع الآمن والمتطلبات الميدانية قبل الإطلاق (`Cutover`)

- **بروتوكول الرجوع الآمن أثناء الترقيات (`Rollback vs Forward-Fix`):** يتّبع الجدول المعتمد في [دليل التحول التشغيلي والانقطاع](CUTOVER_DOWNTIME_AND_GO_LIVE_GATE_2026-12-06_AR.md#L54-L60)؛ قبل تسجيل حركات حية يمكن التراجع لصورة `IMAGE_TAG` السابقة بعد استعادة لقطة ما قبل الترقية، وبعد تسجيل مرضى وفواتير حقيقية يُحظر استعادة نسخة أقدم فوق القاعدة الحية ويُطبق `Forward-Fix` بعد لقطة `pg_dump` فورية.
- **ما يلزم استكماله على خادم المستشفى ومضيف الاستعادة المستقل قبل التوقيع النهائي:**
  1. تفعيل تراكب `docker-compose.pitr.yml` على بيئة الإنتاج الفعلية مع جدولة `pitr-basebackup.sh` ومزامنة `/wal_archive` والنسخ المشفّرة خارج المضيف عبر [offsite-backup-sync.sh](../scripts/offsite-backup-sync.sh) إلى وجهة مستقلة (`R2 / S3 / SSH`).
  2. تشغيل [docker-compose.alerts.vps.yml](../docker-compose.alerts.vps.yml) وقنوات المناوب الفعلية (Telegram / SMTP / Webhook) عبر [render-alertmanager-config.sh](../scripts/render-alertmanager-config.sh) وتوثيق استلام `[FIRING]` و`[RESOLVED]` على قناة المناوبة الحقيقية (`BackupWorkerUnavailable`).
  3. إجراء بروفة استعادة كاملة على **مضيف مادي/افتراضي مستقل ثانٍ** بأحجام بيانات المستشفى الممثلة شاملةً `PostgreSQL` والمرفقات وأرشيف **`Orthanc PACS`** ومفاتيح `Vault / TLS` والترخيص وإثبات بقاء الزمن الإجمالي ضمن **`RTO < 15m`**.
