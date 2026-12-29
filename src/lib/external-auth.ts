import "server-only";
import { timingSafeEqual } from "node:crypto";
import { allow, tooMany } from "./rate-limit";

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

// Bir daqiqada bitta kalitdan. Do'kon boti uzilishdan keyin 20 tagacha e'lonni birdan yuboradi, «Hamma telefonni saytga
// yuborish» esa daqiqada bittadan: chegara bundan ancha yuqori. Oshib ketsa, do'kon boti 429 ni ko'rib keyinroq qayta yuboradi.
const PER_MINUTE = { listing: 60, other: 200 };

// So'rov matnini o'qishdan oldingi tekshiruv: kalit tanish va so'rovlar me'yorda bo'lsa null, aks holda tayyor javob
export function externalDenied(req: Request, kind: keyof typeof PER_MINUTE) {
  const secret = req.headers.get("x-external-secret");
  if (!validExternalSecret(secret)) return Response.json({ error: "Ruxsat yo'q" }, { status: 403 });
  return allow(`${kind}:${secret}`, PER_MINUTE[kind]) ? null : tooMany();
}
