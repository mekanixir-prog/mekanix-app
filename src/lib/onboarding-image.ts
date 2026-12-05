const MAX_IMAGE_BYTES = 1024 * 1024;
const MAX_IMAGE_DATA_URL_LENGTH = Math.ceil(MAX_IMAGE_BYTES / 3) * 4 + 64;
const MAX_IMAGE_URL_LENGTH = 2048;

export type OnboardingImageValidation =
  | { ok: true; value: string }
  | { ok: false; error: string };

function hasImageSignature(bytes: Uint8Array, mime: string): boolean {
  if (mime === "image/png") {
    return bytes.length >= 8 && [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every((v, i) => bytes[i] === v);
  }
  if (mime === "image/jpeg") {
    return bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  }
  if (mime === "image/webp") {
    return bytes.length >= 12 &&
      String.fromCharCode(...bytes.slice(0, 4)) === "RIFF" &&
      String.fromCharCode(...bytes.slice(8, 12)) === "WEBP";
  }
  return false;
}

/**
 * Accept only small PNG/JPEG/WebP data URLs with matching file signatures,
 * or an existing HTTPS/root-relative image URL. SVG and arbitrary data URLs
 * are intentionally rejected to avoid scriptable image payloads.
 */
export function validateOnboardingImage(input: unknown): OnboardingImageValidation {
  if (input === undefined || input === null || input === "") return { ok: true, value: "" };
  if (typeof input !== "string") {
    return { ok: false, error: "فرمت تصویر نامعتبر است" };
  }

  if (input.startsWith("data:")) {
    if (input.length > MAX_IMAGE_DATA_URL_LENGTH) {
      return { ok: false, error: "حجم تصویر نباید بیشتر از ۱ مگابایت باشد" };
    }
    const match = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/]+={0,2})$/.exec(input);
    if (!match || match[2].length % 4 !== 0) {
      return { ok: false, error: "فقط تصویر PNG، JPEG یا WebP معتبر پذیرفته می‌شود" };
    }
    try {
      const binary = atob(match[2]);
      if (binary.length === 0 || binary.length > MAX_IMAGE_BYTES) {
        return { ok: false, error: "حجم تصویر باید بین ۱ بایت تا ۱ مگابایت باشد" };
      }
      const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
      if (!hasImageSignature(bytes, match[1])) {
        return { ok: false, error: "محتوای فایل با نوع تصویر اعلام‌شده مطابقت ندارد" };
      }
    } catch {
      return { ok: false, error: "داده تصویر خراب یا نامعتبر است" };
    }
    return { ok: true, value: input };
  }

  if (input.length > MAX_IMAGE_URL_LENGTH || /[\u0000-\u001f\u007f]/.test(input) || input.startsWith("//")) {
    return { ok: false, error: "نشانی تصویر نامعتبر است" };
  }
  if (input.startsWith("/")) return { ok: true, value: input };
  try {
    const url = new URL(input);
    if (url.protocol === "https:" && url.hostname) return { ok: true, value: input };
  } catch {
    // Invalid URL; return the localized validation error below.
  }
  return { ok: false, error: "نشانی تصویر باید HTTPS یا مسیر داخلی سایت باشد" };
}

export const MAX_ONBOARDING_REQUEST_BYTES = 1536 * 1024;

export async function readOnboardingJson(req: Request): Promise<
  | { ok: true; value: Record<string, unknown> }
  | { ok: false; status: 400 | 413; error: string }
> {
  const declaredLength = Number(req.headers.get("content-length") || 0);
  if (Number.isFinite(declaredLength) && declaredLength > MAX_ONBOARDING_REQUEST_BYTES) {
    return { ok: false, status: 413, error: "حجم درخواست بیش از حد مجاز است" };
  }
  const reader = req.body?.getReader();
  if (!reader) return { ok: false, status: 400, error: "بدنه درخواست خالی است" };
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_ONBOARDING_REQUEST_BYTES) {
        await reader.cancel();
        return { ok: false, status: 413, error: "حجم درخواست بیش از حد مجاز است" };
      }
      chunks.push(value);
    }
    const bytes = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    const raw = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return { ok: false, status: 400, error: "ساختار درخواست نامعتبر است" };
    }
    return { ok: true, value: parsed as Record<string, unknown> };
  } catch {
    return { ok: false, status: 400, error: "بدنه درخواست JSON معتبر نیست" };
  } finally {
    reader.releaseLock();
  }
}
