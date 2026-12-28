// Telegram bot: superadmin telefon qo'shadi -> Mini App'ga joylanadi va (yoqilgan bo'lsa) umumiy kanalga e'lon tushadi.
// Xaridorlar botda faqat Mini App tugmasini ko'radi.
// Ishga tushirish: npm run bot  (long polling, alohida jarayon)
import "dotenv/config";
import { randomUUID } from "node:crypto";
import { Bot, InlineKeyboard, InputFile, Keyboard, GrammyError, type Context } from "grammy";
import { run, sequentialize, type RunnerHandle } from "@grammyjs/runner";
import type { InputMediaPhoto, Message } from "grammy/types";
import { PrismaPg } from "@prisma/adapter-pg";
import { Prisma, PrismaClient, type Product, type Member, type ExternalListing } from "../src/generated/prisma/client";
import { slugify } from "../src/lib/slug";
import { formatPrice, conditionLabels } from "../src/lib/format";
import { buildCaption, channelButtons, escapeHtml, miniAppLink, type AdFields } from "../src/lib/channel-post";
import { getContactUsername, CONTACT_KEY } from "../src/lib/contact";
import { CHANNEL_POSTING_KEY, channelName, connectChannel, getChannel, type Channel } from "../src/lib/channel-config";
import { getInstallmentTerms } from "../src/lib/installments";
import { formatMoney, moneyChoices, ownMoney, parseMoney, parseRate, priceText, usdToSom, type Money } from "../src/lib/money";
import { changePrice, NO_DISCOUNT } from "../src/lib/pricing";
import { getUsdRate, priceColumns, setUsdRate } from "../src/lib/usd";
import { searchProductIds } from "../src/lib/search";
import { recordSale } from "../src/lib/sales";
import { DraftStore, ORDER, type Draft, type Restored, type Step } from "./drafts";
import { guessBrand, imageIdFromUrl, parseUsername } from "../src/lib/text";
import { pendingListingText, pendingListingButtons, finalPrice, shopMoney } from "../src/lib/external-listing-view";
import { lockExternalPhone, onSale, unclearPrice } from "../src/lib/external-listings";
import { EXTERNAL_SHOPS, shopName } from "../src/lib/external-shops";
import { buildNewBotPrompt } from "../src/lib/new-bot-prompt";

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

const MAX_PHOTOS = 10;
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
  await db.setting.upsert({
    where: { key: CHANNEL_POSTING_KEY },
    update: { value: on ? "on" : "off" },
    create: { key: CHANNEL_POSTING_KEY, value: on ? "on" : "off" },
  });
}

// Aloqa username'i (xaridor shunga yozadi): sozlama, bo'lmasa telefon egasining username'i
async function contactFor(seller: { username: string | null }) {
  return (await getContactUsername(db)) ?? seller.username;
}

async function setContact(username: string) {
  await db.setting.upsert({
    where: { key: CONTACT_KEY },
    update: { value: username },
    create: { key: CONTACT_KEY, value: username },
  });
}

// Kanal ulangan va e'lon yoqilgan bo'lsa, telefon kanalga ham chiqadi
async function activeChannel() {
  return (await globalChannelOn()) ? getChannel(db) : null;
}

// ---------- Yangi telefon qo'shish suhbati ----------

const drafts = new DraftStore(db);

// Matn kutilayotgan boshqa so'rovlar (aloqa username, joylangan telefon narxi va tavsifi,
// yoki "telefon savdo botlari" oilasidan kelgan e'lonni qo'lda narx bilan tasdiqlash)
type PriceTarget =
  | { kind: "draft" }
  | { kind: "productPrice"; productId: string }
  | { kind: "externalPrice"; listingId: string; shop: Money }; // shop: admin ko'rgan do'kon narxi
type PromptBody =
  | { kind: "contactUsername" }
  | { kind: "channel" }
  | Exclude<PriceTarget, { kind: "draft" }>
  | { kind: "productDescription"; productId: string }
  | { kind: "priceCurrency"; target: PriceTarget; value: number } // "350" yozildi: so'mmi yoki dollarmi?
  | { kind: "usdRate"; pending?: { target: PriceTarget; money: Money } } // pending: narx dollarda yozildi, lekin kurs hali yo'q edi
  | { kind: "newBotFolder" }
  | { kind: "newBotToken"; folder: string }
  | { kind: "newBotAdmin"; folder: string; token: string };
