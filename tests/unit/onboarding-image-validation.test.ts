import { describe, expect, it } from "vitest";
import { readOnboardingJson, validateOnboardingImage } from "@/lib/onboarding-image";


describe("validateOnboardingImage", () => {
  it("accepts supported image signatures", () => {
    expect(validateOnboardingImage("data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB").ok).toBe(true);
    expect(validateOnboardingImage("data:image/jpeg;base64,/9j/").ok).toBe(true);
  });

  it("allows empty, internal and HTTPS image references", () => {
    expect(validateOnboardingImage("").ok).toBe(true);
    expect(validateOnboardingImage("/images/slide.webp").ok).toBe(true);
    expect(validateOnboardingImage("https://cdn.example.com/slide.webp").ok).toBe(true);
  });

  it("rejects SVG, arbitrary data URLs and malformed base64", () => {
    expect(validateOnboardingImage("data:image/svg+xml,<svg/>").ok).toBe(false);
    expect(validateOnboardingImage("data:text/html;base64,SGVsbG8=").ok).toBe(false);
    expect(validateOnboardingImage("data:image/png;base64,%%%").ok).toBe(false);
  });

  it("rejects mismatched MIME signatures", () => {
    expect(validateOnboardingImage("data:image/jpeg;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB").ok).toBe(false);
  });

  it("rejects protocol-relative and unsafe URL schemes", () => {
    expect(validateOnboardingImage("//evil.example/image.png").ok).toBe(false);
    expect(validateOnboardingImage("javascript:alert(1)").ok).toBe(false);
  });

  it("rejects a request body that exceeds the byte limit", async () => {
    const req = new Request("https://example.test/api", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ value: "x".repeat(1_600_000) }),
    });
    await expect(readOnboardingJson(req)).resolves.toMatchObject({ ok: false, status: 413 });
  });

  it("parses object JSON and rejects arrays", async () => {
    const good = new Request("https://example.test/api", { method: "POST", body: JSON.stringify({ titleFa: "عنوان" }) });
    await expect(readOnboardingJson(good)).resolves.toMatchObject({ ok: true, value: { titleFa: "عنوان" } });
    const bad = new Request("https://example.test/api", { method: "POST", body: "[]" });
    await expect(readOnboardingJson(bad)).resolves.toMatchObject({ ok: false, status: 400 });
  });
});
