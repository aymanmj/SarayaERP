# دليل لوحة تحكم المورّد وإدارة الاشتراكات والتراخيص (`Saraya Vendor Control Plane v2.0.0`)

**النطاق:** البند (#3) في خارطة المرحلة التالية — إدارة عملاء السرايا الطبي وتراخيصهم عن بُعد ومراقبة إصداراتهم.

---

## 1. المعمارية الأمنية: العزل التام للمفاتيح (`Zero Private-Key Exposure`)
- تعمل لوحة المورّد من المجلد المستقل [control-plane/](../control-plane/package.json) ولها حاوية وقاعدة بيانات `SQLite` مخصصة ومستقلة عن خوادم المستشفيات عبر [docker-compose.control-plane.yml](../docker-compose.control-plane.yml).
- **المفتاح الخاص `private.key`** يبقى حصراً داخل خادمكم الإداري (ولا يُشحن أبداً داخل حاويات العملاء أو مستشفيات التشغيل).
- **خادم كل مستشفى** يمتلك فقط المفتاح العام [public.key](../server/src/licensing/public.key) ويتحقق من كل عقد ترخيص بتوقيع `RS256` وبصمة الجهاز (`SHA-256(machineId :: hospitalName)`).
- يحمل كل عقد حقل **`revocationVersion` التصاعدي** لمنع إعادة تشغيل مفاتيح أقدم (`Anti-Replay Protection`).

---

## 2. آلية الإغلاق المتدرّج ومهلة السماح (`7` أيام)

| الحالة | السلوك داخل المستشفى ([LicenseGuard](../server/src/licensing/license.guard.ts)) | الاستخدام |
| :--- | :--- | :--- |
| **`ACTIVE` (`FULL`)** | تشغيل كامل وفق الباقة (`CLINIC / HOSPITAL / ENTERPRISE`) + الإضافات (`modules[]`) | الوضع الطبيعي للاشتراك الساري |
| **مهلة السماح (`7` أيام)** | تشغيل كامل مع شريط تنبيه متكرر في الواجهة | عند انتهاء الصلاحية أو انقطاع الاتصال بخادم المورّد لمدة حتى 7 أيام |
| **`SUSPENDED` (`READ_ONLY`)** | **قراءة فقط محمية بالخادم:** تصفح الملفات الطبية متاح حفاظاً على سلامة المرضى، مع حجب كل عمليات الإضافة/التعديل/الحذف (`POST/PUT/PATCH/DELETE`) وحجب التصدير والاستيراد والطباعة (`export/import/print/pdf`) وظهور شريط علوي للـ **"مزامنة"** أو **"التفعيل"** | تأخر سداد الفاتورة أو التعليق الإداري المؤقت (أو تجاوز 7 أيام دون مزامنة مع لوحة متصلة) |
| **`REVOKED` (`HARD_LOCK`)** | **إغلاق تام:** حجب كل المسارات وتحويل المستخدمين إلى [ActivationPage.tsx](../client/src/pages/ActivationPage.tsx) مع عرض سبب الإيقاف الموقّع وزر المزامنة وإدخال المفتاح اليدوي | إلغاء العقد نهائياً، انتهاك شروط الترخيص، أو اشتباه بتلاعب |

> **ملاحظة مهمة للبيئات المعزولة بدون إنترنت (`Air-Gapped Hospitals`):**
> إذا لم يُضبط `SARAYA_LICENSE_SERVER_URL` في `.env` للمستشفى، يعمل النظام بسلاسة تامة عبر **نسخ ولصق مفتاح `RS256` يدوياً** من زر «نسخ المفتاح» في لوحتك إلى شاشة التفعيل في المستشفى دون أي محاولة اتصال خارجي.

---

## 3. تشغيل لوحة المورّد على الـ VPS (بجانب أو منفصلة على نطاق خاص مثل `licenses.alsarayatech.ly`)

```bash
# 1) أنشئ ملف بيئة للوحة المورّد (يفضّل ربط private.key / public.key نفسه المستخدم لإصدار تراخيص عملائك)
export VENDOR_ADMIN_USERNAME="saraya-owner"
export VENDOR_ADMIN_PASSWORD="<STRONG_VENDOR_PASSWORD>"
export VENDOR_SESSION_SECRET="$(openssl rand -hex 32)"

# 2) بناء وتشغيل لوحة المورّد المعزولة
docker compose -p saraya-control-plane -f docker-compose.control-plane.yml up -d --build

# 3) فحص الصحة
curl -fsS http://127.0.0.1:4100/api/health
```

### ربط خادم مستشفى بلوحة المورّد:
أضف في ملف `.env` الخاص بالمستشفى (مثل `.env.demo` أو `.env.production`):
```env
SARAYA_LICENSE_SERVER_URL=https://licenses.alsarayatech.ly
```
ثم سيتزامن المستشفى دورياً (كل `5` دقائق افتراضياً، وقابلة للضبط حتى دقيقة واحدة عبر `SARAYA_LICENSE_SYNC_INTERVAL_MS=60000`) أو فوراً عند ضغط **«مزامنة الاشتراك»**، ليُرسل بصمة إصداره (`APP_VERSION`, `RELEASE_CHANNEL`, `SCHEMA_MIGRATION_HEAD`) ويستلم أحدث عقد موقّع فوراً.
