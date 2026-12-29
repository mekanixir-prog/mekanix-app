# MEKANIX — Zarinpal Sandbox Staging Runbook

## Purpose and safety boundary

This runbook enables the **Zarinpal Sandbox adapter on a production-built staging deployment** so the full payment lifecycle can be exercised before release. It does not enable Live payments.

The runtime adapter is hard-coded to:
- `https://sandbox.zarinpal.com/pg/v4/payment/request.json`
- `https://sandbox.zarinpal.com/pg/v4/payment/verify.json`
- `https://sandbox.zarinpal.com/pg/StartPay/`

There is no Live host, automatic fallback or generic-provider switch in this adapter. The Live payment provider remains disabled.

## Required staging-only environment

Set these variables only in the staging application environment:

| Variable | Required value |
|---|---|
| `NODE_ENV` | `production` (normal optimized staging build) |
| `MEKANIX_DEPLOYMENT_ENV` | `staging` |
| `MEKANIX_ZARINPAL_SANDBOX_ENABLED` | `true` |
| `PAYMENT_PROVIDER` | `zarinpal` |
| `ZARINPAL_MERCHANT_ID` | Sandbox merchant ID, stored as a secret |
| `MEKANIX_PUBLIC_BASE_URL` | Public HTTPS staging origin for callback URLs |
| `MEKANIX_FINANCIAL_OUTBOX_DISPATCH_SECRET` | Random secret of at least 32 characters |

The runtime guard permits a production build only when all staging-specific gates and the Sandbox merchant credential are present. Setting the Sandbox flag on a deployment where `MEKANIX_DEPLOYMENT_ENV=production` does **not** enable it. Development and test runtimes continue to support the local Sandbox adapter.

Never place merchant IDs, dispatch secrets or other credentials in source files, PR descriptions, logs or chat.

## Database and Worker prerequisites

1. Apply the reviewed additive financial migrations to an isolated staging database; do not run them against production.
2. Provision the minimal policy-neutral ledger chart and guard registry in staging using the reviewed script. Default mode creates suspended rows. Activation requires a separate staging approval and the explicit `MEKANIX_FINANCIAL_REGISTRY_APPROVED=true` gate with `--activate`.
3. Configure the Cloudflare staging Worker with the same dispatch secret as the application and set `APP_BASE_URL` to the bare HTTPS staging origin.
4. Verify the Worker health endpoint reports `ready: true`, `configured: true`, and `configurationError: null`.
5. Confirm the scheduled Worker can call the protected dispatch endpoint and that task/Outbox failures and dead letters are visible in observability logs.

## Required end-to-end Sandbox exercise

Use an isolated test customer and a newly issued invoice with a valid IRR snapshot. Preserve the exact application SHA and staging database snapshot.

1. Issue an invoice and confirm the `INVOICE_ISSUED_GROSS` journal is POSTED before initiating payment.
2. Initiate a Sandbox payment for the server-derived remaining amount due.
3. Complete the Sandbox checkout and allow the browser callback to reach the staging application.
4. Confirm the server-to-server verification result, PaymentAttempt and PaymentReceipt agree on order, payer, BillingCase, invoice/purpose, provider reference, integer IRR amount, evidence hash and verification timestamp.
5. Confirm the invoice receipt posting debits gateway clearing and credits customer receivables; it must not credit settlement clearing directly.
6. For a separate advance scenario, verify the receipt credits customer-advance liability and can be applied only to the same BillingCase invoice.
7. Confirm the durable source task is acknowledged only after its exact balanced POSTED journal exists.
8. Confirm gross settlement is posted once only when amount due is exactly zero and all receipt/application journals are present.
9. Confirm the Outbox consumer receipt is unique and immutable; exercise a retry after a simulated crash between receipt creation and Outbox acknowledgement.
10. Reconcile all invoice, receipt, advance, journal and clearing totals in integer IRR. Save sanitized evidence, workflow results, run IDs and database snapshot identifiers.

A Sandbox payment is not a production collection. Do not use real customer records or production databases.

## Exit criteria and shutdown

- All expected source journals are balanced and idempotent.
- No task or Outbox row remains unexpectedly `LEASED` or `DEAD`.
- Repeated callbacks do not create duplicate receipts, applications or journals.
- Gross settlement is present exactly once for fully covered invoices and absent for partially covered invoices.
- The staging reconciliation report has no unexplained IRR difference.
- After the exercise, set `MEKANIX_ZARINPAL_SANDBOX_ENABLED=false` or remove it from staging until the next approved test window.

## Production boundary

Before release, set `MEKANIX_DEPLOYMENT_ENV=production` and leave `MEKANIX_ZARINPAL_SANDBOX_ENABLED` unset/false. Do not enable a Live provider by changing a URL or reusing the Sandbox flag. A separately reviewed Live adapter, credential management, callback verification, operational monitoring and explicit owner approval are required.
