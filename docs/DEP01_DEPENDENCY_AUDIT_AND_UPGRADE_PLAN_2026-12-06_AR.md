# خطة تدقيق الاعتماديات وترقيتها واحتواء مخاطر الإنتاج (`DEP01`) — 2026-12-06

> المرجع التنفيذي للبند `DEP01` في [سجل المراجعة والإصلاح الموحد](REMEDIATION_REGISTER_2026-11-07_AR.md) ضمن المسار C.

## 1. ملخص الوضع التنفيذي بعد التحديثات غير الكاسرة (`npm audit --omit=dev`)

| الحزمة | الإجمالي (`--omit=dev`) | Critical | High | Moderate | Low | التحديث الآمن المنفّذ في 2026-12-06 |
|---|---:|---:|---:|---:|---:|---|
| `server` | **53** | 0 | 20 | 33 | 0 | `0` تغييرات إنتاجية متاحة عبر `npm audit fix --omit=dev --dry-run` (تحديث `jest` المقترح كان في `devDependencies` مع خفض إصدار فُضِّل تجنبه؛ `ws` داخل شجرة `socket.io` لا يملك مسار ترقية غير كاسر دون تغيير عقد رئيسي) |
| `client` | **16** (انخفض من 17 إنتاجيًا و26 إجمالًا إلى 19 إجمالًا) | 0 | 5 | 11 | 0 | تطبيق `npm audit fix` (دون `--force`): ترقية `i18next` (`26.3.0 → 26.7.2`) و`socket.io-client` (`4.8.3 → 4.8.4`) + أدوات lint، مع نجاح `tsc -b && vite build` و`Vitest` (`76/76` ملفًا، `339/339` اختبارًا) |
| `clearinghouse-server` | **4** | 0 | 4 | 0 | 0 | جميعها عائدة لحزمة `prisma` (`6.19.x → 7.10.1` ترقية رئيسية `semver-major`) |

> **النتيجة العامة للسلامة:** **صفر (0) ثغرات `Critical`** عبر حزم التشغيل الإنتاجي كلها (`server` و`client` و`clearinghouse-server`).

---

## 2. تفصيل الثغرات المتبقية وتصنيفها العملي حسب قابلية التعرض والترقية

### أولًا — الحزم ذات الترقية الرئيسية (`semver-major` — لا تُنفّذ تلقائيًا)

| المكوّن | الحزمة الحالية → الهدف | الشدة وعدد العقد المتأثرة | تقييم التعرض الفعلي في السرايا | موجة الترقية وخطة التحقق |
|---|---|---|---|---|
| **قاعدة البيانات (`server` + `clearinghouse-server`)** | `prisma` / `@prisma/client` `6.19.3` → `7.10.1` | High (4 عقد في كل خدمة: `prisma`, `@prisma/config`, `deepmerge-ts`, `effect`) | **محدود بأوامر CLI/التهيئة**: `deepmerge-ts` و`effect` تتبعان `@prisma/config` المستخدم في `migrate` وCLI لا في استفسارات المرضى المباشرة | **الموجة DEP-W1 (مخصصة):** اختبار `prisma@7` على فرع مستقل مع مراجعة تغييرات `prisma.config.ts` و`Decimal` و`driverAdapters` وتمرير جميع الترحيلات (`89` في السرايا + `4` في المنصة) وكامل E2E |
| **مُولّد PDF (`server`)** | `puppeteer` `24.x` → `26.0.0` | High (8 عقد عبر `@puppeteer/browsers`, `chromium-bidi`, `zod`, `basic-ftp`, `extract-zip`, `get-uri`, `pac-proxy-agent`, `proxy-agent`) | **منخفض داخل الحاوية**: يستخدم لتصيير تقارير/HTML داخلية موثوقة ولا يجلب روابط خارجية عشوائية من المستخدمين | **الموجة DEP-W2:** تحديث `puppeteer@26` بالتوازي مع مطابقة إصدار `Chromium` في `Dockerfile` وفحص طباعة الفواتير والوصفات والملف التنفيذي |
| **القياس والمراقبة (`server`)** | `@opentelemetry/auto-instrumentations-node` `0.73.0` → `0.84.1` و`sdk-node` `0.215.0` → `0.302.0` | High (`auto-instrumentations-node`, `exporter-prometheus`, `sdk-node`) + Moderate (بقية حزم `otel`) | **مضبوط شبكيًا**: منفذ المقاييس الداخلي مقيّد بشبكة Docker/127.0.0.1 ولا يُكشف على الإنترنت العام | **الموجة DEP-W2:** ترقية حزمة OpenTelemetry موحدةً والتحقق من `GET /api/health/metrics` وPrometheus scraping |
| **البريد (`server`)** | `nodemailer` `8.0.5` → `10.6.3` | High (عقدة واحدة؛ سلسلة ثغرات parsing/DoS وSSRF في عناوين/مرفقات غير موثوقة) | **منخفض–متوسط**: يرسل إشعارات داخلية من إعدادات الخادم، ولا يقبل خيارات `raw` حرة من المستخدم | **الموجة DEP-W1:** ترقية `nodemailer@10` مع مراجعة التوقيعات والتأكد من تعطيل `disableFileAccess`/`disableUrlAccess` أو عدم تمرير إدخال خام |
| **الزمن الحقيقي (`server` + `client`)** | `socket.io` / `socket.io-client` (`4.8.x`) → `ws` و`engine.io-client` | High (`ws` memory exhaustion عبر pong frames غير المحدودة; تحذير `npm audit` يقترح كسرًا إلى `socket.io-client@4.2.0` غير متوافق عكسيًا) | **مضبوط عند الحافة**: Nginx يقيّد حجم الجسم والمعدل واتصالات WebSocket | **الموجة DEP-W3:** مراقبة إصدارات `socket.io` / `ws` 4.x/5.x الرسمية وعدم تطبيق خفض `socket.io-client@4.2.0` القسري |
| **عارض الأشعة (`client`)** | `cornerstone-tools` (`^6.0.10`), `cornerstone-wado-image-loader` (`^4.13.2`), `@cornerstonejs/dicom-image-loader` (`^4.15.20`) | High (`js-yaml` داخل `xmlbuilder2`) + Moderate (`@babel/runtime`, `fflate`, `@kitware/vtk.js`, `glob`, `shelljs`, `uuid`) | **محدود بالبيئة المعزولة**: العارض يقرأ دراسات DICOM الصادرة من `Orthanc` الداخلي فقط ولا يفتح أرشيفات أو ملفات YAML خارجية عشوائية | **الموجة DEP-W4:** دمج الترقية مع مسار PACS الميداني (`DICOMweb` و`OHIF` / `@cornerstonejs/*` الحديثة) |

