import crypto from "crypto";
import { NextResponse } from "next/server";
import { checkRateLimit, getCorsHeaders, isOriginForbidden } from "@/lib/apiSecurity";

const PRIZE_POOL = [
  { days: 7, weight: 32 },
  { days: 10, weight: 35 },
  { days: 12, weight: 21 },
  { days: 14, weight: 12 },
];

function getRouletteSecret(): string {
  return (
    process.env.ROULETTE_SECRET ||
    process.env.ADMIN_PRICE_SECRET ||
    "PAD-RLT-SERVER-2026-VE"
  ).trim();
}

function pickWeightedDays(): number {
  const total = PRIZE_POOL.reduce((acc, p) => acc + p.weight, 0);
  const roll = crypto.randomInt(0, total);
  let cursor = 0;
  for (const prize of PRIZE_POOL) {
    cursor += prize.weight;
    if (roll < cursor) return prize.days;
  }
  return 10;
}

function signCode(days: number, nonce: string): string {
  const sig = crypto
    .createHmac("sha256", getRouletteSecret())
    .update(`PAD-${days}D-${nonce}`)
    .digest("hex")
    .slice(0, 4)
    .toUpperCase();
  return `PAD-${days}D-${nonce}${sig}`;
}

export async function OPTIONS(req: Request) {
  return new Response(null, {
    status: 204,
    headers: getCorsHeaders(req, "POST, OPTIONS", "Content-Type"),
  });
}

export async function POST(req: Request) {
  const corsHeaders = getCorsHeaders(req, "POST, OPTIONS", "Content-Type");

  if (isOriginForbidden(req)) {
    return NextResponse.json({ error: "Origen no autorizado." }, { status: 403, headers: corsHeaders });
  }

  const rl = checkRateLimit(req, "api-roulette-spin", 5, 24 * 60 * 60 * 1000);
  if (!rl.ok) {
    return NextResponse.json(
      { error: "Ya giraste la ruleta recientemente. Reclama tu premio por WhatsApp." },
      { status: 429, headers: { ...corsHeaders, "Retry-After": String(rl.retryAfterSec) } }
    );
  }

  const days = pickWeightedDays();
  const nonce = crypto.randomBytes(2).toString("hex").toUpperCase();
  const code = signCode(days, nonce);

  return NextResponse.json(
    { success: true, days, code },
    { headers: { ...corsHeaders, "Cache-Control": "no-store" } }
  );
}
