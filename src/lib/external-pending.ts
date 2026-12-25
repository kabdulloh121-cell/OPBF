import "server-only";
import { db } from "./db";
import { editTelegramMessage } from "./telegram-notify";
import { pendingListingText } from "./external-listing-view";

// "sold" va "removed" API yo'llari ikkalasi ham: agar telefon hali tasdiqlanmagan
// (navbatda kutayotgan) bo'lsa, uni bekor qiladi — shu umumiy qism.
export async function cancelPendingListing(shopId: number, externalPhoneId: number): Promise<boolean> {
  const pending = await db.externalListing.findFirst({ where: { shopId, externalPhoneId, status: "pending" } });
  if (!pending) return false;
  const claim = await db.externalListing.updateMany({ where: { id: pending.id, status: "pending" }, data: { status: "cancelled" } });
  if (claim.count === 0) return false;
  if (pending.imageIds.length) await db.image.deleteMany({ where: { id: { in: pending.imageIds } } }).catch(() => {});
  const text = pendingListingText(pending, "cancelled");
  const notified = Array.isArray(pending.notifiedMessages) ? (pending.notifiedMessages as { adminId: number; messageId: number }[]) : [];
  for (const n of notified) await editTelegramMessage(n.adminId, n.messageId, text).catch(() => {});
  return true;
}
