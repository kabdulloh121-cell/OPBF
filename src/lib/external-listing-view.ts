// Do'kon botidan kelgan e'lonning adminlarga boradigan matni va tugmalari. Faqat bot ishlatadi (tsx): "server-only" yozilmaydi.
import { formatPrice } from "./format";
import { formatMoney, type Currency, type Money } from "./money";
import { escapeHtml } from "./channel-post";
import { imeiText, kitText, repairedText, warrantyText, type ListingDetails } from "./listing-details";
import { unclearPrice } from "./external-listings";
import { shopName } from "./external-shops";

export type ExternalListingLike = {
  id: string;
  shopId: number;
  shopName: string;
  name: string;
  storage: string | null;
  color: string | null;
  condition: string | null;
  details?: unknown; // ListingDetails
  price: number;
  currency: string;
  markupMode: string;
  markupAmount: number;
};

type ListingPrice = Pick<ExternalListingLike, "price" | "currency" | "markupMode" | "markupAmount">;

export const shopMoney = (l: Pick<ListingPrice, "price" | "currency">): Money => ({ currency: l.currency as Currency, value: l.price });

// null = narxni admin tasdiqlayotganda yozadi (ustama qo'lda yoki do'kon narxining valyutasi noaniq)
export function finalPrice(l: ListingPrice): Money | null {
  if (l.markupMode !== "auto" || unclearPrice(l)) return null;
  return { currency: l.currency as Currency, value: l.price + l.markupAmount };
}

export function pendingListingText(l: ExternalListingLike, status?: "approved" | "rejected" | "cancelled" | "removed" | "replaced" | "duplicate", by?: string) {
  const lines = [`📨 <b>Yangi e'lon</b> — <b>${escapeHtml(l.shopName || shopName(l.shopId))}</b> dan (🏪 #${l.shopId})`, ""];
  lines.push(`📱 ${escapeHtml(l.name)}`);
  const d = (l.details ?? {}) as ListingDetails;
  const specs = [l.storage, l.color, l.details ? d.condition : l.condition].filter(Boolean).map((s) => escapeHtml(String(s)));
  if (specs.length) lines.push(specs.join("  ·  "));
  const extra = [["🛠 Ta'mirlangan", repairedText(d)], ["📦 Komplekt", kitText(d)], ["🛡 Kafolat", warrantyText(d)], ["📄 IMEI", imeiText(d)]];
  for (const [label, value] of extra) if (value) lines.push(`${label}: ${escapeHtml(value)}`);
  const markup = formatMoney({ currency: l.currency as Currency, value: l.markupAmount });
  const fp = finalPrice(l);
  if (unclearPrice(l)) {
    lines.push(`💰 Narxi (do'konda): <b>${formatPrice(l.price)}</b>`);
    if (!status) lines.push("⚠️ Bu so'mmi yoki dollarmi, noaniq. Tasdiqlaganda yakuniy narxni valyutasi bilan yozasiz.");
    if (l.markupMode === "auto") lines.push(`🔼 Do'kon belgilagan ustama: +${markup}`);
  } else lines.push(`💰 Narxi (do'konda): <b>${formatMoney(shopMoney(l))}</b>`);
  if (fp) lines.push(`🔼 Ustama: avtomatik +${markup} → markazda <b>${formatMoney(fp)}</b> bo'ladi`);
  else if (!unclearPrice(l)) lines.push("🔼 Ustama: qo'lda kiritiladi — tasdiqlaganda narx so'raladi");
  if (status === "approved") lines.push("", `✅ Tasdiqlandi${by ? ` (${escapeHtml(by)})` : ""}.`);
  else if (status === "rejected") lines.push("", `❌ Rad etildi${by ? ` (${escapeHtml(by)})` : ""}.`);
  else if (status === "cancelled") lines.push("", "⚠️ Bekor qilindi — telefon tasdiqlanishdan oldin sotilgan.");
  else if (status === "removed") lines.push("", "⚠️ Bekor qilindi — do'kon telefonni sotuvdan olgan.");
  else if (status === "replaced") lines.push("", "🔄 Do'kon bu e'lonni yangiladi — yangi xabarni tasdiqlang.");
  else if (status === "duplicate") lines.push("", "ℹ️ Bu telefon allaqachon sotuvda — takror e'lon yopildi.");
  return lines.join("\n");
}

export function pendingListingButtons(l: ListingPrice & { id: string }) {
  const approve =
    finalPrice(l)
      ? { text: "✅ Tasdiqlash", callback_data: `ext:approve:${l.id}` }
      : { text: "✏️ Narx kiritib tasdiqlash", callback_data: `ext:approve:${l.id}` };
  return [[approve], [{ text: "🖼 Rasmni almashtirish", callback_data: `ext:img:${l.id}` }], [{ text: "❌ Rad etish", callback_data: `ext:reject:${l.id}` }]];
}
