// Botni haqiqiy PostgreSQL va soxta Telegram bilan sinaydi. Ishga tushirish: TEST_DATABASE_URL=... npm test
// DIQQAT: testlar bazani tozalaydi, shuning uchun alohida baza kerak (.env dagi DATABASE_URL ishlatilmaydi).
import { after, afterEach, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../src/generated/prisma/client";
import { parseMoney, parseRate, priceText, usdToSom } from "../src/lib/money";
import { changePrice, nextOldPrice } from "../src/lib/pricing";
import { getUsdRate, setUsdRate } from "../src/lib/usd";
import { searchProductIds, searchWords } from "../src/lib/search";
import { acceptListing, markExternalSold, removeExternal, updateExternalPrice, type NewListing } from "../src/lib/external-listings";
import { EXTERNAL_SHOPS } from "../src/lib/external-shops";
import { FakeTelegram } from "./fake-telegram";

const DATABASE_URL = process.env.TEST_DATABASE_URL;
if (!DATABASE_URL) throw new Error("TEST_DATABASE_URL berilmagan (testlar uchun alohida, bo'sh baza)");

const ADMIN = 1001;
const ADMIN2 = 1002;
const BUYER = 2001;
const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: DATABASE_URL }) });
let tg: FakeTelegram;
let root: string;
let bot: ChildProcess | null = null;
let log = "";

async function startBot(channelId = "-100500") {
  const since = tg.calls.length;
  const child = spawn(process.execPath, ["--import", "tsx", "bot/index.ts"], {
    env: {
      ...process.env,
      DATABASE_URL,
      TELEGRAM_BOT_TOKEN: "1:SINOV",
      TELEGRAM_ADMIN_IDS: `${ADMIN},${ADMIN2}`,
      TELEGRAM_CHANNEL_ID: channelId,
      TELEGRAM_API_ROOT: root,
      MINIAPP_URL: "https://sinov.example",
      SITE_URL: "",
      SITE_INTERNAL_URL: "",
      REVALIDATE_SECRET: "",
    },
  });
  bot = child;
  child.stderr.on("data", (d) => (log += d));
  await new Promise<void>((resolve, reject) => {
    child.stdout.on("data", (d) => /Bot ishga tushdi/.test(String(d)) && resolve());
    child.on("exit", (code) => reject(new Error(`Bot to'xtadi (${code}): ${log}`)));
  });
  return since;
}

async function stopBot(signal: NodeJS.Signals) {
  const child = bot;
  bot = null;
  if (!child || child.exitCode !== null || child.signalCode) return child?.exitCode;
  const done = new Promise<number | null>((r) => child.on("exit", (code) => r(code)));
  child.kill(signal);
  return done;
}

