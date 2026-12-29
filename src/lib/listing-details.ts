// Botdagi savol-javobda yig'ilgan, Product'da alohida ustuni yo'q ma'lumotlar (Product.details).
// Kanal e'loni ham, Mini App'dagi telefon sahifasi ham shundan foydalanadi.
export type Platform = "ios" | "android";

export type ListingDetails = {
  platform?: Platform; // savol-javob bilan to'ldirilgan; yo'q bo'lsa, matnni admin o'zi yozgan
  battery_condition?: string | null;
  condition?: string | null; // "Ideal 10/10" kabi aniq holat; Product.condition faqat yangi yoki ishlatilgan
  repaired?: string | null;
  repaired_detail?: string | null;
  faceid?: string | null;
  truetone?: string | null;
  fingerprint?: string | null;
  kit?: string | null;
  kit_detail?: string | null;
  warranty?: string | null; // "30 kun", "Yo'q" yoki admin yozgani
  imei_registered?: string | null;
  installment?: string | null; // savolga javob berilganmi; hozirgi holat Product.installment'da
  delivery?: string | null;
};

const withDetail = (value: string, detail?: string | null) => (detail ? `${value} (${detail})` : value);

export const repairedText = (d: ListingDetails) => (d.repaired ? withDetail(d.repaired, d.repaired_detail) : null);
// Nimasi yo'qligi aniq yoziladi: «To'liq emas (quti yo'q)». Admin «yo'q» so'zini yozmagan bo'lsa, qo'shib qo'yiladi
export const KIT_PARTIAL = "To'liq emas";
export function kitText(d: ListingDetails) {
  const detail = d.kit === KIT_PARTIAL && d.kit_detail?.trim();
  if (!detail) return d.kit ?? null;
  // Uzun yoki kafolat haqidagi yozuv yo'q narsaning nomi emas: unga «yo'q» qo'shilmaydi
  const asIs = detail.length > 40 || /yo.?q|bor$|emas$|siz$|garan?t|kafolat/i.test(detail);
  return withDetail(KIT_PARTIAL, asIs ? detail : `${detail} yo'q`);
}
// «30 kun» -> «do'kondan 30 kun»
export const warrantyText = (d: ListingDetails) => (d.warranty && /^\d+\s*(kun|oy|yil)$/i.test(d.warranty) ? `do'kondan ${d.warranty}` : (d.warranty ?? null));
// Shu telefon uchun «Yo'q» deyilgan bo'lsa, umumiy yozuv («O'zbekiston bo'ylab») chiqmaydi
export const deliveryText = (d: ListingDetails, everywhere?: string | null) => (d.delivery === "Yo'q" ? d.delivery : everywhere || d.delivery || null);
export const imeiText = (d: ListingDetails) =>
  d.imei_registered ? (d.imei_registered === "Ha" ? "✅ Ro'yxatdan o'tgan" : "❌ Ro'yxatdan o'tmagan") : null;
export const batteryText = (battery: string | null | undefined, d: ListingDetails) => [battery, d.battery_condition].filter(Boolean).join(", ") || null;
