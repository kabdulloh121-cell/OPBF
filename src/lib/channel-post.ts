// Kanal e'lonining matni va tugmalari.
// Bot ham, admin panel ham shu fayldan foydalanadi: e'lon ikkalasida bir xil chiqadi.
import { conditionLabels, formatPrice } from "./format";
import type { Footer } from "./contact";
import { batteryText, deliveryText, imeiText, kitText, repairedText, warrantyText, type ListingDetails } from "./listing-details";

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

// Odam o'zi yozgan emojilar kod bilan yoziladi (&#128293;): ko'rinishi o'sha, lekin bot ularni premium emojiga almashtirmaydi
// (bot/premium-emoji.ts). «✅ Ishlaydi», «❌ Ro'yxatdan o'tmagan» kabi tayyor javoblar botniki, ular almashadi.
const USER_EMOJI = /(?![✅❌] (?:Ishla|Ro'yxatdan ))\p{Extended_Pictographic}/gu;

export const escapeTags = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;"); // botning o'z matni uchun
export const escapeHtml = (s: string) => escapeTags(s).replace(USER_EMOJI, (c) => `&#${c.codePointAt(0)};`);

// Telegram rasm izohi 1024 belgidan oshmasligi kerak (HTML teglarsiz hisoblanadi)
export const CAPTION_LIMIT = 1024;

export const captionLength = (html: string) => html.replace(/<[^>]+>/g, "").replace(/&(amp|lt|gt);/g, "x").replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(n)).length;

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
    ...line("🛡 Kafolat: ", warrantyText(d)),
    ...line("📄 IMEI: ", imeiText(d)),
  ];
}

const hashtag = (s: string) =>
  s
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, "");

// Eski do'kon e'lonlarida komplekt, IMEI va ta'mir tavsif oxirida matn bo'lib turadi: xususiyatlar qatoriga ko'chiriladi
const OLD_LINES = { Komplekt: "📦", Kafolat: "🛡", IMEI: "📄", "Ta'mirlangan": "🛠" } as const;
function splitOldDescription(description: string) {
  const lines = description.split("\n");
  const specs: string[] = [];
  for (;;) {
    const m = /^(Komplekt|Kafolat|IMEI|Ta'mirlangan): (.+)$/.exec(lines.at(-1)?.trim() ?? "");
    if (!m) break;
    const value = m[1] === "IMEI" ? m[2].replace(/^ro'yxatdan (o'tgan|o'tmagan)$/, (_, v) => `${v === "o'tgan" ? "✅" : "❌"} Ro'yxatdan ${v}`) : m[2];
    specs.unshift(...line(`${OLD_LINES[m[1] as keyof typeof OLD_LINES]} ${m[1]}: `, value));
    lines.pop();
  }
  return { specs, text: lines.join("\n").trim() };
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

  const emoji = (d.platform ? d.platform === "ios" : /iphone/i.test(p.name)) ? "🍏" : "🤖";
  const price = p.priceUsd ? `<b>${formatPrice(p.priceUsd)}$</b> ≈ ${formatPrice(p.price)} so'm` : `<b>${formatPrice(p.price)} so'm</b>`;
  const money = [
    `💰 Narxi: ${price}`,
    ...line("💳 Bo'lib to'lash: ", p.installment ? "Bor" : d.installment ? "Yo'q" : null),
    ...line("🚚 Yetkazib berish: ", deliveryText(d, footer.delivery)),
  ];
  // Matnni admin o'zi yozgan bo'lsa, u narxdan oldin turadi (do'kon botlaridagi kabi)
  const written = !!p.details && !d.platform;
  const old = p.details ? { specs: [], text: (p.description ?? "").trim() } : splitOldDescription(p.description ?? "");
  const build = (description: string) => {
    const text = description ? [escapeHtml(description)] : [];
    return joinGroups([
      [written ? `🔥 <b>${title}</b> 🔥` : `${emoji} <b>${escapeHtml(p.name)}</b>`],
      written ? text : [...specLines(p, d), ...old.specs],
      money,
      written ? [] : text,
      link,
      ...footerGroups(footer),
      written || !hashtag(p.name) ? [] : [`#${hashtag(p.name)}`],
    ]);
  };

  const description = old.text;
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

// «Olaman» havolasi: bot chatini ochadi, bot o'sha telefonni yuboradi (bot/index.ts, /start).
// Slug emas, id: Telegram bu yerda 64 belgidan uzun parametrni qabul qilmaydi
export const buyLink = (botUsername: string, productId: string) => (botUsername ? `https://t.me/${botUsername}?start=p_${productId}` : null);

// E'lon ostidagi tugma: sotuvda «Olaman» (bot chati), sotilganda Mini App
function channelButtons(appUrl: string | null, buyUrl: string | null, username: string | null, sold: boolean) {
  if (sold) return appUrl ? { inline_keyboard: [[{ text: "📲 Mini App'da ochish", url: appUrl }]] } : undefined;
  const url = buyUrl ?? (username ? `https://t.me/${username}` : null);
  return url ? { inline_keyboard: [[{ text: "🛒 Olaman", url }]] } : undefined;
}

// Kanaldagi e'lonning to'liq ko'rinishi. Eski e'lonlar albom bo'lishi mumkin: albomga tugma qo'yib bo'lmaydi
export function channelPost(p: AdFields & { telegramMessageIds: number[] }, opts: { footer: Footer; appUrl: string | null; buyUrl: string | null; sold: boolean }) {
  const album = p.telegramMessageIds.length > 1;
  return {
    caption: buildCaption(p, { ...opts, appUrl: album ? opts.appUrl : null }),
    reply_markup: album ? undefined : channelButtons(opts.appUrl, opts.buyUrl, opts.footer.username, opts.sold),
  };
}
