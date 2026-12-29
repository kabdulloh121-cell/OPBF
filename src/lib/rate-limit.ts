// So'rovlar soniga cheklov: har bir kalit (manzil yoki do'kon) uchun bir daqiqada ko'pi bilan `limit` ta.
// Hisob xotirada turadi: sayt bitta jarayon bo'lib ishlaydi, qayta ishga tushsa noldan boshlanadi.
import { isIPv6 } from "node:net";

const WINDOW_MS = 60_000;
const MAX_KEYS = 50_000; // juda ko'p manzildan kelsa ham xotira to'lib ketmasin

let windowStart = 0;
let counts = new Map<string, number>();

export function allow(key: string, limit: number, now = Date.now()) {
  if (now - windowStart >= WINDOW_MS || now < windowStart) {
    windowStart = now;
    counts = new Map();
  }
  const n = (counts.get(key) ?? 0) + 1;
  if (n > 1 || counts.size < MAX_KEYS) counts.set(key, n);
  return n <= limit;
}

const LOCAL = /^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|::1$|f[cd]|fe80:)/i;

// Tashqaridan kelgan odamning manzili. null = manzil noma'lum yoki shu serverning o'zi (do'kon botlari, asosiy bot, nginx
// manzilni uzatmasa — hamma xaridor): bunda cheklab bo'lmaydi, aks holda bitta hisobga hamma tushib, sayt yopilib qoladi.
export function visitorAddress(headers: Headers): string | null {
  // Oxirgisini nginx yozadi, oldingilarini so'rov yuborgan odamning o'zi yozgan bo'lishi mumkin
  const ip = headers.get("x-forwarded-for")?.split(",").at(-1)?.trim().replace(/^::ffff:/i, "");
  if (!ip || LOCAL.test(ip)) return null;
  // IPv6'da bitta odamga butun /64 tarmoq beriladi
  if (isIPv6(ip)) {
    const [head, tail] = new URL(`http://[${ip}]`).hostname.slice(1, -1).split("::").map((s) => (s ? s.split(":") : []));
    const zeros = tail ? Array(8 - head.length - tail.length).fill("0") : [];
    return [...head, ...zeros, ...(tail ?? [])].slice(0, 4).join(":");
  }
  return ip;
}

export const tooMany = () =>
  Response.json({ error: "So'rovlar juda ko'p. Bir daqiqadan keyin qayta urining." }, { status: 429, headers: { "Retry-After": "60" } });