// Yangi e'lonni tasdiqlash bosqichigacha olib boradi
async function fillDraft(uid: number, name: string, photos: string[]) {
  let at = tg.calls.length;
  const step = async (update: Record<string, unknown>, expect: RegExp) => {
    at = tg.calls.length;
    tg.push(update);
    await tg.waitFor(uid, expect, at);
  };
  await step(tg.text(uid, "/yangi"), /rasmlarini yuboring/);
  at = tg.calls.length;
  tg.push(...photos.map((p) => tg.photo(uid, p)));
  await tg.waitFor(uid, new RegExp(`${photos.length} ta rasm qabul`), at);
  await step(tg.press(uid, "w:photos-done"), /nomini yozing/);
  await step(tg.text(uid, name), /Brendini/);
  await step(tg.press(uid, "w:brand:Apple"), /Narxini/);
  await step(tg.text(uid, "5 mln"), /Xotirasi/);
  await step(tg.press(uid, "w:skip"), /Rangini/);
  await step(tg.press(uid, "w:skip"), /Holati/);
  await step(tg.press(uid, "w:cond:NEW"), /Qo'shimcha/);
  await step(tg.press(uid, "w:skip"), /Tasdiqlaysizmi/);
}

async function imageNames(images: string[]) {
  const rows = await db.image.findMany({ where: { id: { in: images.map((u) => u.split("/").pop()!) } } });
  return images.map((u) => Buffer.from(rows.find((r) => u.endsWith(r.id))!.data).toString().replace("rasm:", ""));
}

before(async () => {
  tg = new FakeTelegram();
  root = await tg.start();
});

beforeEach(async () => {
  await db.product.deleteMany();
  await db.sale.deleteMany();
  await db.image.deleteMany();
  await db.externalListing.deleteMany();
  await db.botDraft.deleteMany();
  await db.member.deleteMany();
  await db.setting.deleteMany();
  tg.fileDelayMs = 0;
  tg.photoDelayMs = 0;
  tg.editDelaysMs = [];
  tg.captions.clear();
  tg.chats.clear();
  tg.botRights = {};
  tg.calls = [];
  log = "";
});

afterEach(async () => {
  await stopBot("SIGKILL");
});

after(async () => {
  tg.stop();
  await db.$disconnect();
});

test("bir admin rasm yuklayotganda xaridor kutib qolmaydi", async () => {
  await startBot();
  await fillDraft(ADMIN, "iPhone 15", ["a1", "a2", "a3"]);
  tg.fileDelayMs = 700;
  const at = tg.calls.length;
  tg.push(tg.press(ADMIN, "w:pub"));
  await tg.waitFor(ADMIN, /Joylanmoqda/, at);
  tg.push(tg.text(BUYER, "/start"));
  const buyer = await tg.waitFor(BUYER, /Salom/, at);
  const done = await tg.waitFor(ADMIN, /Mini App'ga qo'shildi/, at);
  assert.ok(buyer.at < done.at, "xaridor javobni yuklash tugamasdan olishi kerak");
});

test("albom rasmlari va bitta odamning xabarlari tartibini saqlaydi", async () => {
  await startBot();
  const photos = Array.from({ length: 10 }, (_, i) => `r${i}`);
  await fillDraft(ADMIN, "Galaxy S24", photos);
  // Joylash va undan keyingi buyruq bir vaqtda keladi: buyruq joylash tugaganidan keyin bajariladi
  tg.fileDelayMs = 50;
  const at = tg.calls.length;
  tg.push(tg.press(ADMIN, "w:pub"), tg.text(ADMIN, "/royxat"));
  const list = await tg.waitFor(ADMIN, /Oxirgi telefonlar/, at);
  assert.match(JSON.stringify(list.body.reply_markup), /Galaxy S24/);
  const [p] = await db.product.findMany();
  assert.deepEqual(await imageNames(p.images), photos);
  assert.equal(p.telegramMessageIds.length, 10);
  assert.equal(await db.botDraft.count(), 0);
});

test("chala e'lon bot to'satdan o'chib qayta yonganda davom etadi", async () => {
  await startBot();
  let at = tg.calls.length;
  tg.push(tg.photo(ADMIN, "x1"), tg.photo(ADMIN, "x2"));
  await tg.waitFor(ADMIN, /2 ta rasm qabul/, at);
  at = tg.calls.length;
  tg.push(tg.press(ADMIN, "w:photos-done"));
  await tg.waitFor(ADMIN, /nomini yozing/, at);
  await new Promise((r) => setTimeout(r, 200));
  await stopBot("SIGKILL");
  await startBot();
  at = tg.calls.length;
  tg.push(tg.text(ADMIN, "Pixel 8"));
  await tg.waitFor(ADMIN, /Brendini/, at);
  const row = await db.botDraft.findUniqueOrThrow({ where: { telegramId: BigInt(ADMIN) } });
  assert.deepEqual((row.data as { photos: string[] }).photos, ["x1", "x2"]);
});

test("rasm qabul qilinayotganda o'chsa, «Tayyor» tugmasi qayta yuboriladi", async () => {
  await startBot();
  tg.push(tg.photo(ADMIN, "y1"));
  for (let i = 0; i < 100 && !(await db.botDraft.count()); i++) await new Promise((r) => setTimeout(r, 10));
  await stopBot("SIGKILL");
  const at = await startBot();
  await tg.waitFor(ADMIN, /1 ta rasm qabul/, at);
});

test("joylash uzilib qolsa, qayta urinish bitta telefon yaratadi", async () => {
  await startBot();
  await fillDraft(ADMIN, "Redmi 13", ["z1", "z2"]);
  tg.fileDelayMs = 1000;
  let at = tg.calls.length;
  tg.push(tg.press(ADMIN, "w:pub"));
  await tg.waitFor(ADMIN, /Joylanmoqda/, at);
  await stopBot("SIGKILL");
  tg.fileDelayMs = 0;
  at = await startBot();
  await tg.waitFor(ADMIN, /hali joylanmagan/, at);
  tg.push(tg.press(ADMIN, "w:pub"));
  await tg.waitFor(ADMIN, /Mini App'ga qo'shildi/, at);
  assert.equal(await db.product.count(), 1);
});

test("telefon bazaga yozilib, kanalga chiqmay qolgan bo'lsa, ikkinchi telefon yaratilmaydi", async () => {
  await db.member.create({ data: { telegramId: BigInt(ADMIN) } });
  await db.product.create({ data: { id: "tayyor", slug: "poco", name: "Poco", brand: "Xiaomi", price: 2000, sellerId: BigInt(ADMIN), stock: 1 } });
  const data = { step: "confirm", editing: false, photos: ["k1"], name: "Poco", brand: "Xiaomi", price: 2000, productId: "tayyor", publishing: true };
  await db.botDraft.create({ data: { telegramId: BigInt(ADMIN), data } });
  const at = await startBot();
  await tg.waitFor(ADMIN, /kanal e'loni yakunlanmay/, at);
  tg.push(tg.press(ADMIN, "w:pub"));
  await tg.waitFor(ADMIN, /Mini App'ga qo'shildi/, at);
  assert.equal(await db.product.count(), 1);
  assert.equal((await db.product.findFirstOrThrow()).telegramMessageIds.length, 1);
});

test("«bo'lib to'lash» javobi restartdan keyin ham saqlanadi", async () => {
  await db.member.create({ data: { telegramId: BigInt(ADMIN) } });
  const data = { step: "confirm", editing: false, photos: ["b1"], name: "Vivo Y36", brand: "Vivo", price: 2000, installment: true, productId: "bolib" };
  await db.botDraft.create({ data: { telegramId: BigInt(ADMIN), data } });
  await startBot();
  const at = tg.calls.length;
  tg.push(tg.press(ADMIN, "w:pub"));
  await tg.waitFor(ADMIN, /Mini App'ga qo'shildi/, at);
  assert.equal((await db.product.findUniqueOrThrow({ where: { id: "bolib" } })).installment, true);
});

async function addPhone(id: string) {
  await db.member.upsert({ where: { telegramId: BigInt(ADMIN) }, update: {}, create: { telegramId: BigInt(ADMIN) } });
  await db.product.create({
    data: { id, slug: id, name: "Poco X6", brand: "Xiaomi", price: 2000, sellerId: BigInt(ADMIN), stock: 1, telegramMessageIds: [77] },
  });
}

test("«Sotildi» ikki marta va ikki admindan bir vaqtda bosilsa ham bitta sotuv yoziladi", async () => {
  await addPhone("poco");
  await startBot();
  const at = tg.calls.length;
  tg.push(...[ADMIN, ADMIN, ADMIN2, ADMIN2].map((u) => tg.press(u, "sold:poco")));
  await tg.waitCount("answerCallbackQuery", 4, at);
  assert.equal(await db.sale.count(), 1);
  assert.equal((await db.product.findUniqueOrThrow({ where: { id: "poco" } })).stock, 0);
  assert.doesNotMatch(log, /Bot xatosi/);
});

test("bir admin narxni, ikkinchisi «Sotildi»ni bir vaqtda bossa, kanalda oxirgi holat qoladi", async () => {
  await addPhone("poco");
  await startBot();
  let at = tg.calls.length;
  tg.push(tg.press(ADMIN, "ed:price:poco"));
  await tg.waitFor(ADMIN, /Yangi narxni yozing/, at);
  at = tg.calls.length;
  tg.editDelaysMs = [400]; // narx yangilanishi kanalga sekin yetadi
  tg.push(tg.text(ADMIN, "3 mln"), tg.press(ADMIN2, "sold:poco"));
  await tg.waitCount("editMessageCaption", 2, at);
  await tg.waitFor(ADMIN2, /SOTILDI/, at);
  assert.match(tg.captions.get(77)!, /SOTILDI/);
  assert.match(tg.captions.get(77)!, /3 000 000/);
});

const panel = (c: { body: Record<string, unknown> }) =>
  ((c.body.reply_markup as { keyboard?: { text: string }[][] } | undefined)?.keyboard ?? []).map((row) => row.map((b) => b.text));

test("pastki panel: admin hamma tugmani, e'lon paytida faqat bekor qilishni, xaridor Mini App'ni ko'radi", async () => {
  await startBot();
  const send = async (uid: number, text: string, expect: RegExp) => {
    const at = tg.calls.length;
    tg.push(tg.text(uid, text));
    return tg.waitFor(uid, expect, at);
  };
  const menu = [
    ["➕ Yangi telefon", "📋 Ro'yxat"],
    ["⚙️ Boshqaruv", "ℹ️ Yordam"],
    ["📣 Kanalga e'lon", "✉️ Aloqa"],
    ["📨 Kutilayotgan e'lonlar"],
    ["🏪 Botlar"],
    ["🛍 Mini App"],
  ];
  assert.deepEqual(panel(await send(ADMIN, "/start", /Salom/)), menu);
  assert.deepEqual(panel(await send(ADMIN, "ℹ️ Yordam", /Salom/)), menu);
  assert.match(JSON.stringify((await send(ADMIN, "🛍 Mini App", /ochish uchun/)).body.reply_markup), /inline_keyboard.*web_app/);
  assert.deepEqual(panel(await send(ADMIN, "➕ Yangi telefon", /rasmlarini yuboring/)), [["❌ Bekor qilish"]]);
  assert.deepEqual(panel(await send(ADMIN, "❌ Bekor qilish", /^Bekor qilindi/)), menu);
  assert.equal(await db.botDraft.count(), 0);
  await send(ADMIN, "⚙️ Boshqaruv", /Boshqaruv/);
  assert.match(JSON.stringify((await send(BUYER, "/start", /Salom/)).body.reply_markup), /inline_keyboard.*web_app/);
});

const ALL_RIGHTS = { status: "administrator", can_post_messages: true, can_edit_messages: true, can_delete_messages: true };
const addChannel = (id: number, title: string, username: string) => {
  const chat = { id, type: "channel", title, username };
  tg.chats.set(String(id), chat).set(`@${username}`, chat);
};
const say = async (uid: number, update: Record<string, unknown>, expect: RegExp) => {
  const at = tg.calls.length;
  tg.push(update);
  return tg.waitFor(uid, expect, at);
};

test("kanal botning o'zida ulanadi va e'lon shu kanalga tushadi", async () => {
  addChannel(-100777, "Phone Bazaar", "phone_bazaar_test");
  await db.setting.create({ data: { key: "channelPosting", value: "off" } });
  await startBot("");
  assert.match(JSON.stringify((await say(ADMIN, tg.text(ADMIN, "📣 Kanalga e'lon"), /ulanmagan/)).body.reply_markup), /ch:connect/);
  const ask = await say(ADMIN, tg.press(ADMIN, "ch:connect"), /Kanalni tanlash/);
  assert.match(JSON.stringify(ask.body.reply_markup), /"request_chat":\{.*"chat_is_channel":true/);

  // Huquq yetishmasa ulanmaydi, nima yetishmasligi aytiladi
  tg.botRights = { ...ALL_RIGHTS, can_delete_messages: false };
  const refused = await say(ADMIN, tg.shareChannel(ADMIN, -100777), /hali ulanmadi/);
  assert.match(String(refused.body.text), /yoqing: Xabarlarni o'chirish\./);
  assert.equal(await db.setting.count({ where: { key: "channel" } }), 0);

  tg.botRights = ALL_RIGHTS;
  const done = await say(ADMIN, tg.press(ADMIN, "ch:try:-100777"), /Phone Bazaar.*ulandi/);
  assert.equal(panel(done)[0][0], "➕ Yangi telefon");
  await fillDraft(ADMIN, "iPhone 15", ["k1"]);
  const at = tg.calls.length;
  await say(ADMIN, tg.press(ADMIN, "w:pub"), /Kanalga joylandi/);
  assert.equal(tg.calls.slice(at).find((c) => c.method === "sendPhoto")?.body.chat_id, -100777);
});

test("kanal nomini yozib ham ulanadi; topilmasa yoki xaridor yuborsa ulanmaydi", async () => {
  addChannel(-100777, "Phone Bazaar", "phone_bazaar_test");
  tg.botRights = ALL_RIGHTS;
  await startBot("");
  tg.push(tg.shareChannel(BUYER, -100777));
  await say(BUYER, tg.text(BUYER, "/start"), /Salom/);
  await say(ADMIN, tg.press(ADMIN, "ch:connect"), /Kanalni tanlash/);
  await say(ADMIN, tg.text(ADMIN, "@bunday_kanal_yoq"), /Kanal topilmadi/);
  assert.equal(await db.setting.count({ where: { key: "channel" } }), 0);
  await say(ADMIN, tg.text(ADMIN, "https://t.me/phone_bazaar_test"), /ulandi/);
  assert.equal(await db.setting.count({ where: { key: "channel" } }), 1);
});

test("boshqa kanal ulansa, eski kanalning xabar raqamlari yangi kanalda ishlatilmaydi", async () => {
  addChannel(-100500, "Eski", "eski_kanal");
  addChannel(-100777, "Yangi", "yangi_kanal");
  tg.botRights = ALL_RIGHTS;
  await addPhone("poco");
  await startBot();
  const ids = async () => (await db.product.findUniqueOrThrow({ where: { id: "poco" } })).telegramMessageIds;
  await say(ADMIN, tg.shareChannel(ADMIN, -100500), /ulandi/); // .env dagi kanalning o'zi: e'lonlar saqlanadi
  assert.deepEqual(await ids(), [77]);
  await say(ADMIN, tg.press(ADMIN, "ch:connect"), /1 ta e'lon endi yangilanmaydi/);
  await say(ADMIN, tg.shareChannel(ADMIN, -100777), /ulandi/);
  assert.deepEqual(await ids(), []);
  const at = tg.calls.length;
  await say(ADMIN, tg.press(ADMIN, "sold:poco"), /Mini App'da yangilandi/);
  assert.equal(tg.calls.slice(at).filter((c) => c.method === "editMessageCaption").length, 0);
});

test("«Kanalga e'lon» faqat kanalni, «Boshqaruv» faqat aloqa va kursni ko'rsatadi", async () => {
  addChannel(-100500, "Phone Bazaar", "phone_bazaar_test");
  tg.botRights = ALL_RIGHTS;
  await startBot();
  const isOn = async () => (await db.setting.findUnique({ where: { key: "channelPosting" } }))?.value !== "off";
  const buttons = (c: { body: Record<string, unknown> }) => JSON.stringify(c.body.reply_markup).match(/"callback_data":"[^"]+"/g)?.map((s) => s.slice(17, -1));
  const channel = await say(ADMIN, tg.text(ADMIN, "📣 Kanalga e'lon"), /Phone Bazaar/);
  assert.deepEqual(buttons(channel), ["ch:off", "ch:connect"]);
  assert.equal(await isOn(), true, "tugmani bosishning o'zi e'lonni o'chirmaydi");
  const admin = await say(ADMIN, tg.text(ADMIN, "⚙️ Boshqaruv"), /Boshqaruv/);
  assert.deepEqual(buttons(admin), ["ad:un", "ad:rate"]);
  assert.doesNotMatch(String(admin.body.text), /[Kk]anal/);
  await say(ADMIN, tg.press(ADMIN, "ch:off"), /o'chirilgan/);
  assert.equal(await isOn(), false);
});

test("«Botlar» hamma do'konni ko'rsatadi va yangi botga band raqam bermaydi", async () => {
  await startBot();
  const last = Math.max(...Object.keys(EXTERNAL_SHOPS).map(Number));
  const newBot = async () => {
    for (const [update, expect] of [
      [tg.press(ADMIN, "shop:new"), /papka nomini/],
      [tg.text(ADMIN, "yangibot"), /tokenini yozing/],
      [tg.text(ADMIN, "123456789:AAabcdefghijklmnopqrstuvwx"), /Admin Telegram ID/],
    ] as const) {
      const at = tg.calls.length;
      tg.push(update);
      await tg.waitFor(ADMIN, expect, at);
    }
    const at = tg.calls.length;
    tg.push(tg.text(ADMIN, "555"));
    return String((await tg.waitFor(ADMIN, /SHOP_ID=/, at)).body.text).match(/SHOP_ID=(\d+)/)?.[1];
  };

  const at = tg.calls.length;
  tg.push(tg.text(ADMIN, "🏪 Botlar"));
  const menu = JSON.stringify((await tg.waitFor(ADMIN, /Telefon savdo botlari/, at)).body.reply_markup);
  for (const [id, name] of Object.entries(EXTERNAL_SHOPS)) assert.ok(menu.includes(`${id}. ${name}`), name);

  assert.equal(await newBot(), String(last + 1), "hisoblagich hali yo'q");
  assert.equal(await newBot(), String(last + 2), "raqam takrorlanmaydi");
  // Do'konlar ro'yxatga qo'lda qo'shilib, hisoblagich orqada qolgan
  await db.setting.update({ where: { key: "externalNextShopId" }, data: { value: "8" } });
  assert.equal(await newBot(), String(last + 1), "hisoblagich orqada");
});

test("narx so'ralganda bekor qilingach, yozilgan matn narx deb olinmaydi", async () => {
  await addPhone("poco");
  await startBot();
  for (const cancel of [tg.press(ADMIN, "pr:cancel"), tg.text(ADMIN, "/bekor"), tg.text(ADMIN, "❌ Bekor qilish")]) {
    let at = tg.calls.length;
    tg.push(tg.press(ADMIN, "ed:price:poco"));
    await tg.waitFor(ADMIN, /Yangi narxni yozing/, at);
    at = tg.calls.length;
    tg.push(cancel, tg.text(ADMIN, "9 mln"));
    await tg.waitFor(ADMIN, /^Bekor qilindi/, at);
    await tg.waitFor(ADMIN, /telefon topilmadi/, at);
  }
  assert.equal((await db.product.findUniqueOrThrow({ where: { id: "poco" } })).price, 2000);
});

test("oddiy to'xtatishda boshlangan joylash oxirigacha bajariladi", async () => {
  await startBot();
  await fillDraft(ADMIN, "Honor 90", ["h1", "h2"]);
  tg.fileDelayMs = 500;
  const at = tg.calls.length;
  tg.push(tg.press(ADMIN, "w:pub"));
  await tg.waitFor(ADMIN, /Joylanmoqda/, at);
  bot!.kill("SIGTERM"); // signal ikki marta kelishi mumkin
  assert.equal(await stopBot("SIGTERM"), 0);
  const [p] = await db.product.findMany();
  assert.equal(p.telegramMessageIds.length, 2);
  assert.equal(await db.botDraft.count(), 0);
});

test("ikki admin bir vaqtda bir xil telefon qo'shsa, ikkalasi ham joylanadi", async () => {
  await startBot();
  await Promise.all([fillDraft(ADMIN, "iPhone 13", ["q1"]), fillDraft(ADMIN2, "iPhone 13", ["q2"])]);
  const at = tg.calls.length;
  tg.push(tg.press(ADMIN, "w:pub"), tg.press(ADMIN2, "w:pub"));
  await Promise.all([ADMIN, ADMIN2].map((u) => tg.waitFor(u, /Mini App'ga qo'shildi/, at)));
  const slugs = (await db.product.findMany()).map((p) => p.slug).sort();
  assert.deepEqual(slugs, ["iphone-13", "iphone-13-2"]);
});

// ---------- Do'kon-botlardan kelgan e'lonlar ----------

const KEY = { shopId: 1, externalPhoneId: 77 };

function send(over: Partial<NewListing> = {}, image = "rasm") {
  const data: NewListing = {
    ...KEY,
    shopName: "mbromobile",
    name: "iPhone 14 Pro",
    brand: "Apple",
    description: "",
    price: 8_800_000,
    markupMode: "auto",
    markupAmount: 100_000,
    storage: "256 GB",
    ...over,
  };
  return acceptListing(db, data, [{ mimeType: "image/jpeg", data: new Uint8Array(Buffer.from(image)) }]);
}

async function sendNew(over: Partial<NewListing> = {}) {
  const result = await send(over);
  assert.equal(result.kind, "created");
  return (result as Extract<typeof result, { kind: "created" }>).listing;
}

async function pressAndWait(data: string, expect: RegExp) {
  const at = tg.calls.length;
  tg.push(tg.press(ADMIN, data));
  return tg.waitFor(ADMIN, expect, at);
}

test("do'kon bir e'lonni qayta yuborsa, navbatda bitta e'lon qoladi", async () => {
  const [a, b] = await Promise.all([send(), send()]);
  assert.deepEqual([a.kind, b.kind].sort(), ["created", "pending"]);
  assert.equal(await db.externalListing.count(), 1);
  assert.equal(await db.image.count(), 1);
});

test("do'kon navbatdagi e'lonni boshqa narx bilan yuborsa, yangisi eskisining o'rnini oladi", async () => {
  const old = await sendNew();
  const next = await send({ price: 8_500_000 });
  assert.ok(next.kind === "created" && next.replaced[0].id === old.id);
  const pending = await db.externalListing.findMany({ where: { status: "pending" } });
  assert.deepEqual(pending.map((l) => l.price), [8_500_000]);
  assert.equal(await db.image.count(), 1);
});

test("sotuvdagi telefon qayta yuborilsa, yangi e'lon ochilmaydi; sotilgandan keyin ochiladi", async () => {
  const listing = await sendNew();
  await startBot();
  await pressAndWait(`ext:approve:${listing.id}`, /Mini App'ga qo'shildi, narxi: 8 900 000/);
  assert.equal((await send()).kind, "onSale");
  assert.equal((await markExternalSold(db, KEY)).sold.length, 1);

  const again = await sendNew();
  await pressAndWait(`ext:approve:${again.id}`, /Mini App'ga qo'shildi/);
  assert.equal((await markExternalSold(db, KEY)).sold.length, 1);
  assert.equal(await db.product.count({ where: { stock: { gt: 0 } } }), 0);
  assert.equal(await db.sale.count(), 2);
});

test("eski nusxalar qolgan bo'lsa, «Sotildi» hammasini yopadi va bitta sotuv yozadi", async () => {
  for (const id of ["n1", "n2"]) {
    await addPhone(id);
    await db.product.update({ where: { id }, data: { externalShopId: 1, externalPhoneId: 77 } });
  }
  await sendNew({ externalPhoneId: 78 });
  const { sold, cancelled } = await markExternalSold(db, KEY);
  assert.deepEqual([sold.length, cancelled.length], [2, 0]);
  assert.equal(await db.product.count({ where: { stock: { gt: 0 } } }), 0);
  assert.equal(await db.sale.count(), 1);
  assert.equal(await db.externalListing.count({ where: { status: "pending" } }), 1, "boshqa telefonga tegmaydi");
  assert.equal((await markExternalSold(db, KEY)).soldBefore, true);
});

test("navbatda eskidan qolgan takror e'lon tasdiqlansa, ikkinchi telefon yaratilmaydi", async () => {
  const listing = await sendNew();
  const twin = await db.externalListing.create({ data: { ...listing, id: undefined, notifiedMessages: [], imageIds: [] } });
  await startBot();
  await pressAndWait(`ext:approve:${listing.id}`, /Mini App'ga qo'shildi/);
  await pressAndWait(`ext:approve:${twin.id}`, /allaqachon sotuvda/);
  assert.equal(await db.product.count(), 1);
});

test("tasdiqlashda baza xato bersa, e'lon navbatda qoladi va qayta urinish ishlaydi", async () => {
  const listing = await sendNew();
  await db.$executeRawUnsafe("CREATE FUNCTION sinov_xato() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION 'sinov'; END $$ LANGUAGE plpgsql");
  await db.$executeRawUnsafe('CREATE TRIGGER sinov_xato BEFORE INSERT ON "Product" FOR EACH ROW EXECUTE FUNCTION sinov_xato()');
  await startBot();
  try {
    const failed = await pressAndWait(`ext:approve:${listing.id}`, /navbatda qoldi/);
    assert.match(JSON.stringify(failed.body.reply_markup), new RegExp(`ext:approve:${listing.id}`));
  } finally {
    await db.$executeRawUnsafe("DROP FUNCTION sinov_xato() CASCADE");
  }
  assert.equal((await db.externalListing.findUniqueOrThrow({ where: { id: listing.id } })).status, "pending");
  assert.equal(await db.member.count(), 0);
  await pressAndWait(`ext:approve:${listing.id}`, /Mini App'ga qo'shildi/);
  const after = await db.externalListing.findUniqueOrThrow({ where: { id: listing.id } });
  assert.deepEqual([after.status, after.productId], ["approved", (await db.product.findFirstOrThrow()).id]);
});

test("kanalga joylanayotganda telefon sotilsa, kanalda ham «SOTILDI» bo'ladi", async () => {
  const listing = await sendNew();
  await startBot();
  tg.photoDelayMs = 700;
  const at = tg.calls.length;
  tg.push(tg.press(ADMIN, `ext:approve:${listing.id}`));
  await tg.waitCount("sendPhoto", 1, at);
  await markExternalSold(db, KEY);
  await tg.waitFor(ADMIN, /Mini App'ga qo'shildi/, at);
  assert.match([...tg.captions.values()].join(), /SOTILDI/);
});

test("do'kon telefonni olib tashlasa, telefon, rasmi va navbatdagi e'lon o'chadi", async () => {
  const listing = await sendNew();
  assert.equal((await removeExternal(db, KEY)).cancelled[0].id, listing.id);
  const next = await sendNew();
  await startBot();
  await pressAndWait(`ext:approve:${next.id}`, /Mini App'ga qo'shildi/);
  assert.equal((await removeExternal(db, KEY)).removed.length, 1);
  assert.deepEqual([await db.product.count(), await db.image.count()], [0, 0]);
});

test("do'kon narxni o'zgartirsa, ustama saqlanadi va tushgan narx chegirma bo'lib ko'rinadi", async () => {
  const listing = await sendNew();
  const waiting = await updateExternalPrice(db, KEY, 9_000_000);
  assert.ok(waiting.kind === "pending" && waiting.listings[0].price === 9_000_000);
  await startBot();
  await pressAndWait(`ext:approve:${listing.id}`, /narxi: 9 100 000/);

  assert.equal((await updateExternalPrice(db, KEY, 9_000_000)).kind, "same");
  const cheaper = await updateExternalPrice(db, KEY, 8_500_000);
  assert.ok(cheaper.kind === "updated");
  assert.deepEqual([cheaper.before.price, cheaper.product.price, cheaper.product.oldPrice], [9_100_000, 8_600_000, 9_100_000]);

  await markExternalSold(db, KEY);
  assert.equal((await updateExternalPrice(db, KEY, 8_000_000)).kind, "none");
});

test("admin narx yozayotganda do'kon narxni o'zgartirsa, e'lon eski narxga qarab joylanmaydi", async () => {
  const listing = await sendNew({ markupMode: "manual", markupAmount: 0 });
  await startBot();
  await pressAndWait(`ext:approve:${listing.id}`, /Yakuniy narxni/);
  await updateExternalPrice(db, KEY, 9_500_000);
  const at = tg.calls.length;
  tg.push(tg.text(ADMIN, "9 mln"));
  await tg.waitFor(ADMIN, /narxni hozirgina o'zgartirdi/, at);
  assert.equal(await db.product.count(), 0);
});

test("rad etilgan e'lonning rasmlari o'chadi", async () => {
  const listing = await sendNew();
  await startBot();
  const at = tg.calls.length;
  tg.push(tg.press(ADMIN, `ext:reject:${listing.id}`));
  await tg.waitCount("answerCallbackQuery", 1, at);
  assert.equal(await db.image.count(), 0);
});

test("botda narx tushirilsa, chegirma chiqadi va tugma bilan olib tashlanadi", async () => {
  await addPhone("poco");
  await db.product.update({ where: { id: "poco" }, data: { price: 5_000_000 } });
  await startBot();
  await pressAndWait("ed:price:poco", /Yangi narxni yozing/);
  const at = tg.calls.length;
  tg.push(tg.text(ADMIN, "4,5 mln"));
  const card = await tg.waitFor(ADMIN, /chegirma, avval 5 000 000/, at);
  assert.match(JSON.stringify(card.body.reply_markup), /disc:off:poco/);
  await pressAndWait("disc:off:poco", /4 500 000 so'm\n/);
  assert.equal((await db.product.findUniqueOrThrow({ where: { id: "poco" } })).oldPrice, null);
});

test("chegirma qoidasi: ko'tarilsa yo'qoladi, ortiqcha nol tuzatilsa chiqmaydi", () => {
  assert.equal(nextOldPrice({ price: 100, oldPrice: null }, 90), 100);
  assert.equal(nextOldPrice({ price: 90, oldPrice: 100 }, 80), 100);
  assert.equal(nextOldPrice({ price: 90, oldPrice: 100 }, 95), 100);
  assert.equal(nextOldPrice({ price: 90, oldPrice: 100 }, 100), null);
  assert.equal(nextOldPrice({ price: 1000, oldPrice: null }, 100), null);
});

test("qidiruv so'zlarni alohida, xotira va rang bilan birga qidiradi", async () => {
  assert.deepEqual(searchWords("iPhone13 256GB ko‘k"), ["iphone", "13", "256", "gb", "kok"]);
  const phones: [string, string, string, string, string][] = [
    ["a", "iPhone 13", "Apple", "256 GB", "Qora"],
    ["b", "iPhone 11", "Apple", "128GB", "Oq"],
    ["c", "Galaxy A55", "Samsung", "8/256 GB", "Ko'k"],
  ];
  for (const [id, name, brand, storage, color] of phones) {
    await addPhone(id);
    await db.product.update({ where: { id }, data: { name, brand, storage, color } });
  }
  const find = async (q: string) => (await searchProductIds(db, q))?.sort().join("");
  assert.equal(await find("iphone 13 256"), "a");
  assert.equal(await find("iphone13 qora"), "a");
  assert.equal(await find("256gb"), "ac");
  assert.equal(await find("iphone 12"), "", "«12» 128 GB ni topmasin");
  assert.equal(await find("samsung a55 kok"), "c");
  assert.equal(await find("nokia"), "");
  assert.equal(await find(" .* "), undefined);
});

// ---------- Dollar narxi ----------

test("yozilgan narx: valyutasi aniq bo'lsa tushuniladi, noaniq kichik son so'raladi", () => {
  const uzs = (value: number) => ({ currency: "UZS", value });
  const usd = (value: number) => ({ currency: "USD", value });
  const cases: [string, unknown][] = [
    ["12 500 000", uzs(12_500_000)],
    ["12.500.000 so'm", uzs(12_500_000)],
    ["12,5 mln", uzs(12_500_000)],
    ["850 ming", uzs(850_000)],
    ["50 000 so'm", uzs(50_000)],
    ["350$", usd(350)],
    ["$1,200", usd(1200)],
    ["1 200 $", usd(1200)],
    ["350 dollar", usd(350)],
    ["350 USD", usd(350)],
    ["350 y.e.", usd(350)],
    ["350", { unclear: 350 }],
    ["1200", { unclear: 1200 }],
    ["12500", { unclear: 12_500 }],
    ["5", null],
    ["12,5", null],
    ["1200 so'm", null],
    ["350$ so'm", null],
    ["5 000 000 $", null],
    ["arzon", null],
  ];
  for (const [text, expected] of cases) assert.deepEqual(parseMoney(text), expected, text);
  assert.deepEqual(["12 100", "12100 so'm", "12.100", "1210", "121000", "350$"].map(parseRate), [12_100, 12_100, 12_100, null, null, null]);
});

const phone = (id: string) => db.product.findUniqueOrThrow({ where: { id } });
const setPhonePrice = (id: string, value: number, currency: "USD" | "UZS" = "USD") => db.$transaction((tx) => changePrice(tx, id, { currency, value }));

test("kurs o'zgarsa, faqat dollarli telefonning so'mdagi narxi o'zgaradi, chegirma esa dollarda qoladi", async () => {
  await addPhone("dollarli");
  await addPhone("somli");
  await db.product.update({ where: { id: "somli" }, data: { price: 5_000_000, oldPrice: 5_500_000 } });
  await assert.rejects(setPhonePrice("dollarli", 400), /kursi kiritilmagan/);
  await setUsdRate(db, 12_000);
  await setPhonePrice("dollarli", 400);
  let p = await phone("dollarli");
  assert.deepEqual([p.price, p.priceUsd, p.oldPrice, p.oldPriceUsd], [4_800_000, 400, null, null]);

  assert.equal(await setUsdRate(db, 11_000), 1);
  p = await phone("dollarli");
  assert.deepEqual([p.price, p.oldPrice], [4_400_000, null], "kurs tushgani chegirma emas");

  await setPhonePrice("dollarli", 350);
  await setUsdRate(db, 12_345);
  p = await phone("dollarli");
  assert.deepEqual([p.price, p.priceUsd, p.oldPrice, p.oldPriceUsd], [4_321_000, 350, 4_938_000, 400]);
  assert.equal(priceText(p), "350 $ ≈ 4 321 000 so'm");

  await setPhonePrice("dollarli", 4_000_000, "UZS");
  p = await phone("dollarli");
  assert.deepEqual([p.price, p.priceUsd, p.oldPrice, p.oldPriceUsd], [4_000_000, null, null, null], "valyuta almashsa chegirma chiqmaydi");
  const other = await phone("somli");
  assert.deepEqual([other.price, other.oldPrice], [5_000_000, 5_500_000]);
});

test("kurs o'zgarayotganda saqlangan narx eski kurs bilan qolib ketmaydi", async () => {
  await addPhone("poco");
  await setUsdRate(db, 12_000);
  for (let i = 0; i < 10; i++) {
    const rate = 12_100 + i * 100;
    await Promise.all([setPhonePrice("poco", 300 + i), setUsdRate(db, rate)]);
    assert.equal((await phone("poco")).price, usdToSom(300 + i, rate));
  }
});

// Yangi telefonni narx so'raladigan joygacha olib boradi
async function draftToPrice() {
  let at = tg.calls.length;
  tg.push(tg.text(ADMIN, "/yangi"), tg.photo(ADMIN, "d1"));
  await tg.waitFor(ADMIN, /1 ta rasm qabul/, at);
  for (const [update, expect] of [
    [tg.press(ADMIN, "w:photos-done"), /nomini yozing/],
    [tg.text(ADMIN, "iPhone 13"), /Brendini/],
    [tg.press(ADMIN, "w:brand:Apple"), /Narxini/],
  ] as const) {
    at = tg.calls.length;
    tg.push(update);
    await tg.waitFor(ADMIN, expect, at);
  }
}

async function sayAndWait(text: string, expect: RegExp) {
  const at = tg.calls.length;
  tg.push(tg.text(ADMIN, text));
  return tg.waitFor(ADMIN, expect, at);
}

test("yangi telefon: «350» so'raladi, kurs yo'q bo'lsa kiritiladi, kanalda ikkala narx chiqadi", async () => {
  await startBot();
  await draftToPrice();
  const question = await sayAndWait("350", /so'mmi yoki dollarmi/);
  assert.match(JSON.stringify(question.body.reply_markup), /350 \$.*cur:USD:350.*350 000 so'm.*cur:UZS:350/);
  await pressAndWait("cur:USD:350", /kursi hali kiritilmagan/);
  await sayAndWait("12 100", /Xotirasi/);
  assert.equal(await getUsdRate(db), 12_100);
  await pressAndWait("w:skip", /Rangini/);
  await pressAndWait("w:skip", /Holati/);
  await pressAndWait("w:cond:USED", /Qo'shimcha/);
  await pressAndWait("w:skip", /350 \$<\/b> ≈ 4 235 000 so'm/);
  const at = tg.calls.length;
  await pressAndWait("w:pub", /Mini App'ga qo'shildi/);
  const post = tg.calls.slice(at).find((c) => c.method === "sendPhoto" && c.body.chat_id === "-100500");
  assert.match(String(post?.body.caption), /350 \$<\/b> ≈ 4 235 000 so'm/);
  const p = await db.product.findFirstOrThrow();
  assert.deepEqual([p.price, p.priceUsd], [4_235_000, 350]);
});

test("so'm tanlansa «ming» qo'shiladi; eskirgan tugma narxni o'zgartirmaydi", async () => {
  await addPhone("poco");
  await startBot();
  await pressAndWait("ed:price:poco", /Yangi narxni yozing/);
  await sayAndWait("1200", /so'mmi yoki dollarmi/);
  await sayAndWait("850", /850.*so'mmi yoki dollarmi/);
  await pressAndWait("cur:UZS:850", /850 000 so'm/);
  assert.equal((await phone("poco")).price, 850_000);
  await pressAndWait("cur:UZS:1200", /eskirgan/);
  assert.equal((await phone("poco")).price, 850_000);
});

test("kurs o'zgarsa, kanaldagi dollarli e'lonlar yangilanadi, bot o'chiq paytda o'zgargan bo'lsa ham", async () => {
  await addPhone("dollarli");
  await addPhone("somli");
  await db.product.update({ where: { id: "somli" }, data: { telegramMessageIds: [78] } });
  await setUsdRate(db, 12_000);
  await setPhonePrice("dollarli", 400);
  const synced = async (rate: string) => {
    for (let i = 0; i < 200; i++) {
      if ((await db.setting.findUnique({ where: { key: "usdRateInChannel" } }))?.value === rate) return;
      await new Promise((r) => setTimeout(r, 25));
    }
    assert.fail(`kanal ${rate} kursga o'tmadi`);
  };
  await startBot();
  await synced("12000");
  assert.match(tg.captions.get(77)!, /400 \$<\/b> ≈ 4 800 000 so'm/);
  await sayAndWait("/kurs 12 500", /1 \$ = 12 500 so'm \(avval 12 000\)[^]*1 ta telefon/);
  await synced("12500");
  assert.match(tg.captions.get(77)!, /400 \$<\/b> ≈ 5 000 000 so'm/);
  assert.equal(tg.captions.has(78), false, "so'mli e'longa tegilmaydi");
});

test("do'kon valyutasiz «350» yuborsa, admin aniqlaydi va keyingi narxlar dollar deb olinadi", async () => {
  await setUsdRate(db, 12_000);
  const listing = await sendNew({ price: 350, markupAmount: 100_000 });
  await startBot();
  await pressAndWait(`ext:approve:${listing.id}`, /valyutasi noaniq/);
  await sayAndWait("370$", /narxi: 370 \$ ≈ 4 440 000 so'm/);
  const cheaper = await updateExternalPrice(db, KEY, 330);
  assert.ok(cheaper.kind === "updated");
  assert.deepEqual([cheaper.product.priceUsd, cheaper.product.oldPriceUsd, cheaper.product.price], [350, 370, 4_200_000]);
  assert.equal((await updateExternalPrice(db, KEY, 4_000_000)).kind, "unclear", "so'mga o'tsa, narxga tegilmaydi");
  assert.equal((await db.product.findFirstOrThrow()).priceUsd, 350);
});

test("do'kon dollarda yuborsa, ustama ham dollarda; so'mli telefonga kichik narx kelsa, tegilmaydi", async () => {
  const usd = await sendNew({ price: 700, currency: "USD", markupAmount: 20 });
  await startBot();
  await pressAndWait(`ext:approve:${usd.id}`, /kursi hali kiritilmagan/);
  await sayAndWait("12 000", /narxi: 720 \$ ≈ 8 640 000 so'm/);
  const next = await updateExternalPrice(db, KEY, 690, "USD");
  assert.ok(next.kind === "updated" && next.product.priceUsd === 710);

  const other = { shopId: 1, externalPhoneId: 78 };
  const uzs = await sendNew({ ...other });
  await pressAndWait(`ext:approve:${uzs.id}`, /narxi: 8 900 000/);
  assert.equal((await updateExternalPrice(db, other, 700)).kind, "unclear");
  assert.equal((await db.product.findFirstOrThrow({ where: { externalPhoneId: 78 } })).price, 8_900_000);
});
