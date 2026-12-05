// Trust only the Cloudflare edge address in production. Forwarding headers are
// caller-controlled unless a deployment explicitly establishes a trusted proxy.
export function getClientId(req: Request, userId?: string): string {
  if (userId) return userId;

  const cloudflareIp = req.headers.get("cf-connecting-ip")?.trim();
  if (cloudflareIp) return cloudflareIp;

  if (process.env.NODE_ENV !== "production") {
    const forwarded = req.headers.get("x-forwarded-for");
    if (forwarded) {
      const entries = forwarded.split(",").map((value) => value.trim()).filter(Boolean);
      const rightMost = entries[entries.length - 1];
      if (rightMost) return rightMost;
    }
  }

  return "anonymous";
}

/** User-Agent is untrusted metadata: normalize controls and cap persisted size. */
export function getSafeUserAgent(req?: Request): string | null {
  const value = req?.headers.get("user-agent");
  if (!value) return null;
  const normalized = value.replace(/[\\u0000-\\u001f\\u007f]/g, " ").replace(/\\s+/g, " ").trim();
  return normalized ? normalized.slice(0, 256) : null;
}
