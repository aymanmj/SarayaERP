BEGIN;
-- Never infer the ledger account of an old statement from a free-text bank name.
CREATE UNIQUE INDEX "BankAccount_hospitalId_id_accountId_key"
  ON "BankAccount" ("hospitalId", id, "accountId");
ALTER TABLE "BankStatementLine"
  ADD COLUMN "bankAccountId" INTEGER NOT NULL,
  ADD COLUMN "ledgerAccountId" INTEGER NOT NULL,
  ADD CONSTRAINT "BankStatementLine_hospitalId_bankAccountId_ledgerAccountId_fkey"
    FOREIGN KEY ("hospitalId","bankAccountId","ledgerAccountId")
    REFERENCES "BankAccount" ("hospitalId",id,"accountId") ON DELETE RESTRICT ON UPDATE RESTRICT;
DROP INDEX "BankStatementLine_hospitalId_direction_bankReference_key";
CREATE UNIQUE INDEX "BankStatementLine_bankAccountId_direction_bankReference_key"
  ON "BankStatementLine" ("bankAccountId",direction,"bankReference");
CREATE INDEX "BankStatementLine_hospitalId_importRequestKey_idx"
  ON "BankStatementLine" ("hospitalId","importRequestKey");

CREATE FUNCTION guard_clearing_statement_account() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE posted NUMERIC;
BEGIN
  IF TG_OP = 'UPDATE' AND (NEW."bankAccountId",NEW."ledgerAccountId")
     IS DISTINCT FROM (OLD."bankAccountId",OLD."ledgerAccountId") THEN
    RAISE EXCEPTION 'Statement account is immutable' USING ERRCODE='23514';
  END IF;
  PERFORM 1 FROM "BankAccount" b
    JOIN "Account" a ON a.id=b."accountId" AND a."hospitalId"=b."hospitalId"
    JOIN "Currency" c ON c.id=b."currencyId" AND c."hospitalId"=b."hospitalId"
    WHERE b.id=NEW."bankAccountId" AND b."hospitalId"=NEW."hospitalId"
      AND b."accountId"=NEW."ledgerAccountId" AND b."accountNumber"=NEW."accountNumber"
      AND b."isActive" AND a."isActive" AND a.type='ASSET'
      AND c."isActive" AND c.code='LYD' AND c."decimalPlaces"=3
    FOR SHARE OF b,a,c;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Invalid clearing bank account' USING ERRCODE='23514';
  END IF;
  IF NEW.status = 'MATCHED' THEN
    -- Ordinary ERA receipts debit the bank separately. A net remittance
    -- debits the bank once in the withheld fee settlement instead.
    SELECT sum(CASE WHEN NEW.direction='CREDIT' THEN l.debit-l.credit ELSE l.credit-l.debit END)
      INTO posted FROM "AccountingEntryLine" l JOIN "AccountingEntry" e ON e.id=l."entryId"
      WHERE e."hospitalId"=NEW."hospitalId" AND l."accountId"=NEW."ledgerAccountId"
        AND (
          e.id IN (SELECT "postingEntryId" FROM "ClaimReceiptRefund" WHERE id=NEW."matchedRefundId")
          OR e.id IN (SELECT "settlementEntryId" FROM "GatewayClearingFeeEntry"
            WHERE id=NEW."matchedFeeEntryId" OR ("eraTransactionId"=NEW."matchedEraId" AND "settlementRequestKey" LIKE 'withheld:%'))
          OR e."postingKey" IN (SELECT concat('claim-receipt:',NEW."hospitalId",':',i."receiptId")
            FROM "ERALineItem" i WHERE i."eraId"=NEW."matchedEraId" AND i."receiptId" IS NOT NULL)
        );
    IF posted IS DISTINCT FROM NEW.amount THEN
      RAISE EXCEPTION 'Bank match differs from posted ledger balance' USING ERRCODE='23514';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER clearing_statement_account_guard BEFORE INSERT OR UPDATE ON "BankStatementLine"
  FOR EACH ROW EXECUTE FUNCTION guard_clearing_statement_account();
COMMIT;
