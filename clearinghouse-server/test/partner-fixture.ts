// Child process of the hospital's isolated partner test. No public listener.
import { NestFactory } from "@nestjs/core";
import { ValidationPipe } from "@nestjs/common";
import { randomUUID } from "node:crypto";
import { AppModule } from "../src/app.module";
import { configureCommunicationBody } from "../src/common/communication-body";
import { sha256Hex } from "../src/common/utils/crypto.util";
import { Money } from "../src/common/utils/money.util";
import { OutboxService } from "../src/outbox/outbox.service";
import { PrismaService } from "../src/prisma/prisma.service";

async function start() {
  const url = new URL(process.env.DATABASE_URL!);
  const webhookUrl = process.env.TEST_CALLBACK!;
  if (
    !process.send ||
    process.env.NODE_ENV !== "test" ||
    url.host !== "127.0.0.1:15432" ||
    !/^\/saraya_partner_[a-f0-9]{16}_test$/.test(url.pathname) ||
    !/^http:\/\/127\.0\.0\.1:\d+\/webhooks\/clearinghouse\/inbound$/.test(
      webhookUrl,
    )
  ) {
    throw new Error("Expected isolated partner harness");
  }
  const app = await NestFactory.create(AppModule, { logger: ["error"] });
  configureCommunicationBody(app);
  app.setGlobalPrefix("api/v1");
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      transform: true,
      forbidNonWhitelisted: true,
    }),
  );
  await app.init();
  const db = app.get(PrismaService);
  if (process.env.TEST_RESUME !== "true") {
    const provider = await db.providerOrganization.create({
      data: {
        code: process.env.TEST_PROVIDER!,
        nameAr: "منشأة اختبار",
        nameEn: "Test Provider",
        hisVendor: "SARAYA_ERP",
        licenseNumber: "TEST-PROVIDER",
        webhookUrl,
      },
    });
    const payer = await db.payerOrganization.create({
      data: {
        code: process.env.TEST_PAYER!,
        nameAr: "ضامن اختبار",
        nameEn: "Test Payer",
        payerType: "PUBLIC_FUND",
        licenseNumber: "TEST-PAYER",
      },
    });
    const dates = {
      effectiveFrom: new Date("2020-01-01"),
      effectiveTo: new Date("2099-12-31"),
    };
    await db.networkContract.create({
      data: {
        providerOrgId: provider.id,
        payerOrgId: payer.id,
        contractCode: "TEST-CONTRACT",
        clearingFeeRate: Money.toRateDbString("0.015000"),
        defaultCopayRate: Money.toRateDbString("0"),
        ...dates,
      },
    });
    await db.nationalBeneficiaryPolicy.create({
      data: {
        payerOrgId: payer.id,
        nationalId: "119900112233",
        globalPatientId: process.env.TEST_PATIENT!,
        memberNumber: process.env.TEST_MEMBER!,
        policyNumber: process.env.TEST_POLICY!,
        planCode: "TEST",
        beneficiaryName: "مستفيد اختبار",
        annualLimit: Money.toDbString("500.000"),
        ledger: { create: {} },
        ...dates,
      },
    });
    const clientSecretHash = sha256Hex(process.env.TEST_SECRET!);
    await db.integrationClient.createMany({
      data: [
        {
          actorType: "PROVIDER",
          providerOrgId: provider.id,
          clientId: process.env.TEST_PROVIDER!,
          clientSecretHash,
          hmacSigningSecret: process.env.TEST_SIGNING!,
          allowedScopes: "Eligibility.read PreAuth.write ClaimBatch.write",
        },
        {
          actorType: "PAYER",
          payerOrgId: payer.id,
          clientId: payer.code,
          clientSecretHash: sha256Hex(process.env.TEST_PAYER_SECRET!),
          hmacSigningSecret: randomUUID(),
          allowedScopes: "PreAuth.decide ClaimBatch.adjudicate",
        },
      ],
    });
  }
  await app.listen(Number(process.env.TEST_PORT ?? 0), "127.0.0.1");
  const outbox = app.get(OutboxService);
  process.on("message", async (message) => {
    if (
      message !== "dispatch" &&
      message !== "observe" &&
      message !== "start" &&
      message !== "stop"
    )
      return;
    try {
      if (message === "stop") outbox.onModuleDestroy();
      if (message === "start") {
        process.env.OUTBOX_WORKER_ENABLED = "true";
        outbox.onModuleInit();
      }
      const result =
        message === "dispatch"
          ? await outbox.dispatchDueDeliveries({
              baseRetryDelayMs: 0,
            })
          : {};
      const rows = await db.outboxDelivery.findMany({
        where: { targetActorType: "PROVIDER" },
        select: {
          eventType: true,
          deliveryId: true,
          lastHttpStatus: true,
          attemptCount: true,
          status: true,
        },
        orderBy: { id: "asc" },
      });
      process.send?.({ ...result, rows });
    } catch {
      process.exitCode = 1;
      process.disconnect();
    }
  });
  process.on("disconnect", () => void app.close());
  process.send({ url: (await app.getUrl()) + "/api/v1" });
}
void start().catch((e: Error) => {
  console.error(
    e.name,
    "partner fixture failed",
    e.stack?.split("\n").filter((l) => l.includes("partner-fixture.ts")),
  );
  process.exit(1);
});
