import crypto from "crypto";

const DEFAULT_ALLOWED_ORIGINS = [
  "https://sistema.preciosaldia.com",
  "https://app.preciosaldia.com",
  "https://preciosaldia.com",
  "https://www.preciosaldia.com",
];

function getRequestHost(req?: Request): string | null {
  if (!req) return null;
  const raw = req.headers.get("x-forwarded-host") || req.headers.get("host");
  if (!raw) return null;
  return raw.split(",")[0].trim().toLowerCase() || null;
}

function isAllowedOrigin(origin: string | null, req?: Request): boolean {
  if (!origin) return false;
  if (DEFAULT_ALLOWED_ORIGINS.includes(origin)) return true;

  const extra = (process.env.ALLOWED_ORIGINS || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  if (extra.includes(origin)) return true;

  try {
    const u = new URL(origin);
    if (u.protocol !== "http:" && u.protocol !== "https:") return false;
    if (u.hostname === "localhost" || u.hostname === "127.0.0.1") {
      return true;
    }
    const reqHost = getRequestHost(req);
    if (reqHost && u.host.toLowerCase() === reqHost) {
      return true;
    }
  } catch {
    return false;
  }
  return false;
}

export function getCorsHeaders(
  req: Request,
  methods: string,
  allowHeaders = "Content-Type"
): Record<string, string> {
  const origin = req.headers.get("origin");
  const allowedOrigin = isAllowedOrigin(origin, req)
    ? (origin as string)
    : DEFAULT_ALLOWED_ORIGINS[0];

  return {
    "Access-Control-Allow-Origin": allowedOrigin,
    "Access-Control-Allow-Methods": methods,
    "Access-Control-Allow-Headers": allowHeaders,
    Vary: "Origin",
  };
}

export function isOriginForbidden(req: Request): boolean {
  const origin = req.headers.get("origin");
  // Same-origin / server requests may omit Origin; if provided, must be allowed.
  if (!origin) return false;
  return !isAllowedOrigin(origin, req);
}

// In-memory sliding-window rate limiter per IP + bucket
const rateBuckets = new Map<string, number[]>();

export function getClientIp(req: Request): string {
  const cf = req.headers.get("cf-connecting-ip");
  if (cf) return cf.trim();
  const xff = req.headers.get("x-forwarded-for");
  if (xff) return xff.split(",")[0].trim();
  const realIp = req.headers.get("x-real-ip");
  if (realIp) return realIp.trim();
  return "unknown";
}

export function checkRateLimit(
  req: Request,
  bucket: string,
  maxRequests: number,
  windowMs: number
): { ok: boolean; retryAfterSec: number } {
  const now = Date.now();
  const key = `${bucket}:${getClientIp(req)}`;
  const prev = rateBuckets.get(key) || [];
  const recent = prev.filter((ts) => now - ts < windowMs);

  if (recent.length >= maxRequests) {
    const oldest = recent[0];
    const retryAfterSec = Math.max(1, Math.ceil((windowMs - (now - oldest)) / 1000));
    rateBuckets.set(key, recent);
    return { ok: false, retryAfterSec };
  }

  recent.push(now);
  rateBuckets.set(key, recent);

  // Opportunistic cleanup so memory stays bounded
  if (rateBuckets.size > 2000) {
    for (const [k, list] of rateBuckets.entries()) {
      const alive = list.filter((ts) => now - ts < windowMs);
      if (alive.length === 0) rateBuckets.delete(k);
      else rateBuckets.set(k, alive);
    }
  }

  return { ok: true, retryAfterSec: 0 };
}

export function safeEqualSecret(provided: string, expected: string): boolean {
  const a = Buffer.from(provided, "utf8");
  const b = Buffer.from(expected, "utf8");
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function isPrivateOrBlockedHost(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (
    h === "localhost" ||
    h === "0.0.0.0" ||
    h === "::1" ||
    h === "::" ||
    h.endsWith(".local") ||
    h.endsWith(".internal") ||
    h.endsWith(".localhost")
  ) {
    return true;
  }

  // IPv6 private / link-local
  if (h.includes(":")) {
    if (
      h.startsWith("fc") ||
      h.startsWith("fd") ||
      h.startsWith("fe80") ||
      h.startsWith("::ffff:127.") ||
      h.startsWith("::ffff:10.") ||
      h.startsWith("::ffff:192.168.") ||
      h.startsWith("::ffff:169.254.")
    ) {
      return true;
    }
  }

  // IPv4 private, loopback, link-local, metadata, CGNAT
  const ipv4 = h.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4) {
    const [a, b] = [Number(ipv4[1]), Number(ipv4[2])];
    if (a === 10 || a === 127 || a === 0) return true;
    if (a === 169 && b === 254) return true; // Cloud metadata
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
  }

  return false;
}

export function validatePublicImageUrl(rawUrl: string): URL | null {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      return null;
    }
    if (parsed.username || parsed.password) {
      return null;
    }
    if (isPrivateOrBlockedHost(parsed.hostname)) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}
