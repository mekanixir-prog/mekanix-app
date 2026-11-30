// Resolve the client identity from headers supplied by the trusted edge/proxy.
// Cloudflare overwrites CF-Connecting-IP with the actual visitor address.
// Never prefer the first X-Forwarded-For entry: clients can supply a forged
// prefix and proxies append their observed address later in the chain.
export function getClientId(req: Request, userId?: string): string {
  if (userId) return userId;

  const cloudflareIp = req.headers.get("cf-connecting-ip")?.trim();
  if (cloudflareIp) return cloudflareIp;

  // For non-Cloudflare reverse proxies, use the right-most forwarded hop,
  // which is appended by the closest proxy in the configured chain.
  const forwarded = req.headers.get("x-forwarded-for");
  if (forwarded) {
    const entries = forwarded.split(",").map((value) => value.trim()).filter(Boolean);
    const rightMost = entries[entries.length - 1];
    if (rightMost) return rightMost;
  }

  return "anonymous";
}
