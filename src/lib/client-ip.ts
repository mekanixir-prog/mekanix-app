// Cloudflare Workers supplies CF-Connecting-IP at the trusted edge.
// In production, caller-controlled forwarding headers are never accepted as
// security identities. A local-only fallback keeps development rate limits
// useful behind localhost reverse proxies without weakening production.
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

/**
 * User-Agent is caller-controlled metadata, not an identity or trusted label.
 * Normalize control/whitespace characters and cap its persisted size so it
 * cannot inject multiline audit/session metadata or create oversized records.
 */
export function getSafeUserAgent(req?: Request): string | null {
  const value = req?.headers.get("user-agent");
  if (!value) return null;
  const normalized = value.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim();
  return normalized ? normalized.slice(0, 256) : null;
}
