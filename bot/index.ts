// Telegram bot: superadmin telefon qo'shadi -> Mini App'ga joylanadi va (yoqilgan bo'lsa) umumiy kanalga e'lon tushadi.
// Xaridorlar botda faqat Mini App tugmasini ko'radi.
// Ishga tushirish: npm run bot  (long polling, alohida jarayon)
import "dotenv/config";
import "./safe-log"; // boshqa importlardan oldin: logda token ko'rinmasin
import { randomUUID } from "node:crypto";
import { Bot, InlineKeyboard, InputFile, Keyboard, GrammyError, type Context } from "grammy";
import { run, sequentialize, type RunnerHandle } from "@grammyjs/runner";
import type { Message } from "grammy/types";
import { PrismaPg } from "@prisma/adapter-pg";
import { Prisma, PrismaClient, type Product, type ProductCost, type Member, type ExternalListing } from "../src/generated/prisma/client";
import { slugify } from "../src/lib/slug";
import { formatPrice, conditionLabels } from "../src/lib/format";
import { buildCaption, buyLink, CAPTION_LIMIT, captionLength, channelPost, escapeHtml, escapeTags, footerGroups, miniAppLink, type AdFields } from "../src/lib/channel-post";
import { getContactUsername, getFooter, CONTACT_KEY, DELIVERY_OFF, POST_DELIVERY_KEY, POST_PHONE_KEY, POST_SHOP_KEY } from "../src/lib/contact";
import { CHANNEL_POSTING_KEY, channelName, connectChannel, getChannel, type Channel } from "../src/lib/channel-config";
import { productQuestion, sellerChatUrl } from "../src/lib/telegram";
import { getInstallmentTerms } from "../src/lib/installments";
import { formatMoney, moneyChoices, ownMoney, parseMoney, parseRate, priceText, usdToSom, type Money } from "../src/lib/money";
import { changePrice, NO_DISCOUNT } from "../src/lib/pricing";
import { getUsdRate, priceColumns, setUsdRate } from "../src/lib/usd";
import { recordInterest } from "../src/lib/interest";
import { searchProductIds } from "../src/lib/search";
import { recordSale, getSaleReport, type ReportKind, type SaleReport } from "../src/lib/sales";
import type { ListingDetails, Platform } from "../src/lib/listing-details";
import { DraftStore, type Draft, type Restored } from "./drafts";
import { fieldsFor, optionsFor, withUnit, type Field } from "./listing-fields";
import { ShopNotices } from "./shop-notices";
import { startShopServer, type SoldProduct } from "./shop-server";
import { CustomerForms, FORM_BUTTON } from "./customer-forms";
import { InfoRequests } from "./info-requests";
import { EmojiMenu } from "./emoji-menu";
import { Labels, PremiumEmojis } from "./premium-emoji";
import { offerButtons, SELL_BUTTON, SellOffers, sendOffer } from "./sell-offers";
import { guessBrand, imageIdFromUrl, parseUsername } from "../src/lib/text";
import { pendingListingText, pendingListingButtons, finalPrice, shopMoney } from "../src/lib/external-listing-view";
import { lockExternalPhone, onSale, unclearPrice } from "../src/lib/external-listings";
import { approveBatch, closeSoldPrices, reviewPrice, type PriceReview } from "../src/lib/external-prices";
import { EXTERNAL_SHOPS, shopName } from "../src/lib/external-shops";
import { buildNewBotPrompt } from "../src/lib/new-bot-prompt";
import { channelResyncQueue, finishChannelResync, queueChannelResync } from "../src/lib/channel-resync";

// ---------- Sozlamalar (.env) ----------

function required(name: string) {
  const v = process.env[name]?.trim();
  if (!v) {
    console.error(`${name} .env faylida berilmagan. Bot ishga tushmaydi.`);
    process.exit(1);
  }
  return v;
}

const TOKEN = required("TELEGRAM_BOT_TOKEN");
// Superadminlar (sotuvchi havolasini beradi, kanal tugmasini boshqaradi). Qolganlar sotuvchi havolasi orqali sotuvchi bo'ladi.
const SUPERADMIN_IDS = new Set(
  required("TELEGRAM_ADMIN_IDS")
    .split(/[,\s]+/)
    .filter(Boolean)
    .map(Number)
    .filter(Number.isSafeInteger),
);
required("DATABASE_URL");
const MINIAPP_URL = (process.env.MINIAPP_URL || process.env.SITE_URL || "").replace(/\/+$/, "");
const MINIAPP_SHORT_NAME = process.env.MINIAPP_SHORT_NAME?.trim() ?? ""; // BotFather'da berilgan Mini App qisqa nomi (ixtiyoriy)
const SITE_INTERNAL_URL = (process.env.SITE_INTERNAL_URL || MINIAPP_URL).replace(/\/+$/, "");
const REVALIDATE_SECRET = process.env.REVALIDATE_SECRET ?? "";
// Faqat sinov uchun: soxta Telegram serveri manzili
const API_ROOT = (process.env.TELEGRAM_API_ROOT || "https://api.telegram.org").replace(/\/+$/, "");

// Do'kon botlari shu portga yuboradi (faqat server ichidan ochiladi)
const SHOP_API_PORT = Number(process.env.SHOP_API_PORT) || 3222;

const MAX_PHOTOS = 5;
const MAX_PHOTO_BYTES = 10 * 1024 * 1024;

const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }) });

// ---------- Rollar ----------

type Actor = { kind: "super"; id: number } | { kind: "buyer"; id: number };
type MyContext = Context & { actor: Actor };
type Staff = Extract<Actor, { kind: "super" }>;

const bot = new Bot<MyContext>(TOKEN, { client: { apiRoot: API_ROOT } });

// Superadmin huquqi faqat TELEGRAM_ADMIN_IDS dan keladi. Boshqa hamma xaridor.
function actorFor(id: number): Actor {
  return SUPERADMIN_IDS.has(id) ? { kind: "super", id } : { kind: "buyer", id };
}

const isStaff = (a: Actor): a is Staff => a.kind === "super";

// Superadmin ham telefon egasi bo'la olishi uchun Member qatori (birinchi marta kerak bo'lganda yaratiladi)
async function ensureSelf(ctx: MyContext) {
  const from = ctx.from!;
  return db.member.upsert({
    where: { telegramId: BigInt(from.id) },
    update: {},
    create: {
      telegramId: BigInt(from.id),
      role: "SUPERADMIN",
      username: from.username ?? null,
      telegramUsername: from.username ?? "",
      name: from.first_name,
    },
  });
}

// ---------- Mini App havolalari ----------

const miniAppHttps = /^https:\/\//.test(MINIAPP_URL) ? MINIAPP_URL : null;
let botUsername = "";

// Kanal/xabarlardagi havola: Mini App'ni to'g'ridan-to'g'ri telefon sahifasida ochadi
const appLink = (param?: string) => miniAppLink(botUsername, MINIAPP_SHORT_NAME, param);
const productLink = (slug: string) => appLink(`p_${slug}`);

// ---------- Umumiy kanal sozlamasi ----------

async function globalChannelOn() {
  const row = await db.setting.findUnique({ where: { key: CHANNEL_POSTING_KEY } });
  return row?.value !== "off";
}

async function setGlobalChannel(on: boolean) {
  await saveSetting(CHANNEL_POSTING_KEY, on ? "on" : "off");
}

async function saveSetting(key: string, value: string) {
  await db.setting.upsert({ where: { key }, update: { value }, create: { key, value } });
}

// Kanal ulangan va e'lon yoqilgan bo'lsa, telefon kanalga ham chiqadi
async function activeChannel() {
  return (await globalChannelOn()) ? getChannel(db) : null;
}

// ---------- Yangi telefon qo'shish suhbati ----------

const drafts = new DraftStore(db);
const offers = new SellOffers(db, bot.api, SUPERADMIN_IDS);
const forms = new CustomerForms(db, bot.api, SUPERADMIN_IDS);
const info = new InfoRequests(db, bot.api, SUPERADMIN_IDS);
const emojis = new PremiumEmojis(db);
const emojiMenu = new EmojiMenu(emojis, bot.api);
const notices = new ShopNotices(db, bot.api, SUPERADMIN_IDS);

// Matn kutilayotgan boshqa so'rovlar (aloqa username, joylangan telefon narxi va tavsifi,
// yoki "telefon savdo botlari" oilasidan kelgan e'lonni qo'lda narx bilan tasdiqlash)
type PriceTarget =
  | { kind: "draft"; field: "price" | "cost" }
  | { kind: "productPrice"; productId: string }
  | { kind: "externalPrice"; listingId: string; shop: Money } // shop: admin ko'rgan do'kon narxi
  | { kind: "priceChange"; changeId: string; tag: string }; // tag: admin ko'rgan narxlar (src/lib/external-prices.ts)
type PostLine = "shop" | "phone" | "delivery";
type PromptBody =
  | { kind: "contactUsername"; back?: "post" } // back: «Post sozlamalari»dan kelgan
  | { kind: "postLine"; line: PostLine }
  | { kind: "channel" }
  | Exclude<PriceTarget, { kind: "draft" }>
  | { kind: "externalImage"; listingId: string; photos: string[]; timer?: NodeJS.Timeout } // photos: to'planayotgan file_id'lar (albom)
  | { kind: "productDescription"; productId: string }
  | { kind: "priceCurrency"; target: PriceTarget; value: number } // "350" yozildi: so'mmi yoki dollarmi?
  | { kind: "usdRate"; pending?: { target: PriceTarget; money: Money } } // pending: narx dollarda yozildi, lekin kurs hali yo'q edi
  | { kind: "emoji"; index: number } // «Emojilar»: premium emoji yoki ID kutilyapti
  | { kind: "newBotFolder" }
  | { kind: "newBotToken"; folder: string }
  | { kind: "newBotAdmin"; folder: string; token: string };
type Prompt = PromptBody & { at: number };
const prompts = new Map<number, Prompt>();
const PROMPT_TTL_MS = 5 * 60 * 1000; // javob kutish 5 daqiqadan keyin o'z-o'zidan bekor bo'ladi
type ExternalImagePrompt = Extract<Prompt, { kind: "externalImage" }>;

function setPrompt(uid: number, p: PromptBody) {
  prompts.set(uid, { ...p, at: Date.now() });
}

function getPrompt(uid: number) {
  const p = prompts.get(uid);
  if (p && Date.now() - p.at > PROMPT_TTL_MS) {
    prompts.delete(uid);
    return undefined;
  }
  return p;
}

function promptProductId(p: PromptBody | undefined) {
  if (!p) return undefined;
  const target = p.kind === "priceCurrency" ? p.target : p.kind === "usdRate" ? p.pending?.target : p;
  return target && "productId" in target ? target.productId : undefined;
}

// Menyu tugmasi yoki buyruq bosilsa, kutilayotgan javob (nom, username, narx, tavsif) bekor bo'ladi:
// aks holda keyingi oddiy matn (masalan qidiruv) noto'g'ri qabul qilinadi.
const MENU = {
  add: "➕ Yangi e'lon",
  list: "📋 Ro'yxat",
  admin: "⚙️ Boshqaruv",
  channel: "📣 Kanalga e'lon",
  contact: "✉️ Aloqa",
  // Faqat asosiy botning o'z e'lonlari (externalShopId yo'q) bo'yicha: 13 ta do'kon-botning
  // o'z hisobotiga kirgan sotuvlar bu yerga kirmaydi.
  report: "📊 Hisobot",
  forms: "📝 Anketalar",
  info: "❓ Ma'lumotnoma",
  app: "🛍 Mini App",
  help: "ℹ️ Yordam",
  // "Telefon savdo botlari" oilasidagi mustaqil do'kon-botlardan API orqali kelgan,
  // hali tasdiqlanmagan e'lonlar (odatda tasdiqlash so'rovi darhol xabar bilan keladi,
  // bu tugma faqat o'tkazib yuborilgan/ko'milib qolgan holatlar uchun).
  pending: "📨 Kutilayotgan e'lonlar",
  // "Telefon savdo botlari" oilasidagi mustaqil do'kon-botlar ro'yxati + yangisini qo'shish.
  bots: "🏪 Botlar",
};
const OLD_ADD = "➕ Yangi telefon"; // eski panel admin telefonida hali turgan bo'lishi mumkin
const MENU_LABELS = new Set([...Object.values(MENU), OLD_ADD]);
const CANCEL = "❌ Bekor qilish";
const labels = new Labels([...MENU_LABELS, CANCEL]);
bot.api.config.use(emojis.transformer(labels));

// Xabar yozish maydoni ostidagi asosiy panel: faqat xodim uchun (xaridorda Mini App tugmasi endi matn ostida, inline)
function menuFor(a: Actor) {
  if (!isStaff(a)) return undefined;
  const kb = new Keyboard();
  kb.text(MENU.add).text(MENU.list).row().text(MENU.admin).text(MENU.help).row().text(MENU.channel).text(MENU.contact);
  kb.row().text(MENU.report).text(MENU.forms);
  kb.row().text(MENU.info);
  kb.row().text(MENU.pending);
  kb.row().text(MENU.bots);
  // Panel tugmasidan to'g'ridan-to'g'ri ochilsa, Telegram kimligini bermaydi va Admin bo'limi chiqmaydi.
  // Shuning uchun bu oddiy tugma: bot javobida Mini App'ni ochadigan tugma yuboradi.
  if (miniAppHttps) kb.row().text(MENU.app);
  // persistent() qo'yilmaydi: u bilan Telegram panelni yopib-ochadigan belgini yashiradi, panel esa ekranning katta qismini egallaydi
  return kb.resized();
}

// E'lon to'ldirilayotganda asosiy panel o'rnida turadi: adashib boshqa tugma bosilib, e'lon yo'qolmasin
const cancelPanel = () => new Keyboard().text(CANCEL).resized().persistent();

function newDraft(platform?: Platform): Draft {
  return { step: "photos", editing: false, platform, photos: [], answers: {}, productId: randomUUID() };
}

const nextButton = () => new InlineKeyboard().text("➡️ Davom etish", "w:photos-done");

// Keyingi savolga o'tadi. Sharti bajarilmagan savollar tashlab ketiladi (ta'mirlanmagan bo'lsa, nimasi almashgani so'ralmaydi)
function advance(d: Draft) {
  const fields = fieldsFor(d);
  for (let i = fields.findIndex((f) => f.key === d.step) + 1; i < fields.length; i++) {
    const field = fields[i];
    if (field.condition && !field.condition(d.answers)) {
      d.answers[field.key] = null;
      continue;
    }
    // Tahrirlashda faqat shu javobga bog'liq savol qo'shimcha so'raladi
    if (d.editing && !field.condition) break;
    d.step = field.key;
    return;
  }
  d.step = "confirm";
  d.editing = false;
}

function draftDetails(d: Draft): ListingDetails {
  if (!d.platform) return {};
  const { battery_condition, condition, repaired, repaired_detail, faceid, truetone, fingerprint, kit, kit_detail, warranty, imei_registered, installment, delivery } = d.answers;
  return {
    platform: d.platform,
    battery_condition, condition, repaired, repaired_detail, faceid, truetone, fingerprint, kit, kit_detail, warranty, imei_registered, installment, delivery,
  };
}

// Holat aytilmagan bo'lsa, telefon «Yangi» deb ko'rsatilmaydi
function draftCondition({ platform, answers }: Draft) {
  const isNew = platform ? /yangi/i.test(answers.condition ?? "") : /ochilmagan|holati:?\s*yangi/i.test(answers.description ?? "");
  return isNew ? ("NEW" as const) : ("USED" as const);
}

function draftFields(d: Draft) {
  const a = d.answers;
  return {
    name: a.model ?? "",
    price: d.price ?? 0,
    priceUsd: d.priceUsd,
    storage: a.storage,
    ram: a.ram,
    color: a.color,
    battery: a.battery,
    processor: a.processor,
    condition: draftCondition(d),
    description: a.description,
    installment: a.installment === "Bor",
    details: draftDetails(d),
  } satisfies AdFields;
}

async function askMode(ctx: MyContext) {
  const kb = new InlineKeyboard()
    .text("✍️ Post matnini qo'lda yozish", "w:mode:manual")
    .row()
    .text("📱 Tezkor (iOS/Android savol-javob)", "w:mode:smart");
  await ctx.reply(
    [
      "➕ <b>Yangi e'lon</b>",
      "Qanday to'ldiramiz?",
      "✍️ <b>Qo'lda</b> — post matnini to'liq o'zingiz bitta xabar qilib yozasiz, bot faqat rasm, model, narx va tannarxni so'raydi.\n📱 <b>Tezkor</b> — avval iOS yoki Android deysiz, keyin bot shu turga mos savollarni (xotira, protsessor, holat, IMEI va h.k.) birma-bir so'raydi, tayyor shablon bo'yicha post qiladi.",
    ].join("\n\n"),
    { parse_mode: "HTML", reply_markup: kb },
  );
}

async function ask(ctx: MyContext, d: Draft) {
  if (d.step === "confirm") return showPreview(ctx, d);
  const fields = fieldsFor(d);
  const total = fields.length + 1; // + rasm
  if (d.step === "photos") {
    const warn = (await getChannel(db)) ? "" : `\n\n⚠️ Kanal hali ulanmagan: e'lon faqat Mini App'ga joylanadi. Ulash: «${MENU.channel}».`;
    return ctx.reply(`1/${total}. Telefon rasmini yuboring (1–${MAX_PHOTOS} ta, albom qilib ham bo'ladi).\nBirinchi rasm kanalga chiqadi.${warn}`, {
      reply_markup: cancelPanel(),
    });
  }
  const i = fields.findIndex((f) => f.key === d.step);
  const field = fields[i];
  const rows = [];
  const options = optionsFor(field, d.answers);
  for (let j = 0; j < options.length; j += 2) {
    rows.push(options.slice(j, j + 2).map((o, k) => InlineKeyboard.text(o, `w:opt:${field.key}:${j + k}`)));
  }
  if (!field.required) rows.push([InlineKeyboard.text("⏭ O'tkazib yuborish", `w:skip:${field.key}`)]);
  const text = typeof field.ask === "function" ? field.ask(d.answers) : field.ask;
  return ctx.reply(`${i + 2}/${total}. ${text}`, rows.length ? { reply_markup: new InlineKeyboard(rows) } : {});
}

