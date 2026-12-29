// Do'kon botlari -> asosiy bot: haqiqiy HTTP so'rovlar, haqiqiy PostgreSQL va soxta Telegram bilan
import { after, afterEach, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { createServer, type AddressInfo } from "node:net";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../src/generated/prisma/client";
import { FakeTelegram, type Call } from "./fake-telegram";

const DATABASE_URL = process.env.TEST_DATABASE_URL;
if (!DATABASE_URL) throw new Error("TEST_DATABASE_URL berilmagan (testlar uchun alohida, bo'sh baza)");

const ADMIN = 1001;
const ADMIN2 = 1002;
const BUYER = 2001;
const SHARED = "umumiy-kalit-1234567890";
const SHOP2 = "ikkinchi-dokon-kaliti-123";
const JPEG = Buffer.from("ffd8ffe000104a464946", "hex").toString("base64");
const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: DATABASE_URL }) });
let tg: FakeTelegram;
let root: string;
let port: number;
let bot: ChildProcess | null = null;
let log = "";

async function startBot() {
  const child = spawn(process.execPath, ["--import", "tsx", "bot/index.ts"], {
    env: {
      ...process.env,
      DATABASE_URL,
      TELEGRAM_BOT_TOKEN: "1:SINOV",
      TELEGRAM_ADMIN_IDS: `${ADMIN},${ADMIN2}`,
      TELEGRAM_CHANNEL_ID: "-100500",
      TELEGRAM_API_ROOT: root,
      MINIAPP_URL: "https://sinov.example",
      SITE_URL: "",
      SITE_INTERNAL_URL: "",
      REVALIDATE_SECRET: "",
      SHOP_API_PORT: String(port),
      EXTERNAL_API_SECRET: SHARED,
      EXTERNAL_API_SECRET_2: SHOP2,
    },
  });
  bot = child;
  child.stderr.on("data", (d) => (log += d));
  await new Promise<void>((resolve, reject) => {
    let out = "";
    child.stdout.on("data", (d) => {
      out += d;
      if (/Bot ishga tushdi/.test(out) && /Do'kon botlari uchun tayyor/.test(out)) resolve();
    });
    child.on("exit", (code) => reject(new Error(`Bot to'xtadi (${code}): ${log}`)));
  });
}

async function stopBot(signal: NodeJS.Signals) {
  const child = bot;
  bot = null;
  if (!child || child.exitCode !== null || child.signalCode) return;
  child.kill(signal);
  await once(child, "exit");
}

async function post(path: string, body: unknown, secret = SHARED) {
  const res = await fetch(`http://127.0.0.1:${port}/api/external/${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-external-secret": secret },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
  return { status: res.status, ...((await res.json()) as { note?: string; waiting?: boolean; id?: string }) };
}

const phone = (id: number, over = {}) => ({
  shopId: 1,
  externalPhoneId: id,
  shopName: "mbromobile",
  name: `iPhone ${id}`,
  price: 8_000_000,
  currency: "UZS",
  markupMode: "auto",
  markupAmount: 100_000,
  storage: "128 GB",
  images: [{ mimeType: "image/jpeg", dataBase64: JPEG }],
  ...over,
});
const setPrice = (id: number, price: number, over = {}) => post("price", { shopId: 1, externalPhoneId: id, price, currency: "UZS", ...over });

const buttons = (c: Call) => ((c.body.reply_markup as { inline_keyboard: { text: string; callback_data: string }[][] })?.inline_keyboard ?? []).flat();
const button = (c: Call, text: RegExp) => {
  const b = buttons(c).find((x) => text.test(x.text));
  assert.ok(b, `${text} tugmasi yo'q: ${buttons(c).map((x) => x.text)}`);
  return b.callback_data;
};
const press = async (data: string, uid = ADMIN) => {
  const at = tg.calls.length;
  tg.push(tg.press(uid, data));
  await tg.waitCount("answerCallbackQuery", 1, at);
  return String(tg.calls.slice(at).find((c) => c.method === "answerCallbackQuery")!.body.text ?? "");
};
async function until(check: () => Promise<boolean> | boolean, what: string) {
  for (let i = 0; i < 300; i++) {
    if (await check()) return;
    await new Promise((r) => setTimeout(r, 20));
  }
  assert.fail(`${what}\n${log}`);
}
const product = (id: number) => db.product.findFirstOrThrow({ where: { externalPhoneId: id }, orderBy: { createdAt: "desc" } });
const sentTo = (uid: number, text: RegExp, since = 0) => tg.calls.slice(since).filter((c) => c.method === "sendMessage" && c.body.chat_id === uid && text.test(String(c.body.text)));

// Telefonni yuborib, admin tasdig'idan o'tkazadi: endi u sotuvda
async function onSale(id: number, over = {}, secret = SHARED) {
  const at = tg.calls.length;
  assert.equal((await post("listings", phone(id, over), secret)).status, 200);
  const ask = await tg.waitFor(ADMIN, new RegExp(`Yangi e'lon[^]*iPhone ${id}\\b`), at);
  await tg.waitFor(ADMIN2, /Yangi e'lon/, at);
  tg.push(tg.press(ADMIN, button(ask, /Tasdiqlash/)));
  await tg.waitFor(ADMIN, /Mini App'ga qo'shildi/, at);
}

before(async () => {
  tg = new FakeTelegram();
  root = await tg.start();
  const s = createServer().listen(0, "127.0.0.1");
  await once(s, "listening");
  port = (s.address() as AddressInfo).port;
  s.close();
});

beforeEach(async () => {
  for (const t of [db.product, db.sale, db.image, db.externalListing, db.externalPriceBatch, db.botDraft, db.member, db.setting]) await (t as typeof db.image).deleteMany();
  await db.setting.create({ data: { key: "postStyleInChannel", value: "2" } });
  tg.dropMethods.clear();
  tg.calls = [];
  log = "";
});

afterEach(() => stopBot("SIGKILL"));

after(async () => {
  tg.stop();
  await db.$disconnect();
});

test("yangi telefon asosiy bot orqali keladi va faqat tasdiqlangach sotuvga chiqadi", async () => {
  await startBot();
  assert.equal((await post("listings", phone(1))).status, 200);
  await tg.waitFor(ADMIN2, /Yangi e'lon[^]*iPhone 1/);
  assert.equal(await db.product.count(), 0);
  assert.match((await post("listings", phone(1))).note!, /allaqachon navbatda/);
  tg.push(tg.press(ADMIN, button(sentTo(ADMIN, /Yangi e'lon/)[0], /Tasdiqlash/)));
  await tg.waitFor(ADMIN, /Mini App'ga qo'shildi/);
  assert.equal((await product(1)).price, 8_100_000);
  assert.equal(sentTo(ADMIN, /Yangi e'lon/).length, 1, "qayta yuborilgani ikkinchi xabar bo'lmaydi");
});

test("kalitsiz, begona do'kon kaliti bilan va buzuq so'rov qabul qilinmaydi", async () => {
  await startBot();
  assert.equal((await post("sold", { shopId: 1, externalPhoneId: 1 }, "notogri-kalit-1234567890")).status, 403);
  assert.equal((await post("sold", { shopId: 1, externalPhoneId: 1 }, SHOP2)).status, 403, "ikkinchi do'kon birinchisi nomidan yoza olmaydi");
  assert.equal((await post("sold", { shopId: 2, externalPhoneId: 1 }, SHARED)).status, 403, "alohida kaliti bor do'konga umumiy kalit o'tmaydi");
  assert.equal((await post("price", "{buzuq")).status, 400);
  assert.equal((await post("listings", phone(1, { images: [{ mimeType: "image/jpeg", dataBase64: Buffer.from("<html>").toString("base64") }] }))).status, 400);
  assert.equal((await post("listings", phone(1, { price: 350, currency: "USD" }))).status, 400, "so'mdagi ustama dollarga qo'shilmaydi");
  assert.equal((await post("boshqa", {})).status, 404);
  assert.equal((await post("listings", "x".repeat(41 * 1024 * 1024))).status, 413);
  assert.equal(await db.externalListing.count(), 0);
});

test("narx: tasdiqlanguncha saytda eski narx turadi, tasdiqlangach ustama bilan almashadi", async () => {
  await startBot();
  await onSale(1);
  const at = tg.calls.length;
  const r = await setPrice(1, 7_500_000);
  assert.deepEqual([r.status, r.waiting], [200, true]);
  const ask = await tg.waitFor(ADMIN, /narxni o'zgartirdi[^]*8 000 000 so'm → 7 500 000 so'm[^]*8 100 000 so'm → <b>7 600 000 so'm/, at);
  assert.equal((await product(1)).price, 8_100_000);
  assert.match(await press(button(ask, /Tasdiqlash/)), /narx yangilandi/);
  const p = await product(1);
  assert.deepEqual([p.price, p.oldPrice], [7_600_000, 8_100_000]);
  await until(() => [ADMIN, ADMIN2].every((a) => tg.calls.slice(at).some((c) => c.method === "editMessageText" && c.body.chat_id === a && /✅[^]*7 600 000/.test(String(c.body.text)) && !buttons(c).length)), "ikkala admindagi xabar yopilishi kerak");
  await until(() => tg.calls.slice(at).some((c) => c.method === "editMessageCaption" && /7 600 000/.test(String(c.body.caption))), "kanaldagi narx");
  assert.match(await press(button(ask, /Tasdiqlash/), ADMIN2), /allaqachon ko'rib chiqilgan/);
});

test("rad etilsa eski narx qoladi, keyingi narxda ustama to'g'ri hisoblanadi", async () => {
  await startBot();
  await onSale(1);
  let at = tg.calls.length;
  await setPrice(1, 5_000_000);
  await press(button(await tg.waitFor(ADMIN, /narxni o'zgartirdi/, at), /Rad etish/));
  assert.equal((await product(1)).price, 8_100_000);
  at = tg.calls.length;
  await setPrice(1, 7_900_000);
  await press(button(await tg.waitFor(ADMIN, /<b>8 000 000 so'm/, at), /Tasdiqlash/));
  assert.equal((await product(1)).price, 8_000_000);
});

test("narx ketma-ket o'zgarsa bitta so'rov; admin ko'rmagan narx tasdiqlanmaydi; eskisiga qaytsa, so'rov yopiladi", async () => {
  await startBot();
  await onSale(1);
  const at = tg.calls.length;
  await setPrice(1, 7_500_000);
  const first = await tg.waitFor(ADMIN, /narxni o'zgartirdi/, at);
  await setPrice(1, 7_000_000);
  await setPrice(1, 6_000_000);
  assert.equal(await db.externalPriceChange.count(), 1);
  assert.match(await press(button(first, /Tasdiqlash/)), /hozirgina o'zgardi/);
  assert.equal((await product(1)).price, 8_100_000);
  assert.match((await setPrice(1, 8_000_000)).note!, /eskisiga qaytdi/);
  await until(() => tg.calls.at(-1)!.method === "editMessageText" && /eski narxiga qaytardi/.test(String(tg.calls.at(-1)!.body.text)), "so'rov yopilishi kerak");
  assert.equal(sentTo(ADMIN, /narxni o'zgartirdi/, at).length, 1);
});

test("ko'p narx bir do'kondan bitta xabarda, boshqa do'kondan alohida; hammasi birdan tasdiqlanadi", async () => {
  await startBot();
  for (const id of [1, 2, 3]) await onSale(id);
  await onSale(9, { shopId: 2, shopName: "million-mobile" }, SHOP2);
  const at = tg.calls.length;
  await Promise.all([...[1, 2, 3].map((id) => setPrice(id, 7_000_000 + id)), post("price", { shopId: 2, externalPhoneId: 9, price: 6_000_000 }, SHOP2)]);
  await until(() => tg.calls.slice(at).some((c) => /Hammasini tasdiqlash \(3\)/.test(JSON.stringify(c.body.reply_markup ?? ""))), "hammasini tasdiqlash tugmasi");
  await until(() => sentTo(ADMIN, /million-mobile/, at).length === 1, "ikkinchi do'kon xabari");
  assert.equal(sentTo(ADMIN, /mbromobile/, at).length, 1);
  const last = tg.calls.slice(at).filter((c) => /Hammasini tasdiqlash \(3\)/.test(JSON.stringify(c.body.reply_markup ?? ""))).at(-1)!;
  assert.match(await press(button(last, /Hammasini/)), /3 ta telefon narxi yangilandi/);
  assert.deepEqual(await Promise.all([1, 2, 3, 9].map(async (id) => (await product(id)).price)), [7_100_001, 7_100_002, 7_100_003, 8_100_000]);
});

test("bitta xabarda ko'pi bilan 8 ta telefon", async () => {
  await startBot();
  await db.member.create({ data: { telegramId: BigInt(-1), role: "SELLER", name: "mbromobile" } });
  for (let id = 1; id <= 10; id++) {
    const p = await db.product.create({ data: { slug: `p${id}`, name: `Poco ${id}`, brand: "Xiaomi", price: 2_100_000, stock: 1, sellerId: BigInt(-1), externalShopId: 1, externalPhoneId: id } });
    await db.externalListing.create({ data: { shopId: 1, shopName: "mbromobile", externalPhoneId: id, name: p.name, brand: "Xiaomi", price: 2_000_000, markupMode: "auto", markupAmount: 100_000, status: "approved", productId: p.id } });
  }
  await Promise.all(Array.from({ length: 10 }, (_, i) => setPrice(i + 1, 1_900_000)));
  await until(() => sentTo(ADMIN, /narxni o'zgartirdi/).length === 2, "ikkita xabar");
  assert.deepEqual((await db.externalPriceBatch.findMany({ include: { changes: true } })).map((b) => b.changes.length).sort(), [2, 8]);
});

test("«Boshqa narx»: admin o'zi yozadi, keyingi o'zgarishda shu ustama saqlanadi; valyuta almashsa faqat shu yo'l bor", async () => {
  await startBot();
  await onSale(1);
  let at = tg.calls.length;
  await setPrice(1, 7_500_000);
  await press(button(await tg.waitFor(ADMIN, /narxni o'zgartirdi/, at), /Boshqa narx/));
  tg.push(tg.text(ADMIN, "7,8 mln"));
  await tg.waitFor(ADMIN, /yangi narx 7 800 000/, at);
  assert.equal((await product(1)).price, 7_800_000);

  at = tg.calls.length;
  await setPrice(1, 7_000_000);
  await tg.waitFor(ADMIN, /<b>7 300 000 so'm/, at);
  await setPrice(1, 500, { currency: "USD" });
  await until(() => /500 \$[^]*o'zingiz yozasiz/.test(String(tg.calls.at(-1)!.body.text)), "dollarga o'tgan narx");
  assert.ok(!buttons(tg.calls.at(-1)!).some((b) => /Tasdiqlash/.test(b.text)));
  assert.equal((await product(1)).price, 7_800_000);
});

test("«sotildi» darhol bajariladi, adminga bitta xabar boradi, kutayotgan narx yopiladi", async () => {
  await startBot();
  await onSale(1);
  const at = tg.calls.length;
  await setPrice(1, 7_500_000);
  const ask = await tg.waitFor(ADMIN, /narxni o'zgartirdi/, at);
  assert.equal((await post("sold", { shopId: 1, externalPhoneId: 1 })).status, 200);
  assert.equal((await product(1)).stock, 0);
  await tg.waitFor(ADMIN2, /mbromobile<\/b> sotdi: <b>iPhone 1<\/b> \(saytdagi narxi 8 100 000 so'm\)[^]*kanalda «SOTILDI»/, at);
  assert.match((await post("sold", { shopId: 1, externalPhoneId: 1 })).note!, /allaqachon/);
  assert.match(await press(button(ask, /Tasdiqlash/)), /sotilgan/);
  assert.equal((await db.externalPriceChange.findFirstOrThrow()).status, "cancelled");
  assert.deepEqual([(await product(1)).price, await db.sale.count(), sentTo(ADMIN, /sotdi/, at).length], [8_100_000, 1, 1]);
});

test("«sotuvdan olindi»: saytdan va kanaldan o'chadi, adminga xabar boradi; tasdiqlanmagani bekor bo'ladi", async () => {
  await startBot();
  await onSale(1);
  const at = tg.calls.length;
  await post("removed", { shopId: 1, externalPhoneId: 1 });
  await tg.waitFor(ADMIN, /mbromobile<\/b> sotuvdan oldi: <b>iPhone 1<\/b>[^]*kanaldan o'chirildi/, at);
  assert.equal(await db.product.count(), 0);
  assert.ok(tg.calls.slice(at).some((c) => c.method === "deleteMessages"));
  await post("listings", phone(2));
  await tg.waitFor(ADMIN, /iPhone 2/, at);
  await post("removed", { shopId: 1, externalPhoneId: 2 });
  await until(() => tg.calls.slice(at).some((c) => c.method === "editMessageText" && /do'kon telefonni sotuvdan olgan/.test(String(c.body.text))), "e'lon xabari yopilishi kerak");
});

test("Telegram ishlamay turganda va bot o'chganda kelgan so'rov yo'qolmaydi: qayta yonganda adminga boradi", async () => {
  await startBot();
  await onSale(1);
  tg.dropMethods.add("sendMessage").add("sendPhoto");
  assert.equal((await post("listings", phone(2))).status, 200);
  assert.equal((await setPrice(1, 7_000_000)).status, 200);
  await stopBot("SIGKILL");
  await assert.rejects(post("sold", { shopId: 1, externalPhoneId: 1 }), "bot o'chiq: do'kon boti o'zida saqlab turadi");
  tg.dropMethods.clear();
  const at = tg.calls.length;
  await startBot();
  await tg.waitFor(ADMIN, /Yangi e'lon[^]*iPhone 2/, at);
  await tg.waitFor(ADMIN2, /narxni o'zgartirdi[^]*7 100 000/, at);
  await new Promise((r) => setTimeout(r, 300));
  assert.deepEqual([sentTo(ADMIN, /Yangi e'lon/, at).length, sentTo(ADMIN, /narxni/, at).length], [1, 1]);
});

test("oddiy to'xtatishda boshlangan xabar oxirigacha ketadi", async () => {
  await startBot();
  await onSale(1);
  const at = tg.calls.length;
  tg.photoDelayMs = 600;
  await post("listings", phone(2));
  await tg.waitCount("sendPhoto", 1, at);
  await stopBot("SIGTERM");
  tg.photoDelayMs = 0;
  assert.equal(sentTo(ADMIN2, /iPhone 2/, at).length, 1);
  assert.equal(((await db.externalListing.findFirstOrThrow({ where: { externalPhoneId: 2 } })).notifiedMessages as unknown[]).length, 2);
});

test("«Kutilayotgan e'lonlar» narx so'rovini ham ko'rsatadi, xaridor tugmani bosa olmaydi", async () => {
  await startBot();
  await onSale(1);
  let at = tg.calls.length;
  await setPrice(1, 7_500_000);
  const ask = await tg.waitFor(ADMIN, /narxni o'zgartirdi/, at);
  assert.match(await press(button(ask, /Tasdiqlash/), BUYER), /Ruxsat yo'q/);
  await until(async () => ((await db.externalPriceBatch.findFirstOrThrow()).notifiedMessages as unknown[]).length === 2, "xabarlar saqlanishi");
  at = tg.calls.length;
  tg.push(tg.text(ADMIN, "📨 Kutilayotgan e'lonlar"));
  const again = await tg.waitFor(ADMIN, /narxni o'zgartirdi/, at);
  await until(() => tg.calls.slice(at).some((c) => c.method === "deleteMessage"), "eski xabar o'chadi");
  await press(button(again, /Tasdiqlash/));
  assert.equal((await product(1)).price, 7_600_000);
});

// ---------- Hisobot ----------

const report = async (send: () => void, method = "sendMessage") => {
  const at = tg.calls.length;
  send();
  let found: Call | undefined;
  await until(() => !!(found = tg.calls.slice(at).find((c) => c.method === method && /Hisobot:/.test(String(c.body.text)))), "hisobot");
  return String(found!.body.text);
};
const ownPhone = async (id: string, price: number, cost?: { value: number; currency: string }) => {
  await db.member.upsert({ where: { telegramId: BigInt(ADMIN) }, update: {}, create: { telegramId: BigInt(ADMIN) } });
  await db.product.create({
    data: { id, slug: id, name: id, brand: "Apple", price, sellerId: BigInt(ADMIN), stock: 1, cost: cost && { create: cost } },
  });
};

test("hisobot: tannarxi noma'lum telefon foydaga qo'shilmaydi, do'kon sotgani kirmaydi", async () => {
  await db.setting.create({ data: { key: "usdRate", value: "12700" } });
  await ownPhone("iPhone A", 5_000_000, { value: 4_000_000, currency: "UZS" });
  await ownPhone("iPhone B", 3_810_000, { value: 200, currency: "USD" });
  await ownPhone("iPhone C", 7_000_000);
  await ownPhone("iPhone D", 1_000_000);
  await startBot();
  for (const id of ["iPhone A", "iPhone B", "iPhone C"]) await press(`sold:${id}`);
  await onSale(1);
  assert.equal((await post("sold", { shopId: 1, externalPhoneId: 1 })).status, 200);
  assert.deepEqual(await db.sale.findFirst({ where: { external: true }, select: { price: true } }), { price: 8_100_000 });

  const text = (await report(() => tg.push(tg.text(ADMIN, "📊 Hisobot")))).replace(/\u00a0/g, " ");
  assert.match(text, /Sotildi: <b>3 ta/);
  assert.match(text, /Tushum: 15 810 000 so'm/);
  assert.match(text, /Tannarx: 6 540 000 so'm/);
  assert.match(text, /Foyda: <b>2 270 000 so'm/);
  assert.match(text, /O'rtacha foyda: 1 135 000 so'm/);
  assert.match(text, /1 ta telefonning tannarxi noma'lum/);
  assert.match(text, /Hozir sotuvda: 1 ta\n {3}tannarxi: 0 so'm \(1 tasiniki noma'lum\)/);
  assert.match(await report(() => tg.push(tg.press(ADMIN, "rep:month")), "editMessageText"), /3 ta/);
});

test("hisobot: sotuv ko'p bo'lsa ham bitta xabarga sig'adi", async () => {
  await db.sale.createMany({ data: Array.from({ length: 150 }, (_, i) => ({ productId: `s${i}`, name: `Samsung Galaxy S24 Ultra & ${i}`, brand: "Samsung", price: 9_000_000, cost: 8_000_000 })) });
  await startBot();
  const text = await report(() => tg.push(tg.text(ADMIN, "/hisobot")));
  assert.ok(text.length <= 4096, String(text.length));
  assert.match(text, /Sotildi: <b>150 ta/);
  assert.match(text, /… va yana \d+ ta\n\n📦 Hozir sotuvda/);
});

test("hisobotni oddiy odam ocholmaydi", async () => {
  await startBot();
  const at = tg.calls.length;
  await press("rep:today", 2001);
  tg.push(tg.text(2001, "/hisobot"));
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(tg.calls.slice(at).filter((c) => /Hisobot:/.test(String(c.body.text))).length, 0);
});

test("tavsiya etilgan narx tugmasi: bir bosishda joylaydi, do'kon narxni o'zgartirgan bo'lsa joylamaydi", async () => {
  await startBot();
  const suggest = async (id: number) => {
    const at = tg.calls.length;
    await post("listings", phone(id, { markupMode: "manual", markupAmount: 0 }));
    const ask = await tg.waitFor(ADMIN, new RegExp(`Yangi e'lon[^]*iPhone ${id}\\b`), at);
    await tg.waitFor(ADMIN2, /Yangi e'lon/, at);
    tg.push(tg.press(ADMIN, button(ask, /tasdiqlash/i)));
    return button(await tg.waitFor(ADMIN, /Yakuniy narxni/, at), /8.030.000/);
  };
  const first = await suggest(1);
  const at = tg.calls.length;
  tg.push(tg.press(ADMIN, first));
  await tg.waitFor(ADMIN, /Mini App'ga qo'shildi/, at);
  assert.equal((await product(1)).price, 8_030_000);

  const second = await suggest(2);
  await setPrice(2, 9_000_000);
  assert.match(await press(second), /Narx hozirgina o'zgardi/);
  assert.equal(await db.product.count({ where: { externalPhoneId: 2 } }), 0);
});