type Prompt = PromptBody & { at: number };
const prompts = new Map<number, Prompt>();
const PROMPT_TTL_MS = 5 * 60 * 1000; // javob kutish 5 daqiqadan keyin o'z-o'zidan bekor bo'ladi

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
  add: "➕ Yangi telefon",
  list: "📋 Ro'yxat",
  admin: "⚙️ Boshqaruv",
  channel: "📣 Kanalga e'lon",
  contact: "✉️ Aloqa",
  app: "🛍 Mini App",
  help: "ℹ️ Yordam",
  // "Telefon savdo botlari" oilasidagi mustaqil do'kon-botlardan API orqali kelgan,
  // hali tasdiqlanmagan e'lonlar (odatda tasdiqlash so'rovi darhol xabar bilan keladi,
  // bu tugma faqat o'tkazib yuborilgan/ko'milib qolgan holatlar uchun).
  pending: "📨 Kutilayotgan e'lonlar",
  // "Telefon savdo botlari" oilasidagi mustaqil do'kon-botlar ro'yxati + yangisini qo'shish.
  bots: "🏪 Botlar",
};
const MENU_LABELS = new Set(Object.values(MENU));
const CANCEL = "❌ Bekor qilish";

const SKIP = "w:skip";

// Xabar yozish maydoni ostidagi doimiy panel: faqat xodim uchun (xaridorda Mini App tugmasi endi matn ostida, inline)
function menuFor(a: Actor) {
  if (!isStaff(a)) return undefined;
  const kb = new Keyboard();
  kb.text(MENU.add).text(MENU.list).row().text(MENU.admin).text(MENU.help).row().text(MENU.channel).text(MENU.contact);
  kb.row().text(MENU.pending);
  kb.row().text(MENU.bots);
  // Panel tugmasidan to'g'ridan-to'g'ri ochilsa, Telegram kimligini bermaydi va Admin bo'limi chiqmaydi.
  // Shuning uchun bu oddiy tugma: bot javobida Mini App'ni ochadigan tugma yuboradi.
  if (miniAppHttps) kb.row().text(MENU.app);
  return kb.resized().persistent();
}

// E'lon to'ldirilayotganda asosiy panel o'rnida turadi: adashib boshqa tugma bosilib, e'lon yo'qolmasin
const cancelPanel = () => new Keyboard().text(CANCEL).resized().persistent();

function newDraft(): Draft {
  return { step: "photos", editing: false, photos: [], productId: randomUUID() };
}

function advance(d: Draft) {
  if (d.editing) d.step = "confirm";
  else d.step = ORDER[ORDER.indexOf(d.step) + 1] ?? "confirm";
}

function draftFields(d: Draft): AdFields {
  return {
    name: d.name ?? "",
    price: d.price ?? 0,
    priceUsd: d.priceUsd,
    storage: d.storage,
    color: d.color,
    condition: d.condition ?? "NEW",
    description: d.description,
  };
}

async function existingBrands() {
  const rows = await db.product.groupBy({
    by: ["brand"],
    orderBy: { _count: { brand: "desc" } },
    take: 8,
  });
  return rows.map((r) => r.brand);
}

async function ask(ctx: MyContext, d: Draft) {
  const kb = new InlineKeyboard();
  switch (d.step) {
    case "photos":
      return ctx.reply(
        `📸 Telefon rasmlarini yuboring (1–${MAX_PHOTOS} ta, albom qilib yuborsa ham bo'ladi).`,
        { reply_markup: cancelPanel() },
      );
    case "name":
      return ctx.reply("✍️ Telefon nomini yozing.\nMasalan: <i>iPhone 15 Pro Max</i>", { parse_mode: "HTML" });
    case "brand": {
      const guess = d.name ? guessBrand(d.name) : null;
      const options = [...new Set([guess, ...(await existingBrands())].filter((b): b is string => !!b))].slice(0, 8);
      const rows = [];
      for (let i = 0; i < options.length; i += 2) {
        rows.push(options.slice(i, i + 2).map((b) => InlineKeyboard.text(b, `w:brand:${b}`.slice(0, 64))));
      }
      return ctx.reply("🏷 Brendini tanlang yoki yozing:", { reply_markup: new InlineKeyboard(rows) });
    }
    case "price":
      return ctx.reply("💰 Narxini yozing, so'mda yoki dollarda.\nMasalan: <i>12 500 000</i>, <i>12,5 mln</i> yoki <i>350$</i>", {
        parse_mode: "HTML",
      });
    case "storage":
      ["64 GB", "128 GB", "256 GB", "512 GB", "1 TB"].forEach((v) => kb.text(v, `w:storage:${v}`));
      kb.row().text("⏭ O'tkazib yuborish", SKIP);
      return ctx.reply("💾 Xotirasi qancha? Tanlang yoki yozing (masalan <i>8/256 GB</i>):", {
        parse_mode: "HTML",
        reply_markup: kb,
      });
    case "color":
      kb.text("⏭ O'tkazib yuborish", SKIP);
      return ctx.reply("🎨 Rangini yozing:", { reply_markup: kb });
    case "condition":
      kb.text("✨ Yangi", "w:cond:NEW").text("♻️ Ishlatilgan", "w:cond:USED");
      return ctx.reply("Holati qanday?", { reply_markup: kb });
    case "description":
      kb.text("⏭ O'tkazib yuborish", SKIP);
      return ctx.reply("📝 Qo'shimcha ma'lumot yozing (batareya holati, komplekt, kafolat va h.k.).", { reply_markup: kb });
    case "installment":
      // Shartlar kiritilmagan bo'lsa so'ramaymiz: hisoblagich baribir ko'rinmaydi
      if (!(await getInstallmentTerms(db)).length) {
        if (d.editing) await ctx.reply("Avval Mini App → Admin → Sozlamalar bo'limida bo'lib to'lash muddati va foizini kiriting.");
        advance(d);
        return ask(ctx, d);
      }
      kb.text("✅ Ha", "w:inst:yes").text("Yo'q", "w:inst:no");
      return ctx.reply("💳 Bu telefon bo'lib to'lashga ham beriladimi?", { reply_markup: kb });
    case "confirm":
      return showPreview(ctx, d);
  }
}

