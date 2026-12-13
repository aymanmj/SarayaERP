# تقرير جاهزية الأمن والخصوصية والبيئة للمؤسسة الطبية الأولى — المرحلة 24 (2026-12-13)

- **المسار:** المسار A (إطلاق مستشفى فعلي أول ضمن أعلى معايير السلامة والأمن التشغيلية).
- **المرجع التنظيمي:** يتوافق التحصين المنفّذ مع ضوابط العزل وتقليل سطح الهجوم ومسار التدقيق ومقاومة العبث وفق ممارسات **OWASP ASVS / ISO 27001 / HIPAA Technical Safeguards**.
- **التمييز المنهجي:** يفصل هذا التقرير صراحةً بين **الضوابط البرمجية والتكوينية المنفّذة والمختبرة آليًا** وبين **الضوابط التشغيلية والبشرية التي يلزم استكمالها على الخادم المستهدف عند التأسيس الفعلي للمستشفى (Cutover)**.

---

## أولًا — التحصينات البرمجية والتكوينية المنفّذة في المرحلة 24

| المجال | التحصين المنفّذ | الملف المرجعي |
|---|---|---|
| نظافة Git والأسرار | إخراج `admin-tools/activation.json` من تتبع Git مع الإبقاء على النسخة المحلية ضمن مجلد `admin-tools/` المتجاهَل في `.gitignore`. | [.gitignore](../.gitignore) |
| سياسة CSP الصارمة (الواجهة) | نقل سكربت تهيئة السمة المضمن إلى ملف خارجي `/theme-init.js` مع منع تخزينه مؤقتًا، وإزالة وسم `<meta http-equiv="Content-Security-Policy">` المتراخي الذي كان يسمح بـ`'unsafe-inline'` و`'unsafe-eval'` و`localhost`. | [index.html](../client/index.html) · [theme-init.js](../client/public/theme-init.js) · [nginx.conf (العميل)](../client/nginx.conf) |
| ترويسات Nginx وبيئة الديمو | تشديد `nginx.demo.conf` بإضافة `Content-Security-Policy` الصارم (`script-src 'self'`) و`Permissions-Policy` (بما فيها كتل SW و`/assets/`) وحصر `/api/metrics` بالشبكة الداخلية ومنع الملفات المخفية `location ~ /\.`، وتفعيل `ENABLE_STRICT_CSP:-true` افتراضيًا في `docker-compose.demo.yml`. | [nginx.demo.conf](../production/nginx/nginx.demo.conf) · [docker-compose.demo.yml](../docker-compose.demo.yml) |
| حافة المقاصة الوطنية NCHIC | إضافة `server_tokens off;` وترويسات الحماية القياسية (`X-Frame-Options` و`X-Content-Type-Options` و`Referrer-Policy` و`Permissions-Policy` و`X-Permitted-Cross-Domain-Policies`) مع الحفاظ على `Retry-After` وترويسات `mTLS` وحجب الملفات المخفية. | [clearinghouse-nginx.conf](../docker/clearinghouse-nginx.conf) |
| تدقيق تجاوز الطوارئ Break-Glass | تحويل تسجيل `SECURITY_BREAK_GLASS` في `ClinicalABACGuard` من `auditService.log` إلى `auditService.logCritical` الفاشل مغلقًا (Fail-Closed)، بحيث يُمنع الوصول الاستثنائي لملف المريض إذا تعذر حفظ سجل التدقيق المتسلسل. | [clinical-abac.guard.ts](../server/src/auth/guards/clinical-abac.guard.ts) |
| إبطال الجلسات عند التعطيل | توسيع استدعاء `invalidateStaffSessions` في `UsersService.update` ليشمل `isActive === false` إضافةً إلى تغيير كلمة المرور، مع إبطال فوري لجلسات `StaffSession` ورموز `RefreshToken` ورفع `authVersion`. | [users.service.ts](../server/src/users/users.service.ts) |
| دقة تدقيق المصادقة الحرجة | إضافة `@Sensitive(...)` الصريح لمسارات `mfa/setup` و`mfa/enable` و`mfa/disable` و`logout-all` لتسجيل أحداث `AUTH_MFA_SETUP` و`AUTH_MFA_ENABLE` و`AUTH_MFA_DISABLE` و`AUTH_LOGOUT_ALL` بدل الحدث العام `CREATE_ENTITY`. | [auth.controller.ts](../server/src/auth/auth.controller.ts) |
| تنقية أخطاء قاعدة البيانات بالإنتاج | حجب أسماء حقول التكرار في `Prisma P2002` ورموز Prisma الداخلية في استجابات HTTP عند `NODE_ENV=production` مع إبقاء تسجيل التفاصيل داخليًا في سجلات الخادم. | [http-exception.filter.ts](../server/src/common/filters/http-exception.filter.ts) |
| حواجز ما قبل الإطلاق والبدء | تشديد `production-preflight.cjs` و`StartupSecurityValidator` لرفض إعادة استخدام الأسرار الحرجة، ومنع `DISABLE_THROTTLER=true` و`RUN_DEMO_SEED=true` و`ENABLE_DIAGNOSTIC_ENDPOINTS=true` و`ENABLE_STRICT_CSP=false` و`COOKIE_SECURE=false` (إلا مع `OFFLINE_LAN_HTTP_MODE=true` بتحذير)، وإصدار تنبيه عند غياب `VAULT_CACERT` مع `https://`. | [production-preflight.cjs](../scripts/production-preflight.cjs) · [startup-security.validator.ts](../server/src/common/security/startup-security.validator.ts) |
| احتواء استيراد الجداول ومراجعة السكربتات | تحصين `parseEmployeesExcelRows` بإنشاء صف عديم النموذج الأولي (`Object.create(null)`) وتصفية مفاتيح تلوث النموذج الأولي (`__proto__`/`constructor`/`prototype`) وتطبيق حد `5000` صفًا، والتحقق من خلو `client/src` من `eval(` و`new Function(` (مع توثيق وجود وسم `<script dangerouslySetInnerHTML>` قديم للطباعة التلقائية في [InvoicePrintCleanPage.tsx](../client/src/pages/InvoicePrintCleanPage.tsx#L553-L564) ليُستبدل بـ`useEffect` في المرحلة 26). | [hrExport.ts](../client/src/utils/hrExport.ts) · [hrExport.test.ts](../client/src/utils/hrExport.test.ts) |

---

## ثانيًا — نتائج تدقيق الاعتماديات الحي (`npm audit --omit=dev`)

| التطبيق | قبل المرحلة 24 | بعد المرحلة 24 | الإجراء المنفّذ والملاحظات |
|---|---|---|---|
| `server` | `53` (`0` حرجة، `20` عالية، `33` متوسطة) | `50` (`0` حرجة، `20` عالية، `30` متوسطة) | إزالة الحزم غير المستخدمة `bull` و`@nestjs/bull` و`@types/bull` (تصفير استيرادها 0 في `src`/`test` والتخلص من استشارة `uuid` المتوسطة) + ترقية `ws` ضمن `socket.io` إلى `8.23.2`. المتبقي: ترقيات رئيسية كاسرة مؤجلة (`prisma@7`, `puppeteer@26`, `nodemailer@10`, `@opentelemetry` majors). |
| `client` | `16` (`0` حرجة، `5` عالية، `11` متوسطة) | `16` (`0` حرجة، `5` عالية، `11` متوسطة) | لا ترقية غير كاسرة دون كسر التوافق؛ `xlsx@0.18.5` محتوًى بفحص الامتداد (`.xlsx/.xls/.csv`) وحد الحجم (`5 MB`) وحد الصفوف (`5000`) وتصفية مفاتيح التلوث الأولي قبل الاستبدال المخطط بـ`exceljs`. |
| `clearinghouse-server` | `4` (`0` حرجة، `4` عالية، `0` متوسطة) | `4` (`0` حرجة، `4` عالية، `0` متوسطة) | كلها محصورة في مسار `prisma@6 -> 7` (أداة CLI/ترحيلات رئيسية مؤجلة). |
| `clearinghouse-client` | `0` (`0` حرجة، `0` عالية، `0` متوسطة) | `0` (`0` حرجة، `0` عالية، `0` متوسطة) | نظيف بالكامل. |

---

## ثالثًا — مصفوفة التحقق المنفّذة فعليًا بعد آخر تعديل

### 1. الفحوص الساكنة والبناء وجودة الكود
- **عزل المستأجرين وحراس المتحكمات (`node scripts/verify-tenant-isolation.js`):** اجتاز فحص `118` متحكم NestJS بنجاح (`exit 0`).
- **فحص جاهزية الإنتاج (`node scripts/production-preflight.cjs`):** اجتاز (`0` أخطاء؛ تحذير استشاري واحد معتاد حول تفعيل TLS في ملف Vault المحلي عند النشر الفعلي).
- **تزامن الإصدار ورأس الترحيلات (`node scripts/check-version-sync.cjs`):** اجتاز `11/11` مصدرًا ورأس الترحيل `20261213030000_claim_batch_system_adjudicator`.
- **فحص ESLint للملفات المعدّلة/المضافة في الخادم (10 ملفات):** `0` أخطاء و`0` تحذيرات.
- **مقارنة خط أساس Lint (`npm run lint:ci`):** `819` ملفًا، `448` خطأً سابقًا و`324` تحذيرًا دون أي خطأ جديد (دون رفع خط الأساس).
- **فحص الأنواع وبناء الخادم (`tsc --noEmit` و`nest build`):** نجاح تام (`0` أخطاء).
- **بناء الواجهة والتحقق من خلو HTML الإنتاجي (`npm run build`):** نجاح `tsc -b && vite build` (`4224` وحدة)، والتحقق من وجود `dist/theme-init.js` وخلو `dist/index.html` من أي `<script>` مضمن أو `<meta http-equiv="Content-Security-Policy">`.
- **بناء خادم المنصة الوطنية (`clearinghouse-server` `nest build`):** نجاح تام.

### 2. اختبارات الوحدة (Unit Tests)
- **وحدات الأمن والمصادقة والتشفير والمرشحات في الخادم (`jest` عبر `src/common/security/` و`encryption/` و`filters/` و`auth/` و`users/`):** نجحت **`17/17` مجموعة (`134/134` اختبارًا، `0` متخطى)** خلال `10.332 s`.
- **وحدات الواجهة (`vitest run`):** نجح **`88/88` ملف اختبار (`387/387` اختبارًا، `0` متخطى)** خلال `46.49 s`.

### 3. اختبارات التكامل الأمنية المعزولة على PostgreSQL وRedis (`scripts/test-isolated-repair.ps1` بالتتابع)
1. `test/e2e/sec03-security-isolation-matrix.e2e-spec.ts` — **1/1 ناجح** (`14.186 s`): عزل المستأجرين `404`، ومنع قارئ الصلاحيات بـ`403`، والتدقيق الذري المتسلسل.
2. `test/e2e/identity-rate-limit.e2e-spec.ts` — **3/3 ناجح** (`12.759 s`): حد المحاولات الموزّع عبر Redis وتحديد NAT المشترك للمستشفى مع `Retry-After`.
3. `test/e2e/staff-session-rotation.e2e-spec.ts` — **9/9 ناجح** (`24.893 s`): تدوير رموز التحديث، وكشف إعادة الاستخدام، وإلغاء الأجهزة الأخرى، و`AUTH_LOGOUT_ALL`، وفصل WebSocket عند تغير الفرع/الإلغاء.
4. `test/e2e/sec05-av-attachment-scanning.e2e-spec.ts` — **1/1 ناجح** (`8.889 s`): رفض مرفقات EICAR برمز `422` وتسجيل `SECURITY_MALWARE_BLOCKED` دون الكتابة على القرص.
5. `test/e2e/production-bootstrap.e2e-spec.ts` — **1/1 ناجح** (`8.896 s`): إلزام كلمة مرور التأسيس الأولى ورفض الإقلاع دونها مع حفظ الحساب المعدّل.
- **الإجمالي:** **`5/5` مجموعات أمنية معزولة (`15/15` اختبارًا ناجحًا، `0` فشل، `0` متخطى)**.

---

## رابعًا — متطلبات الموقع والتنفيذ البشري عند التأسيس الفعلي للمستشفى (Cutover Controls)

لا تكتمل المرحلة 24 تشغيليًا إلا بتنفيذ وتوثيق هذه البنود على بيئة المستشفى المستهدف وقت الإطلاق:
1. **توليد أسرار إنتاجية مستقلة بالكامل:** توليد قيم عشوائية طويلة ومستقلة لكل من `JWT_SECRET` و`ENCRYPTION_KEY` و`ENCRYPTION_SALT` و`POSTGRES_PASSWORD` و`REDIS_PASSWORD` و`VAULT_TOKEN` و`GRAFANA_PASSWORD`، واجتياز `node scripts/production-preflight.cjs --env-file .env` بصفر أخطاء.
2. **تفعيل TLS بين الخادم وHashiCorp Vault:** إعداد شهادة TLS داخلية لـVault وتعيين `VAULT_ADDR=https://...` و`VAULT_CACERT=...` مع نقل أسرار JWT وتدقيق تدوير مفاتيح `VaultService` (`ENCRYPTION_KEY_ID` عند الحاجة).
3. **إلزام المصادقة متعددة العوامل (MFA) لحسابات الإدارة والحسابات الحساسة:** تفعيل TOTP فعليًا لحساب `ADMIN` ومسؤولي الصيدلية والمالية وبنك الدم فور التأسيس الأولي عبر `/auth/mfa/setup` و`/auth/mfa/enable`.
4. **تقييد الشبكة والوصول البعيد:** تفعيل جدار الحماية، وحصر `/portainer/` و`/api/metrics` و`/api/health/detailed` و`/iclock/` بالشبكة المحلية/VPN (Tailscale) فقط، وتأمين النفاذ الخارجي عبر Cloudflare Tunnel + سياسات الوصول (أو PKI المستشفى الداخلية).
5. **تزامن قاعدة تواقيع ClamAV:** التحقق من تحديث قواعد `saraya_clamav` (أو تغذيتها بمرآة محلية للمستشفيات المعزولة) مع `AV_SCANNER_MODE=clamd`.
6. **اختبار اختراق / مسح ديناميكي مستقل (DAST / Pentest):** يُطلب قبل إتاحة أي وصول عبر الإنترنت العام؛ ومراجعة خيار الحذف الدوري/الأرشفة للملفات والسجلات وفق السياسة القانونية للمستشفى.
