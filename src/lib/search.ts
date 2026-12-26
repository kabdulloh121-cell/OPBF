// Telefon qidirish: Mini App, admin panel va bot bir xil topishi uchun bitta joyda.
// Har bir so'z nom, brend, xotira yoki rangdan topilishi kerak, tartibi muhim emas: "iphone 13 256 qora"
import { Prisma, type PrismaClient } from "../generated/prisma/client";

const APOSTROPHES = "'`ʻʼ‘’";
const MAX_WORDS = 8;

// "iPhone13 256GB" -> ["iphone", "13", "256", "gb"]. "a55", "s24" kabi qisqa model nomlari bo'linmaydi
export function searchWords(query: string): string[] {
  return query
    .slice(0, 100)
    .toLowerCase()
    .replace(new RegExp(`[${APOSTROPHES}]`, "g"), "")
    .replace(/(\p{L}{2,})(?=\d)/gu, "$1 ")
    .replace(/(\d)(?=\p{L}{2,})/gu, "$1 ")
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean)
    .slice(0, MAX_WORDS);
}

// Son butunligicha mos kelishi kerak: "12" so'zi "128 GB" ni topmasin
const wordPattern = (w: string) => `${/^\d/.test(w) ? "(^|[^0-9])" : ""}${w}${/\d$/.test(w) ? "([^0-9]|$)" : ""}`;

// Mos telefonlarning id'lari; qidiradigan so'z bo'lmasa null (hamma telefon)
export async function searchProductIds(db: Pick<PrismaClient, "$queryRaw">, query: string): Promise<string[] | null> {
  const words = searchWords(query);
  if (!words.length) return null;
  const text = Prisma.sql`translate(concat_ws(' ', name, brand, ram, storage, color), ${APOSTROPHES}, '')`;
  const conditions = words.map((w) => Prisma.sql`${text} ~* ${wordPattern(w)}`);
  const rows = await db.$queryRaw<{ id: string }[]>`SELECT id FROM "Product" WHERE ${Prisma.join(conditions, " AND ")}`;
  return rows.map((r) => r.id);
}
