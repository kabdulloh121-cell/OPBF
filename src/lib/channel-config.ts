// Qaysi kanalga e'lon qilinadi: admin botda ulagan kanal (Setting), bo'lmasa .env dagi TELEGRAM_CHANNEL_ID.
// Bot ham, Mini App serveri ham shu fayldan o'qiydi: kanal almashganda hech birini qayta ishga tushirish shart emas.
import type { PrismaClient } from "../generated/prisma/client";

const CHANNEL_KEY = "channel";
export const CHANNEL_POSTING_KEY = "channelPosting"; // "off" bo'lsa, kanalga e'lon o'chiq

export type Channel = { id: number | string; title?: string; username?: string };

export async function getChannel(db: Pick<PrismaClient, "setting">): Promise<Channel | null> {
  const row = await db.setting.findUnique({ where: { key: CHANNEL_KEY } });
  if (row) return JSON.parse(row.value) as Channel;
  const id = process.env.TELEGRAM_CHANNEL_ID?.trim();
  return id ? { id } : null;
}

export const channelName = (c: Channel) => c.title || (c.username ? `@${c.username}` : String(c.id));

function sameChannel(a: Channel, b: Channel) {
  if (String(a.id) === String(b.id)) return true;
  return !!b.username && String(a.id).toLowerCase() === `@${b.username.toLowerCase()}`; // .env da "@kanal_nomi" yozilgan
}

// Kanalni saqlaydi va e'lonni yoqadi. Xabar raqamlari faqat o'z kanalida ma'noga ega: kanal almashsa, ular tozalanadi,
// aks holda «Sotildi» yangi kanaldagi begona xabarni o'zgartirib yoki o'chirib yuborishi mumkin.
export async function connectChannel(db: PrismaClient, next: Channel) {
  await db.$transaction(async (tx) => {
    const before = await getChannel(tx);
    if (!before || !sameChannel(before, next)) {
      await tx.product.updateMany({ where: { telegramMessageIds: { isEmpty: false } }, data: { telegramMessageIds: [] } });
    }
    for (const [key, value] of [[CHANNEL_KEY, JSON.stringify(next)], [CHANNEL_POSTING_KEY, "on"]]) {
      await tx.setting.upsert({ where: { key }, update: { value }, create: { key, value } });
    }
  });
}
