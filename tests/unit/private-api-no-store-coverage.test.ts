import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const PRIVATE_API_ROUTES = [
  "src/app/api/admin-panel/auth/logout/route.ts",
  "src/app/api/admin-panel/auth/me/route.ts",
  "src/app/api/admin/[resource]/[id]/route.ts",
  "src/app/api/admin/[resource]/route.ts",
  "src/app/api/auth/demo/route.ts",
  "src/app/api/auth/logout/route.ts",
  "src/app/api/care/bookings/[id]/approve-extra/route.ts",
  "src/app/api/care/bookings/[id]/extra-proposal/route.ts",
  "src/app/api/care/bookings/[id]/findings/route.ts",
  "src/app/api/care/bookings/[id]/health-report/route.ts",
  "src/app/api/care/bookings/[id]/inspection/route.ts",
  "src/app/api/care/bookings/[id]/reject-extra/route.ts",
  "src/app/api/care/bookings/[id]/route.ts",
  "src/app/api/care/bookings/[id]/timeline/route.ts",
  "src/app/api/care/bookings/status/route.ts",
  "src/app/api/care/vehicles/[id]/health/route.ts",
  "src/app/api/care/vehicles/[id]/maintenance/route.ts",
  "src/app/api/dashboard/route.ts",
  "src/app/api/gateway/initiate/route.ts",
  "src/app/api/gateway/verify/route.ts",
  "src/app/api/insurance/claim/route.ts",
  "src/app/api/insurance/claim/status/route.ts",
  "src/app/api/insurance/route.ts",
  "src/app/api/invoices/[id]/route.ts",
  "src/app/api/invoices/route.ts",
  "src/app/api/jobs/[id]/diagnosis/route.ts",
  "src/app/api/jobs/[id]/parts/route.ts",
  "src/app/api/jobs/[id]/route.ts",
  "src/app/api/jobs/[id]/status/route.ts",
  "src/app/api/jobs/route.ts",
  "src/app/api/maintenance/route.ts",
  "src/app/api/mechanic-applications/[id]/approve/route.ts",
  "src/app/api/mechanic-applications/[id]/reject/route.ts",
  "src/app/api/messages/route.ts",
  "src/app/api/notifications/[id]/route.ts",
  "src/app/api/notifications/route.ts",
  "src/app/api/payments/route.ts",
  "src/app/api/prepay/route.ts",
  "src/app/api/prepay/status/route.ts",
  "src/app/api/referral/route.ts",
  "src/app/api/reviews/route.ts",
  "src/app/api/service-requests/[id]/assign/route.ts",
  "src/app/api/service-requests/route.ts",
  "src/app/api/service-requests/status/route.ts",
  "src/app/api/services/[id]/route.ts",
  "src/app/api/services/route.ts",
  "src/app/api/support/tickets/route.ts",
  "src/app/api/technicians/[id]/availability/route.ts",
  "src/app/api/technicians/[id]/route.ts",
  "src/app/api/technicians/route.ts",
  "src/app/api/vehicles/[id]/route.ts",
  "src/app/api/vehicles/route.ts",
  "src/app/api/vip/my/route.ts",
  "src/app/api/vip/subscribe/route.ts",
  "src/app/api/wallets/route.ts",
  "src/app/api/wallets/withdraw/route.ts",
  "src/app/api/wallets/withdraw/status/route.ts"
] as const;

describe("private API no-store coverage", () => {
  it.each(PRIVATE_API_ROUTES)("%s wraps every exported route method", (route) => {
    const source = readFileSync(resolve(process.cwd(), route), "utf8");
    expect(source).toMatch(/import\s*\{[^}]*\bwithNoStore\b[^}]*\}\s*from\s*["']@\/lib\/api-helpers["']/);
    const exportedMethods = [...source.matchAll(/export const (GET|POST|PUT|PATCH|DELETE|OPTIONS|HEAD) = withNoStore\(/g)]
      .map((match) => match[1]);
    expect(exportedMethods.length).toBeGreaterThan(0);
    expect(exportedMethods.length).toBe(new Set(exportedMethods).size);
  });
});
