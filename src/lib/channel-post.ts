// Kanal e'lonining matni va tugmalari: do'kon botlaridagi bilan bir xil ko'rinish.
// Bot ham, admin panel ham shu fayldan foydalanadi: e'lon ikkalasida bir xil chiqadi.
import { conditionLabels, formatPrice } from "./format";
import type { Footer } from "./contact";
import { batteryText, imeiText, kitText, repairedText, type ListingDetails } from "./listing-details";

export type AdFields = {
  name: string;
  price: number;
  priceUsd?: number | null;
  storage?: string | null;
  ram?: string | null;
  color?: string | null;
  condition: "NEW" | "USED";
  description?: string | null;
  screen?: string | null;
  camera?: string | null;
  battery?: string | null;
  processor?: string | null;
  installment?: boolean;
  details?: unknown; // ListingDetails
};

export function escapeHtml(s: string) {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

// Telegram rasm izohi 1024 belgidan oshmasligi kerak (HTML teglarsiz hisoblanadi)
export const CAPTION_LIMIT = 1024;

export const captionLength = (html: string) => html.replace(/<[^>]+>/g, "").replace(/&(amp|lt|gt);/g, "x").length;

const joinGroups = (groups: string[][]) =>
  groups
    .filter((g) => g.length)
    .map((g) => g.join("\n"))
    .join("\n\n");

const line = (label: string, value: string | null | undefined) => (value ? [`${label}${escapeHtml(value)}`] : []);

function specLines(p: AdFields, d: ListingDetails) {
  return [
    ...line("💾 Xotira: ", p.storage),
    ...line("⚡️ RAM: ", p.ram),
    ...line("🧠 Protsessor: ", p.processor),
    ...line("🖥 Displey: ", p.screen),
    ...line("📸 Kamera: ", p.camera),
    ...line("🎨 Rangi: ", p.color),
    ...line("🔋 Batareya: ", batteryText(p.battery, d)),
    // Savol-javobda holat o'tkazib yuborilgan bo'lsa, taxminiy holat yozilmaydi
    ...line("✨ Holati: ", d.condition ?? (p.details ? null : conditionLabels[p.condition])),
    ...line("🛠 Ta'mirlangan: ", repairedText(d)),
    ...line("👆 Barmoq izi: ", d.fingerprint),
    ...(d.faceid || d.truetone ? line("🔐 Face ID: ", `${d.faceid || "—"} | True Tone: ${d.truetone || "—"}`) : []),
    ...line("📦 Komplekt: ", kitText(d)),
    ...line("📄 IMEI: ", imeiText(d)),
  ];
}

const hashtag = (s: string) =>
  s
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, "");

function hashtags(name: string, platform: ListingDetails["platform"]) {
  if (platform !== "android") return `#iPhone #${hashtag(name)} #sotiladi`;
  const [brand, ...model] = name.trim().split(/\s+/);
  return ["Android", hashtag(brand), hashtag(model.join("")), "sotiladi"].filter(Boolean).map((t) => `#${t}`).join(" ");
}

export function footerGroups({ shop, username, phone }: Footer) {
  return [line("📍 ", shop), [...line("📲 @", username), ...line("☎ ", phone)]];
}

type CaptionOptions = {
  footer: Footer;
  appUrl?: string | null; // matndagi havola: faqat tugma qo'yib bo'lmaydigan eski albom e'lonlari uchun
  sold?: boolean;
  full?: boolean; // tavsif qisqartirilmaydi (uzunligini tekshirish uchun)
};

export function buildCaption(p: AdFields, { footer, appUrl, sold, full }: CaptionOptions) {
  const d = (p.details ?? {}) as ListingDetails;
  const title = escapeHtml(p.name.toLocaleUpperCase("en-US"));
  const link = appUrl ? [`📲 <a href="${escapeHtml(appUrl)}">Mini App'da ko'rish</a>`] : [];
  if (sold) {
    const foot = [link, ...footerGroups(footer)].filter((g) => g.length);
    return joinGroups([
      ["❌ <b>SOTILDI</b>"],
      [`🔥 <s>${title}</s> 🔥`, ...line("📱 Xotira: ", p.storage), ...line("✨ Holati: ", d.condition)],
      foot.length ? ["Shunga o'xshash telefon kerakmi? Yozing 👇"] : [],
      ...foot,
    ]);
  }

  const emoji = d.platform === "android" ? "🤖" : "🍏";
  const price = p.priceUsd ? `<b>${formatPrice(p.priceUsd)}$</b> ≈ ${formatPrice(p.price)} so'm` : `<b>${formatPrice(p.price)} so'm</b>`;
  const money = [
    `💰 Narxi: ${price}`,
    ...line("💳 Bo'lib to'lash: ", p.installment ? "Bor" : d.installment ? "Yo'q" : null),
    ...line("🚚 Yetkazib berish: ", d.delivery),
  ];
  // Matnni admin o'zi yozgan bo'lsa, u narxdan oldin turadi (do'kon botlaridagi kabi)
  const written = !!p.details && !d.platform;
  const build = (description: string) => {
    const text = description ? [escapeHtml(description)] : [];
    return joinGroups([
      [d.platform ? `${emoji} <b>${escapeHtml(p.name)}</b>` : `🔥 <b>${title}</b> 🔥`],
      written ? text : specLines(p, d),
      money,
      written ? [] : text,
      d.platform ? [hashtags(p.name, d.platform)] : [],
      link,
      ...footerGroups(footer),
    ]);
  };

  const description = (p.description ?? "").trim();
  const caption = build(description);
  const extra = captionLength(caption) - CAPTION_LIMIT;
  if (full || extra <= 0) return caption;
  const room = description.length - extra - 1;
  return build(room < 20 ? "" : description.slice(0, room).trimEnd() + "…");
}

// Mini App havolasi: param berilsa, to'g'ridan-to'g'ri telefon sahifasini ochadi
export function miniAppLink(botUsername: string, shortName: string, param?: string) {
  if (!botUsername) return null;
  const base = shortName ? `https://t.me/${botUsername}/${shortName}` : `https://t.me/${botUsername}`;
  return param ? `${base}?startapp=${param}` : base;
}

// E'lon ostidagi tugma: telefon sahifasini ochadi (hamma rasmlar va «Sotuvchiga yozish» shu yerda)
function channelButtons(appUrl: string | null, username: string | null, sold: boolean) {
  if (sold) return appUrl ? { inline_keyboard: [[{ text: "📲 Mini App'da ochish", url: appUrl }]] } : undefined;
  const url = appUrl ?? (username ? `https://t.me/${username}` : null);
  return url ? { inline_keyboard: [[{ text: "🛒 Olaman", url }]] } : undefined;
}

// Kanaldagi e'lonning to'liq ko'rinishi. Eski e'lonlar albom bo'lishi mumkin: albomga tugma qo'yib bo'lmaydi
export function channelPost(p: AdFields & { telegramMessageIds: number[] }, opts: { footer: Footer; appUrl: string | null; sold: boolean }) {
  const album = p.telegramMessageIds.length > 1;
  return {
    caption: buildCaption(p, { ...opts, appUrl: album ? opts.appUrl : null }),
    reply_markup: album ? undefined : channelButtons(opts.appUrl, opts.footer.username, opts.sold),
  };
}
