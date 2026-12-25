import { z } from "zod";
import { revalidateTag } from "next/cache";
import { db } from "@/lib/db";
import { validExternalSecret } from "@/lib/external-auth";
import { recordSale } from "@/lib/sales";
import { buildCaption, channelButtons, miniAppLink } from "@/lib/channel-post";
import { getContactUsername } from "@/lib/contact";
import { editTelegramCaption, editTelegramMessage } from "@/lib/telegram-notify";
import { pendingListingText } from "@/lib/external-listing-view";

// "Telefon savdo botlari" oilasidagi bironta bot egasi o'z botida telefonni "Sotildi"
// deb belgilasa shu yo'lga xabar beradi. Agar shu telefon allaqachon tasdiqlanib
// Mini App'ga qo'shilgan bo'lsa — avtomatik "Sotilgan" qilib belgilanadi, Mini App'dan
// g'oyib bo'ladi, kanaldagi post "SOTILDI" bo'lib yangilanadi. Hali tasdiqlanmagan bo'lsa
// (navbatda kutyapti) — o'sha kutilayotgan yozuv bekor qilinadi.

const bodySchema = z.object({
  shopId: z.number().int().min(1).max(999),
  externalPhoneId: z.number().int().min(1),
});

const CHANNEL_ID = process.env.TELEGRAM_CHANNEL_ID?.trim() ?? "";
const MINIAPP_URL = (process.env.MINIAPP_URL || process.env.SITE_URL || "").replace(/\/+$/, "");
const MINIAPP_SHORT_NAME = process.env.MINIAPP_SHORT_NAME?.trim() ?? "";
const BOT_USERNAME = process.env.NEXT_PUBLIC_BOT_USERNAME?.trim() ?? "";
const miniAppHttps = /^https:\/\//.test(MINIAPP_URL) ? MINIAPP_URL : null;

function productLink(slug: string) {
  if (!miniAppHttps || !BOT_USERNAME) return null;
  return miniAppLink(BOT_USERNAME, MINIAPP_SHORT_NAME, `p_${slug}`);
}

export async function POST(req: Request) {
  if (!validExternalSecret(req.headers.get("x-external-secret"))) {
    return Response.json({ error: "Ruxsat yo'q" }, { status: 403 });
  }
  const parsed = bodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return Response.json({ error: "Ma'lumot noto'g'ri", details: parsed.error.flatten() }, { status: 400 });
  }
  const { shopId, externalPhoneId } = parsed.data;

  const existing = await db.product.findFirst({ where: { externalShopId: shopId, externalPhoneId }, include: { seller: true } });
  if (existing) {
    if (existing.stock === 0) return Response.json({ ok: true, note: "allaqachon sotilgan" });
    const p = await db.$transaction(async (tx) => {
      const updated = await tx.product.update({ where: { id: existing.id }, data: { stock: 0 }, include: { seller: true } });
      await recordSale(tx, updated, true);
      return updated;
    });
    revalidateTag("products", { expire: 0 });
    if (CHANNEL_ID && p.telegramMessageIds[0]) {
      const contact = (await getContactUsername(db)) ?? p.seller.username;
      const caption = buildCaption(p, { sellerUsername: contact, appUrl: productLink(p.slug) ?? undefined, sold: true });
      const markup = p.telegramMessageIds.length === 1 ? channelButtons(productLink(p.slug), contact, true) : undefined;
      await editTelegramCaption(CHANNEL_ID, p.telegramMessageIds[0], caption, markup?.inline_keyboard);
    }
    return Response.json({ ok: true, productId: p.id });
  }

  const pending = await db.externalListing.findFirst({
    where: { shopId, externalPhoneId, status: "pending" },
  });
  if (pending) {
    await db.externalListing.updateMany({ where: { id: pending.id, status: "pending" }, data: { status: "cancelled" } });
    const text = pendingListingText(pending, "cancelled");
    const notified = Array.isArray(pending.notifiedMessages) ? (pending.notifiedMessages as { adminId: number; messageId: number }[]) : [];
    for (const n of notified) {
      await editTelegramMessage(n.adminId, n.messageId, text).catch(() => {});
    }
    return Response.json({ ok: true, note: "navbatdagi e'lon bekor qilindi" });
  }

  return Response.json({ ok: true, note: "topilmadi (hali sukuna tomonida umuman yo'q edi)" });
}
