import "server-only";
import { after } from "next/server";
import { revalidateTag } from "next/cache";
import type { PrismaClient } from "@/generated/prisma/client";
import { markChannelPost } from "./channel";
import { updateExternalPrice, type ExternalKey } from "./external-listings";
import { pendingListingButtons, pendingListingText, priceChangedText } from "./external-listing-view";
import { editTelegramMessage, externalAdminIds, sendTelegramMessage } from "./telegram-notify";

// Do'kondagi yangi narxni qo'llaydi, natijasini do'kon-bot uchun matn qilib qaytaradi.
// Kanal va adminlarga xabar javobdan keyin ketadi: do'kon-bot Telegram'ni kutmaydi
export async function syncExternalPrice(db: PrismaClient, key: ExternalKey, price: number) {
  const result = await updateExternalPrice(db, key, price);
  if (result.kind === "updated") {
    const { product, before, shopName } = result;
    revalidateTag("products", { expire: 0 });
    after(async () => {
      await markChannelPost(product, false);
      for (const id of externalAdminIds()) {
        await sendTelegramMessage(id, priceChangedText(product, before, shopName)).catch((e) =>
          console.error(`[external] admin ${id} ga xabar yuborilmadi:`, e instanceof Error ? e.message : e),
        );
      }
    });
    return "narx yangilandi";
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
