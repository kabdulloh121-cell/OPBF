import "server-only";
import type { ExternalListing } from "@/generated/prisma/client";
import { editTelegramMessage } from "./telegram-notify";
import { pendingListingText } from "./external-listing-view";

// Navbatdan chiqqan e'lonlarning adminlardagi xabarlarini yangilaydi (tugmalari olib tashlanadi)
export async function closeAdminMessages(listings: ExternalListing[], status: "cancelled" | "removed" | "replaced") {
  for (const listing of listings) {
    const text = pendingListingText(listing, status);
    const notified = Array.isArray(listing.notifiedMessages) ? (listing.notifiedMessages as { adminId: number; messageId: number }[]) : [];
    for (const n of notified) await editTelegramMessage(n.adminId, n.messageId, text).catch(() => {});
  }
}