async function setAnswer(ctx: MyContext, d: Draft, field: Field, value: string | null) {
  d.answers[field.key] = value;
  advance(d);
  await ask(ctx, d);
}

// Tannarx va foyda (faqat adminga). Valyutalari har xil bo'lsa, foyda so'mda hisoblanadi
async function costLines(p: { price: number; priceUsd?: number | null }, cost: Money) {
  const price = ownMoney(p);
  let profit: Money | null = null;
  if (price.currency === cost.currency) profit = { currency: price.currency, value: price.value - cost.value };
  else {
    const rate = await getUsdRate(db);
    if (rate) profit = { currency: "UZS", value: p.price - (cost.currency === "USD" ? usdToSom(cost.value, rate) : cost.value) };
  }
  const lines = [`🔒 Tannarx: ${formatMoney(cost)}`];
  if (profit) lines.push(`📈 Kutilayotgan foyda: <b>${formatMoney(profit)}</b>`);
  if (profit && profit.value < 0) lines.push("⚠️ Tannarx sotuv narxidan yuqori — zarar bo'ladi.");
  return lines;
}

async function draftCaption(ctx: MyContext, d: Draft, full = false) {
  const self = await ensureSelf(ctx);
  return buildCaption(draftFields(d), { footer: await getFooter(db, self.username), full });
}

const tooLong = async (ctx: MyContext, d: Draft) => captionLength(await draftCaption(ctx, d, true)) > CAPTION_LIMIT;

async function showPreview(ctx: MyContext, d: Draft) {
  // Narx yozilgandan keyin kurs o'zgargan bo'lishi mumkin
  const rate = d.priceUsd ? await getUsdRate(db) : null;
  if (d.priceUsd && rate) d.price = usdToSom(d.priceUsd, rate);
  const [channel, saved, shop] = await Promise.all([activeChannel(), getChannel(db), db.setting.findUnique({ where: { key: POST_SHOP_KEY } })]);
  const caption = await draftCaption(ctx, d);
  const length = captionLength(await draftCaption(ctx, d, true));
  const long = !!channel && length > CAPTION_LIMIT;

  const lines: string[] = [];
  if (long) {
    lines.push(`⚠️ Post juda uzun: ${length} belgi. Telegram rasm ostiga ko'pi bilan ${CAPTION_LIMIT} belgi sig'diradi. Matnni qisqartiring.`);
  } else if (channel) lines.push(`👆 Kanalda shunday ko'rinadi (+ «🛒 Olaman» tugmasi). Uzunligi: ${length}/${CAPTION_LIMIT} belgi.`);
  lines.push("", `📷 Rasmlar: ${d.photos.length} ta${d.photos.length > 1 ? " (kanalga birinchisi, Mini App'ga hammasi chiqadi)" : ""}`);
  if (d.cost) lines.push(...(await costLines({ price: d.price!, priceUsd: d.priceUsd }, d.cost)));
  if (!shop) lines.push("", "💡 Post oxiridagi do'kon nomi hali kiritilmagan. «📝 Post sozlamalari»da bir marta kiriting — har e'longa o'zi qo'shiladi.");
  if (!long) {
    lines.push(
      "",
      channel
        ? `«${escapeHtml(channelName(channel))}» kanaliga va Mini App'ga joylaymi?`
        : `⚠️ Kanalga chiqmaydi (${saved ? "e'lon o'chirilgan" : "kanal ulanmagan"}). Mini App'ga joylaymi?`,
    );
  }

  const kb = new InlineKeyboard();
  if (!long) kb.text(channel ? "✅ Kanalga joylash" : "✅ Mini App'ga joylash", "w:pub").row();
  if (!d.platform) kb.text("✏️ Matnni qayta yozish", "w:f:description");
  kb.text("📝 Post sozlamalari", "ps:menu").row();
  kb.text("✏️ Tahrirlash", "w:edit").text("🔄 Qaytadan", "w:restart").row();
  kb.text(CANCEL, "w:cancel");
  await ctx.replyWithPhoto(d.photos[0], { caption, parse_mode: "HTML" });
  return ctx.reply(lines.join("\n").trim(), { parse_mode: "HTML", reply_markup: kb });
}

// ---------- Post sozlamalari: har e'lon oxiridagi doimiy qatorlar ----------

const POST_LINES: Record<PostLine, { key: string; max: number; ask: string }> = {
  shop: { key: POST_SHOP_KEY, max: 100, ask: "📍 Do'kon nomi va shiorini yozing. Masalan: M-BRO MOBILE — FLAGMAN DUNYOSI" },
  phone: { key: POST_PHONE_KEY, max: 40, ask: "☎ Telefon raqamini postda qanday chiqishi kerak bo'lsa shunday yozing. Masalan: 90 841-38-18" },
  delivery: { key: POST_DELIVERY_KEY, max: 60, ask: "🚚 Yetkazib berish haqida qisqa yozing. Masalan: O'zbekiston bo'ylab\nHamma telefonning kanaldagi postida va saytdagi sahifasida chiqadi." },
};

async function showPostSettings(ctx: MyContext) {
  const footer = await getFooter(db, null);
  const none = "<i>kiritilmagan</i>";
  const end = footerGroups(footer).filter((g) => g.length).map((g) => g.join("\n")).join("\n\n");
  const text = [
    "📝 <b>Post sozlamalari</b>",
    "",
    "Har bir e'londagi doimiy qatorlar. Bir marta kiritasiz, keyin har postga o'zi qo'shiladi.",
    "",
    `📍 Do'kon nomi: ${footer.shop ? escapeHtml(footer.shop) : none}`,
    `📲 Username: ${footer.username ? `@${escapeHtml(footer.username)}` : none}`,
    `☎ Telefon: ${footer.phone ? escapeHtml(footer.phone) : none}`,
    `🚚 Yetkazib berish: ${footer.delivery ? escapeHtml(footer.delivery) : "<i>o'chirilgan</i>"}`,
    "",
    end ? `Post oxiri shunday chiqadi:\n\n${end}` : "Hozircha post oxiriga hech narsa qo'shilmaydi.",
  ].join("\n");
  const kb = new InlineKeyboard().text("📍 Do'kon nomi", "ps:shop").text("📲 Username", "ps:user").row().text("☎ Telefon", "ps:phone").text("🚚 Yetkazib berish", "ps:delivery");
  if (drafts.get(ctx.from!.id)?.step === "confirm") kb.row().text("⬅️ E'longa qaytish", "ps:back");
  await ctx.reply(text, { parse_mode: "HTML", reply_markup: kb });
}

async function savePostLine(ctx: MyContext, line: PostLine, text: string) {
  const { key, max } = POST_LINES[line];
  const value = text.split(/\s*\n\s*/).filter(Boolean).join(" / ");
  if (value.length > max) return ctx.reply(`Qisqaroq yozing: ko'pi bilan ${max} belgi.`);
  prompts.delete(ctx.from!.id);
  if (value === "-" && line !== "delivery") await db.setting.deleteMany({ where: { key } });
  else await saveSetting(key, value === "-" ? DELIVERY_OFF : value);
  if (line === "delivery") await refreshApp();
  await ctx.reply(value === "-" ? "🗑 O'chirildi." : "✅ Saqlandi. Kanaldagi e'lonlar ham birin-ketin yangilanadi.");
  refreshChannelPosts().catch((e) => console.error("Kanal e'lonlarini yangilab bo'lmadi:", e));
  return showPostSettings(ctx);
}

// ---------- Bazaga yozish va kanalga e'lon ----------

async function downloadPhoto(fileId: string) {
  const file = await bot.api.getFile(fileId);
  if (!file.file_path) throw new Error("Rasm faylini olib bo'lmadi");
  if (file.file_size && file.file_size > MAX_PHOTO_BYTES) throw new Error("Rasm juda katta (10 MB dan ortiq)");
  const res = await fetch(`${API_ROOT}/file/bot${TOKEN}/${file.file_path}`);
  if (!res.ok) throw new Error(`Rasmni yuklab bo'lmadi (${res.status})`);
  const data = Buffer.from(await res.arrayBuffer());
  return { data, mimeType: "image/jpeg" }; // Telegram rasmlari doim JPEG
}

type SlugFields = { name?: string | null; storage?: string | null; color?: string | null };

async function uniqueSlug(d: SlugFields, client: Prisma.TransactionClient) {
  const base = slugify([d.name, d.storage, d.color].filter(Boolean).join(" ")) || "telefon";
  let slug = base;
  for (let n = 2; await client.product.findUnique({ where: { slug } }); n++) slug = `${base}-${n}`;
  return slug;
}

// Ikki superadmin bir vaqtda bir xil telefon qo'shsa, slug band bo'lib qolishi mumkin: amalni qaytadan bajaramiz
async function retryTakenSlug<T>(work: () => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await work();
    } catch (e) {
      const taken = e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002";
      if (!taken || attempt >= 5) throw e;
    }
  }
}

async function createProduct(d: SlugFields, data: Omit<Prisma.ProductUncheckedCreateInput, "slug" | "price">, money: Money, client: Prisma.TransactionClient) {
  const price = await priceColumns(client, money);
  return client.product.create({ data: { ...data, ...price, slug: await uniqueSlug(d, client) }, include: { seller: true } });
}

// ---------- "Telefon savdo botlari" oilasidan kelgan e'lonlar (API orqali) ----------

// Har bir tashqi do'kon uchun "o'rinbosar" sotuvchi (manfiy telegramId — botga hech
// qachon kirmaydi, faqat Product.sellerId uchun). Kontakt sifatida umumiy
// CONTACT_KEY (yoki bo'lmasa shu yozuvning o'zi, lekin username'i yo'q) ishlatiladi.
async function externalSeller(tx: Prisma.TransactionClient, shopId: number, shopName: string) {
  return tx.member.upsert({
    where: { telegramId: BigInt(-shopId) },
    update: {},
    create: { telegramId: BigInt(-shopId), role: "SELLER", name: shopName, active: true, postToChannel: true },
  });
}

// Kanalga e'lon: tashqi botdan kelgan rasm BAYTLARI (bazadagi Image'lardan) orqali — bu
// bot o'z file_id'siga ega emas, chunki rasmni o'zi Telegram'dan olmagan.
async function postExternalToChannel(channel: Channel, p: ProductWithSeller, imageIds: string[]) {
  const image = imageIds.length ? await db.image.findUnique({ where: { id: imageIds[0] } }) : null;
  return image ? [await sendChannelPost(channel, p, new InputFile(image.data, "photo.jpg"))] : [];
}

// Navbatdagi e'lonni ko'rib chiqqan barcha adminlarning xabarlarini yangilaydi
// (biri tasdiqlasa/rad etsa, qolganlarga ham "allaqachon ko'rib chiqilgan" ko'rinsin).
async function updateNotifiedAdmins(notifiedMessages: unknown, text: string) {
  const notified = Array.isArray(notifiedMessages) ? (notifiedMessages as { adminId: number; messageId: number }[]) : [];
  for (const n of notified) {
    try {
      await bot.api.editMessageText(n.adminId, n.messageId, text, { parse_mode: "HTML", reply_markup: { inline_keyboard: [] } });
    } catch (e) {
      if (!(e instanceof GrammyError && /message is not modified/i.test(e.description))) {
        console.error("Pending e'lon xabarini yangilab bo'lmadi:", e instanceof Error ? e.message : e);
      }
    }
  }
}

// Tasdiqlangan deb belgilash va Product yaratish bitta tranzaksiyada: biri bajarilmasa, ikkalasi ham bekor bo'ladi va
// e'lon navbatda qoladi. `reviewed`: boshqa admin ko'rib chiqqan, `onSale`: shu telefon allaqachon sotuvda,
// `priceChanged`: admin tugmani bosguncha do'kon narxni o'zgartirgan.
async function approveListing(ctx: MyContext, listing: ExternalListing, money: Money): Promise<ProductWithSeller | "reviewed" | "onSale" | "priceChanged"> {
  return retryTakenSlug(() =>
    db.$transaction(async (tx) => {
      await lockExternalPhone(tx, listing);
      const now = await tx.externalListing.findUnique({ where: { id: listing.id }, select: { price: true, currency: true, status: true, imageIds: true } });
      const imageIds = now?.imageIds ?? []; // admin tugmani bosguncha rasm almashgan bo'lishi mumkin
      if (now?.status === "pending" && (now.price !== listing.price || now.currency !== listing.currency)) return "priceChanged" as const;
      const review = { reviewedBy: BigInt(ctx.from!.id), reviewedAt: new Date() };
      const claim = await tx.externalListing.updateMany({ where: { id: listing.id, status: "pending" }, data: { status: "approved", ...review } });
      if (claim.count === 0) return "reviewed" as const;
      if (await tx.product.findFirst({ where: onSale(listing), select: { id: true } })) {
        await tx.externalListing.update({ where: { id: listing.id }, data: { status: "cancelled" } });
        await tx.image.deleteMany({ where: { id: { in: imageIds } } });
        return "onSale" as const;
      }
      const seller = await externalSeller(tx, listing.shopId, listing.shopName);
      const product = await createProduct(
        listing,
        {
          sellerId: seller.telegramId,
          name: listing.name,
          brand: listing.brand,
          storage: listing.storage,
          ram: listing.ram,
          color: listing.color,
          // Yangi javobli do'kon boti holatni aytmagan bo'lsa, telefon «Yangi» deb ko'rsatilmaydi
          condition: listing.condition === "USED" || (listing.details && !listing.condition) ? "USED" : "NEW",
          details: listing.details ?? undefined,
          description: listing.description,
          screen: listing.screen,
          camera: listing.camera,
          battery: listing.battery,
          processor: listing.processor,
          installment: listing.installment,
          stock: 1,
          images: imageIds.map((id) => `/api/images/${id}`),
          externalShopId: listing.shopId,
          externalPhoneId: listing.externalPhoneId,
        },
        money,
        tx,
      );
      // Admin noaniq narxni dollar deb aniqladi: do'kon keyin yuboradigan narxlar ham shunday tushuniladi
      const currency = unclearPrice(listing) && money.currency === "USD" ? "USD" : listing.currency;
      await tx.externalListing.update({ where: { id: listing.id }, data: { productId: product.id, currency } });
      return product;
    }),
  );
}

// Tasdiqlangan telefonni kanalga joylaydi, natijasini admin uchun matn qilib qaytaradi
async function announceExternal(product: ProductWithSeller, imageIds: string[]) {
  const channel = await activeChannel();
  if (!channel) return "ℹ️ Kanalga e'lon o'chirilgan yoki kanal ulanmagan, faqat Mini App'ga joylandi.";
  try {
    const messages = await postExternalToChannel(channel, product, imageIds);
    if (messages.length) {
      const ids = messages.map((m) => m.message_id);
      const [now] = await db.product.updateManyAndReturn({ where: { id: product.id }, data: { telegramMessageIds: ids }, include: { seller: true } });
      // Joylash davom etayotganda do'kon telefonni sotgan yoki olib tashlagan bo'lishi mumkin
      if (!now) {
        await bot.api.deleteMessages(channel.id, ids);
        return "ℹ️ Do'kon telefonni shu orada olib tashladi, kanaldagi e'lon ham o'chirildi.";
      }
      if (now.stock === 0) await updateChannelPost(now, true);
    }
    return "📣 Kanalga joylandi.";
  } catch (e) {
    const why = e instanceof GrammyError ? e.description : e instanceof Error ? e.message : String(e);
    return `⚠️ Kanalga joylab bo'lmadi: ${why}`;
  }
}

// Tasdiqlash tugmasi va narx kiritilgandan keyingi umumiy qism
async function finishApproval(ctx: MyContext, listing: ExternalListing, money: Money) {
  let product: Awaited<ReturnType<typeof approveListing>>;
  try {
    product = await approveListing(ctx, listing, money);
  } catch (e) {
    console.error("Tashqi e'lonni tasdiqlashda xato:", e);
    await ctx.reply(`⚠️ <b>${escapeHtml(listing.name)}</b> joylanmadi: bazada xato. E'lon navbatda qoldi, qayta urinib ko'ring.`, {
      parse_mode: "HTML",
      reply_markup: new InlineKeyboard().text("🔁 Qayta urinish", `ext:approve:${listing.id}`),
    });
    return;
  }
  if (product === "reviewed") return ctx.reply("Bu e'lon allaqachon ko'rib chiqilgan yoki bekor qilingan.");
  if (product === "priceChanged") {
    return ctx.reply("Do'kon narxni hozirgina o'zgartirdi. Yangi narxni ko'rib, qayta tasdiqlang.", {
      reply_markup: new InlineKeyboard().text("🔁 Davom etish", `ext:approve:${listing.id}`),
    });
  }
  if (product === "onSale") {
    await updateNotifiedAdmins(listing.notifiedMessages, pendingListingText(listing, "duplicate"));
    return ctx.reply(`ℹ️ <b>${escapeHtml(listing.name)}</b> allaqachon sotuvda, takror e'lon yopildi.`, { parse_mode: "HTML" });
  }
  await refreshApp();
  const channelNote = await announceExternal(product, product.images.map(imageIdFromUrl).filter((i) => i !== null));
  await updateNotifiedAdmins(listing.notifiedMessages, pendingListingText(listing, "approved", ctx.from!.first_name));
  return ctx.reply(
    [`✅ <b>${escapeHtml(product.name)}</b> (${escapeHtml(listing.shopName)}) Mini App'ga qo'shildi, narxi: ${priceText(product)}.`, escapeTags(channelNote)].join("\n"),
    { parse_mode: "HTML" },
  );
}

