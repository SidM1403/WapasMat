const buckets = new Map<string, number[]>();

export function checkIpRateLimit(
  ip: string,
  limitPerMin = 60,
  nowMs: number = Date.now(),
): { allowed: boolean; retryAfterSec: number } {
  const cutoff = nowMs - 60_000;
  const existing = (buckets.get(ip) ?? []).filter((t) => t > cutoff);
  if (existing.length >= limitPerMin) {
    const oldest = existing[0] ?? nowMs;
    const retryAfterSec = Math.max(1, Math.ceil((oldest + 60_000 - nowMs) / 1000));
    buckets.set(ip, existing);
    return { allowed: false, retryAfterSec };
  }
  existing.push(nowMs);
  buckets.set(ip, existing);
  return { allowed: true, retryAfterSec: 0 };
}

export function extractClientIp(headers: Headers): string {
  const forwarded = headers.get("x-forwarded-for");
  if (forwarded) {
    const first = forwarded.split(",")[0]?.trim();
    if (first) return first;
  }
  return headers.get("x-real-ip")?.trim() || "unknown";
}
