# دليل بروفة نفق Cloudflare (QUIC + PQC) وتدوير مفاتيح التشفير (`AES-256-GCM`)

## 1. بروفة نفق `QUIC / PQC` المعزولة على الـ VPS

> **القاعدة المعتمدة والوضع الحالي:** بعد نجاح البروفة الحيّة المعزولة على خادم `vmi3800219` بتاريخ `2026-12-06` (`UDP:7844` إلى `region1.v2.argotunnel.com`، تسجيل `protocol=quic`، استجابة `HTTP 200` على `https://pqc-demo.alsarayatech.ly/api/health/ready`، والتفكيك التلقائي للحاوية المؤقتة)، تم التحوّل إلى `--protocol quic --post-quantum` في [docker-compose.demo.yml](../docker-compose.demo.yml) و[docker-compose.clearinghouse.vps.yml](../docker-compose.clearinghouse.vps.yml). أما ملف الإنتاج الموقعي [docker-compose.production.yml](../docker-compose.production.yml) فيبقى على `http2` لحين إجراء البروفة المعزولة على جدار الحماية داخل كل مستشفى.

### المتطلبات المسبقة
1. إنشاء **نفق اختبار منفصل** في لوحة `Cloudflare Zero Trust` يوجّه اسمًا فرعيًا تجريبيًا (مثل `pqc-demo.alsarayatech.ly`) إلى `http://nginx:80` على شبكة `saraya-demo_demo_tunnel_net`.
2. التأكد من سماح الجدار الناري للخادم (`ufw` أو قواعد مزوّد الـ VPS) بحركة **`UDP:7844` الصادرة**.
3. تجهيز بيانات اصطناعية فقط، وعدم تمرير أي أسرار أو رموز نفق إلى مستودع Git.

### التنفيذ على الـ VPS
```bash
cd /opt/saraya-demo
PQC_REHEARSAL_TUNNEL_TOKEN="<rehearsal-token>" \
PQC_REHEARSAL_HOST="pqc-demo.alsarayatech.ly" \
bash scripts/rehearse-pqc-tunnel.sh
```

### معايير النجاح والتراجع
- **معيار النجاح:**
  1. تسجيل اتصال `cloudflared` في السجلات بوضوح على `protocol=quic` (`Registered tunnel connection`).
  2. نجاح فحص `https://<PQC_REHEARSAL_HOST>/api/health/ready` برمز `200` وزمن استجابة مستقر.
  3. نظافة إيقاف الحاوية التجريبية تلقائيًا عبر `trap cleanup EXIT` في [rehearse-pqc-tunnel.sh](../scripts/rehearse-pqc-tunnel.sh) دون أي أثر على `saraya_demo_tunnel`.
- **الرجوع عند التعثر:** يتوقف السكربت تلقائيًا ويفكّ الحاوية التجريبية دون أن تتأثر جلسات المستخدمين على `http2`.

---

## 2. تشديد تشفير الحقول وتدوير المفاتيح (`EncryptionService`)

تمت ترقية [encryption.service.ts](../server/src/common/encryption/encryption.service.ts) بالتحديثات الآتية:
- **مظروف تشفير مُصدَّر (`enc:v2:<keyId>:<iv12B>:<tag16B>:<cipherHex>`):**
  - متجه ابتدائي `IV` بطول `12` بايت (`96-bit`) وفق `NIST SP 800-38D` ووسم مصادقة `16` بايت.
  - ربط معرّف المفتاح `keyId` داخل **البيانات الموثّقة الإضافية (`AAD: v2:<keyId>`)** لمنع تبديل المفتاح أو التلاعب بالمظروف.
- **الرفض الصارم للبيانات التالفة (`Fail-Closed`):**
  - أي تعديل في النص المشفر أو `AuthTag` أو `keyId` أو اقتطاع للمظروف يرمي خطأ `ENCRYPTED_PAYLOAD_CORRUPTED_OR_KEY_MISMATCH` بدل إعادة النص المشفر بصمت.
  - يرفض الموصّل البدء في الإنتاج إذا كان `ENCRYPTION_KEY` أو `ENCRYPTION_SALT` مفقودًا أو مطابقًا للقيمة الافتراضية التطويرية.
- **حلقة المفاتيح وتدويرها (`Keyring Rotation`):**
  - المفتاح النشط يُحدَّد عبر `ENCRYPTION_KEY_ID` (افتراضيًا `k1`).
  - المفاتيح السابقة تُمرَّر عبر `ENCRYPTION_PREVIOUS_KEYS` بصيغة JSON مثل:
    `[{"id":"k1","key":"<old-key>","salt":"<optional-old-salt>"}]`
  - تتيح دوال `needsReEncryption` و`reEncrypt` ترقية السجلات القديمة (`v1` أو `k1`) تدريجيًا إلى المفتاح النشط (`k2`)، مع بقاء فك تشفير النسخ الاحتياطية القديمة متاحًا طالما مفتاحها ضمن الحلقة، وفشله الواضح عند حذف المفتاح من الحلقة.
