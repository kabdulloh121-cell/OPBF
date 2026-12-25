import { z } from "zod";
import { revalidateTag } from "next/cache";
import { db } from "@/lib/db";
import { validExternalSecret } from "@/lib/external-auth";
import { imageIdFromUrl } from "@/lib/text";
import { cancelPendingListing } from "@/lib/external-pending";

// "Telefon savdo botlari" oilasidagi bironta bot egasi o'z botida telefonni SOTMASDAN
// "🗑 Sotuvdan olish" qilsa (masalan xato kiritilgan yoki boshqa sababdan), shu yo'lga
// xabar beradi. Sotildi emas — shuning uchun Sale yozuvi QO'SHILMAYDI, Product butunlay
// o'CHIRILADI (sukunaning o'z "delok" tugmasi bilan bir xil: Mini App'dan va kanaldan
// butunlay g'oyib bo'ladi). Hali tasdiqlanmagan bo'lsa — navbatdagi yozuv bekor qilinadi.

const bodySchema = z.object({
  shopId: z.number().int().min(1).max(999),
  externalPhoneId: z.number().int().min(1),
});

const TOKEN = process.env.TELEGRAM_BOT_TOKEN ?? "";
const API_ROOT = (process.env.TELEGRAM_API_ROOT || "https://api.telegram.org").replace(/\/+$/, "");
const CHANNEL_ID = process.env.TELEGRAM_CHANNEL_ID?.trim() ?? "";

async function deleteChannelMessages(messageIds: number[]) {
  if (!CHANNEL_ID || !messageIds.length || !TOKEN) return;
  try {
    await fetch(`${API_ROOT}/bot${TOKEN}/deleteMessages`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chat_id: CHANNEL_ID, message_ids: messageIds }),
      signal: AbortSignal.timeout(10_000),
    });
  } catch (e) {
    console.error("Kanaldagi e'lonni o'chirib bo'lmadi:", e instanceof Error ? e.message : e);
  }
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

  const existing = await db.product.findFirst({ where: { externalShopId: shopId, externalPhoneId } });
  if (existing) {
    await db.product.delete({ where: { id: existing.id } });
    const imageIds = existing.images.map(imageIdFromUrl).filter((id): id is string => !!id);
    if (imageIds.length) await db.image.deleteMany({ where: { id: { in: imageIds } } }).catch(() => {});
    revalidateTag("products", { expire: 0 });
    await deleteChannelMessages(existing.telegramMessageIds);
    return Response.json({ ok: true, note: "Mini App'dan va kanaldan o'chirildi" });
  }

  if (await cancelPendingListing(shopId, externalPhoneId)) {
    return Response.json({ ok: true, note: "navbatdagi e'lon bekor qilindi" });
  }

  return Response.json({ ok: true, note: "topilmadi (hali sukuna tomonida umuman yo'q edi)" });
}
