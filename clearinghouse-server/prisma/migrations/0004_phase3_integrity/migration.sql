BEGIN;

CREATE TABLE "CommunicationFile" (
  id UUID PRIMARY KEY,
  "communicationId" INTEGER NOT NULL REFERENCES "ClinicalCommunication"(id) ON DELETE CASCADE ON UPDATE CASCADE,
  "sealedContent" BYTEA NOT NULL
);
CREATE INDEX "CommunicationFile_communicationId_idx" ON "CommunicationFile" ("communicationId");

CREATE TABLE "PlatformInvoicePayment" (
  id SERIAL PRIMARY KEY,
  "invoiceId" INTEGER NOT NULL REFERENCES "PlatformBillingInvoice"(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  "paymentReference" TEXT NOT NULL,
  "paymentChannel" "SettlementChannel" NOT NULL,
  amount DECIMAL(19,3) NOT NULL CHECK (amount > 0),
  "paidAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX "PlatformInvoicePayment_invoiceId_paymentReference_key"
  ON "PlatformInvoicePayment" ("invoiceId", "paymentReference");

-- Historical partial payments are individually recorded in the transactional audit chain.
INSERT INTO "PlatformInvoicePayment" ("invoiceId","paymentReference","paymentChannel",amount,"paidAt")
SELECT "entityId", details->>'paymentReference', (details->>'paymentChannel')::"SettlementChannel",
       (details->>'paymentAmount')::numeric, "createdAt"
FROM "ChainedAuditLog"
WHERE action = 'RECORD_PLATFORM_BILLING_PAYMENT' AND "entityType" = 'PlatformBillingInvoice';
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "PlatformBillingInvoice" i WHERE i."paidAmount" <>
    (SELECT COALESCE(sum(amount),0) FROM "PlatformInvoicePayment" p WHERE p."invoiceId"=i.id)) THEN
    RAISE EXCEPTION 'Reconcile invoice payments with audit evidence before upgrading';
  END IF;
END $$;

-- Windows include both endpoints, matching claim selection in the billing service.
CREATE EXTENSION IF NOT EXISTS btree_gist;
ALTER TABLE "PlatformBillingInvoice"
  ADD CONSTRAINT "payer_invoice_period_no_overlap" EXCLUDE USING gist
  ("payerOrgId" WITH =, tsrange("periodStart","periodEnd",'[]') WITH &&)
  WHERE ("payerOrgId" IS NOT NULL AND status <> 'VOID'),
  ADD CONSTRAINT "provider_invoice_period_no_overlap" EXCLUDE USING gist
  ("providerOrgId" WITH =, tsrange("periodStart","periodEnd",'[]') WITH &&)
  WHERE ("providerOrgId" IS NOT NULL AND status <> 'VOID');
COMMIT;
