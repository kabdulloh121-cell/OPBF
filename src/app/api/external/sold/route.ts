import { z } from "zod";
import { revalidateTag } from "next/cache";
import { db } from "@/lib/db";
import { getChannel } from "@/lib/channel-config";
import { validExternalSecret } from "@/lib/external-auth";
import { markExternalSold } from "@/lib/external-listings";
import { buildCaption, channelButtons, miniAppLink } from "@/lib/channel-post";
import { getContactUsername } from "@/lib/contact";
import { editTelegramCaption } from "@/lib/telegram-notify";
import { closeAdminMessages } from "@/lib/external-pending";

// "Telefon savdo botlari" oilasidagi bironta bot egasi o'z botida telefonni "Sotildi"
// deb belgilasa shu yo'lga xabar beradi. Agar shu telefon allaqachon tasdiqlanib
// Mini App'ga qo'shilgan bo'lsa — avtomatik "Sotilgan" qilib belgilanadi, Mini App'dan
// g'oyib bo'ladi, kanaldagi post "SOTILDI" bo'lib yangilanadi. Hali tasdiqlanmagan bo'lsa
// (navbatda kutyapti) — o'sha kutilayotgan yozuv bekor qilinadi.

const bodySchema = z.object({
  shopId: z.number().int().min(1).max(999),
  externalPhoneId: z.number().int().min(1),
});

const MINIAPP_URL = (process.env.MINIAPP_URL || process.env.SITE_URL || "").replace(/\/+$/, "");
const MINIAPP_SHORT_NAME = process.env.MINIAPP_SHORT_NAME?.trim() ?? "";
const BOT_USERNAME = process.env.NEXT_PUBLIC_BOT_USERNAME?.trim() ?? "";
const miniAppHttps = /^https:\/\//.test(MINIAPP_URL) ? MINIAPP_URL : null;

function productLink(slug: string) {
  if (!miniAppHttps || !BOT_USERNAME) return null;
  return miniAppLink(BOT_USERNAME, MINIAPP_SHORT_NAME, `p_${slug}`);
}

export async function POST(req: Request) {
  const secret = req.headers.get("x-external-secret");
  if (!validExternalSecret(secret)) {
    return Response.json({ error: "Ruxsat yo'q" }, { status: 403 });
  }
  const parsed = bodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return Response.json({ error: "Ma'lumot noto'g'ri", details: parsed.error.flatten() }, { status: 400 });
  }
  if (!validExternalSecret(secret, parsed.data.shopId)) return Response.json({ error: "Ruxsat yo'q" }, { status: 403 });
  const { sold, cancelled, soldBefore } = await markExternalSold(db, parsed.data);
  if (sold.length) {
    revalidateTag("products", { expire: 0 });
    const [setting, channel] = await Promise.all([getContactUsername(db), getChannel(db)]);
    for (const p of sold) {
      if (!channel || !p.telegramMessageIds[0]) continue;
      const contact = setting ?? p.seller.username;
      const caption = buildCaption(p, { sellerUsername: contact, appUrl: productLink(p.slug) ?? undefined, sold: true });
      const markup = p.telegramMessageIds.length === 1 ? channelButtons(productLink(p.slug), contact, true) : undefined;
      await editTelegramCaption(channel.id, p.telegramMessageIds[0], caption, markup?.inline_keyboard);
    }
  }
  await closeAdminMessages(cancelled, "cancelled");

  if (sold.length) return Response.json({ ok: true, productId: sold[0].id });
  if (cancelled.length) return Response.json({ ok: true, note: "navbatdagi e'lon bekor qilindi" });
  if (soldBefore) return Response.json({ ok: true, note: "allaqachon sotilgan" });
  return Response.json({ ok: true, note: "topilmadi (hali sukuna tomonida umuman yo'q edi)" });
}
