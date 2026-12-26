import "server-only";
import { after } from "next/server";
import { revalidateTag } from "next/cache";
import type { PrismaClient } from "@/generated/prisma/client";
import { markChannelPost } from "./channel";
import { updateExternalPrice, type ExternalKey } from "./external-listings";
import type { Currency } from "./money";
import { pendingListingButtons, pendingListingText, priceChangedText, priceUnclearText } from "./external-listing-view";
import { editTelegramMessage, externalAdminIds, sendTelegramMessage } from "./telegram-notify";

async function tellAdmins(text: string, buttons?: { text: string; callback_data: string }[][]) {
  for (const id of externalAdminIds()) {
    await sendTelegramMessage(id, text, buttons).catch((e) =>
      console.error(`[external] admin ${id} ga xabar yuborilmadi:`, e instanceof Error ? e.message : e),
    );
  }
}

// Do'kondagi yangi narxni qo'llaydi, natijasini do'kon-bot uchun matn qilib qaytaradi.
// Kanal va adminlarga xabar javobdan keyin ketadi: do'kon-bot Telegram'ni kutmaydi
export async function syncExternalPrice(db: PrismaClient, key: ExternalKey, price: number, currency?: Currency) {
  const result = await updateExternalPrice(db, key, price, currency);
  if (result.kind === "updated") {
    const { product, before, shopName } = result;
    revalidateTag("products", { expire: 0 });
    after(async () => {
      await markChannelPost(product, false);
      await tellAdmins(priceChangedText(product, before, shopName));
    });
    return "narx yangilandi";
  }
  if (result.kind === "unclear") {
    const { product, sent, shopName } = result;
    const buttons = [[{ text: "💰 Narxini o'zgartirish", callback_data: `ed:price:${product.id}` }]];
    after(() => tellAdmins(priceUnclearText(product, sent, shopName), buttons));
    return "narxni admin tekshiradi (valyutasi noaniq yoki boshqa)";
  }
  if (result.kind === "pending") {
    after(async () => {
      for (const l of result.listings) {
        const notified = Array.isArray(l.notifiedMessages) ? (l.notifiedMessages as { adminId: number; messageId: number }[]) : [];
        for (const n of notified) {
          await editTelegramMessage(n.adminId, n.messageId, pendingListingText(l), pendingListingButtons(l)).catch(() => {});
        }
      }
    });
    return "navbatdagi e'lon narxi yangilandi";
  }
  return result.kind === "same" ? "narx o'zgarmagan" : "topilmadi (navbatda ham, sotuvda ham yo'q)";
}
