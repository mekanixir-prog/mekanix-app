// Cloudflare Workers supplies CF-Connecting-IP at the trusted edge.
// X-Forwarded-For and X-Real-IP are caller-controlled unless a separately
// configured proxy trust chain is enforced; do not use them for security keys.
export function getClientId(req: Request, userId?: string): string {
  if (userId) return userId;
  const cloudflareIp = req.headers.get("cf-connecting-ip")?.trim();
  return cloudflareIp || "anonymous";
}
