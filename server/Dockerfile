# ==========================================
# Saraya ERP - Production Dockerfile (Optimized)
# ==========================================

# ------------------------------------------
# Stage 1: Builder
# ------------------------------------------
ARG NODE_IMAGE=node:24-slim
FROM ${NODE_IMAGE} AS node-base
FROM node-base AS builder

WORKDIR /app

# تثبيت أدوات البناء
RUN apt-get update && apt-get install -y python3 make g++ && rm -rf /var/lib/apt/lists/*

# نسخ ملفات التبعيات
COPY package*.json ./
COPY prisma ./prisma/

# تثبيت الكل
RUN PUPPETEER_SKIP_DOWNLOAD=true npm ci

# نسخ السورس كود
COPY . .

# توليد Prisma Client
ENV DATABASE_URL="postgresql://dummy:dummy@localhost:5432/dummy"
RUN npx prisma generate

# البناء (رفع حد ذاكرة Node لمرحلة البناء لتفادي OOM مع مخطط Prisma الكبير)
ENV NODE_OPTIONS="--max-old-space-size=4096"
RUN npm run build:protected

# تجميع سكربت الـ Seed
RUN npx tsc prisma/seed.ts --rootDir prisma --outDir dist/prisma --module commonjs --target es2019 --esModuleInterop --skipLibCheck --moduleResolution node \
    && test -s dist/prisma/seed.js && test -s dist/prisma/seeds/seed-lab-radiology.js
RUN npx tsc prisma/seed-demo.ts --outDir dist/prisma-demo --module commonjs --target es2019 --esModuleInterop --skipLibCheck --moduleResolution node

# تجميع سكربتات الصيانة (Migration Scripts)
RUN npx tsc src/scripts/backfill-global-hashes.ts --outDir dist/scripts --module commonjs --target es2019 --esModuleInterop --skipLibCheck --moduleResolution node
RUN npx tsc src/scripts/dedup-global-patients.ts --outDir dist/scripts --module commonjs --target es2019 --esModuleInterop --skipLibCheck --moduleResolution node
RUN npx tsc src/scripts/seed-drug-dose.ts --outDir dist/scripts --module commonjs --target es2019 --esModuleInterop --skipLibCheck --moduleResolution node
RUN npx tsc src/scripts/import-terminology.ts --outDir dist/scripts --module commonjs --target es2019 --esModuleInterop --skipLibCheck --moduleResolution node
RUN npx tsc src/scripts/seed-allergy-groups.ts --outDir dist/scripts --module commonjs --target es2019 --esModuleInterop --skipLibCheck --moduleResolution node

# ------------------------------------------
# Stage 2: Production
# ------------------------------------------
FROM node-base AS production

# تثبيت Tini لإدارة العمليات (يمنع مشاكل الزومبي مع Puppeteer)
# وتثبيت الخطوط العربية (ضروري جداً للفواتير)
RUN apt-get update && apt-get install -y \
    tini \
    chromium \
    libnss3 \
    libfreetype6 \
    libharfbuzz0b \
    ca-certificates \
    fonts-freefont-ttf \
    fonts-kacst \
    fonts-noto-core \
    fonts-noto-cjk \
    curl \
    --no-install-recommends \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# إعدادات Puppeteer والبيئة
ENV PUPPETEER_SKIP_DOWNLOAD=true \
    PUPPETEER_EXECUTABLE_PATH=/usr/bin/chromium \
    NODE_ENV=production

# نسخ ملفات التعريف
COPY package*.json ./

# تعديل أمر الـ seed
RUN sed -i 's/"ts-node prisma\/seed.ts"/"node dist\/prisma\/seed.js"/g' package.json

# تثبيت تبعيات الإنتاج فقط مع تثبيت Prisma CLI المطابق لنسخة المشروع للعمل دون إنترنت
RUN npm ci --omit=dev && npm install --no-save --no-audit --no-fund prisma@6.19.3

# ========= طبقات نادرة التغيير (Prisma + مفاتيح + سكربتات) =========
# نسخ Prisma schema + توليد Client (تتغير فقط لو تغير schema.prisma)
COPY --from=builder /app/prisma ./prisma
ENV DATABASE_URL="postgresql://dummy:dummy@localhost:5432/dummy"
RUN ./node_modules/.bin/prisma generate

# نسخ المفتاح العام والسكربتات (نادرة التغيير)
COPY --from=builder /app/src/licensing/public.key ./public.key
COPY --from=builder /app/src/licensing/public.key ./dist/licensing/public.key
COPY --chmod=755 docker-entrypoint.sh /app/docker-entrypoint.sh
RUN sed -i 's/\r$//' /app/docker-entrypoint.sh
COPY --from=builder /app/scripts ./scripts

# ========= طبقة كثيرة التغيير (كود التطبيق) — الأخيرة دائماً! =========
ARG APP_VERSION=2.0.1-rc.2
ARG SARAYA_RELEASE_CHANNEL=canary
ARG SARAYA_GIT_SHA=unknown
ARG SARAYA_BUILD_DATE=unknown
ENV APP_VERSION=${APP_VERSION} \
    SARAYA_RELEASE_CHANNEL=${SARAYA_RELEASE_CHANNEL} \
    SARAYA_GIT_SHA=${SARAYA_GIT_SHA} \
    SARAYA_BUILD_DATE=${SARAYA_BUILD_DATE}
COPY --from=builder /app/dist ./dist

# سكربتات الصيانة (backfill, migration, etc.)
COPY --from=builder /app/dist/scripts ./dist/scripts

# ✅ ضبط الصلاحيات للمستخدم node (غير الروت)
RUN chown node:node /app

# التحويل للمستخدم الآمن
USER node

EXPOSE 3000

# استخدام Tini كـ Entrypoint
ENTRYPOINT ["/usr/bin/tini", "--"]

# تشغيل السكربت الخاص بك
CMD ["/app/docker-entrypoint.sh"]