// Navbatdagi e'londa admin yuborgan yangi rasm(lar) eskisi(lar)ni almashtiradi, narxga tegmaydi
async function finishExternalImageEdit(uid: number, prompt: ExternalImagePrompt) {
  // Bekor qilingan yoki boshqa ish boshlangan bo'lsa, rasm almashmaydi va yangi so'rovga tegilmaydi
  if (prompts.get(uid) !== prompt) return void (await bot.api.sendMessage(uid, "Rasm almashtirilmadi. Kerak bo'lsa, tugmani qayta bosib yuboring."));
  prompts.delete(uid);
  const { listingId, photos } = prompt;

  const newImageIds: string[] = [];
  try {
    for (const fileId of photos) {
      const { data, mimeType } = await downloadPhoto(fileId);
      const img = await db.image.create({ data: { mimeType, data } });
      newImageIds.push(img.id);
    }
  } catch (e) {
    if (newImageIds.length) await db.image.deleteMany({ where: { id: { in: newImageIds } } }).catch(() => {});
    return void bot.api.sendMessage(uid, `⚠️ Rasmni yuklab bo'lmadi: ${e instanceof Error ? e.message : String(e)}`);
  }

  // Tasdiqlash bilan bir vaqtga to'g'ri kelsa, navbat bilan bajariladi; eski rasmlar faqat almashgandan keyin o'chadi
  const updated = await db
    .$transaction(async (tx) => {
      const listing = await tx.externalListing.findUnique({ where: { id: listingId } });
      if (!listing) return null;
      await lockExternalPhone(tx, listing);
      const now = await tx.externalListing.findUnique({ where: { id: listingId } });
      if (now?.status !== "pending") return null;
      await tx.image.deleteMany({ where: { id: { in: now.imageIds } } });
      return tx.externalListing.update({ where: { id: listingId }, data: { imageIds: newImageIds } });
    })
    .catch((e) => {
      console.error("Do'kon e'loni rasmini almashtirishda xato:", e);
      return undefined;
    });
  if (!updated) {
    await db.image.deleteMany({ where: { id: { in: newImageIds } } }).catch(() => {});
    return void (await bot.api.sendMessage(uid, updated === null ? "Bu e'lon allaqachon ko'rib chiqilgan yoki topilmadi." : "⚠️ Rasm almashtirilmadi: bazada xato. Qayta urinib ko'ring."));
  }

  const cover = await db.image.findUnique({ where: { id: newImageIds[0] } });
  if (cover) await bot.api.sendPhoto(uid, new InputFile(cover.data, "photo.jpg"));
  await bot.api.sendMessage(uid, `✅ Rasm almashtirildi (${newImageIds.length} ta).\n\n${pendingListingText(updated)}`, {
    parse_mode: "HTML",
    reply_markup: new InlineKeyboard(pendingListingButtons(updated)),
  });
}

// ---------- Do'konlar o'zgartirgan narxlar va sotilgan telefonlar ----------

const reviewer = (ctx: MyContext) => ({ id: ctx.from!.id, name: ctx.from!.first_name });

// Narxi tasdiqlangan telefonlar: Mini App darhol, kanaldagi e'lonlar navbat bilan yangilanadi
async function showNewPrices(productIds: string[]) {
  await refreshApp();
  for (const id of productIds) {
    notices.add(async () => {
      const p = await db.product.findUnique({ where: { id }, include: { seller: true } });
      if (p) await updateChannelPost(p, p.stock === 0);
    });
  }
}

const PRICE_GONE = "Bu narx allaqachon ko'rib chiqilgan yoki telefon sotilgan";
const PRICE_CHANGED = "Narx hozirgina o'zgardi. Yangisini ko'rib, qayta tanlang";

// Admin yozgan narxdan keyingi javob (tugma bosilganda javob tugmaning o'zida chiqadi)
async function finishPriceReview(ctx: MyContext, r: PriceReview) {
  if (r.batchId) await notices.prices(r.batchId);
  if (!("productId" in r)) return ctx.reply(`${r.kind === "gone" ? PRICE_GONE : PRICE_CHANGED}.`);
  await showNewPrices([r.productId]);
  const p = await db.product.findUnique({ where: { id: r.productId } });
  return ctx.reply(p ? `✅ <b>${escapeHtml(p.name)}</b>: saytdagi yangi narx ${priceText(p)}.` : "✅ Narx yangilandi.", { parse_mode: "HTML" });
}

// Telefon sotilgan yoki o'chirilgan bo'lsa (do'konda, shu botda yoki admin panelda), kutayotgan narx so'rovi yopiladi
async function closePrices() {
  for (const batchId of await closeSoldPrices(db)) await notices.prices(batchId);
}

async function shopSold(products: SoldProduct[]) {
  const refreshed = await refreshApp();
  let channel: keyof typeof CHANNEL_NOTES = "none";
  for (const p of products) {
    const r = await updateChannelPost(p, true);
    if (r !== "none") channel = r;
  }
  await closePrices();
  const p = products[0];
  const where = { ok: "Saytda «Sotilgan», kanalda «SOTILDI» bo'ldi.", failed: "Saytda «Sotilgan» bo'ldi. ⚠️ Kanal e'lonini hozir tahrirlab bo'lmadi, o'zim qayta urinib ko'raman.", none: "Saytda «Sotilgan» bo'ldi." };
  const late = appNote(refreshed);
  notices.tell(
    `🤝 <b>${escapeHtml(p.seller.name || shopName(p.externalShopId ?? 0))}</b> sotdi: <b>${escapeHtml(p.name)}</b> (saytdagi narxi ${priceText(p)}).\n${where[channel]}${late ? `\n${late}` : ""}`,
  );
}

async function shopRemoved(products: Product[], shop: string) {
  await refreshApp();
  const ids = products.flatMap((p) => p.telegramMessageIds);
  const channel = ids.length ? await getChannel(db) : null;
  let note = "Saytdan o'chirildi.";
  if (channel) {
    note = await bot.api.deleteMessages(channel.id, ids).then(
      () => "Saytdan va kanaldan o'chirildi.",
      () => "Saytdan o'chirildi. ⚠️ Kanaldagi e'lonni o'chirib bo'lmadi, qo'lda o'chiring.",
    );
  }
  await closePrices();
  notices.tell(`🗑 <b>${escapeHtml(shop)}</b> sotuvdan oldi: <b>${escapeHtml(products[0].name)}</b> (saytdagi narxi ${priceText(products[0])}).\n${note}`);
}

async function showPendingExternalList(ctx: MyContext) {
  await closePrices();
  const [items, sellers, prices] = await Promise.all([
    db.externalListing.findMany({ where: { status: "pending" }, orderBy: { createdAt: "asc" }, take: 20 }),
    offers.waiting(),
    db.externalPriceBatch.findMany({ where: { changes: { some: { status: "pending" } } }, orderBy: { createdAt: "asc" }, take: 20, select: { id: true } }),
  ]);
  if (sellers.length) await ctx.reply(`💵 Odamlar taklif qilgan telefonlar: ${sellers.length} ta`);
  for (const o of sellers) await sendOffer(bot.api, ctx.from!.id, o);
  for (const b of prices) await notices.prices(b.id, ctx.from!.id);
  if (!items.length) return sellers.length || prices.length ? undefined : ctx.reply("📨 Hozircha kutilayotgan e'lon yo'q.");
  await ctx.reply(`📨 Kutilayotgan e'lonlar: ${items.length} ta`);
  for (const listing of items) {
    const images = await db.image.findMany({ where: { id: { in: listing.imageIds } } });
    const ordered = listing.imageIds.map((id) => images.find((i) => i.id === id)).filter((i): i is (typeof images)[number] => !!i);
    if (ordered.length) await ctx.replyWithPhoto(new InputFile(ordered[0].data, "photo.jpg"));
    await ctx.reply(pendingListingText(listing), { parse_mode: "HTML", reply_markup: new InlineKeyboard(pendingListingButtons(listing)) });
  }
}

// ---------- "🏪 Botlar" — telefon savdo botlari oilasi ----------

const NEXT_SHOP_ID_KEY = "externalNextShopId";

// Har chaqirilganda raqamni oshirib qaytaradi — ikki marta bir xil ID berilmasligi uchun.
// Do'kon EXTERNAL_SHOPS'ga qo'lda qo'shilgan bo'lsa, hisoblagich orqada qoladi: band raqamlardan keyingisi olinadi.
async function takeNextShopId() {
  const row = await db.setting.findUnique({ where: { key: NEXT_SHOP_ID_KEY } });
  const firstFree = Math.max(...Object.keys(EXTERNAL_SHOPS).map(Number)) + 1;
  const current = Math.max(Number(row?.value) || 0, firstFree);
  await db.setting.upsert({
    where: { key: NEXT_SHOP_ID_KEY },
    update: { value: String(current + 1) },
    create: { key: NEXT_SHOP_ID_KEY, value: String(current + 1) },
  });
  return current;
}

function botsListKeyboard() {
  const kb = new InlineKeyboard();
  for (const [id, name] of Object.entries(EXTERNAL_SHOPS)) kb.text(`${id}. ${name}`, `shop:info:${id}`).row();
  kb.text("➕ Yangi bot qo'shish", "shop:new");
  return kb;
}

async function showBotsMenu(ctx: MyContext, edit = false) {
  const text = "🏪 <b>Telefon savdo botlari</b>\n\nBiror botni tanlang, yoki yangisini qo'shing:";
  const kb = botsListKeyboard();
  if (edit) {
    await ctx.editMessageText(text, { parse_mode: "HTML", reply_markup: kb }).catch(() => ctx.reply(text, { parse_mode: "HTML", reply_markup: kb }));
  } else {
    await ctx.reply(text, { parse_mode: "HTML", reply_markup: kb });
  }
}

// Mini App keshini yangilash (aks holda yangi telefon 1 soatgacha kechikib chiqadi, sotilgani esa «sotuvda» bo'lib turadi).
// Sayt shu payt javob bermasa (masalan, qayta ishga tushayotgan bo'lsa), o'zi qayta uriniladi: 15 soniya, 30, 1 daqiqa...
// 5 daqiqagacha, muvaffaqiyatli bo'lguncha
const APP_RETRY_FIRST_MS = 15_000;
const APP_RETRY_MAX_MS = 5 * 60_000;
let appRetry: NodeJS.Timeout | undefined;
let appRetryMs = APP_RETRY_FIRST_MS;

