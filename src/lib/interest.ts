// Xaridorlar qiziqishi: qaysi model ko'p ko'riladi, kim olmoqchi bo'ladi va nima qidirilib topilmaydi.
// Sayt (/api/interest) va bot («Olaman») yozadi, admin panelning «Statistika» bo'limi ko'rsatadi.
import { createHmac } from "node:crypto";
import type { Prisma, PrismaClient } from "../generated/prisma/client";
import { modelKey, modelName } from "./models";
import { searchProductIds, searchWords } from "./search";

const TOP = 10;
const KEEP_DAYS = 90;
const MAX_QUERY = 60;
const DAY_MS = 24 * 60 * 60 * 1000;
const TZ_OFFSET_MS = 5 * 60 * 60 * 1000; // Asia/Tashkent, DST yo'q

type Kind = "view" | "buy" | "miss";
type InterestDb = Pick<Prisma.TransactionClient, "interest">;

// Toshkent bo'yicha bugungi kun (daysAgo kun oldingi)
const dayOf = (now: Date, daysAgo = 0) => {
  const local = Math.floor((now.getTime() + TZ_OFFSET_MS) / DAY_MS) - daysAgo;
  return new Date(local * DAY_MS);
};

// Bir odamni bir marta sanash uchun kod. Bot tokenisiz undan Telegram ID'ni topib bo'lmaydi
const visitorCode = (telegramId: number, token: string) =>
  createHmac("sha256", token).update(`interest:${telegramId}`).digest("hex").slice(0, 16);

async function save(db: InterestDb, telegramId: number, kinds: Kind[], key: string, label: string, now: Date) {
  const token = process.env.TELEGRAM_BOT_TOKEN?.trim();
  if (!token) return;
  const visitor = visitorCode(telegramId, token);
  const day = dayOf(now);
  await db.interest.createMany({ data: kinds.map((kind) => ({ day, kind, key, visitor, label })), skipDuplicates: true });
}

export function recordInterest(
  db: InterestDb,
  telegramId: number,
  product: { name: string; brand: string },
  kinds: ("view" | "buy")[],
  now = new Date(),
) {
  return save(db, telegramId, kinds, modelKey(product.name, product.brand), modelName(product.name), now);
}

// Qidiruvga adashib yozilgan telefon raqami, IMEI, pasport, username yoki havola saqlanmasin
const PERSONAL = [/@|https?:|t\.me/i, /\d{6,}/, /(?:\d[\s().+-]*){9,}/, /(?<!\d)\d{3}[\s-]\d{2}[\s-]\d{2}(?!\d)/];

// "iPhone 14  Pro", "iphone14pro" -> bitta kalit. null: saqlanmaydigan yozuv
export function missedQuery(raw: string): { key: string; label: string } | null {
  const label = raw.replace(/\s+/g, " ").trim();
  if (label.length > MAX_QUERY || PERSONAL.some((re) => re.test(label))) return null;
  const key = searchWords(label)
    .filter((w) => w !== "gb" && w !== "гб")
    .join("");
  return key.length < 2 ? null : { key, label };
}

// Sotuvda shunday telefon bo'lsa (masalan, uni faqat narx filtri yashirgan bo'lsa), yozilmaydi
export async function recordMiss(db: Pick<PrismaClient, "interest" | "product" | "$queryRaw">, telegramId: number, raw: string, now = new Date()) {
  const q = missedQuery(raw);
  if (!q) return;
  const ids = await searchProductIds(db, raw);
  if (!ids || (await db.product.count({ where: { id: { in: ids }, active: true, stock: { gt: 0 } } }))) return;
  await save(db, telegramId, ["miss"], q.key, q.label, now);
}

export type InterestPeriod = {
  models: { key: string; name: string; views: number; buys: number }[];
  missed: { key: string; name: string; count: number }[];
};
export type InterestStats = { week: InterestPeriod; month: InterestPeriod };

// Hamma son — har xil odamlar soni (bir odam davr ichida bir marta)
async function period(db: Pick<PrismaClient, "$queryRaw">, since: Date): Promise<InterestPeriod> {
  const [models, missed] = await Promise.all([
    db.$queryRaw<InterestPeriod["models"]>`
      SELECT key, mode() WITHIN GROUP (ORDER BY label) AS name,
        count(DISTINCT visitor) FILTER (WHERE kind = 'view')::int AS views,
        count(DISTINCT visitor) FILTER (WHERE kind = 'buy')::int AS buys
      FROM "Interest" WHERE kind IN ('view', 'buy') AND day >= ${since}::date
      GROUP BY key ORDER BY views DESC, buys DESC, max(day) DESC, key LIMIT ${TOP}`,
    db.$queryRaw<InterestPeriod["missed"]>`
      SELECT key, mode() WITHIN GROUP (ORDER BY label) AS name, count(DISTINCT visitor)::int AS count
      FROM "Interest" WHERE kind = 'miss' AND day >= ${since}::date
      GROUP BY key ORDER BY count DESC, max(day) DESC, key LIMIT ${TOP}`,
  ]);
  return { models, missed };
}

export async function getInterestStats(db: Pick<PrismaClient, "interest" | "$queryRaw">, now = new Date()): Promise<InterestStats> {
  await db.interest.deleteMany({ where: { day: { lt: dayOf(now, KEEP_DAYS) } } });
  const [week, month] = await Promise.all([period(db, dayOf(now, 6)), period(db, dayOf(now, 29))]);
  return { week, month };
}
