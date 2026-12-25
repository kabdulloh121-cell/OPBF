import "server-only";
import { timingSafeEqual } from "node:crypto";

// 7 ta mustaqil "telefon savdo botlari" oilasidan kelayotgan so'rovlarni tekshiradi.
// Sarlavha: x-external-secret = .env dagi EXTERNAL_API_SECRET
export function validExternalSecret(given: string | null) {
  const expected = process.env.EXTERNAL_API_SECRET ?? "";
  if (!given || expected.length < 16) return false;
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}
