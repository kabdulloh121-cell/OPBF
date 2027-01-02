// Kanal e'lonini tahrirlab bo'lmay qolgan telefonlar navbati. Masalan, «Sotildi» bosilganda Telegram vaqtincha javob bermasa,
// kanaldagi e'lon «sotuvda» bo'lib qolib ketmasin: bot har daqiqada shu navbatdagi e'lonlarni qayta yangilaydi.
//
// Navbat Setting jadvalida (migratsiyasiz) turadi, chunki uni ham bot, ham Mini App serveri (admin panel) yozadi.
// Ikkalasi bir vaqtda yozsa ham biri yo'qolmasligi uchun o'qish-yozish bitta qulf ostida bajariladi.
import type { PrismaClient } from "../generated/prisma/client";

const KEY = "channelResync";
const LOCK = 7_301_001; // pg_advisory_xact_lock uchun shu navbatning raqami

// Bir telefon bo'yicha necha marta urinib ko'riladi (bot har daqiqada bir marta): taxminan bir soat
export const MAX_RESYNC_ATTEMPTS = 60;

// productId -> { n: necha marta urinildi, t: oxirgi marta qachon navbatga qo'yildi (ms) }
type Queue = Record<string, { n: number; t: number }>;

type Db = Pick<PrismaClient, "$transaction">;

function parse(value: string | undefined): Queue {
  if (!value) return {};
  try {
    const q = JSON.parse(value) as unknown;
    if (!q || typeof q !== "object" || Array.isArray(q)) return {};
    const out: Queue = {};
    for (const [id, v] of Object.entries(q as Record<string, unknown>)) {
      const e = v as { n?: unknown; t?: unknown } | null;
      if (e && typeof e.n === "number" && typeof e.t === "number") out[id] = { n: e.n, t: e.t };
    }
    return out;
  } catch {
    return {};
  }
}

async function change(db: Db, edit: (q: Queue) => void) {
  await db.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(${LOCK}::int)`;
    const row = await tx.setting.findUnique({ where: { key: KEY } });
    const q = parse(row?.value);
    edit(q);
    const value = JSON.stringify(q);
    await tx.setting.upsert({ where: { key: KEY }, update: { value }, create: { key: KEY, value } });
  });
}

// Tahrirlash muvaffaqiyatsiz bo'ldi: telefon navbatga qo'yiladi (bor bo'lsa, hisobi o'zgarmaydi, vaqti yangilanadi)
export function queueChannelResync(db: Db, productId: string, now = Date.now()) {
  return change(db, (q) => {
    q[productId] = { n: q[productId]?.n ?? 0, t: now };
  });
}

export async function channelResyncQueue(db: Pick<PrismaClient, "setting">): Promise<Queue> {
  return parse((await db.setting.findUnique({ where: { key: KEY } }))?.value);
}

// Urinish natijalari: done — navbatdan chiqadi, failed — hisobi bittaga oshadi. Chegaradan oshganlar qaytariladi.
// startedAt: bot telefonni bazadan o'qishdan oldingi vaqt. Shundan keyin yana navbatga tushgan telefon (o'sha paytda
// yana o'zgargan bo'lishi mumkin) chiqarib yuborilmaydi: keyingi safar yangi holati bilan yangilanadi
export async function finishChannelResync(db: Db, done: string[], failed: string[], startedAt: number) {
  const gaveUp: string[] = [];
  if (!done.length && !failed.length) return gaveUp;
  await change(db, (q) => {
    for (const id of done) if (q[id] && q[id].t <= startedAt) delete q[id];
    for (const id of failed) {
      if (!q[id]) continue;
      q[id].n += 1;
      if (q[id].n >= MAX_RESYNC_ATTEMPTS) {
        delete q[id];
        gaveUp.push(id);
      }
    }
  });
  return gaveUp;
}
