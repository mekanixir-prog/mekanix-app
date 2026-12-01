import { NextResponse } from "next/server";
import { getAdminFromRequest, hasValidAdminCookieCsrf } from "@/lib/admin-auth";
import { getCommercialPolicy } from "@/lib/commercial-policy";
import {
  calculateCommercialPolicyPreview,
  type CommercialPolicyPreviewInput,
} from "@/lib/commercial-policy-preview";

function parseInput(value: unknown): CommercialPolicyPreviewInput {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new TypeError("ساختار ورودی پیش‌نمایش نامعتبر است");
  }
  const input = value as Record<string, unknown>;
  if (input.assetClass !== "passenger" && input.assetClass !== "heavy") {
    throw new TypeError("نوع وسیله نامعتبر است");
  }
  if (typeof input.serviceCode !== "string" || !/^[a-z][a-z0-9_]{1,39}$/.test(input.serviceCode)) {
    throw new TypeError("کد خدمت نامعتبر است");
  }
  const amount = (key: string) => {
    const candidate = input[key];
    if (typeof candidate !== "number" || !Number.isSafeInteger(candidate) || candidate < 0) {
      throw new TypeError(key + " باید عدد صحیح نامنفی به ریال باشد");
    }
    return candidate;
  };
  const laborIrr = amount("laborIrr");
  const emergencySurchargeIrr = amount("emergencySurchargeIrr");
  const laborDiscountIrr = amount("laborDiscountIrr");
  const taxableServiceBaseIrr = amount("taxableServiceBaseIrr");
  if (laborDiscountIrr > laborIrr) {
    throw new RangeError("تخفیف دستمزد نمی‌تواند از مبلغ دستمزد بیشتر باشد");
  }
  return {
    assetClass: input.assetClass,
    serviceCode: input.serviceCode,
    laborIrr,
    emergencySurchargeIrr,
    laborDiscountIrr,
    taxableServiceBaseIrr,
  };
}

function noStoreJson(body: unknown, init?: ResponseInit) {
  const headers = new Headers(init?.headers);
  headers.set("Cache-Control", "no-store");
  return NextResponse.json(body, { ...init, headers });
}

export async function POST(req: Request) {
  const session = await getAdminFromRequest(req);
  if (!session) return noStoreJson({ error: "احراز هویت مدیر الزامی است" }, { status: 401 });
  if (!hasValidAdminCookieCsrf(req)) {
    return noStoreJson({ error: "درخواست از مبدأ نامعتبر است" }, { status: 403 });
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return noStoreJson({ error: "بدنه درخواست نامعتبر است" }, { status: 400 });
  }

  let input: CommercialPolicyPreviewInput;
  try {
    if (!body || typeof body !== "object" || Array.isArray(body) || !("input" in body)) {
      throw new TypeError("ورودی محاسبه ارسال نشده است");
    }
    input = parseInput((body as { input: unknown }).input);
  } catch (error) {
    const message = error instanceof Error ? error.message : "ورودی پیش‌نمایش نامعتبر است";
    return noStoreJson({ error: message }, { status: 400 });
  }

  try {
    const policy = await getCommercialPolicy();
    const preview = calculateCommercialPolicyPreview(policy, input);
    return noStoreJson({
      ...preview,
      displayCurrency: "TOMAN",
      policyUpdatedAt: policy.updatedAt,
    }, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return noStoreJson({ error: "سیاست ذخیره‌شده معتبر نیست یا پیش‌نمایش در دسترس نیست" }, { status: 503 });
  }
}
