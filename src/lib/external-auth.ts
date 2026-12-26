import "server-only";
import { timingSafeEqual } from "node:crypto";

// "Telefon savdo botlari" oilasidan kelayotgan so'rovlarni tekshiradi. Sarlavha: x-external-secret
// Do'konning alohida kaliti (EXTERNAL_API_SECRET_<do'kon raqami>) bo'lsa, faqat o'sha qabul qilinadi.
// Bo'lmasa, umumiy EXTERNAL_API_SECRET ishlaydi: kalitlarni do'konma-do'kon almashtirish mumkin.
const PREFIX = "EXTERNAL_API_SECRET";

function same(given: string, expected: string | undefined) {
  if (!expected || expected.length < 16) return false;
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

// shopId berilmasa: kalit umuman tanishmi (so'rov matnini o'qishdan oldin)
export function validExternalSecret(given: string | null, shopId?: number) {
  if (!given) return false;
  if (shopId !== undefined) return same(given, process.env[`${PREFIX}_${shopId}`]?.trim() || process.env[PREFIX]);
  return Object.keys(process.env).some((k) => (k === PREFIX || /^EXTERNAL_API_SECRET_\d+$/.test(k)) && same(given, process.env[k]?.trim()));
}