async function showPreview(ctx: MyContext, d: Draft) {
  const self = await ensureSelf(ctx);
  // Narx yozilgandan keyin kurs o'zgargan bo'lishi mumkin
  const rate = d.priceUsd ? await getUsdRate(db) : null;
  if (d.priceUsd && rate) d.price = usdToSom(d.priceUsd, rate);
  const caption = buildCaption(draftFields(d), {
    sellerUsername: await contactFor(self),
    appUrl: appLink(),
  });
  const kb = new InlineKeyboard()
    .text("✅ E'lon qilish", "w:pub")
    .row()
    .text("✏️ Tahrirlash", "w:edit")
    .text("❌ Bekor qilish", "w:cancel");
  const toChannel = (await activeChannel())
    ? "Kanalga ham tushadi."
    : `Kanalga tushmaydi (${(await getChannel(db)) ? "o'chirilgan" : "kanal ulanmagan"}).`;
  await ctx.replyWithPhoto(d.photos[0], { caption, parse_mode: "HTML" });
  return ctx.reply(`Mini App'ga shunday joylanadi (${d.photos.length} ta rasm bilan). ${toChannel}${d.installment ? " 💳 Bo'lib to'lash bor." : ""} Tasdiqlaysizmi?`, {
    reply_markup: kb,
  });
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
  const images = await db.image.findMany({ where: { id: { in: imageIds } } });
  const ordered = imageIds.map((id) => images.find((i) => i.id === id)).filter((i): i is (typeof images)[number] => !!i);
  const files = ordered.map((img) => new InputFile(img.data, "photo.jpg"));
  const contact = await contactFor(p.seller);
  const caption = captionFor(p, contact);
  if (files.length <= 1) {
    const photo = files[0];
    if (!photo) return [];
    return [await bot.api.sendPhoto(channel.id, photo, { caption, parse_mode: "HTML", reply_markup: channelKeyboard(p, false, contact) })];
  }
  const media: InputMediaPhoto[] = files.map((f, i) => (i === 0 ? { type: "photo", media: f, caption, parse_mode: "HTML" } : { type: "photo", media: f }));
  return bot.api.sendMediaGroup(channel.id, media);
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
      const now = await tx.externalListing.findUnique({ where: { id: listing.id }, select: { price: true, currency: true, status: true } });
      if (now?.status === "pending" && (now.price !== listing.price || now.currency !== listing.currency)) return "priceChanged" as const;
      const review = { reviewedBy: BigInt(ctx.from!.id), reviewedAt: new Date() };
      const claim = await tx.externalListing.updateMany({ where: { id: listing.id, status: "pending" }, data: { status: "approved", ...review } });
      if (claim.count === 0) return "reviewed" as const;
      if (await tx.product.findFirst({ where: onSale(listing), select: { id: true } })) {
        await tx.externalListing.update({ where: { id: listing.id }, data: { status: "cancelled" } });
        await tx.image.deleteMany({ where: { id: { in: listing.imageIds } } });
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
          condition: listing.condition === "USED" ? "USED" : "NEW",
          description: listing.description,
          screen: listing.screen,
          camera: listing.camera,
          battery: listing.battery,
          processor: listing.processor,
          installment: listing.installment,
          stock: 1,
          images: listing.imageIds.map((id) => `/api/images/${id}`),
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
  const channelNote = await announceExternal(product, listing.imageIds);
  await updateNotifiedAdmins(listing.notifiedMessages, pendingListingText(listing, "approved", ctx.from!.first_name));
  return ctx.reply(
    [`✅ <b>${escapeHtml(product.name)}</b> (${escapeHtml(listing.shopName)}) Mini App'ga qo'shildi, narxi: ${priceText(product)}.`, escapeHtml(channelNote)].join("\n"),
    { parse_mode: "HTML" },
  );
}

async function showPendingExternalList(ctx: MyContext) {
  const items = await db.externalListing.findMany({ where: { status: "pending" }, orderBy: { createdAt: "asc" }, take: 20 });
  if (!items.length) return ctx.reply("📨 Hozircha kutilayotgan e'lon yo'q.");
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

// Mini App keshini yangilash (aks holda yangi telefon 1 soatgacha kechikib chiqadi)
async function refreshApp() {
  if (!SITE_INTERNAL_URL || !REVALIDATE_SECRET) return false;
  try {
    const res = await fetch(`${SITE_INTERNAL_URL}/api/revalidate`, {
      method: "POST",
      headers: { "x-revalidate-secret": REVALIDATE_SECRET },
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) console.error(`Mini App keshini yangilab bo'lmadi: ${res.status}`);
    return res.ok;
  } catch (e) {
    console.error("Mini App keshini yangilab bo'lmadi:", e instanceof Error ? e.message : e);
    return false;
  }
}

type ProductWithSeller = Product & { seller: Member };

const channelKeyboard = (p: ProductWithSeller, sold: boolean, contact: string | null) =>
  channelButtons(productLink(p.slug), contact, sold);

function captionFor(p: ProductWithSeller, contact: string | null, sold = false) {
  return buildCaption(p, {
    sellerUsername: contact,
    appUrl: productLink(p.slug),
    sold,
  });
}

// Kanalga e'lon: 1 ta rasm bo'lsa tugmalar bilan, bir nechta bo'lsa albom (albomga tugma qo'yib bo'lmaydi)
async function postToChannel(channel: Channel, p: ProductWithSeller, photoIds: string[]) {
  const contact = await contactFor(p.seller);
  const caption = captionFor(p, contact);
  if (photoIds.length === 1) {
    return [
      await bot.api.sendPhoto(channel.id, photoIds[0], {
        caption,
        parse_mode: "HTML",
        reply_markup: channelKeyboard(p, false, contact),
      }),
    ];
  }
  const media: InputMediaPhoto[] = photoIds.map((id, i) =>
    i === 0 ? { type: "photo", media: id, caption, parse_mode: "HTML" } : { type: "photo", media: id },
  );
  return bot.api.sendMediaGroup(channel.id, media);
}

async function updateChannelPost(p: ProductWithSeller, sold: boolean) {
  const first = p.telegramMessageIds[0];
  const channel = first ? await getChannel(db) : null;
  if (!first || !channel) return "none" as const;
  try {
    const contact = await contactFor(p.seller);
    await bot.api.editMessageCaption(channel.id, first, {
      caption: captionFor(p, contact, sold),
      parse_mode: "HTML",
      reply_markup: p.telegramMessageIds.length === 1 ? channelKeyboard(p, sold, contact) : undefined,
    });
    return "ok" as const;
  } catch (e) {
    if (e instanceof GrammyError && /not modified/i.test(e.description)) return "ok" as const;
    console.error("Kanal e'lonini tahrirlab bo'lmadi:", e instanceof Error ? e.message : e);
    return "failed" as const;
  }
}

const CHANNEL_NOTES = {
  ok: "✅ Mini App'da va kanalda yangilandi.",
  failed: "✅ Mini App'da yangilandi. ⚠️ Kanal e'lonini tahrirlab bo'lmadi.",
  none: "✅ Mini App'da yangilandi.",
};

// Joylangan telefonni o'zgartirib, Mini App va kanal e'lonini yangilaydi
async function updateProduct(ctx: MyContext, id: string, data: { money: Money } | { description: string }) {
  const p =
    "money" in data
      ? await db.$transaction((tx) => changePrice(tx, id, data.money))
      : await db.product.update({ where: { id }, data, include: { seller: true } });
  await refreshApp();
  const channel = await updateChannelPost(p, p.stock === 0);
  const { text, kb } = productCard(p);
  await ctx.reply(`${text}\n\n${CHANNEL_NOTES[channel]}`, {
    parse_mode: "HTML",
    reply_markup: kb,
    link_preview_options: { is_disabled: true },
  });
}

const CHANNEL_EDIT_GAP_MS = 3000; // Telegram kanalda daqiqasiga taxminan 20 ta amalga ruxsat beradi
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// Aloqa username'i yoki kurs o'zgarganda sotuvdagi telefonlarning kanal e'lonlarini ham yangilaydi (fonda, sekin)
async function refreshChannelPosts(only: Prisma.ProductWhereInput = {}) {
  if (!(await getChannel(db))) return;
  const rows = await db.product.findMany({
    where: { ...only, stock: { gt: 0 }, telegramMessageIds: { isEmpty: false } },
    select: { id: true },
  });
  for (const [i, { id }] of rows.entries()) {
    if (i) await sleep(CHANNEL_EDIT_GAP_MS);
    // Kutish paytida sotilgan yoki o'zgargan bo'lishi mumkin: har safar yangisini o'qiymiz
    const p = await db.product.findUnique({ where: { id }, include: { seller: true } });
    if (p) await updateChannelPost(p, p.stock === 0);
  }
}

const RATE_IN_CHANNEL_KEY = "usdRateInChannel"; // kanaldagi e'lonlar qaysi kurs bilan yozilgan
const RATE_CHECK_MS = 60_000;
let syncingRate = false;

// Kurs botda ham, admin panelda ham o'zgaradi. Dollarli telefonlarning kanal e'lonlarini doim bot yangilaydi:
// ish yarmida to'xtab qolsa, keyingi tekshiruvda yoki bot qayta ishga tushganda davom etadi
async function syncChannelRate() {
  if (syncingRate) return;
  syncingRate = true;
  try {
    if (!(await getChannel(db))) return;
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
  return m.chat.type === "channel" && m.chat.username ? `https://t.me/${m.chat.username}/${m.message_id}` : null;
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
      const data = {
        id: d.productId,
        sellerId: seller.telegramId,
        name: d.name!,
        brand: d.brand!,
        storage: d.storage ?? null,
        color: d.color ?? null,
        condition: d.condition ?? "NEW",
        description: d.description ?? "",
        installment: d.installment ?? false,
        stock: 1,
        images: imageIds.map((id) => `/api/images/${id}`),
      };
      const money = ownMoney({ price: d.price!, priceUsd: d.priceUsd });
      product = await retryTakenSlug(() => db.$transaction((tx) => createProduct(d, data, money, tx)));
    } catch (e) {
      // Yarim yuklangan rasmlar bazada qolib ketmasin
      if (imageIds.length) await db.image.deleteMany({ where: { id: { in: imageIds } } }).catch(() => {});
      throw e;
    }
  }
  const refreshed = await refreshApp();

  // 2) Kanalga e'lon (faqat yoqilgan bo'lsa)
  let channelNote: string;
  const channel = await activeChannel();
  if (product.telegramMessageIds.length) {
    channelNote = "📣 Kanalga allaqachon joylangan.";
  } else if (channel) {
    try {
      const messages = await postToChannel(channel, product, d.photos);
      product = await db.product.update({
        where: { id: product.id },
        data: { telegramMessageIds: messages.map((m) => m.message_id) },
        include: { seller: true },
      });
      const link = channelLink(messages[0]);
      channelNote = link ? `📣 Kanalga joylandi: ${link}` : "📣 Kanalga joylandi.";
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
    refreshed ? null : "ℹ️ Mini App'da bir oz kechikib ko'rinishi mumkin (REVALIDATE_SECRET sozlanmagan).",
    escapeHtml(channelNote),
  ].filter(Boolean);
  await editStatus(lines.join("\n"), { parse_mode: "HTML", link_preview_options: { is_disabled: true } });
  await ctx.reply("Yana telefon qo'shasizmi?", { reply_markup: menuFor(ctx.actor) });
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

function productCard(p: ProductWithSeller) {
  const discount = p.oldPrice !== null && p.oldPrice > p.price;
  const state = !p.active ? "🚫 Mini App'da yashirin" : p.stock > 0 ? `🟢 Sotuvda (${p.stock} dona)` : "❌ Sotilgan";
  const lines = [
    `<b>${escapeHtml(p.name)}</b>`,
    [p.storage, p.color, conditionLabels[p.condition]].filter(Boolean).map((s) => escapeHtml(s!)).join(" · "),
    `💰 ${priceText(p)}${discount ? ` (chegirma, avval ${p.oldPriceUsd ? `${formatPrice(p.oldPriceUsd)} $` : formatPrice(p.oldPrice!)})` : ""}`,
    p.externalShopId === null ? null : `🏪 Do'kon: ${escapeHtml(p.seller.name || shopName(p.externalShopId))}`,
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
  const { text, kb } = productCard(p);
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
    .text(rate ? "💵 Dollar kursini o'zgartirish" : "💵 Dollar kursini kiritish", "ad:rate");
  const text = [
    "⚙️ <b>Boshqaruv</b>",
    contact
      ? `✉️ Aloqa: xaridorlar @${escapeHtml(contact)} ga yozadi`
      : "⚠️ Aloqa username'i kiritilmagan: «Sotuvchiga yozish» tugmasi chiqmaydi. «Aloqa username'ini o'zgartirish» ni bosing.",
    `💵 Dollar kursi: ${rate ? `1 $ = ${formatPrice(rate)} so'm` : "kiritilmagan"}`,
  ].join("\n");
  await ctx.reply(text, { parse_mode: "HTML", reply_markup: kb });
}

// Boshqaruv ichidagi tugma va pastki panel tugmasi (✉️ Aloqa) ikkalasi ham shuni ishlatadi
async function promptContactUsername(ctx: MyContext) {
  setPrompt(ctx.from!.id, { kind: "contactUsername" });
  await ctx.reply("✏️ Xaridorlar yozadigan Telegram username'ni yuboring (masalan <i>@mobil_olam</i>).", {
    parse_mode: "HTML",
    reply_markup: new InlineKeyboard().text(CANCEL, "pr:cancel"),
  });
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

// Yozilgan narxni tushunadi. Valyutasi noaniq bo'lsa (350, 1200), avval so'raydi
async function takePrice(ctx: MyContext, target: PriceTarget, text: string) {
  const money = parseMoney(text);
  if (!money) return ctx.reply(PRICE_HINT);
  if (!("unclear" in money)) return applyPrice(ctx, target, money);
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
    if (!d || d.step !== "price") return ctx.reply("Bu savol eskirgan.");
    d.price = rate ? usdToSom(money.value, rate) : money.value;
    d.priceUsd = rate ? money.value : null;
    advance(d);
    return ask(ctx, d);
  }
  if (target.kind === "productPrice") {
    if (!(await loadProduct(ctx, target.productId))) return ctx.reply("Bu telefon topilmadi yoki sizga tegishli emas.");
    return updateProduct(ctx, target.productId, { money });
  }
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
  await next();
});

function helpFor(a: Actor) {
  if (a.kind === "buyer") {
    return "Salom! Bu telefonlar bozori. Telefonlarni ko'rish va sotuvchiga yozish uchun pastdagi tugmani bosing.";
  }
  return [
    "Salom! Telefonlarni shu yerdan boshqarasiz.",
    "",
    "➕ <b>Yangi telefon</b> yoki /yangi: rasm, nom, narx va boshqalarni so'rayman",
    "📋 <b>Ro'yxat</b> yoki /royxat: narx va tavsifni o'zgartirish, sotildi deb belgilash yoki o'chirish",
    "⚙️ <b>Boshqaruv</b>: aloqa username'i va dollar kursi",
    "📣 <b>Kanalga e'lon</b>: kanal ulash, e'lonni yoqish/o'chirish",
    "💵 /kurs: dollar kursini o'zgartirish",
    "✉️ <b>Aloqa</b>: xaridorlar yozadigan username'ni o'zgartirish",
    "🔎 Telefon nomini yozsangiz, qidirib beraman",
    "🛍 <b>Mini App</b>: xaridorlar ko'radigan ro'yxat va Admin bo'limi",
    "❌ <b>Bekor qilish</b> yoki /bekor: joriy ishni bekor qilish",
  ].join("\n");
}

async function sendStart(ctx: MyContext) {
  const a = ctx.actor;
  if (a.kind === "buyer") {
    // Pastki panelda emas, xabar matni ostida (inline) tugma: Mini App shu yerdan ham to'g'ridan-to'g'ri ochiladi
    const kb = miniAppHttps ? new InlineKeyboard().webApp("🛍 Telefonlarni ko'rish", miniAppHttps) : undefined;
    return ctx.reply(helpFor(a), { reply_markup: kb });
  }
  return ctx.reply(helpFor(a), { parse_mode: "HTML", reply_markup: menuFor(a) });
}

bot.command("start", async (ctx) => {
  return sendStart(ctx);
});
bot.command("help", sendStart);

bot.use(async (ctx, next) => {
  const text = ctx.message?.text;
  // Rasm ham yangi ish boshlanganini bildiradi: keyin yozilgan telefon nomi username deb olinmasin
  // Bekor qilish so'rovni o'zi o'chiradi (nima bekor bo'lganini bilishi kerak)
  const cancel = !!text && /^\/(bekor|cancel)\b/.test(text);
  if (ctx.message?.photo || (text && !cancel && (text.startsWith("/") || MENU_LABELS.has(text)))) prompts.delete(ctx.from!.id);
  await next();
});

// Xaridor uchun boshqa hech narsa yo'q: Mini App tugmasini ko'rsatamiz
bot.use(async (ctx, next) => {
  if (isStaff(ctx.actor)) return next();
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
  const d = newDraft();
  drafts.set(ctx.from!.id, d);
  await ask(ctx, d);
}

bot.command("yangi", startDraft);
bot.hears(MENU.add, startDraft);
bot.command("royxat", (ctx) => showList(ctx, ctx.match.trim() || undefined));
bot.hears(MENU.list, (ctx) => showList(ctx));
bot.command("kurs", (ctx) => (ctx.match.trim() ? takeRate(ctx, ctx.match) : promptRate(ctx)));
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
bot.hears(MENU.contact, (ctx) => (ctx.actor.kind === "super" ? promptContactUsername(ctx) : undefined));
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
  const [active, pending] = await Promise.all([
    db.product.count({ where: { externalShopId: id, active: true } }),
    db.externalListing.count({ where: { shopId: id, status: "pending" } }),
  ]);
  const text = [
    `🏪 <b>${escapeHtml(shopName(id))}</b> (ID: ${id})`,
    "",
    `📦 Hozir sotuvda: ${active} ta`,
    `📨 Kutilayotgan (tasdiqlanmagan): ${pending} ta`,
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

const photosDoneKeyboard = (d: Draft) =>
  new InlineKeyboard().text(`✅ Tayyor (${d.photos.length} ta rasm)`, "w:photos-done");

async function sendPhotosNotice(uid: number, d: Draft) {
  const more = d.photos.length >= MAX_PHOTOS ? "Rasmlar soni chegarasiga yetdi." : "Yana rasm yuborishingiz mumkin.";
  await bot.api.sendMessage(uid, `📸 ${d.photos.length} ta rasm qabul qilindi. ${more}`, {
    reply_markup: photosDoneKeyboard(d),
  });
}

// Rasmlar. Bo'sh turganda rasm yuborilsa, yangi telefon boshlanadi (sotuvchi uchun).
bot.on("message:photo", async (ctx) => {
  const uid = ctx.from.id;
  const fileId = ctx.message.photo.at(-1)?.file_id;
  if (!fileId) return;

  let d = drafts.get(uid);
  if (!d) {
    d = newDraft();
    drafts.set(uid, d);
    await ctx.reply("➕ Yangi telefon boshlandi.", { reply_markup: cancelPanel() });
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
  advance(d);
  await ask(ctx, d);
});

// Tugma orqali javoblar
bot.callbackQuery(/^w:(skip|brand:.+|storage:.+|cond:(NEW|USED)|inst:(yes|no))$/, async (ctx) => {
  await ctx.answerCallbackQuery();
  const d = drafts.get(ctx.from.id);
  if (!d) return ctx.reply("Bu tugma eskirgan. Yangi telefon: /yangi");
  const data = ctx.match[1];
  const [kind, ...rest] = data.split(":");
  const value = rest.join(":");
  if (kind === "skip" && ["storage", "color", "description"].includes(d.step)) {
    if (d.step === "storage") d.storage = null;
    if (d.step === "color") d.color = null;
    if (d.step === "description") d.description = null;
  } else if (kind === "brand" && d.step === "brand") d.brand = value;
  else if (kind === "storage" && d.step === "storage") d.storage = value;
  else if (kind === "cond" && d.step === "condition") d.condition = value as "NEW" | "USED";
  else if (kind === "inst" && d.step === "installment") d.installment = value === "yes";
  else return;
  await ctx.editMessageReplyMarkup().catch(() => {});
  advance(d);
  await ask(ctx, d);
});

bot.callbackQuery("w:edit", async (ctx) => {
  await ctx.answerCallbackQuery();
  const d = drafts.get(ctx.from.id);
  if (!d || d.step !== "confirm") return;
  const kb = new InlineKeyboard()
    .text("Nomi", "w:f:name")
    .text("Brendi", "w:f:brand")
    .text("Narxi", "w:f:price")
    .row()
    .text("Xotirasi", "w:f:storage")
    .text("Rangi", "w:f:color")
    .text("Holati", "w:f:condition")
    .row()
    .text("Tavsif", "w:f:description")
    .text("Rasmlar", "w:f:photos")
    .text("Bo'lib to'lash", "w:f:installment");
  await ctx.editMessageText("Nimani o'zgartiramiz?", { reply_markup: kb });
});

bot.callbackQuery(/^w:f:(name|brand|price|storage|color|condition|description|photos|installment)$/, async (ctx) => {
  await ctx.answerCallbackQuery();
  const d = drafts.get(ctx.from.id);
  if (!d || d.step !== "confirm") return;
  await ctx.editMessageReplyMarkup().catch(() => {});
  d.step = ctx.match[1] as Step;
  d.editing = true;
  if (d.step === "photos") d.photos = [];
  await ask(ctx, d);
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
    await setContact(username);
    prompts.delete(uid);
    await refreshApp();
    await ctx.reply(`✅ Endi xaridorlar @${username} ga yozadi. Kanal e'lonlari yangilanmoqda…`);
    refreshChannelPosts().catch((e) => console.error("Kanal e'lonlarini yangilab bo'lmadi:", e));
    return showAdminPanel(ctx);
  }

  const d = drafts.get(uid);
  if (!d) {
    if (text.startsWith("/")) return sendStart(ctx);
    return showList(ctx, text.slice(0, 60));
  }
  switch (d.step) {
    case "photos":
      if (!d.photos.length) return ctx.reply("Avval rasm yuboring.");
      return ctx.reply("Rasmlar tayyor bo'lsa, «Tayyor» tugmasini bosing.", { reply_markup: photosDoneKeyboard(d) });
    case "name":
      if (text.length < 2 || text.length > 120) return ctx.reply("Nom 2–120 belgi bo'lsin.");
      d.name = text;
      break;
    case "brand":
      if (text.length > 40) return ctx.reply("Brend nomi juda uzun.");
      d.brand = text;
      break;
    case "price":
      return takePrice(ctx, { kind: "draft" }, text);
    case "storage":
      if (text.length > 40) return ctx.reply("Juda uzun. Masalan: 256 GB");
      d.storage = text;
      break;
    case "color":
      if (text.length > 40) return ctx.reply("Juda uzun. Masalan: Qora");
      d.color = text;
      break;
    case "condition":
      return ctx.reply("Tugmalardan birini bosing: Yangi yoki Ishlatilgan.");
    case "description":
      if (text.length > 3000) return ctx.reply("Tavsif 3000 belgidan oshmasin.");
      d.description = text;
      break;
    case "installment":
      return ctx.reply("Tugmalardan birini bosing: Ha yoki Yo'q.");
    case "confirm":
      return ctx.reply("Yuqoridagi tugmalardan birini bosing: E'lon qilish, Tahrirlash yoki Bekor qilish.");
  }
  advance(d);
  await ask(ctx, d);
});

// ----- Ro'yxatdagi telefon: tahrirlash / sotildi / o'chirish  -----

bot.callbackQuery(/^p:(.+)$/, async (ctx) => {
  await ctx.answerCallbackQuery();
  const p = await loadProduct(ctx, ctx.match[1]);
  if (!p) return ctx.reply("Bu telefon topilmadi yoki sizga tegishli emas.");
  const { text, kb } = productCard(p);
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
  await refreshApp();
  const channel = await updateChannelPost(p, sold);
  const note =
    channel === "ok"
      ? sold
        ? "✅ Mini App'da «Sotilgan», kanalda «SOTILDI» deb belgilandi."
        : "✅ Mini App'da va kanalda yana sotuvda."
      : channel === "failed"
        ? "✅ Mini App'da yangilandi. ⚠️ Kanal e'lonini tahrirlab bo'lmadi."
        : "✅ Mini App'da yangilandi.";
  await editCard(ctx, p, note);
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
    if (unclearPrice(listing)) {
      lines.push(`Do'kon narxni «${formatPrice(listing.price)}» deb yuborgan, valyutasi noaniq.`, "Valyutasi bilan yozing, masalan: 350$ yoki 4,5 mln");
    } else {
      const example = shop.currency === "USD" ? shop.value + 10 : shop.value + 30_000;
      lines.push(`Do'kondagi narxi: ${formatMoney(shop)}.`, `Masalan: ${formatMoney({ ...shop, value: example })}`);
    }
    return ctx.reply(lines.join("\n"));
  }
  if (money.currency === "USD" && !(await getUsdRate(db))) {
    await ctx.answerCallbackQuery();
    return promptRate(ctx, { target: { kind: "externalPrice", listingId: id, shop }, money });
  }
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
    const name = escapeHtml(draft.name ?? "Telefon");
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
  await bot.init();
  botUsername = bot.botInfo.username ?? "";
  await bot.api.setMyCommands(
    [
      { command: "start", description: "Boshlash" },
      { command: "yangi", description: "Yangi telefon qo'shish" },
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

  // Xabarlarni qabul qilishdan oldin tiklaymiz: aks holda birinchi javob e'lonsiz qabul qilinadi
  const restored = await drafts.load(SUPERADMIN_IDS);
  for (const r of restored) {
    await resumeInterrupted(r).catch((e) => console.error("Chala e'lon haqida yozib bo'lmadi:", e instanceof Error ? e.message : e));
  }

  await bot.api.deleteWebhook();
  const runner = run(bot, { runner: { fetch: { allowed_updates: ["message", "callback_query"] } } });
  handleStop(runner);
  console.log(`Bot ishga tushdi: @${botUsername}. Superadminlar: ${[...SUPERADMIN_IDS].join(", ")}`);
  void syncChannelRate();
  setInterval(() => void syncChannelRate(), RATE_CHECK_MS);
  await runner.task();
}

function handleStop(runner: RunnerHandle) {
  let stopping = false;
  const stop = async () => {
    if (stopping) return; // npm va pm2 signalni bir necha marta yuborishi mumkin
    stopping = true;
    await runner.stop();
    const deadline = Date.now() + STOP_WAIT_MS;
    while (runner.size() > 0 && Date.now() < deadline) await sleep(100);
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