### ثانيًا — التبعيات التي لا تملك إصلاحًا مباشرًا وتتطلب استبدالًا معماريًا

1. **طوابير الخلفية (`server`: `bull@4.16.5` + `@nestjs/bull@11.0.4` → `uuid < 11.1.1`):**
   - يوجد حاليًا تعايش بين `bullmq@5.66.5` / `@nestjs/bullmq@11.0.4` وبين `bull` القديم في `package.json`.
   - **خطة الإغلاق:** حصر المعالجات المتبقية المعتمدة على `@nestjs/bull` وترحيلها بالكامل إلى `@nestjs/bullmq` ثم إزالة `bull` و`@nestjs/bull` و`@types/bull`.
   - **ما نُفّذ في البنية السريرية:** استبدال استدعاءات `uuid` في وحدة `NPHIES` (`nphies.service.ts` و`nphies-eligibility.service.ts`) بدالة Node الأصلية `crypto.randomUUID()` في هذا المسار.
2. **استيراد/تصدير جداول البيانات (`client`: `xlsx@0.18.5` — High: Prototype Pollution & ReDoS):**
   - حزمة `SheetJS/xlsx` على سجل `npm` بلا ترقيع رسمي (`No fix available`).
   - **الاحتواء القائم حاليًا:** فرض التحقق من الامتداد والحجم الأقصى (`5 MB` و`.xlsx/.xls/.csv` فقط) قبل القراءة في [BulkImportEmployeesModal.tsx](../client/src/components/hr/BulkImportEmployeesModal.tsx) وقصر الاستخدام على شاشات الموظفين المصرّح لهم.
   - **خطة الإغلاق (`الموجة DEP-W1`):** استبدال `xlsx` بحزمة فعّالة ومصانة مثل `exceljs` أو نقل تحليل الملفات المرفوعة إلى عامل خادمي معزول (`Worker` بحد زمني وذاكرة مقيدة).

---

## 3. بوابات القبول المطلوبة قبل اعتماد أي ترقية رئيسية (`DEP01`)

1. منع تشغيل `npm audit fix --force` آليًا في أي حزمة داخل المستودع أو CI.
2. كل موجة ترقية (`DEP-W1..W4`) تتطلب: `typecheck` (0 أخطاء)، `build` للخادم والعميل، نجاح كامل وحدات Jest + Vitest، وتشغيل اختبارات التكامل المعزولة عبر `scripts/test-isolated-repair.ps1`.
3. إعادة قياس `npm audit --omit=dev --json` وإثبات عدم إدخال ثغرات `Critical` أو كسر الترحيلات (`prisma migrate diff --exit-code`).
