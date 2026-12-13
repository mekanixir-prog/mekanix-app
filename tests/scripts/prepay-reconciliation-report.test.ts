// @vitest-environment node
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const report = readFileSync(
  new URL("../../scripts/audit-legacy-prepayments.sql", import.meta.url),
  "utf8",
);

// This file is intentionally self-contained so CI can validate the audit report without production data.\ndescribe("legacy prepayment reconciliation SQL safety contract", () => {
  const executableSql = report.replace(/--[^\n]*/g, "");

  it("contains read-only SELECT statements and no data/schema mutation", () => {
    expect(executableSql).toMatch(/\bSELECT\b/i);
    expect(executableSql).not.toMatch(
      /\b(INSERT|UPDATE|DELETE|MERGE|REPLACE|UPSERT|CREATE|ALTER|DROP|TRUNCATE|GRANT|REVOKE)\b/i,
    );
  });

  it("correlates the job marker and all four exact legacy idempotency keys", () => {
    for (const fragment of [
      "prepay:' || j.id || ':PREPAY",
      "prepay:' || j.id || ':COMMISSION",
      "prepay:' || j.id || ':LEDGER_HOLD",
      "prepay:' || j.id || ':LEDGER_COMMISSION",
      '"WalletTransaction"',
      '"WalletLedger"',
    ]) {
      expect(report).toContain(fragment);
    }
  });

  it("follows invoice payments to gateway logs without treating external referenceId as a job key", () => {
    expect(report).toContain('"Invoice"');
    expect(report).toContain('"Payment"');
    expect(report).toContain('"PaymentGatewayLog"');
    expect(report).toContain("p.gatewayLogId = g.id OR g.paymentId = p.id");
    expect(report).not.toMatch(/g\.referenceId\s*=\s*j\.id/i);
  });

  it("does not emit monetary values or direct personal identifiers", () => {
    expect(executableSql).not.toMatch(/\b(amount|grossAmount|netAmount|commissionAmount|balanceBefore|balanceAfter|mobile|cardNumber|callbackPayload|userId|phone)\b/i);
  });

  it("caps both detailed worklists and states that local evidence is not a verified receipt", () => {
    expect(report.match(/LIMIT 1000/g)).toHaveLength(2);
    expect(report).toContain("LIMIT 5000");
    expect(report).toContain("Row-level evidence inventory");
    expect(report).toContain("not independent proof of a provider receipt");
    expect(report).toContain("customer-advance liability");
    expect(report).toContain("record_family");
    expect(report).toContain("record_id");
    expect(report).toContain("PREPAY_PURPOSE_GATEWAY_ATTEMPT");
  });
});