async function refreshApp() {
  if (!SITE_INTERNAL_URL || !REVALIDATE_SECRET) return false;
  let ok = false;
  try {
    const res = await fetch(`${SITE_INTERNAL_URL}/api/revalidate`, {
      method: "POST",
      headers: { "x-revalidate-secret": REVALIDATE_SECRET },
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) console.error(`Mini App keshini yangilab bo'lmadi: ${res.status}`);
    ok = res.ok;
  } catch (e) {
    console.error("Mini App keshini yangilab bo'lmadi:", e instanceof Error ? e.message : e);
  }
  if (ok) {
    clearTimeout(appRetry);
    appRetry = undefined;
    appRetryMs = APP_RETRY_FIRST_MS;
  } else if (!appRetry) {
    appRetry = setTimeout(() => {
      appRetry = undefined;
      appRetryMs = Math.min(appRetryMs * 2, APP_RETRY_MAX_MS);
      void refreshApp();
    }, appRetryMs);
    appRetry.unref();
  }
  return ok;
}

// refreshApp() natijasi bo'yicha adminga qo'shimcha izoh ("" — hammasi joyida)
const appNote = (refreshed: boolean) =>
  refreshed
    ? ""
    : !SITE_INTERNAL_URL || !REVALIDATE_SECRET
      ? "ℹ️ Mini App'da bir oz kechikib ko'rinishi mumkin (REVALIDATE_SECRET sozlanmagan)."
      : "ℹ️ Mini App hozir javob bermadi, bir necha daqiqada o'zim yangilayman.";

type ProductWithSeller = Product & { seller: Member };

const postFor = async (p: ProductWithSeller, sold: boolean) =>
  channelPost(p, { footer: await getFooter(db, p.seller.username), appUrl: productLink(p.slug), buyUrl: buyLink(botUsername, p.id), sold });

// Kanalga birinchi rasm chiqadi, qolganlari Mini App'dagi telefon sahifasida (albomga tugma qo'yib bo'lmaydi)
async function sendChannelPost(channel: Channel, p: ProductWithSeller, photo: string | InputFile) {
  return bot.api.sendPhoto(channel.id, photo, { ...(await postFor(p, false)), parse_mode: "HTML" });
}

// "gone": kanaldagi xabar o'chirilgan, tahrirlaydigan narsa yo'q. "retry": vaqtincha xato (internet, Telegram cheklovi va h.k.)
async function editChannelPost(p: ProductWithSeller, sold: boolean) {
  const first = p.telegramMessageIds[0];
  const channel = first ? await getChannel(db) : null;
  if (!first || !channel) return "none" as const;
  try {
    await bot.api.editMessageCaption(channel.id, first, { ...(await postFor(p, sold)), parse_mode: "HTML" });
    return "ok" as const;
  } catch (e) {
    if (e instanceof GrammyError && /not modified/i.test(e.description)) return "ok" as const;
    if (e instanceof GrammyError && /message to edit not found|MESSAGE_ID_INVALID/i.test(e.description)) return "gone" as const;
    console.error("Kanal e'lonini tahrirlab bo'lmadi:", e instanceof Error ? e.message : e);
    return "retry" as const;
  }
}

// Tahrirlab bo'lmasa, telefon navbatga qo'yiladi va bot uni har daqiqada qayta yangilab ko'radi (resyncChannelPosts):
// aks holda sotilgan telefon kanalda «sotuvda» bo'lib qolib ketadi
async function updateChannelPost(p: ProductWithSeller, sold: boolean) {
  const startedAt = Date.now();
  const r = await editChannelPost(p, sold);
  if (r === "ok" || r === "gone") {
    // Navbatda turgan bo'lsa, endi kerak emas: keyingi daqiqada ortiqcha tahrirlanmasin
    if ((await channelResyncQueue(db))[p.id]) await finishChannelResync(db, [p.id], [], startedAt).catch(() => {});
  } else if (r === "retry") {
    await queueChannelResync(db, p.id).catch((e) => console.error("Kanal navbatiga yozib bo'lmadi:", e instanceof Error ? e.message : e));
    return "failed" as const;
  }
  return r === "ok" ? ("ok" as const) : ("none" as const);
}

const CHANNEL_NOTES = {
  ok: "✅ Mini App'da va kanalda yangilandi.",
  failed: "✅ Mini App'da yangilandi. ⚠️ Kanal e'lonini hozir tahrirlab bo'lmadi, o'zim qayta urinib ko'raman.",
  none: "✅ Mini App'da yangilandi.",
};

const RESYNC_BATCH = 10;

// Navbatdagi kanal e'lonlarini telefonning hozirgi holati bo'yicha qayta yangilaydi (har daqiqada, checkShopWork)
let resyncing = false;
async function resyncChannelPosts() {
  if (resyncing) return;
  resyncing = true;
  try {
    const startedAt = Date.now();
    const ids = Object.keys(await channelResyncQueue(db)).slice(0, RESYNC_BATCH);
    const done: string[] = [];
    const failed: string[] = [];
    for (const [i, id] of ids.entries()) {
      if (i) await sleep(CHANNEL_EDIT_GAP_MS);
      const p = await db.product.findUnique({ where: { id }, include: { seller: true } });
      const r = p ? await editChannelPost(p, p.stock === 0) : "gone";
      (r === "retry" ? failed : done).push(id);
    }
    const gaveUp = await finishChannelResync(db, done, failed, startedAt);
    if (ids.length) console.log(`Kanal e'lonlari qayta yangilandi: ${done.length} ta tayyor, ${failed.length} ta yana kutyapti`);
    for (const id of gaveUp) {
      const p = await db.product.findUnique({ where: { id } });
      if (!p) continue;
      notices.tell(
        `⚠️ <b>${escapeHtml(p.name)}</b>: kanaldagi e'lonni bir soat davomida yangilab bo'lmadi. ` +
          `Kanalda u hali ${p.stock > 0 ? "eski ko'rinishda" : "«sotuvda» bo'lib"} turgan bo'lishi mumkin, qo'lda tekshiring.`,
      );
    }
  } catch (e) {
    console.error("Kanal e'lonlarini qayta yangilab bo'lmadi:", e instanceof Error ? e.message : e);
  } finally {
    resyncing = false;
  }
}

// Joylangan telefonni o'zgartirib, Mini App va kanal e'lonini yangilaydi
async function updateProduct(ctx: MyContext, id: string, data: { money: Money } | { description: string }) {
  const p =
    "money" in data
      ? await db.$transaction((tx) => changePrice(tx, id, data.money))
      : await db.product.update({ where: { id }, data, include: { seller: true } });
  await refreshApp();
  const channel = await updateChannelPost(p, p.stock === 0);
  const { text, kb } = await productCard(p);
  await ctx.reply(`${text}\n\n${CHANNEL_NOTES[channel]}`, {
    parse_mode: "HTML",
    reply_markup: kb,
    link_preview_options: { is_disabled: true },
  });
}

const CHANNEL_EDIT_GAP_MS = 3000; // Telegram kanalda daqiqasiga taxminan 20 ta amalga ruxsat beradi
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// Aloqa username'i yoki kurs o'zgarganda sotuvdagi telefonlarning kanal e'lonlarini ham yangilaydi (fonda, sekin)
// Yangilanmay qolgan e'lonlar ID'larini qaytaradi
async function refreshChannelPosts(only: Prisma.ProductWhereInput = {}) {
  const failed: string[] = [];
  if (!(await getChannel(db))) return { total: 0, failed };
  const rows = await db.product.findMany({
    where: { ...only, stock: { gt: 0 }, telegramMessageIds: { isEmpty: false } },
    select: { id: true },
  });
  for (const [i, { id }] of rows.entries()) {
    if (i) await sleep(CHANNEL_EDIT_GAP_MS);
    // Kutish paytida sotilgan yoki o'zgargan bo'lishi mumkin: har safar yangisini o'qiymiz
    const p = await db.product.findUnique({ where: { id }, include: { seller: true } });
    if (p && (await updateChannelPost(p, p.stock === 0)) === "failed") failed.push(id);
  }
  return { total: rows.length, failed };
}

const RATE_IN_CHANNEL_KEY = "usdRateInChannel"; // kanaldagi e'lonlar qaysi kurs bilan yozilgan
// Post ko'rinishi o'zgarganda shu raqam oshiriladi: kanaldagi sotuvdagi e'lonlar bir marta yangi ko'rinishga o'tadi
const POST_STYLE = "3";
const POST_STYLE_KEY = "postStyleInChannel";
const RATE_CHECK_MS = 60_000;
let syncingRate = false;

// Kurs botda ham, admin panelda ham o'zgaradi. Dollarli telefonlarning kanal e'lonlarini doim bot yangilaydi:
// ish yarmida to'xtab qolsa, keyingi tekshiruvda yoki bot qayta ishga tushganda davom etadi
async function syncChannelRate() {
  if (syncingRate) return;
  syncingRate = true;
  try {
    if (!(await getChannel(db))) return;
    if ((await db.setting.findUnique({ where: { key: POST_STYLE_KEY } }))?.value !== POST_STYLE) {
      const { total, failed } = await refreshChannelPosts();
      // Vaqtinchalik xato (internet, Telegram cheklovi) bo'lsa, qolganlari yana bir marta uriniladi
      if (failed.length) await sleep(CHANNEL_EDIT_GAP_MS);
      const left = failed.length ? (await refreshChannelPosts({ id: { in: failed } })).failed : [];
      await saveSetting(POST_STYLE_KEY, POST_STYLE);
      console.log(`Kanal postlari yangi ko'rinishda: ${total - left.length} ta yangilandi, ${left.length} ta yangilanmadi${left.length ? `: ${left.join(", ")}` : ""}`);
    }
    for (;;) {
      const rate = await getUsdRate(db);
      const done = await db.setting.findUnique({ where: { key: RATE_IN_CHANNEL_KEY } });
      if (!rate || done?.value === String(rate)) return;
      await refreshChannelPosts({ priceUsd: { not: null } });
      const value = String(rate);
      await db.setting.upsert({ where: { key: RATE_IN_CHANNEL_KEY }, update: { value }, create: { key: RATE_IN_CHANNEL_KEY, value } });
    }
  } catch (e) {
    console.error("Kanal e'lonlarida kursni yangilab bo'lmadi:", e instanceof Error ? e.message : e);
  } finally {
    syncingRate = false;
  }
}

function channelLink(m: Message) {
  if (m.chat.type !== "channel") return null;
  return `https://t.me/${m.chat.username ?? `c/${String(m.chat.id).replace(/^-100/, "")}`}/${m.message_id}`;
}

async function publish(ctx: MyContext, d: Draft) {
  const seller = await ensureSelf(ctx);
  const status = await ctx.reply("⏳ Joylanmoqda…");
  const editStatus = (text: string, extra: object = {}) =>
    ctx.api.editMessageText(status.chat.id, status.message_id, text, extra).catch(() => ctx.reply(text, extra));

  // 1) Rasmlarni yuklab, bazaga yozish (qayta urinishda telefon allaqachon yozilgan bo'lsa, qayta yaratilmaydi)
  let product: ProductWithSeller;
  const existing = d.productId ? await db.product.findUnique({ where: { id: d.productId }, include: { seller: true } }) : null;
  if (existing) product = existing;
  else {
    const imageIds: string[] = [];
    try {
      for (const fileId of d.photos) {
        const { data, mimeType } = await downloadPhoto(fileId);
        const img = await db.image.create({ data: { mimeType, data } });
        imageIds.push(img.id);
      }
      const { name, storage, ram, color, battery, processor, condition, description, installment, details } = draftFields(d);
      const data = {
        id: d.productId,
        sellerId: seller.telegramId,
        name,
        brand: guessBrand(name) ?? (d.platform === "ios" ? "Apple" : "Boshqa"),
        storage: storage ?? null,
        ram: ram ?? null,
        color: color ?? null,
        battery: battery ?? null,
        processor: processor ?? null,
        condition,
        description: description ?? "",
        installment,
        details,
        cost: d.cost && { create: d.cost },
        stock: 1,
        images: imageIds.map((id) => `/api/images/${id}`),
      };
      const money = ownMoney({ price: d.price!, priceUsd: d.priceUsd });
      product = await retryTakenSlug(() => db.$transaction((tx) => createProduct(data, data, money, tx)));
    } catch (e) {
      // Yarim yuklangan rasmlar bazada qolib ketmasin
      if (imageIds.length) await db.image.deleteMany({ where: { id: { in: imageIds } } }).catch(() => {});
      throw e;
    }
  }
  const refreshed = await refreshApp();

  // 2) Kanalga e'lon (faqat yoqilgan bo'lsa)
  let channelNote: string;
  let postUrl: string | null = null;
  const channel = await activeChannel();
  if (product.telegramMessageIds.length) {
    channelNote = "📣 Kanalga allaqachon joylangan.";
  } else if (channel) {
    try {
      const message = await sendChannelPost(channel, product, d.photos[0]);
      product = await db.product.update({
        where: { id: product.id },
        data: { telegramMessageIds: [message.message_id] },
        include: { seller: true },
      });
      postUrl = channelLink(message);
      channelNote = "📣 Kanalga joylandi.";
    } catch (e) {
      const why = e instanceof GrammyError ? e.description : e instanceof Error ? e.message : String(e);
      channelNote = `⚠️ Kanalga joylab bo'lmadi: ${why}\n«${MENU.channel}» tugmasini bosib, kanalni tekshiring.`;
    }
  } else if (!(await getChannel(db))) {
    channelNote = `ℹ️ Kanal ulanmagan, faqat Mini App'ga joylandi. Ulash: «${MENU.channel}».`;
  } else {
    channelNote = "ℹ️ Kanalga e'lon o'chirilgan, faqat Mini App'ga joylandi.";
  }

  const link = productLink(product.slug);
  const lines = [
    `✅ <b>${escapeHtml(product.name)}</b> Mini App'ga qo'shildi.`,
    link ? `📲 ${escapeHtml(link)}` : null,
    appNote(refreshed) || null,
    escapeTags(channelNote),
  ].filter(Boolean);
  const kb = new InlineKeyboard();
  if (postUrl) kb.url("🔗 Kanalda ko'rish", postUrl).row();
  kb.text("⚙️ Boshqarish", `p:${product.id}`);
  await editStatus(lines.join("\n"), { parse_mode: "HTML", reply_markup: kb, link_preview_options: { is_disabled: true } });
  await ctx.reply("Yana nima qilamiz?", { reply_markup: menuFor(ctx.actor) });
}

// ---------- Ro'yxat va boshqaruv (sotildi / o'chirish) ----------

function shortPrice({ price: n, priceUsd }: Product) {
  if (priceUsd) return `${formatPrice(priceUsd)} $`;
  return n >= 1_000_000 ? `${(n / 1_000_000).toFixed(n % 1_000_000 ? 1 : 0).replace(".", ",")} mln` : formatPrice(n);
}

async function showList(ctx: MyContext, query?: string) {
  const a = ctx.actor;
  if (!isStaff(a)) return;
  const ids = query ? await searchProductIds(db, query) : null;
  const products = await db.product.findMany({
    where: ids ? { id: { in: ids } } : {},
    include: { seller: true },
    orderBy: { createdAt: "desc" },
    take: 20,
  });
  if (!products.length) {
    return ctx.reply(query ? `"${query}" bo'yicha telefon topilmadi.` : "Hozircha telefon yo'q.", {
      reply_markup: menuFor(a),
    });
  }
  const kb = new InlineKeyboard(
    products.map((p) => {
      const mark = !p.active ? "🚫" : p.stock > 0 ? "🟢" : "❌";
      const label = `${mark} ${p.name} ${p.storage ?? ""} · ${shortPrice(p)}`.replace(/\s+/g, " ");
      return [InlineKeyboard.text(label, `p:${p.id}`)];
    }),
  );
  return ctx.reply(
    `${query ? `"${escapeHtml(query)}" bo'yicha` : "Oxirgi"} telefonlar (🟢 sotuvda, ❌ sotilgan, 🚫 yashirin).\nBirini tanlang:`,
    { reply_markup: kb, parse_mode: "HTML" },
  );
}

async function productCard(p: ProductWithSeller) {
  const cost: ProductCost | null = await db.productCost.findUnique({ where: { productId: p.id } });
  const discount = p.oldPrice !== null && p.oldPrice > p.price;
  const state = !p.active ? "🚫 Mini App'da yashirin" : p.stock > 0 ? `🟢 Sotuvda (${p.stock} dona)` : "❌ Sotilgan";
  const lines = [
    `<b>${escapeHtml(p.name)}</b>`,
    [p.storage, p.color, (p.details as ListingDetails | null)?.condition ?? conditionLabels[p.condition]].filter(Boolean).map((s) => escapeHtml(s!)).join(" · "),
    `💰 ${priceText(p)}${discount ? ` (chegirma, avval ${p.oldPriceUsd ? `${formatPrice(p.oldPriceUsd)} $` : formatPrice(p.oldPrice!)})` : ""}`,
    p.externalShopId === null ? null : `🏪 Do'kon: ${escapeHtml(p.seller.name || shopName(p.externalShopId))}`,
    ...(cost ? await costLines(p, { currency: cost.currency as Money["currency"], value: cost.value }) : []),
    state,
    p.installment ? "💳 Bo'lib to'lash bor" : "💳 Bo'lib to'lash yo'q",
    p.telegramMessageIds.length ? "📣 Kanalda e'lon bor" : "📣 Kanalda e'lon yo'q",
  ].filter((l) => l !== null);
  const link = productLink(p.slug);
  if (link) lines.push(`📲 ${escapeHtml(link)}`);
  const kb = new InlineKeyboard();
  if (p.stock > 0) kb.text("❌ Sotildi", `sold:${p.id}`);
  else kb.text("🔄 Yana sotuvda", `back:${p.id}`);
  kb.text("🗑 O'chirish", `del:${p.id}`);
  kb.row().text("💰 Narxini o'zgartirish", `ed:price:${p.id}`).text("📝 Tavsifini o'zgartirish", `ed:desc:${p.id}`);
  kb.row().text(p.installment ? "💳 Bo'lib to'lashni o'chirish" : "💳 Bo'lib to'lashni yoqish", `inst:${p.installment ? "off" : "on"}:${p.id}`);
  if (discount) kb.row().text("🏷 Chegirmani olib tashlash", `disc:off:${p.id}`);
  return { text: lines.join("\n"), kb };
}

async function editCard(ctx: MyContext, p: ProductWithSeller, note?: string) {
  const { text, kb } = await productCard(p);
  await ctx
    .editMessageText(note ? `${text}\n\n${note}` : text, {
      parse_mode: "HTML",
      reply_markup: kb,
      link_preview_options: { is_disabled: true },
    })
    .catch(() => {});
}

// Mahsulotni olib, huquqni tekshiradi. Huquq bo'lmasa null.
async function loadProduct(ctx: MyContext, id: string) {
  const p = await db.product.findUnique({ where: { id }, include: { seller: true } });
  if (!p || !isStaff(ctx.actor)) return null;
  return p;
}

// ---------- Boshqaruv ----------

async function showAdminPanel(ctx: MyContext) {
  const [contact, rate] = await Promise.all([getContactUsername(db), getUsdRate(db)]);
  const kb = new InlineKeyboard()
    .text("✏️ Aloqa username'ini o'zgartirish", "ad:un")
    .row()
    .text(rate ? "💵 Dollar kursini o'zgartirish" : "💵 Dollar kursini kiritish", "ad:rate")
    .row()
    .text("✨ Emojilar", "em:at:0");
  const text = [
    "⚙️ <b>Boshqaruv</b>",
    contact
      ? `✉️ Aloqa: xaridorlar @${escapeHtml(contact)} ga yozadi`
      : "⚠️ Aloqa username'i kiritilmagan: «Sotuvchiga yozish» tugmasi chiqmaydi. «Aloqa username'ini o'zgartirish» ni bosing.",
    `💵 Dollar kursi: ${rate ? `1 $ = ${formatPrice(rate)} so'm` : "kiritilmagan"}`,
  ].join("\n");
  await ctx.reply(text, { parse_mode: "HTML", reply_markup: kb });
}

// Pastki panel tugmasi (✉️ Aloqa): avval hozirgi holatni ko'rsatadi, o'zgartirish ixtiyoriy
async function showContactPanel(ctx: MyContext) {
  const contact = await getContactUsername(db);
  const kb = new InlineKeyboard().text(contact ? "✏️ Username'ni o'zgartirish" : "✏️ Username kiritish", "ad:un");
  const text = contact
    ? `✉️ <b>Aloqa</b>\n\nXaridorlar @${escapeHtml(contact)} ga yozadi.`
    : "✉️ <b>Aloqa</b>\n\n⚠️ Username kiritilmagan: «Sotuvchiga yozish» tugmasi chiqmaydi.";
  await ctx.reply(text, { parse_mode: "HTML", reply_markup: kb });
}

// Boshqaruv ichidagi tugma, pastki panel ✉️ Aloqa paneli va u yerdagi "o'zgartirish" tugmasi shuni ishlatadi
async function promptContactUsername(ctx: MyContext, back?: "post") {
  setPrompt(ctx.from!.id, { kind: "contactUsername", back });
  await ctx.reply("✏️ Xaridorlar yozadigan Telegram username'ni yuboring (masalan <i>@mobil_olam</i>).", {
    parse_mode: "HTML",
    reply_markup: new InlineKeyboard().text(CANCEL, "pr:cancel"),
  });
}

// ---------- Hisobot (faqat asosiy botning o'z e'lonlari) ----------

const reportKb = () =>
  new InlineKeyboard()
    .text("Bugun", "rep:today")
    .text("Kecha", "rep:yesterday")
    .row()
    .text("Shu hafta", "rep:week")
    .text("Shu oy", "rep:month")
    .row()
    .text("O'tgan oy", "rep:lastmonth");

const REPORT_LIMIT = 4000; // Telegram xabari 4096 belgidan oshmaydi

function reportText(r: SaleReport) {
  const som = (n: number) => escapeHtml(formatMoney({ currency: "UZS", value: n }));
  const lines = [
    `📊 <b>Hisobot: ${escapeHtml(r.label)}</b>`,
    "",
    `✅ Sotildi: <b>${r.soldCount} ta</b>`,
    `💰 Tushum: ${som(r.revenue)}`,
    `📉 Tannarx: ${som(r.cost)}`,
    `📈 Foyda: <b>${som(r.profit)}</b>`,
  ];
  const known = r.soldCount - r.unknownCost;
  if (known > 0) lines.push(`➗ O'rtacha foyda: ${som(Math.round(r.profit / known))}`);
  if (r.unknownCost) lines.push(`⚠️ ${r.unknownCost} ta telefonning tannarxi noma'lum: tannarx va foydaga qo'shilmadi`);
  if (r.topModels.length) lines.push("", `🏆 Ko'p sotilgan: ${r.topModels.map((t) => `${escapeHtml(t.name)} (${t.count})`).join(", ")}`);

  const end = ["", `📦 Hozir sotuvda: ${r.stockCount} ta`];
  if (r.stockCount > 0) {
    const unknown = r.stockUnknownCost ? ` (${r.stockUnknownCost} tasiniki noma'lum)` : "";
    end.push(`   tannarxi: ${som(r.stockCost)}${unknown}, sotuv narxi: ${som(r.stockPrice)}`);
  }
  if (r.items.length) {
    const fmtDate = new Intl.DateTimeFormat("ru-RU", { timeZone: "Asia/Tashkent", day: "2-digit", month: "2-digit", year: "numeric" });
    lines.push("", "🧾 <b>Sotilganlar:</b>");
    let left = REPORT_LIMIT - [...lines, ...end].join("\n").length - 40; // 40: «… va yana N ta» qatori
    for (const [i, it] of r.items.entries()) {
      const profit = it.cost === null ? "" : `, foyda: ${som(it.price - it.cost)}`;
      const row = `• ${escapeHtml(it.name)} — ${som(it.price)} (${fmtDate.format(it.soldAt)})${profit}`;
      left -= row.length + 1;
      if (left < 0) {
        lines.push(`… va yana ${r.items.length - i} ta`);
        break;
      }
      lines.push(row);
    }
  }
  return [...lines, ...end].join("\n");
}

async function showReport(ctx: MyContext, kind: ReportKind, edit = false) {
  const text = reportText(await getSaleReport(db, kind));
  const extra = { parse_mode: "HTML", reply_markup: reportKb() } as const;
  if (!edit) return ctx.reply(text, extra);
  try {
    await ctx.editMessageText(text, extra);
  } catch (e) {
    if (e instanceof GrammyError && /not modified/i.test(e.description)) return;
    await ctx.reply(text, extra); // eski xabarni tahrirlab bo'lmasa, yangisi chiqadi
  }
}

// ---------- Kanal: ulash, yoqish va o'chirish ----------

const CHANNEL_RIGHTS = {
  can_post_messages: "Xabar joylash",
  can_edit_messages: "Xabarlarni tahrirlash",
  can_delete_messages: "Xabarlarni o'chirish",
} as const;

const BOT_RIGHTS = {
  is_anonymous: false,
  can_manage_chat: true,
  can_post_messages: true,
  can_edit_messages: true,
  can_delete_messages: true,
  can_manage_video_chats: false,
  can_restrict_members: false,
  can_promote_members: false,
  can_change_info: false,
  can_invite_users: false,
  can_post_stories: false,
  can_edit_stories: false,
  can_delete_stories: false,
  can_send_welcome_messages: false,
};

// Telegram admin'ning o'z kanallarini ko'rsatadi, tanlanganiga botni shu huquqlar bilan o'zi admin qiladi
const channelPickPanel = () =>
  new Keyboard()
    .requestChat("📢 Kanalni tanlash", 1, {
      chat_is_channel: true,
      user_administrator_rights: { ...BOT_RIGHTS, can_promote_members: true },
      bot_administrator_rights: BOT_RIGHTS,
      request_title: true,
      request_username: true,
    })
    .row()
    .text(CANCEL)
    .resized()
    .persistent();

// Kanalni Telegram'dan so'raydi va botga yetishmayotgan huquqlarni topadi. Kanal topilmasa: null
async function inspectChannel(ref: number | string) {
  try {
    const chat = await bot.api.getChat(ref);
    if (chat.type !== "channel") return "notChannel" as const;
    const all = Object.values(CHANNEL_RIGHTS) as string[];
    const missing = await bot.api.getChatMember(chat.id, bot.botInfo.id).then(
      (m) => (m.status !== "administrator" ? all : Object.entries(CHANNEL_RIGHTS).flatMap(([key, name]) => (m[key as keyof typeof CHANNEL_RIGHTS] ? [] : [name]))),
      (e) => {
        if (e instanceof GrammyError) return all; // bot kanalda yo'q
        throw e;
      },
    );
    return { channel: { id: chat.id, title: chat.title, username: chat.username } satisfies Channel, missing };
  } catch (e) {
    if (e instanceof GrammyError && (e.error_code === 400 || e.error_code === 403)) return null;
    throw e;
  }
}

const channelTitle = (c: Channel) => `<b>${escapeHtml(channelName(c))}</b>${c.title && c.username ? ` (@${escapeHtml(c.username)})` : ""}`;

async function showChannelPanel(ctx: MyContext, edit = false) {
  const [saved, on] = await Promise.all([getChannel(db), globalChannelOn()]);
  const kb = new InlineKeyboard();
  const lines = ["📣 <b>Kanalga e'lon</b>"];
  if (!saved) {
    lines.push("📢 Kanal: ulanmagan", "", "Kanal ulansa, yangi telefonlar unga o'zi joylanadi, sotilganda «SOTILDI» deb yoziladi.");
    kb.text("🔗 Kanal ulash", "ch:connect");
  } else {
    const found = await inspectChannel(saved.id);
    const live = found && found !== "notChannel" ? found : null;
    lines.push(`📢 Kanal: ${channelTitle(live?.channel ?? saved)}`, `E'lon: ${on ? "✅ yoqilgan" : "⛔ o'chirilgan"}`);
    if (!live) lines.push("", "⚠️ Bot bu kanalni topa olmayapti. Botni kanalga qayta admin qiling yoki kanalni qaytadan ulang.");
    else if (live.missing.length) lines.push("", `⚠️ Botga kanalda huquq yetishmayapti: ${live.missing.join(", ")}.`);
    kb.text(on ? "⛔ E'lonni o'chirish" : "✅ E'lonni yoqish", `ch:${on ? "off" : "on"}`).row().text("🔗 Boshqa kanal ulash", "ch:connect");
  }
  kb.row().text("📝 Post sozlamalari", "ps:menu");
  const text = lines.join("\n");
  if (edit) await ctx.editMessageText(text, { parse_mode: "HTML", reply_markup: kb }).catch(() => {});
  else await ctx.reply(text, { parse_mode: "HTML", reply_markup: kb });
}

async function promptChannel(ctx: MyContext) {
  // Kanal tanlash paneli «Bekor qilish» panelining o'rnini oladi: chala e'lon bilan aralashmasin
  if (drafts.get(ctx.from!.id)) return ctx.reply("Avval boshlangan e'lonni tugating yoki «Bekor qilish»ni bosing, keyin kanal ulang.");
  const [saved, posts] = await Promise.all([getChannel(db), db.product.count({ where: { telegramMessageIds: { isEmpty: false } } })]);
  setPrompt(ctx.from!.id, { kind: "channel" });
  const lines = [
    "Pastdagi «📢 Kanalni tanlash» tugmasini bosing va kanalingizni tanlang. Bot kanalga o'zi admin bo'ladi.",
    "",
    "Tugma ochilmasa, botni kanalga admin qilib, kanal nomini yozing: <i>@kanal_nomi</i>",
  ];
  if (saved && posts) {
    lines.push("", `⚠️ Boshqa kanal ulansa, ${channelTitle(saved)} dagi ${posts} ta e'lon endi yangilanmaydi (narxi o'zgarmaydi, «SOTILDI» yozilmaydi).`);
  }
  await ctx.reply(lines.join("\n"), { parse_mode: "HTML", reply_markup: channelPickPanel() });
}

async function tryConnectChannel(ctx: MyContext, ref: number | string) {
  const retry = new InlineKeyboard().text("🔄 Qayta tekshirish", `ch:try:${ref}`);
  const found = await inspectChannel(ref);
  if (found === "notChannel") return ctx.reply("Bu kanal emas. Guruh yoki odam emas, kanalni tanlang.");
  if (!found) {
    return ctx.reply("Kanal topilmadi. Nomi to'g'riligini va bot kanalda admin ekanini tekshiring.", { reply_markup: retry });
  }
  const { channel, missing } = found;
  if (missing.length) {
    return ctx.reply(
      [
        `⚠️ ${channelTitle(channel)} hali ulanmadi: botga huquq yetishmayapti.`,
        `Kanal → Administratorlar → @${escapeHtml(botUsername)} ga shularni yoqing: ${missing.join(", ")}.`,
      ].join("\n"),
      { parse_mode: "HTML", reply_markup: retry },
    );
  }
  await connectChannel(db, channel);
  prompts.delete(ctx.from!.id);
  return ctx.reply(`✅ ${channelTitle(channel)} ulandi. Endi yangi telefonlar shu kanalga ham joylanadi.`, {
    parse_mode: "HTML",
    reply_markup: drafts.get(ctx.from!.id) ? cancelPanel() : menuFor(ctx.actor),
  });
}

// ---------- Narx va dollar kursi ----------

const PRICE_HINT = "Narxni tushunmadim. Masalan: 12 500 000, 12,5 mln yoki 350$";
const cancelPrompt = () => new InlineKeyboard().text(CANCEL, "pr:cancel");

// Do'kon narxiga standart ustama qo'shib, markazda chiqadigan taklif narxini hisoblaydi
// (dollarda +10$, so'mda +30 000 so'm) — "Narx kiritib tasdiqlash" bosilganda tezkor tugma uchun.
function suggestedMarkupPrice(shop: Money): Money {
  const markup = shop.currency === "USD" ? 10 : 30_000;
  return { ...shop, value: shop.value + markup };
}

// Yozilgan narxni tushunadi. Valyutasi noaniq bo'lsa (350, 1200), avval so'raydi
async function takePrice(ctx: MyContext, target: PriceTarget, text: string) {
  const isCost = target.kind === "draft" && target.field === "cost";
  if (isCost && text === "0") return applyPrice(ctx, target, { currency: "UZS", value: 0 });
  const money = parseMoney(text);
  if (!money) return ctx.reply(PRICE_HINT);
  if (!("unclear" in money)) return applyPrice(ctx, target, money);
  // Narx dollarda bo'lsa, tannarx ham dollarda deb olinadi
  if (isCost && drafts.get(ctx.from!.id)?.priceUsd) return applyPrice(ctx, target, { currency: "USD", value: money.unclear });
  const kb = new InlineKeyboard();
  for (const m of moneyChoices(money.unclear)) kb.text(formatMoney(m), `cur:${m.currency}:${money.unclear}`);
  setPrompt(ctx.from!.id, { kind: "priceCurrency", target, value: money.unclear });
  return ctx.reply(`🤔 <b>${formatPrice(money.unclear)}</b>: bu so'mmi yoki dollarmi? Tanlang yoki narxni qaytadan yozing.`, {
    parse_mode: "HTML",
    reply_markup: kb,
  });
}

async function applyPrice(ctx: MyContext, target: PriceTarget, money: Money) {
  const uid = ctx.from!.id;
  const rate = money.currency === "USD" ? await getUsdRate(db) : null;
  if (money.currency === "USD" && !rate) return promptRate(ctx, { target, money });
  prompts.delete(uid);

  if (target.kind === "draft") {
    const d = drafts.get(uid);
    if (!d || d.step !== target.field) return ctx.reply("Bu savol eskirgan.");
    if (target.field === "cost") d.cost = money;
    else {
      d.price = rate ? usdToSom(money.value, rate) : money.value;
      d.priceUsd = rate ? money.value : null;
    }
    advance(d);
    return ask(ctx, d);
  }
  if (target.kind === "productPrice") {
    if (!(await loadProduct(ctx, target.productId))) return ctx.reply("Bu telefon topilmadi yoki sizga tegishli emas.");
    return updateProduct(ctx, target.productId, { money });
  }
  if (target.kind === "priceChange") return finishPriceReview(ctx, await reviewPrice(db, target.changeId, target.tag, reviewer(ctx), money));
  const listing = await db.externalListing.findUnique({ where: { id: target.listingId } });
  if (!listing || listing.status !== "pending") return ctx.reply("Bu e'lon endi mavjud emas yoki allaqachon ko'rib chiqilgan.");
  return finishApproval(ctx, { ...listing, price: target.shop.value, currency: target.shop.currency }, money);
}

async function promptRate(ctx: MyContext, pending?: { target: PriceTarget; money: Money }) {
  const rate = await getUsdRate(db);
  setPrompt(ctx.from!.id, { kind: "usdRate", pending });
  const now = pending
    ? "💵 Dollar kursi hali kiritilmagan. Avval kursni yozing, keyin narxni o'zim qo'yaman."
    : rate
      ? `💵 Hozirgi kurs: 1 $ = ${formatPrice(rate)} so'm. Yangi kursni yozing.`
      : "💵 1 dollar necha so'm? Kursni yozing.";
  await ctx.reply(`${now}\nMasalan: <i>12 100</i>`, { parse_mode: "HTML", reply_markup: cancelPrompt() });
}

async function takeRate(ctx: MyContext, text: string, pending?: { target: PriceTarget; money: Money }) {
  const rate = parseRate(text);
  if (!rate) return ctx.reply("Kursni tushunmadim. 1 dollar necha so'm ekanini yozing, masalan: 12 100");
  prompts.delete(ctx.from!.id);
  const before = await getUsdRate(db);
  const count = await setUsdRate(db, rate);
  await refreshApp();
  void syncChannelRate();
  await ctx.reply(
    [
      `✅ Kurs saqlandi: 1 $ = ${formatPrice(rate)} so'm${before && before !== rate ? ` (avval ${formatPrice(before)})` : ""}.`,
      count ? `Dollarda qo'yilgan ${count} ta telefonning so'mdagi narxi yangilandi. Kanaldagi e'lonlar birin-ketin yangilanadi.` : null,
    ]
      .filter(Boolean)
      .join("\n"),
  );
  if (pending) return applyPrice(ctx, pending.target, pending.money);
}

// ---------- Bot ----------

// Turli odamlarning xabarlari parallel bajariladi (biri rasm yuklayotganda boshqalar kutmaydi),
// bitta odamniki esa yuborilgan tartibda, birin-ketin. Bitta telefon ustidagi ishlar (joylash, sotildi, narx)
// ikki admindan kelsa ham birin-ketin boradi: aks holda kanal e'lonida eski holat qolib ketishi mumkin.
const PRODUCT_BUTTON = /^(?:sold|back|del|delok|inst:on|inst:off|disc:off|ed:clear):(.+)$/;

function orderKeys(ctx: Context) {
  if (!ctx.from) return [];
  const uid = ctx.from.id;
  const prompt = prompts.get(uid);
  const productIds = [
    PRODUCT_BUTTON.exec(ctx.callbackQuery?.data ?? "")?.[1],
    promptProductId(prompt),
    drafts.get(uid)?.productId,
  ];
  return [`u:${uid}`, ...new Set(productIds.filter((id) => !!id).map((id) => `p:${id}`))];
}

bot.use(sequentialize(orderKeys));

// Faqat shaxsiy chat. Har bir so'rov uchun rol aniqlanadi.
bot.use(async (ctx, next) => {
  if (ctx.chat?.type !== "private" || !ctx.from) return;
  ctx.actor = actorFor(ctx.from.id);
  // Premium emojili panel tugmasi emojisiz yozuv yuboradi: asl yozuviga qaytariladi
  const label = ctx.message?.text && labels.full(ctx.message.text);
  if (label) ctx.message.text = label;
  await next();
});

function helpFor(a: Actor) {
  if (a.kind === "buyer") {
    return "Salom! Bu telefonlar bozori. Telefonlarni ko'rish va sotuvchiga yozish uchun pastdagi tugmani bosing.\n\nTelefoningizni sotmoqchi bo'lsangiz, «Telefonimni sotaman»ni bosing.\n\nQanday telefon qidirayotganingizni bizga aytmoqchi bo'lsangiz, «Anketa to'ldirish»ni bosing.";
  }
  return [
    "Salom! Telefonlarni shu yerdan boshqarasiz.",
    "",
    "➕ <b>Yangi e'lon</b> yoki /yangi: matnni o'zingiz yozasiz yoki savollarga javob berasiz",
    "📋 <b>Ro'yxat</b> yoki /royxat: narx va tavsifni o'zgartirish, sotildi deb belgilash yoki o'chirish",
    "⚙️ <b>Boshqaruv</b>: aloqa username'i, dollar kursi va emojilar",
    "📣 <b>Kanalga e'lon</b>: kanal ulash, e'lonni yoqish/o'chirish, post oxiridagi qatorlar",
    "💵 /kurs: dollar kursini o'zgartirish",
    "✨ /emojilar: botlardagi emojilarni premium emojiga almashtirish",
    "✉️ <b>Aloqa</b>: xaridorlar yozadigan username'ni o'zgartirish",
    "📊 <b>Hisobot</b>: sotuvlar, tushum va foyda (faqat shu botning o'z e'lonlari)",
    "📝 <b>Anketalar</b>: mijozlar qoldirgan ism, raqam, tuman va qidirayotgan telefoni",
    "❓ <b>Ma'lumotnoma</b>: mijozga havola berasiz, bot undan naqd yoki muddatli to'lovni va davomini so'raydi",
    "🔎 Telefon nomini yozsangiz, qidirib beraman",
    "🛍 <b>Mini App</b>: xaridorlar ko'radigan ro'yxat va Admin bo'limi",
    "❌ <b>Bekor qilish</b> yoki /bekor: joriy ishni bekor qilish",
    "",
    "🎛 Pastki panelni yozish maydonidagi to'rt katakli belgi yopadi va ochadi. Belgi ko'rinmasa: /start",
  ].join("\n");
}

async function sendStart(ctx: MyContext) {
  const a = ctx.actor;
  if (a.kind === "buyer") {
    // Pastki panelda emas, xabar matni ostida (inline) tugma: Mini App shu yerdan ham to'g'ridan-to'g'ri ochiladi
    await Promise.all([offers.drop(a.id), forms.drop(a.id), info.pause(a.id)]);
    const kb = new InlineKeyboard();
    if (miniAppHttps) kb.webApp("🛍 Telefonlarni ko'rish", miniAppHttps).row();
    kb.add(SELL_BUTTON).row().add(FORM_BUTTON);
    return ctx.reply(helpFor(a), { reply_markup: kb });
  }
  return ctx.reply(helpFor(a), { parse_mode: "HTML", reply_markup: menuFor(a) });
}

// ---------- Kanaldagi «Olaman»: telefon botda ochiladi ----------

const CONTACT_ADMIN = "💬 Admin bilan bog'lanish";
const forSale = (p: Product) => p.active && p.stock > 0;
const uploaded = new Map<string, string>(); // rasm ID -> Telegram file_id: bitta rasm har xaridorga qayta yuklanmasin

async function sendCard(ctx: MyContext, image: string | undefined, caption: string, kb: InlineKeyboard) {
  const extra = { caption, parse_mode: "HTML" as const, reply_markup: kb };
  const imageId = image ? imageIdFromUrl(image) : null;
  const known = imageId ? uploaded.get(imageId) : undefined;
  if (known) {
    const sent = await ctx.replyWithPhoto(known, extra).catch(() => null);
    if (sent) return;
  }
  const row = imageId ? await db.image.findUnique({ where: { id: imageId } }) : null;
  if (!row) return ctx.reply(caption, { parse_mode: "HTML", reply_markup: kb });
  const sent = await ctx.replyWithPhoto(new InputFile(row.data, "photo.jpg"), extra);
  const fileId = sent.photo?.at(-1)?.file_id;
  if (fileId) uploaded.set(row.id, fileId);
}

const goneText = "😔 Kechirasiz, bu telefon sotilgan yoki sotuvdan olingan.";

async function showPhoneToBuyer(ctx: MyContext, id: string) {
  const p = await db.product.findUnique({ where: { id }, include: { seller: true } });
  // «Olaman»ni bosgan odam telefonni ko'rgan va olmoqchi. Statistika yozilmasa ham xaridorga javob boradi
  if (p?.active && !isStaff(ctx.actor))
    await recordInterest(db, ctx.from!.id, p, ["view", "buy"]).catch((e) => console.error("Qiziqish yozilmadi:", e));
  if (!p || !forSale(p)) {
    const kb = new InlineKeyboard();
    if (miniAppHttps) kb.webApp("🛍 Boshqa telefonlarni ko'rish", miniAppHttps);
    return ctx.reply(goneText, { reply_markup: kb });
  }
  const footer = await getFooter(db, p.seller.username);
  const chat = sellerChatUrl(footer.username, productQuestion(p));
  const kb = new InlineKeyboard();
  if (chat) kb.url(CONTACT_ADMIN, chat);
  else kb.text(CONTACT_ADMIN, `ask:${p.id}`);
  if (miniAppHttps) kb.row().webApp("🖼 Hamma rasmlar va batafsil", `${miniAppHttps}/phones/${p.slug}`);
  await sendCard(ctx, p.images[0], buildCaption(p, { footer }), kb);
}

// Aloqa username'i yo'q bo'lsa: xaridorning o'zi haqida adminlarga xabar boradi
const asked = new Map<string, number>(); // "odam:telefon" -> qachon
const ASK_AGAIN_MS = 30 * 60_000;

bot.callbackQuery(/^ask:([\w-]+)$/, async (ctx) => {
  const p = await db.product.findUnique({ where: { id: ctx.match[1] } });
  if (!p || !forSale(p)) return ctx.answerCallbackQuery({ text: goneText, show_alert: true });
  const { phone } = await getFooter(db, null);
  const key = `${ctx.from.id}:${p.id}`;
  let sent = Date.now() - (asked.get(key) ?? 0) < ASK_AGAIN_MS;
  if (!sent) {
    const who = `<a href="tg://user?id=${ctx.from.id}">${escapeHtml(ctx.from.first_name)}</a>${ctx.from.username ? ` (@${ctx.from.username})` : ""}`;
    const text = `🛒 <b>${escapeHtml(p.name)}</b> (${priceText(p)}) bo'yicha yozmoqchi: ${who}\n\nXaridorlar to'g'ridan-to'g'ri yozishi uchun «${MENU.contact}»da username kiriting.`;
    const results = await Promise.allSettled([...SUPERADMIN_IDS].map((id) => bot.api.sendMessage(id, text, { parse_mode: "HTML" })));
    sent = results.some((r) => r.status === "fulfilled");
    if (sent) asked.set(key, Date.now());
  }
  await ctx.answerCallbackQuery();
  const call = phone ? `\n☎ ${phone}` : "";
  await ctx.reply(sent ? `✅ Adminga xabar berdim, u sizga o'zi yozadi.${call}` : `Hozir adminga xabar yetmadi, birozdan keyin yana bosing.${call}`);
});

bot.command("start", async (ctx) => {
  const [, kind, id] = /^([pq])_([\w-]+)$/.exec(ctx.match.trim()) ?? [];
  if (!id) return sendStart(ctx);
  if (!isStaff(ctx.actor)) await Promise.all([offers.drop(ctx.actor.id), forms.drop(ctx.actor.id), info.pause(ctx.actor.id)]);
  if (kind === "q") return info.open(ctx, id, isStaff(ctx.actor));
  return showPhoneToBuyer(ctx, id);
});
bot.command("help", sendStart);

bot.use(async (ctx, next) => {
  const text = ctx.message?.text;
  // Rasm ham yangi ish boshlanganini bildiradi: keyin yozilgan telefon nomi username deb olinmasin
  // Bekor qilish so'rovni o'zi o'chiradi (nima bekor bo'lganini bilishi kerak)
  const cancel = !!text && /^\/(bekor|cancel)\b/.test(text);
  // "externalImage" aynan rasm kutadi — shu holatda rasm kelgani bilan o'zini o'chirib qo'ymasin
  const photoExpected = ctx.message?.photo && getPrompt(ctx.from!.id)?.kind === "externalImage";
  if ((ctx.message?.photo && !photoExpected) || (text && !cancel && (text.startsWith("/") || MENU_LABELS.has(text)))) prompts.delete(ctx.from!.id);
  await next();
});

// Xaridor uchun to'rtta ish bor: telefonini taklif qilish, anketa, admin yuborgan ma'lumotnoma va Mini App tugmasi
bot.use(async (ctx, next) => {
  if (isStaff(ctx.actor)) return next();
  // Bir vaqtda bitta suhbat: ikkinchisi boshlansa, birinchisining chala javoblari o'chadi
  const uid = ctx.from!.id;
  const data = ctx.callbackQuery?.data ?? "";
  if (data === SELL_BUTTON.callback_data) await Promise.all([forms.drop(uid), info.pause(uid)]);
  if (/^form:(start|new)$/.test(data)) await Promise.all([offers.drop(uid), info.pause(uid)]);
  if (/^info:(cash|installment):/.test(data)) await Promise.all([offers.drop(uid), forms.drop(uid)]);
  if ((await info.handle(ctx)) || (await forms.handle(ctx)) || (await offers.handle(ctx))) return;
  if (ctx.callbackQuery) return ctx.answerCallbackQuery({ text: "Ruxsat yo'q" });
  return sendStart(ctx);
});

// Har bir amaldan keyin chala e'lon bazaga yoziladi: bot qayta ishga tushsa ham davom ettirish mumkin
bot.use(async (ctx, next) => {
  try {
    await next();
  } finally {
    await drafts.save(ctx.from!.id);
  }
});

async function startDraft(ctx: MyContext) {
  const a = ctx.actor;
  if (!isStaff(a)) return;
  const old = drafts.get(ctx.from!.id);
  if (old?.photoTimer) clearTimeout(old.photoTimer);
  prompts.delete(ctx.from!.id);
  drafts.delete(ctx.from!.id);
  await askMode(ctx);
}

bot.command("yangi", startDraft);
bot.hears([MENU.add, OLD_ADD], startDraft);
bot.command("royxat", (ctx) => showList(ctx, ctx.match.trim() || undefined));
bot.hears(MENU.list, (ctx) => showList(ctx));
bot.command("kurs", (ctx) => (ctx.match.trim() ? takeRate(ctx, ctx.match) : promptRate(ctx)));
bot.command("hisobot", (ctx) => (ctx.actor.kind === "super" ? showReport(ctx, "today") : undefined));
bot.hears(MENU.help, sendStart);
bot.hears(MENU.app, async (ctx) => {
  if (!miniAppHttps) return;
  await ctx.reply("Mini App'ni ochish uchun bosing:", { reply_markup: new InlineKeyboard().webApp("🛍 Ochish", miniAppHttps) });
});

async function cancelWork(ctx: MyContext) {
  const d = drafts.get(ctx.from!.id);
  if (d?.photoTimer) clearTimeout(d.photoTimer);
  const had = !!d || !!getPrompt(ctx.from!.id);
  drafts.delete(ctx.from!.id);
  prompts.delete(ctx.from!.id);
  await ctx.reply(had ? "Bekor qilindi." : "Bekor qiladigan ish yo'q.", { reply_markup: menuFor(ctx.actor) });
}
bot.command(["bekor", "cancel"], cancelWork);
bot.hears(CANCEL, cancelWork);
// Narx, tavsif yoki username so'ralganda xabar ostidagi tugma
bot.callbackQuery("pr:cancel", async (ctx) => {
  await ctx.answerCallbackQuery();
  const had = !!getPrompt(ctx.from.id);
  prompts.delete(ctx.from.id);
  await ctx.editMessageText(had ? "Bekor qilindi." : "Bu so'rov allaqachon yopilgan.").catch(() => {});
});

bot.hears(MENU.admin, (ctx) => (ctx.actor.kind === "super" ? showAdminPanel(ctx) : undefined));

bot.hears(MENU.channel, (ctx) => (ctx.actor.kind === "super" ? showChannelPanel(ctx) : undefined));
bot.on("message:chat_shared", (ctx) => (ctx.actor.kind === "super" ? tryConnectChannel(ctx, ctx.message.chat_shared.chat_id) : undefined));
bot.hears(MENU.contact, (ctx) => (ctx.actor.kind === "super" ? showContactPanel(ctx) : undefined));
bot.hears(MENU.report, (ctx) => (ctx.actor.kind === "super" ? showReport(ctx, "today") : undefined));
bot.hears(MENU.forms, (ctx) => (ctx.actor.kind === "super" ? forms.list(ctx) : undefined));
bot.callbackQuery(/^forms:(\d+)$/, async (ctx) => {
  if (!isStaff(ctx.actor)) return ctx.answerCallbackQuery({ text: "Ruxsat yo'q" });
  await ctx.answerCallbackQuery();
  await forms.list(ctx, Number(ctx.match[1]), true);
});

bot.hears(MENU.info, (ctx) => info.menu(ctx));
bot.callbackQuery("iq:link", async (ctx) => {
  await ctx.answerCallbackQuery();
  await info.link(ctx, botUsername);
});
bot.callbackQuery(/^iq:list(?::(\d+))?$/, async (ctx) => {
  await ctx.answerCallbackQuery();
  await info.list(ctx, Number(ctx.match[1] ?? 0), ctx.match[1] !== undefined);
});
bot.callbackQuery(/^iq:view:([\w-]+)$/, async (ctx) => {
  await ctx.answerCallbackQuery();
  await info.view(ctx, ctx.match[1]);
});
bot.callbackQuery(/^iq:(full|hide):([\w-]+)$/, async (ctx) => {
  await ctx.answerCallbackQuery();
  await info.reveal(ctx, ctx.match[2], ctx.match[1] === "full");
});
bot.callbackQuery(/^iq:(del|keep|delok):([\w-]+)$/, async (ctx) => {
  await ctx.answerCallbackQuery();
  await info.remove(ctx, ctx.match[1], ctx.match[2]);
});

bot.hears(MENU.pending, (ctx) => (ctx.actor.kind === "super" ? showPendingExternalList(ctx) : undefined));
bot.hears(MENU.bots, (ctx) => (ctx.actor.kind === "super" ? showBotsMenu(ctx) : undefined));

bot.callbackQuery("shop:list", async (ctx) => {
  if (!isStaff(ctx.actor)) return ctx.answerCallbackQuery({ text: "Ruxsat yo'q" });
  await ctx.answerCallbackQuery();
  await showBotsMenu(ctx, true);
});

bot.callbackQuery(/^shop:info:(\d+)$/, async (ctx) => {
  if (!isStaff(ctx.actor)) return ctx.answerCallbackQuery({ text: "Ruxsat yo'q" });
  await ctx.answerCallbackQuery();
  const id = Number(ctx.match[1]);
  const [active, pending, prices] = await Promise.all([
    db.product.count({ where: { externalShopId: id, active: true, stock: { gt: 0 } } }),
    db.externalListing.count({ where: { shopId: id, status: "pending" } }),
    db.externalPriceChange.count({ where: { status: "pending", batch: { shopId: id } } }),
  ]);
  const text = [
    `🏪 <b>${escapeHtml(shopName(id))}</b> (ID: ${id})`,
    "",
    `📦 Hozir sotuvda: ${active} ta`,
    `📨 Tasdiq kutayotgan e'lonlar: ${pending} ta`,
    `💰 Tasdiq kutayotgan narxlar: ${prices} ta`,
  ].join("\n");
  const kb = new InlineKeyboard().text("⬅️ Orqaga", "shop:list");
  await ctx.editMessageText(text, { parse_mode: "HTML", reply_markup: kb }).catch(() => ctx.reply(text, { parse_mode: "HTML", reply_markup: kb }));
});

bot.callbackQuery("shop:new", async (ctx) => {
  if (!isStaff(ctx.actor)) return ctx.answerCallbackQuery({ text: "Ruxsat yo'q" });
  await ctx.answerCallbackQuery();
  setPrompt(ctx.from.id, { kind: "newBotFolder" });
  await ctx.reply("📁 Yangi botning papka nomini yozing (masalan: yangibot). Faqat harf/raqam/bo'shliq/tire, \"/\" bo'lmasin:");
});

// ----- Sotuvchi tugmalari -----

// Tugmada yangi holat yozilgan: ikki marta bosilsa yoki eski xabardagisi bosilsa ham teskarisiga aylanib ketmaydi
bot.callbackQuery(/^ch:(on|off)$/, async (ctx) => {
  if (ctx.actor.kind !== "super") return ctx.answerCallbackQuery({ text: "Ruxsat yo'q" });
  const on = ctx.match[1] === "on";
  await setGlobalChannel(on);
  await ctx.answerCallbackQuery({ text: on ? "Kanalga e'lon yoqildi" : "Kanalga e'lon o'chirildi" });
  await showChannelPanel(ctx, true);
});

bot.callbackQuery("ch:connect", async (ctx) => {
  if (ctx.actor.kind !== "super") return ctx.answerCallbackQuery({ text: "Ruxsat yo'q" });
  await ctx.answerCallbackQuery();
  await promptChannel(ctx);
});

bot.callbackQuery(/^ch:try:(@\w+|-?\d+)$/, async (ctx) => {
  if (ctx.actor.kind !== "super") return ctx.answerCallbackQuery({ text: "Ruxsat yo'q" });
  await ctx.answerCallbackQuery({ text: "Tekshirilmoqda…" });
  const ref = ctx.match[1];
  await tryConnectChannel(ctx, ref.startsWith("@") ? ref : Number(ref));
});

bot.callbackQuery("ad:un", async (ctx) => {
  if (ctx.actor.kind !== "super") return ctx.answerCallbackQuery({ text: "Ruxsat yo'q" });
  await ctx.answerCallbackQuery();
  await promptContactUsername(ctx);
});

bot.callbackQuery(/^rep:(today|yesterday|week|month|lastmonth)$/, async (ctx) => {
  if (ctx.actor.kind !== "super") return ctx.answerCallbackQuery({ text: "Ruxsat yo'q" });
  await ctx.answerCallbackQuery();
  await showReport(ctx, ctx.match[1] as ReportKind, true);
});

bot.command("emojilar", (ctx) => (ctx.actor.kind === "super" ? emojiMenu.card(ctx, 0) : undefined));
bot.callbackQuery(/^em:(at|all|set|off):(\d+)$/, async (ctx) => {
  await ctx.answerCallbackQuery();
  const [, what, n] = ctx.match;
  const index = Number(n);
  if (getPrompt(ctx.from.id)?.kind === "emoji") prompts.delete(ctx.from.id);
  if (what === "at") return emojiMenu.card(ctx, index, true);
  if (what === "all") return emojiMenu.grid(ctx, index, true);
  if (what === "off") return emojiMenu.off(ctx, index);
  const question = emojiMenu.ask(index);
  if (!question) return;
  setPrompt(ctx.from.id, { kind: "emoji", index });
  await ctx.reply(question, { parse_mode: "HTML", reply_markup: new InlineKeyboard().text(CANCEL, "pr:cancel") });
});

bot.callbackQuery("ad:rate", async (ctx) => {
  await ctx.answerCallbackQuery();
  await promptRate(ctx);
});

// "350" yozilgandan keyingi savol: tanlangan valyuta bilan davom etamiz
bot.callbackQuery(/^cur:(USD|UZS):(\d+)$/, async (ctx) => {
  await ctx.answerCallbackQuery();
  await ctx.editMessageReplyMarkup().catch(() => {});
  const prompt = getPrompt(ctx.from.id);
  const value = Number(ctx.match[2]);
  const money = moneyChoices(value).find((m) => m.currency === ctx.match[1]);
  if (prompt?.kind !== "priceCurrency" || prompt.value !== value || !money) return ctx.reply("Bu savol eskirgan. Narxni qaytadan yozing.");
  await applyPrice(ctx, prompt.target, money);
});

// Fayl ko'rinishidagi rasmni kanalga rasm qilib qayta yuborib bo'lmaydi: oddiy rasm qilib yuborishni so'raymiz
bot.on("message:document", (ctx) =>
  ctx.reply("Rasmni fayl emas, oddiy rasm (📷 Photo) qilib yuboring: yuborishda «Siqish / Compress» belgisini qoldiring."),
);

async function sendPhotosNotice(uid: number, d: Draft) {
  const more =
    d.photos.length >= MAX_PHOTOS ? "Ko'pi bilan shuncha. «➡️ Davom etish»ni bosing." : "Yana rasm yuboring yoki «➡️ Davom etish»ni bosing (yoki modelni yozing).";
  await bot.api.sendMessage(uid, `✅ ${d.photos.length} ta rasm qabul qilindi. ${more}`, { reply_markup: nextButton() });
}

function finishPhotos(d: Draft) {
  if (d.photoTimer) clearTimeout(d.photoTimer);
  d.photoTimer = undefined;
  if (d.editing) {
    d.step = "confirm";
    d.editing = false;
  } else advance(d);
}

// Rasmlar. Bo'sh turganda rasm yuborilsa, post matni qo'lda yoziladigan e'lon boshlanadi.
bot.on("message:photo", async (ctx) => {
  const uid = ctx.from.id;
  const fileId = ctx.message.photo.at(-1)?.file_id;
  if (!fileId) return;

  const prompt = getPrompt(uid);
  if (prompt?.kind === "externalImage") {
    if (prompt.photos.length < MAX_PHOTOS) prompt.photos.push(fileId);
    // Albom rasmlari alohida xabar bo'lib keladi: oxirgisidan keyin bittada almashtiriladi
    clearTimeout(prompt.timer);
    prompt.timer = setTimeout(
      () => finishExternalImageEdit(uid, prompt).catch((e) => console.error("Do'kon e'loni rasmini almashtirishda xato:", e)),
      1200,
    );
    return;
  }

  let d = drafts.get(uid);
  if (!d) {
    d = newDraft();
    drafts.set(uid, d);
    await ctx.reply("➕ Yangi e'lon boshlandi (matnini o'zingiz yozasiz).", { reply_markup: cancelPanel() });
  }
  if (d.step !== "photos") {
    return ctx.reply("Hozir rasm emas, boshqa ma'lumot kutilyapti. Qaytadan boshlash uchun «Bekor qilish»ni bosing, so'ng rasm yuboring.");
  }
  if (d.photos.length >= MAX_PHOTOS) return;
  d.photos.push(fileId);

  // Albomdagi har bir rasmga alohida javob bermaslik uchun biroz kutamiz
  if (d.photoTimer) clearTimeout(d.photoTimer);
  const draft = d;
  d.photoTimer = setTimeout(() => {
    draft.photoTimer = undefined;
    if (drafts.get(uid) !== draft || draft.step !== "photos") return;
    sendPhotosNotice(uid, draft)
      .then(() => drafts.save(uid))
      .catch(console.error);
  }, 1200);
});

bot.callbackQuery("w:photos-done", async (ctx) => {
  await ctx.answerCallbackQuery();
  const d = drafts.get(ctx.from.id);
  if (!d || d.step !== "photos" || !d.photos.length) return;
  await ctx.editMessageReplyMarkup().catch(() => {});
  finishPhotos(d);
  await ask(ctx, d);
});

// To'ldirish usuli: qo'lda yoki savol-javob (unda avval iOS yoki Android tanlanadi)
bot.callbackQuery(/^w:mode:(manual|smart|ios|android)$/, async (ctx) => {
  if (drafts.get(ctx.from.id)) return ctx.answerCallbackQuery({ text: "Avval boshlangan e'lonni tugating yoki bekor qiling.", show_alert: true });
  await ctx.answerCallbackQuery();
  await ctx.editMessageReplyMarkup().catch(() => {});
  const mode = ctx.match[1];
  if (mode === "smart") {
    return ctx.reply("📱 Qaysi turi?", {
      reply_markup: new InlineKeyboard().text("🍏 iOS (iPhone)", "w:mode:ios").text("🤖 Android", "w:mode:android"),
    });
  }
  const d = newDraft(mode === "manual" ? undefined : (mode as Platform));
  drafts.set(ctx.from.id, d);
  await ask(ctx, d);
});

bot.callbackQuery("w:restart", async (ctx) => {
  await ctx.answerCallbackQuery();
  if (drafts.get(ctx.from.id)?.publishing) return;
  await ctx.editMessageReplyMarkup().catch(() => {});
  await startDraft(ctx);
});

// Tugma orqali javoblar. Savol kaliti tugmada yozilgan: eski savolning tugmasi hozirgisiga javob bo'lib qolmaydi
bot.callbackQuery(/^w:(opt|skip):(\w+)(?::(\d+))?$/, async (ctx) => {
  const d = drafts.get(ctx.from.id);
  const field = d && fieldsFor(d).find((f) => f.key === d.step);
  if (!d || !field || field.key !== ctx.match[2]) return ctx.answerCallbackQuery({ text: "Bu tugma eskirgan" });
  const value = ctx.match[1] === "opt" ? optionsFor(field, d.answers)[Number(ctx.match[3])] : null;
  if (value === undefined || (value === null && field.required)) return ctx.answerCallbackQuery({ text: "Bu tugma eskirgan" });
  await ctx.answerCallbackQuery(value ? { text: value } : undefined);
  await ctx.editMessageReplyMarkup().catch(() => {});
  await setAnswer(ctx, d, field, value);
});

bot.callbackQuery("w:edit", async (ctx) => {
  await ctx.answerCallbackQuery();
  const d = drafts.get(ctx.from.id);
  if (!d || d.step !== "confirm" || d.publishing) return;
  const buttons = [
    InlineKeyboard.text("Rasmlar", "w:f:photos"),
    ...fieldsFor(d)
      .filter((f) => !f.condition || f.condition(d.answers))
      .map((f) => InlineKeyboard.text(f.label, `w:f:${f.key}`)),
  ];
  const rows = [];
  for (let i = 0; i < buttons.length; i += 3) rows.push(buttons.slice(i, i + 3));
  await ctx.editMessageText("Nimani o'zgartiramiz?", { reply_markup: new InlineKeyboard(rows) });
});

bot.callbackQuery(/^w:f:(\w+)$/, async (ctx) => {
  await ctx.answerCallbackQuery();
  const d = drafts.get(ctx.from.id);
  const key = ctx.match[1];
  if (!d || d.step !== "confirm" || d.publishing || (key !== "photos" && !fieldsFor(d).some((f) => f.key === key))) return;
  await ctx.editMessageReplyMarkup().catch(() => {});
  d.step = key;
  d.editing = true;
  if (key === "photos") d.photos = [];
  await ask(ctx, d);
});

bot.callbackQuery(/^ps:(menu|shop|user|phone|delivery|back)$/, async (ctx) => {
  await ctx.answerCallbackQuery();
  const what = ctx.match[1];
  if (what === "menu") return showPostSettings(ctx);
  if (what === "user") return promptContactUsername(ctx, "post");
  if (what === "back") {
    prompts.delete(ctx.from.id);
    const d = drafts.get(ctx.from.id);
    return d?.step === "confirm" ? showPreview(ctx, d) : ctx.reply(`E'lon topilmadi. «${MENU.add}»ni bosing.`);
  }
  const line = what as PostLine;
  setPrompt(ctx.from.id, { kind: "postLine", line });
  await ctx.reply(`${POST_LINES[line].ask}\n\nO'chirish uchun «-» yozing.`, { reply_markup: cancelPrompt() });
});

bot.callbackQuery("w:cancel", async (ctx) => {
  await ctx.answerCallbackQuery();
  drafts.delete(ctx.from.id);
  await ctx.editMessageText("Bekor qilindi.").catch(() => {});
  await ctx.reply("Bosh menyu", { reply_markup: menuFor(ctx.actor) });
});

bot.callbackQuery("w:pub", async (ctx) => {
  const d = drafts.get(ctx.from.id);
  if (!d || d.step !== "confirm" || d.publishing) return ctx.answerCallbackQuery();
  if (!isStaff(ctx.actor)) return ctx.answerCallbackQuery({ text: "Ruxsat yo'q" });
  if ((await activeChannel()) && (await tooLong(ctx, d))) {
    return ctx.answerCallbackQuery({ text: `Post ${CAPTION_LIMIT} belgidan uzun. Matnni qisqartiring.`, show_alert: true });
  }
  d.publishing = true;
  await drafts.save(ctx.from.id); // shu yerdan keyin bot to'xtab qolsa, qayta ishga tushganda davom ettirish taklif qilinadi
  await ctx.answerCallbackQuery({ text: "Joylanmoqda…" });
  await ctx.editMessageReplyMarkup().catch(() => {});
  try {
    await publish(ctx, d);
    drafts.delete(ctx.from.id);
  } catch (e) {
    d.publishing = false;
    console.error("E'lon qilishda xato:", e);
    const kb = new InlineKeyboard().text("🔁 Qayta urinish", "w:pub").text("❌ Bekor qilish", "w:cancel");
    await ctx.reply(`⚠️ Xato: ${e instanceof Error ? e.message : String(e)}`, { reply_markup: kb });
  }
});

// Matnli javoblar
bot.on("message:text", async (ctx) => {
  const text = ctx.message.text.trim();
  const uid = ctx.from.id;

  const prompt = getPrompt(uid);
  if (prompt?.kind === "channel") {
    const name = parseUsername(text);
    if (!name) return ctx.reply("Kanal nomini tushunmadim. Masalan: @kanal_nomi. Yopiq kanal bo'lsa, «📢 Kanalni tanlash» tugmasini bosing.");
    return tryConnectChannel(ctx, `@${name}`);
  }
  if (prompt?.kind === "emoji") {
    if (await emojiMenu.take(ctx, prompt.index)) prompts.delete(uid);
    return;
  }
  if (prompt?.kind === "postLine") return savePostLine(ctx, prompt.line, text);
  if (prompt?.kind === "usdRate") return takeRate(ctx, text, prompt.pending);
  if (prompt?.kind === "priceCurrency") return takePrice(ctx, prompt.target, text);
  if (prompt && "productId" in prompt) {
    const p = await loadProduct(ctx, prompt.productId);
    if (!p) {
      prompts.delete(uid);
      return ctx.reply("Bu telefon topilmadi yoki sizga tegishli emas.");
    }
    if (prompt.kind === "productPrice") return takePrice(ctx, { kind: prompt.kind, productId: p.id }, text);
    if (text.length > 3000) return ctx.reply("Tavsif 3000 belgidan oshmasin.");
    prompts.delete(uid);
    return updateProduct(ctx, p.id, { description: text });
  }
  if (prompt?.kind === "priceChange") return takePrice(ctx, { kind: prompt.kind, changeId: prompt.changeId, tag: prompt.tag }, text);
  if (prompt?.kind === "externalImage") return ctx.reply("🖼 Rasm yuboring (matn emas). Bekor qilish uchun pastdagi tugmani bosing.", { reply_markup: cancelPrompt() });
  if (prompt && "listingId" in prompt) {
    const listing = await db.externalListing.findUnique({ where: { id: prompt.listingId } });
    if (!listing || listing.status !== "pending") {
      prompts.delete(uid);
      return ctx.reply("Bu e'lon endi mavjud emas yoki allaqachon ko'rib chiqilgan.");
    }
    return takePrice(ctx, { kind: prompt.kind, listingId: prompt.listingId, shop: prompt.shop }, text);
  }
  if (prompt && prompt.kind === "newBotFolder") {
    const folder = text.trim();
    if (folder.length < 2 || folder.length > 60 || /[/\\]/.test(folder)) {
      return ctx.reply("Papka nomi noto'g'ri (2-60 belgi, \"/\" yoki \"\\\\\" bo'lmasin). Qaytadan yozing:");
    }
    setPrompt(uid, { kind: "newBotToken", folder });
    return ctx.reply("🔑 Bot tokenini yozing (@BotFather bergan):");
  }
  if (prompt && prompt.kind === "newBotToken") {
    const token = text.trim();
    if (!/^\d+:[A-Za-z0-9_-]{20,}$/.test(token)) {
      return ctx.reply("Token noto'g'ri ko'rinishda (masalan: 123456789:AAabc...). Qaytadan yozing:");
    }
    setPrompt(uid, { kind: "newBotAdmin", folder: prompt.folder, token });
    return ctx.reply("👤 Admin Telegram ID'sini yozing (faqat raqam, /id buyrug'i bilan bilib olinadi):");
  }
  if (prompt && prompt.kind === "newBotAdmin") {
    const adminId = Number(text.trim());
    if (!Number.isSafeInteger(adminId) || adminId <= 0) {
      return ctx.reply("ID noto'g'ri. Faqat son yozing:");
    }
    prompts.delete(uid);
    const shopId = await takeNextShopId();
    const promptText = buildNewBotPrompt({ folder: prompt.folder, token: prompt.token, adminId, shopId });
    await ctx.reply(
      `✅ Tayyor! Shu matnni butunlay nusxalab, serverdagi Claude Code chatiga tashlang:`,
    );
    return ctx.reply(`<pre>${escapeHtml(promptText)}</pre>`, { parse_mode: "HTML" });
  }
  if (prompt) {
    if (!isStaff(ctx.actor)) {
      prompts.delete(uid);
      return ctx.reply("Ruxsat yo'q.");
    }
    const username = parseUsername(text);
    if (!username) return ctx.reply("Username noto'g'ri. Masalan: @mobil_olam (5–32 belgi, lotin harflari, raqam va _).");
    await saveSetting(CONTACT_KEY, username);
    prompts.delete(uid);
    await refreshApp();
    await ctx.reply(`✅ Endi xaridorlar @${username} ga yozadi. Kanal e'lonlari yangilanmoqda…`);
    refreshChannelPosts().catch((e) => console.error("Kanal e'lonlarini yangilab bo'lmadi:", e));
    return prompt.back === "post" ? showPostSettings(ctx) : showAdminPanel(ctx);
  }

  const d = drafts.get(uid);
  if (!d) {
    if (text.startsWith("/")) return sendStart(ctx);
    return showList(ctx, text.slice(0, 60));
  }
  if (d.step === "photos") {
    if (!d.photos.length) return ctx.reply("Avval telefon rasmini yuboring 📷");
    if (d.editing) return ctx.reply("Rasmlar tayyor bo'lsa, «➡️ Davom etish»ni bosing.", { reply_markup: nextButton() });
    finishPhotos(d); // rasmlardan keyin to'g'ridan-to'g'ri model yozildi
  }
  if (d.step === "confirm") return ctx.reply("Yuqoridagi tugmalardan birini bosing: joylash, tahrirlash, «🔄 Qaytadan» yoki «❌ Bekor qilish».");
  if (d.step === "price" || d.step === "cost") return takePrice(ctx, { kind: "draft", field: d.step }, text);
  const field = fieldsFor(d).find((f) => f.key === d.step)!;
  if (field.key === "model" && text.length < 2) return ctx.reply("Model nomi kamida 2 belgi bo'lsin. Masalan: iPhone 13 Pro");
  if (text === "-" && !field.required) return setAnswer(ctx, d, field, null);
  if (field.max && text.length > field.max) return ctx.reply(`Qisqaroq yozing: ko'pi bilan ${field.max} belgi (hozir ${text.length}).`);
  return setAnswer(ctx, d, field, withUnit(field, text));
});

// ----- Ro'yxatdagi telefon: tahrirlash / sotildi / o'chirish  -----

bot.callbackQuery(/^p:(.+)$/, async (ctx) => {
  await ctx.answerCallbackQuery();
  const p = await loadProduct(ctx, ctx.match[1]);
  if (!p) return ctx.reply("Bu telefon topilmadi yoki sizga tegishli emas.");
  const { text, kb } = await productCard(p);
  await ctx.reply(text, { parse_mode: "HTML", reply_markup: kb, link_preview_options: { is_disabled: true } });
});

bot.callbackQuery(/^ed:(price|desc|clear):(.+)$/, async (ctx) => {
  const p = await loadProduct(ctx, ctx.match[2]);
  if (!p) return ctx.answerCallbackQuery({ text: "Topilmadi yoki ruxsat yo'q" });
  await ctx.answerCallbackQuery();
  if (ctx.match[1] === "price") {
    setPrompt(ctx.from.id, { kind: "productPrice", productId: p.id });
    return ctx.reply(
      `💰 <b>${escapeHtml(p.name)}</b>, hozirgi narxi: ${priceText(p)}.\nYangi narxni yozing (masalan <i>12,5 mln</i> yoki <i>350$</i>).`,
      { parse_mode: "HTML", reply_markup: new InlineKeyboard().text(CANCEL, "pr:cancel") },
    );
  }
  if (ctx.match[1] === "clear") {
    prompts.delete(ctx.from.id);
    await ctx.editMessageReplyMarkup().catch(() => {});
    return updateProduct(ctx, p.id, { description: "" });
  }
  setPrompt(ctx.from.id, { kind: "productDescription", productId: p.id });
  const kb = new InlineKeyboard();
  if (p.description) kb.text("🧹 Tavsifni olib tashlash", `ed:clear:${p.id}`).row();
  kb.text(CANCEL, "pr:cancel");
  if (p.description) await ctx.reply(`📝 Hozirgi tavsif:\n\n${p.description}`);
  return ctx.reply("Yangi tavsifni to'liq yozing.", { reply_markup: kb });
});

bot.callbackQuery(/^(sold|back):(.+)$/, async (ctx) => {
  const sold = ctx.match[1] === "sold";
  const existing = await loadProduct(ctx, ctx.match[2]);
  if (!existing) return ctx.answerCallbackQuery({ text: "Topilmadi yoki ruxsat yo'q" });
  const p = await db.$transaction(async (tx) => {
    const updated = await tx.product.update({
      where: { id: existing.id },
      data: { stock: sold ? 0 : Math.max(1, existing.stock) },
      include: { seller: true },
    });
    await recordSale(tx, updated, sold);
    return updated;
  });
  await ctx.answerCallbackQuery({ text: sold ? "Sotildi deb belgilandi" : "Yana sotuvda" });
  const refreshed = await refreshApp();
  const channel = await updateChannelPost(p, sold);
  const note =
    channel === "ok"
      ? sold
        ? "✅ Mini App'da «Sotilgan», kanalda «SOTILDI» deb belgilandi."
        : "✅ Mini App'da va kanalda yana sotuvda."
      : CHANNEL_NOTES[channel];
  const late = appNote(refreshed);
  await editCard(ctx, p, late ? `${note}\n${late}` : note);
  if (sold) await closePrices();
});

// "Telefon savdo botlari" oilasidan API orqali kelgan navbatdagi e'lonni tasdiqlash/rad etish.
// Bir nechta admin bo'lsa, qaysi biri birinchi bossa shu amal bajariladi, qolganlarga
// xabar avtomatik "allaqachon ko'rib chiqilgan" bo'lib yangilanadi.
bot.callbackQuery(/^ext:(approve|reject):(.+)$/, async (ctx) => {
  if (!isStaff(ctx.actor)) return ctx.answerCallbackQuery({ text: "Ruxsat yo'q" });
  const action = ctx.match[1] as "approve" | "reject";
  const id = ctx.match[2];
  const listing = await db.externalListing.findUnique({ where: { id } });
  if (!listing) return ctx.answerCallbackQuery({ text: "Topilmadi" });
  if (listing.status !== "pending") return ctx.answerCallbackQuery({ text: "Allaqachon ko'rib chiqilgan" });

  const by = ctx.from.first_name;
  if (action === "reject") {
    const claim = await db.externalListing.updateMany({
      where: { id, status: "pending" },
      data: { status: "rejected", reviewedBy: BigInt(ctx.from.id), reviewedAt: new Date() },
    });
    if (claim.count === 0) return ctx.answerCallbackQuery({ text: "Allaqachon ko'rib chiqilgan" });
    await db.image.deleteMany({ where: { id: { in: listing.imageIds } } });
    await ctx.answerCallbackQuery({ text: "Rad etildi" });
    return updateNotifiedAdmins(listing.notifiedMessages, pendingListingText(listing, "rejected", by));
  }

  const shop = shopMoney(listing);
  const money = finalPrice(listing);
  if (!money) {
    await ctx.answerCallbackQuery();
    setPrompt(ctx.from.id, { kind: "externalPrice", listingId: id, shop });
    const lines = ["💰 Yakuniy narxni (markazda chiqadigan) kiriting."];
    let kb: InlineKeyboard | undefined;
    if (unclearPrice(listing)) {
      lines.push(`Do'kon narxni «${formatPrice(listing.price)}» deb yuborgan, valyutasi noaniq.`, "Valyutasi bilan yozing, masalan: 350$ yoki 4,5 mln");
    } else {
      const suggested = suggestedMarkupPrice(shop);
      lines.push(`Do'kondagi narxi: ${formatMoney(shop)}.`, `Masalan: ${formatMoney(suggested)} — yoki pastdagi tugmani bosing.`);
      kb = new InlineKeyboard().text(`✅ ${formatMoney(suggested)}`, `ext:price:${id}:${suggested.value}`);
    }
    return ctx.reply(lines.join("\n"), kb ? { reply_markup: kb } : undefined);
  }
  if (money.currency === "USD" && !(await getUsdRate(db))) {
    await ctx.answerCallbackQuery();
    return promptRate(ctx, { target: { kind: "externalPrice", listingId: id, shop }, money });
  }
  await ctx.answerCallbackQuery({ text: "Joylanmoqda…" });
  await finishApproval(ctx, listing, money);
});

// Tasdiqlashdan oldin rasm(lar)ni almashtirish: do'kon yuborgan rasm(lar) o'rniga admin o'zi yuboradi.
bot.callbackQuery(/^ext:img:(.+)$/, async (ctx) => {
  if (!isStaff(ctx.actor)) return ctx.answerCallbackQuery({ text: "Ruxsat yo'q" });
  const id = ctx.match[1];
  const listing = await db.externalListing.findUnique({ where: { id } });
  if (!listing) return ctx.answerCallbackQuery({ text: "Topilmadi" });
  if (listing.status !== "pending") return ctx.answerCallbackQuery({ text: "Allaqachon ko'rib chiqilgan" });
  await ctx.answerCallbackQuery();
  setPrompt(ctx.from.id, { kind: "externalImage", listingId: id, photos: [] });
  await ctx.reply(`🖼 <b>${escapeHtml(listing.name)}</b> uchun yangi rasm(lar)ni yuboring (albom ham bo'ladi) — eskisi(lar) almashtiriladi.`, {
    parse_mode: "HTML",
    reply_markup: cancelPrompt(),
  });
});

// Do'kon o'zgartirgan narx: bittasini tasdiqlash, boshqa narx yozish, rad etish
bot.callbackQuery(/^xp:(ok|no|ed):([^:]+):(\w+)$/, async (ctx) => {
  const [, action, id, tag] = ctx.match;
  if (action === "ed") {
    const change = await db.externalPriceChange.findUnique({ where: { id } });
    if (change?.status !== "pending") return ctx.answerCallbackQuery({ text: PRICE_GONE, show_alert: true });
    await ctx.answerCallbackQuery();
    setPrompt(ctx.from.id, { kind: "priceChange", changeId: id, tag });
    return ctx.reply(`💰 <b>${escapeHtml(change.name)}</b>: saytda chiqadigan yakuniy narxni yozing (masalan <i>12,5 mln</i> yoki <i>350$</i>).`, {
      parse_mode: "HTML",
      reply_markup: cancelPrompt(),
    });
  }
  const r = await reviewPrice(db, id, tag, reviewer(ctx), action === "ok" ? "approve" : "reject");
  const text = { approved: "Saytda narx yangilandi", rejected: "Rad etildi, eski narx qoldi", gone: PRICE_GONE, changed: PRICE_CHANGED }[r.kind];
  await ctx.answerCallbackQuery({ text, show_alert: r.kind === "gone" || r.kind === "changed" });
  if (r.batchId) await notices.prices(r.batchId);
  if (r.kind === "approved") await showNewPrices([r.productId]);
});

bot.callbackQuery(/^xp:all:([^:]+):(\w+)$/, async (ctx) => {
  const batchId = ctx.match[1];
  const r = await approveBatch(db, batchId, ctx.match[2], reviewer(ctx));
  const text = r.kind === "approved" ? `${r.productIds.length} ta telefon narxi yangilandi` : r.kind === "gone" ? PRICE_GONE : PRICE_CHANGED;
  await ctx.answerCallbackQuery({ text, show_alert: r.kind !== "approved" });
  await notices.prices(batchId);
  if (r.kind === "approved") await showNewPrices(r.productIds);
});

// Odamlar taklif qilgan telefon («Telefonimni sotaman»)
bot.callbackQuery(/^offer:(no|buy):(.+)$/, async (ctx) => {
  const id = ctx.match[2];
  if (ctx.match[1] === "no") {
    const o = await offers.review(id, "rejected", ctx.from);
    if (!o) return ctx.answerCallbackQuery({ text: "Allaqachon ko'rib chiqilgan" });
    await ctx.answerCallbackQuery({ text: "Egasiga javob yuborilyapti" });
    await ctx.editMessageReplyMarkup().catch(() => {}); // ro'yxatdan ochilgan nusxa
    if (!(await offers.tellRejected(o))) await ctx.reply("⚠️ Egasiga javob yetib bormadi: u botni to'xtatgan.");
    return;
  }
  const uid = ctx.from.id;
  if (drafts.get(uid)) return ctx.answerCallbackQuery({ text: "Avval boshlangan e'lonni tugating yoki bekor qiling.", show_alert: true });
  if (await db.product.findUnique({ where: { id }, select: { id: true } })) return ctx.answerCallbackQuery({ text: "Bu telefon allaqachon e'longa qo'yilgan", show_alert: true });
  const o = (await offers.review(id, "bought", ctx.from)) ?? (await db.sellOffer.findUnique({ where: { id } }));
  if (o?.status !== "bought") return ctx.answerCallbackQuery({ text: "Allaqachon ko'rib chiqilgan" });
  await ctx.answerCallbackQuery();
  await ctx.editMessageReplyMarkup({ reply_markup: offerButtons(o) }).catch(() => {}); // ro'yxatdan ochilgan nusxa

  // Rasm, model va xotira taklifdan olinadi, qolganini admin to'ldiradi. Telefon id'si taklifniki: ikki marta joylanmaydi
  const d = newDraft(/iphone|айфон/i.test(o.model!) ? "ios" : "android");
  d.productId = o.id;
  d.photos = [...o.photos];
  d.answers = { model: o.model, storage: o.storage };
  d.step = o.storage ? "storage" : "model";
  advance(d);
  drafts.set(uid, d);
  prompts.delete(uid);
  await ctx.reply(`➕ <b>${escapeHtml(o.model!)}</b> e'loni boshlandi. Rasm${o.storage ? ", model va xotira" : " va model"} taklifdan olindi, qolganini to'ldiring.`, {
    parse_mode: "HTML",
    reply_markup: cancelPanel(),
  });
  await ask(ctx, d);
});

// "✏️ Narx kiritib tasdiqlash" dagi tezkor taklif tugmasi: qo'lda yozmasdan, standart ustama bilan darhol tasdiqlaydi.
bot.callbackQuery(/^ext:price:([^:]+)(?::(\d+))?$/, async (ctx) => {
  if (!isStaff(ctx.actor)) return ctx.answerCallbackQuery({ text: "Ruxsat yo'q" });
  const id = ctx.match[1];
  const listing = await db.externalListing.findUnique({ where: { id } });
  if (!listing) return ctx.answerCallbackQuery({ text: "Topilmadi" });
  if (listing.status !== "pending") return ctx.answerCallbackQuery({ text: "Allaqachon ko'rib chiqilgan" });

  const shop = shopMoney(listing);
  if (unclearPrice(listing)) return ctx.answerCallbackQuery({ text: "Avval valyutani aniqlashtiring" });
  const money = suggestedMarkupPrice(shop);
  // Tugma chiqqandan keyin do'kon narxni o'zgartirgan bo'lsa, admin ko'rmagan narx joylanmaydi
  if (ctx.match[2] && ctx.match[2] !== String(money.value)) return ctx.answerCallbackQuery({ text: PRICE_CHANGED, show_alert: true });
  if (money.currency === "USD" && !(await getUsdRate(db))) {
    await ctx.answerCallbackQuery();
    return promptRate(ctx, { target: { kind: "externalPrice", listingId: id, shop }, money });
  }
  prompts.delete(ctx.from.id);
  await ctx.answerCallbackQuery({ text: "Joylanmoqda…" });
  await finishApproval(ctx, listing, money);
});

bot.callbackQuery(/^inst:(on|off):(.+)$/, async (ctx) => {
  const on = ctx.match[1] === "on";
  const existing = await loadProduct(ctx, ctx.match[2]);
  if (!existing) return ctx.answerCallbackQuery({ text: "Topilmadi yoki ruxsat yo'q" });
  const p = await db.product.update({ where: { id: existing.id }, data: { installment: on }, include: { seller: true } });
  await ctx.answerCallbackQuery({ text: on ? "Bo'lib to'lash yoqildi" : "Bo'lib to'lash o'chirildi" });
  await refreshApp();
  await updateChannelPost(p, p.stock === 0);
  const noTerms = on && !(await getInstallmentTerms(db)).length;
  await editCard(
    ctx,
    p,
    noTerms ? "⚠️ Hisob ko'rinishi uchun Mini App → Admin → Sozlamalar bo'limida muddat va foizlarni kiriting." : "✅ Mini App'da yangilandi.",
  );
});

bot.callbackQuery(/^disc:off:(.+)$/, async (ctx) => {
  const existing = await loadProduct(ctx, ctx.match[1]);
  if (!existing) return ctx.answerCallbackQuery({ text: "Topilmadi yoki ruxsat yo'q" });
  const p = await db.product.update({ where: { id: existing.id }, data: NO_DISCOUNT, include: { seller: true } });
  await ctx.answerCallbackQuery({ text: "Chegirma olib tashlandi" });
  await refreshApp();
  await editCard(ctx, p, "✅ Mini App'da yangilandi.");
});

bot.callbackQuery(/^del:(.+)$/, async (ctx) => {
  await ctx.answerCallbackQuery();
  const p = await loadProduct(ctx, ctx.match[1]);
  if (!p) return ctx.reply("Topilmadi yoki ruxsat yo'q.");
  const kb = new InlineKeyboard().text("🗑 Ha, o'chirish", `delok:${p.id}`).text("Yo'q", `p:${p.id}`);
  await ctx.reply(
    `<b>${escapeHtml(p.name)}</b> Mini App'dan o'chirilsinmi? Kanaldagi e'loni ham o'chiriladi. Buni qaytarib bo'lmaydi.`,
    { parse_mode: "HTML", reply_markup: kb },
  );
});

bot.callbackQuery(/^delok:(.+)$/, async (ctx) => {
  const p = await loadProduct(ctx, ctx.match[1]);
  if (!p) return ctx.answerCallbackQuery({ text: "Allaqachon o'chirilgan yoki ruxsat yo'q" });
  await db.product.delete({ where: { id: p.id } });
  const imageIds = p.images.map(imageIdFromUrl).filter((id): id is string => !!id);
  if (imageIds.length) await db.image.deleteMany({ where: { id: { in: imageIds } } });
  await refreshApp();
  let note = "";
  const channel = p.telegramMessageIds.length ? await getChannel(db) : null;
  if (channel) {
    try {
      await bot.api.deleteMessages(channel.id, p.telegramMessageIds);
      note = " Kanaldagi e'lon ham o'chirildi.";
    } catch (e) {
      note = ` ⚠️ Kanaldagi e'lonni o'chirib bo'lmadi (${e instanceof GrammyError ? e.description : "xato"}). Uni qo'lda o'chiring.`;
    }
  }
  await ctx.answerCallbackQuery({ text: "O'chirildi" });
  await ctx.editMessageText(`🗑 ${escapeHtml(p.name)} o'chirildi.${note}`, { parse_mode: "HTML" }).catch(() => {});
  await closePrices();
});

bot.on("callback_query:data", (ctx) => ctx.answerCallbackQuery({ text: "Bu tugma eskirgan" }));

bot.catch((err) => {
  console.error("Bot xatosi:", err.error);
  err.ctx.reply("⚠️ Kutilmagan xato yuz berdi. Qaytadan urinib ko'ring.").catch(() => {});
});

// ---------- Ishga tushirish ----------

// Bot to'xtaganda joylash yoki rasm qabul qilish uzilib qolgan bo'lsa, egasiga davom ettirish tugmasini yuboradi.
// Boshqa chala e'lonlar jimgina tiklanadi: suhbat to'xtagan joyidan davom etadi.
async function resumeInterrupted({ uid, draft, interrupted }: Restored) {
  if (!interrupted) return;
  if (interrupted === "photos") await sendPhotosNotice(uid, draft);
  else {
    const name = escapeHtml(draft.answers.model ?? "Telefon");
    const product = draft.productId ? await db.product.findUnique({ where: { id: draft.productId } }) : null;
    if (product && (product.telegramMessageIds.length || !(await activeChannel()))) {
      drafts.delete(uid);
      await bot.api.sendMessage(uid, `✅ <b>${name}</b> Mini App'ga qo'shilgan.`, { parse_mode: "HTML", reply_markup: menuFor(actorFor(uid)) });
    } else {
      const text = product
        ? `⚠️ Bot qayta ishga tushdi. <b>${name}</b> Mini App'ga qo'shilgan, lekin kanal e'loni yakunlanmay qolgan bo'lishi mumkin. Avval kanalni tekshiring: e'lon chiqmagan bo'lsa, joylang.`
        : `⚠️ Bot qayta ishga tushdi, <b>${name}</b> hali joylanmagan. Ma'lumotlar saqlangan.`;
      const kb = new InlineKeyboard()
        .text(product ? "📣 Kanalga joylash" : "🔁 Joylash", "w:pub")
        .text(product ? "Shart emas" : "❌ Bekor qilish", "w:cancel");
      await bot.api.sendMessage(uid, text, { parse_mode: "HTML", reply_markup: kb });
    }
  }
  await drafts.save(uid);
}

const STOP_WAIT_MS = 20_000; // to'xtatilganda boshlangan ishlar (rasm yuklash) tugashini shuncha kutamiz

async function main() {
  await db.$connect();
  await emojis.load();
  await bot.init();
  botUsername = bot.botInfo.username ?? "";
  await bot.api.setMyCommands(
    [
      { command: "start", description: "Boshlash" },
      { command: "yangi", description: "Yangi e'lon joylash" },
      { command: "royxat", description: "Telefonlar ro'yxati (tahrirlash / sotildi / o'chirish)" },
      { command: "kurs", description: "Dollar kursini o'zgartirish" },
      { command: "bekor", description: "Joriy ishni bekor qilish" },
    ],
    { scope: { type: "all_private_chats" } },
  );
  // Chatdagi pastki chap "menyu" tugmasi hamma uchun Mini App'ni ochadi
  if (miniAppHttps) {
    await bot.api
      .setChatMenuButton({ menu_button: { type: "web_app", text: "Telefonlar", web_app: { url: miniAppHttps } } })
      .catch((e) => console.warn("Menyu tugmasini o'rnatib bo'lmadi:", e instanceof Error ? e.message : e));
  } else {
    console.warn("Ogohlantirish: MINIAPP_URL https:// bilan boshlanmaydi, Mini App tugmalari ko'rinmaydi.");
  }
  if (!(await getChannel(db))) console.warn(`Ogohlantirish: kanal ulanmagan, kanalga e'lon qilinmaydi. Botda «${MENU.channel}» tugmasidan ulang.`);
  if (!REVALIDATE_SECRET) console.warn("Ogohlantirish: REVALIDATE_SECRET yo'q, yangi telefon Mini App'da 1 soatgacha kechikishi mumkin.");

  await offers.cleanup();
  await forms.cleanup();
  await info.cleanup();
  // Xabarlarni qabul qilishdan oldin tiklaymiz: aks holda birinchi javob e'lonsiz qabul qilinadi
  const restored = await drafts.load(SUPERADMIN_IDS);
  for (const r of restored) {
    await resumeInterrupted(r).catch((e) => console.error("Chala e'lon haqida yozib bo'lmadi:", e instanceof Error ? e.message : e));
  }

  await bot.api.deleteWebhook();
  const runner = run(bot, { runner: { fetch: { allowed_updates: ["message", "callback_query"] } } });
  const shops = startShopServer(SHOP_API_PORT, { db, notices, emojis, onSold: shopSold, onRemoved: shopRemoved });
  handleStop(runner, shops);
  console.log(`Bot ishga tushdi: @${botUsername}. Superadminlar: ${[...SUPERADMIN_IDS].join(", ")}`);
  // Bot o'chiq turganda o'zgargan bo'lishi mumkin: Mini App keshini bir marta yangilab qo'yamiz
  void refreshApp();
  void syncChannelRate();
  setInterval(() => void syncChannelRate(), RATE_CHECK_MS);
  void checkShopWork();
  setInterval(() => void checkShopWork(), RATE_CHECK_MS);
  await runner.task();
}

// Adminga yetmay qolgan so'rovlarni yuboradi, sotilgan telefonning narx so'rovini yopadi (telefon admin panelda sotilgan bo'lishi mumkin)
async function checkShopWork() {
  try {
    await notices.catchUp();
    await closePrices();
  } catch (e) {
    console.error("[do'kon] kutayotgan so'rovlarni tekshirib bo'lmadi:", e instanceof Error ? e.message : e);
  }
  await resyncChannelPosts();
}

function handleStop(runner: RunnerHandle, shops: ReturnType<typeof startShopServer>) {
  let stopping = false;
  const stop = async () => {
    if (stopping) return; // npm va pm2 signalni bir necha marta yuborishi mumkin
    stopping = true;
    const deadline = Date.now() + STOP_WAIT_MS;
    const shopWork = shops.stop().then(() => notices.idle());
    await runner.stop();
    while (runner.size() > 0 && Date.now() < deadline) await sleep(100);
    await Promise.race([shopWork, sleep(Math.max(0, deadline - Date.now()))]);
    await drafts.flush();
    await db.$disconnect();
    process.exit(0);
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
