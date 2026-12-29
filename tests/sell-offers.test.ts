// «Telefonimni sotaman»: xaridor taklifi, admin javobi. Haqiqiy PostgreSQL va soxta Telegram bilan (bot.test.ts kabi).
import { after, afterEach, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../src/generated/prisma/client";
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

async function startBot() {
  const child = spawn(process.execPath, ["--import", "tsx", "bot/index.ts"], {
    env: {
      ...process.env,
      DATABASE_URL,
      TELEGRAM_BOT_TOKEN: "1:SINOV",
      TELEGRAM_ADMIN_IDS: `${ADMIN},${ADMIN2}`,
      TELEGRAM_CHANNEL_ID: "",
      TELEGRAM_API_ROOT: root,
      MINIAPP_URL: "https://sinov.example",
      SITE_URL: "",
      SITE_INTERNAL_URL: "",
      REVALIDATE_SECRET: "",
    },
  });
  bot = child;
  let log = "";
  child.stderr.on("data", (d) => (log += d));
  await new Promise<void>((resolve, reject) => {
    child.stdout.on("data", (d) => /Bot ishga tushdi/.test(String(d)) && resolve());
    child.on("exit", (code) => reject(new Error(`Bot to'xtadi (${code}): ${log}`)));
  });
}

async function stopBot() {
  const child = bot;
  bot = null;
  if (!child || child.exitCode !== null || child.signalCode) return;
  const done = new Promise((r) => child.on("exit", r));
  child.kill("SIGKILL");
  await done;
}

const say = async (uid: number, update: Record<string, unknown>, expect: RegExp, reader = uid) => {
  const at = tg.calls.length;
  tg.push(update);
  return tg.waitFor(reader, expect, at);
};
const text = (t: string, expect: RegExp) => say(BUYER, tg.text(BUYER, t), expect);
const press = (data: string, expect: RegExp) => say(BUYER, tg.press(BUYER, data), expect);
const buttons = (c: { body: Record<string, unknown> }) => JSON.stringify(c.body.reply_markup);
const until = async (ok: () => Promise<boolean>) => {
  for (let i = 0; i < 200 && !(await ok()); i++) await new Promise((r) => setTimeout(r, 20));
  assert.ok(await ok());
};
const alert = async (uid: number, data: string, expect: RegExp) => {
  const at = tg.calls.length;
  tg.push(tg.press(uid, data));
  await until(async () => tg.calls.slice(at).some((c) => c.method === "answerCallbackQuery" && expect.test(String(c.body.text))));
};

async function toPrice() {
  assert.match(buttons(await text("/start", /Salom/)), /sell:start/);
  await press("sell:start", /rasmlarini yuboring/);
  const at = tg.calls.length;
  tg.push(tg.photo(BUYER, "p1"), tg.photo(BUYER, "p2"));
  await tg.waitFor(BUYER, /2 ta rasm qabul/, at);
  await press("sell:photos", /Modeli/);
  await text("iPhone 13", /Xotirasi/);
  await press("sell:storage:3", /Holatini yozing/);
  await text("batareya 88%, <qutisi> bor", /Qanchaga/);
}

async function submit() {
  await toPrice();
  await text("4,8 mln", /Tekshiring/);
  const at = tg.calls.length;
  tg.push(tg.press(BUYER, "sell:confirm"));
  await tg.waitFor(BUYER, /Yuborildi/, at);
  const admin = await tg.waitFor(ADMIN, /taklif qilishdi/, at);
  await tg.waitFor(ADMIN2, /taklif qilishdi/, at);
  await until(async () => ((await db.sellOffer.findFirst({ where: { status: "new" } }))?.notifiedMessages as unknown[] | undefined)?.length === 2);
  return { admin, offer: await db.sellOffer.findFirstOrThrow({ where: { status: "new" } }) };
}

before(async () => {
  tg = new FakeTelegram();
  root = await tg.start();
});
beforeEach(async () => {
  for (const t of [db.product, db.image, db.botDraft, db.sellOffer, db.externalListing, db.member, db.setting]) await (t as typeof db.image).deleteMany();
  tg.calls = [];
  tg.noUsername.clear();
  tg.dropMethods.clear();
  await startBot();
});
afterEach(stopBot);
after(async () => {
  tg.stop();
  await db.$disconnect();
});

test("taklif hamma adminga rasmlari bilan boradi, «Kerak emas» egasiga javob yozadi", async () => {
  const { admin, offer } = await submit();
  assert.match(String(admin.body.text), /iPhone 13<\/b>, 128 GB[^]*&lt;qutisi&gt;[^]*4 800 000 so'm[^]*@user_2001/);
  assert.match(buttons(admin), /https:\/\/t\.me\/user_2001/);
  assert.equal(tg.calls.filter((c) => c.method === "sendMediaGroup").length, 2);
  const at = tg.calls.length;
  tg.push(tg.press(ADMIN, `offer:no:${offer.id}`), tg.press(ADMIN2, `offer:no:${offer.id}`));
  await tg.waitFor(BUYER, /hozircha ololmaymiz/, at);
  await tg.waitCount("answerCallbackQuery", 2, at);
  assert.equal(tg.calls.slice(at).filter((c) => c.body.chat_id === BUYER).length, 1); // ikki admin bossa ham bitta javob
  assert.equal(tg.calls.slice(at).filter((c) => c.method === "editMessageText" && /Kerak emas deb/.test(String(c.body.text))).length, 2);
  await alert(ADMIN, `offer:buy:${offer.id}`, /ko'rib chiqilgan/);
});

test("«Sotib oldim»: rasm, model va xotira tayyor e'lon boshlanadi va bitta telefon bo'lib joylanadi", async () => {
  const { offer } = await submit();
  const at = tg.calls.length;
  tg.push(tg.press(ADMIN, `offer:buy:${offer.id}`));
  await tg.waitFor(ADMIN, /e'loni boshlandi/, at);
  await tg.waitFor(ADMIN, /Rangi/, at); // xotira qayta so'ralmaydi
  await alert(ADMIN, `offer:buy:${offer.id}`, /Avval boshlangan/);
  const row = await db.botDraft.findUniqueOrThrow({ where: { telegramId: BigInt(ADMIN) } });
  const data = row.data as { photos: string[]; answers: Record<string, string> };
  assert.deepEqual([data.photos, data.answers.model, data.answers.storage], [["p1", "p2"], "iPhone 13", "128 GB"]);
  const admin = (t: string, expect: RegExp) => say(ADMIN, tg.text(ADMIN, t), expect);
  const skip = (key: string, expect: RegExp) => say(ADMIN, tg.press(ADMIN, `w:skip:${key}`), expect);
  await skip("color", /Batareya/);
  await skip("battery", /Holati/);
  await skip("condition", /mirlanganmi/);
  await skip("repaired", /Face ID/);
  await skip("faceid", /True Tone/);
  await skip("truetone", /Komplekti/);
  await skip("kit", /kafolat beradimi/);
  await skip("warranty", /IMEI/);
  await skip("imei_registered", /Sotuv narxi/);
  await admin("5,5 mln", /Bo'lib/);
  await skip("installment", /Yetkazib/);
  await skip("delivery", /Protsessor/);
  await skip("processor", /Tannarx/);
  await admin("4,6 mln", /joylaymi\?/);
  await say(ADMIN, tg.press(ADMIN, "w:pub"), /Mini App'ga qo'shildi/);
  const p = await db.product.findFirstOrThrow({ include: { cost: true } });
  assert.deepEqual([p.id, p.name, p.storage, p.images.length, p.price, p.cost?.value], [offer.id, "iPhone 13", "128 GB", 2, 5_500_000, 4_600_000]);
  await alert(ADMIN2, `offer:buy:${offer.id}`, /allaqachon e'longa/);
});

test("username'i yo'q odamdan raqam so'raladi, birovning kontakti olinmaydi; narxni aytmasa ham bo'ladi", async () => {
  tg.noUsername.add(BUYER);
  await toPrice();
  await press("sell:price:ask", /raqamingizni yuboring/);
  await say(BUYER, tg.contact(BUYER, "998901112233", 5), /tushunmadim/);
  await say(BUYER, tg.contact(BUYER, "998901112233"), /Tekshiring[^]*\+998901112233/);
  const c = await say(BUYER, tg.press(BUYER, "sell:confirm"), /taklif qilishdi/, ADMIN);
  assert.match(String(c.body.text), /aytmagan[^]*☎ \+998901112233/);
  assert.doesNotMatch(buttons(c), /t\.me/);
});

test("bot qayta yonsa, taklif davom etadi; noaniq narx so'raladi; eski tugma va buyruq javob bo'lmaydi", async () => {
  await toPrice();
  await stopBot();
  await startBot();
  await alert(BUYER, "sell:storage:1", /eskirgan/);
  await text("/boshqa", /Qanchaga/);
  assert.match(buttons(await text("350", /so'mmi yoki dollarmi/)), /sell:price:USD:350/);
  await press("sell:price:USD:350", /Tekshiring[^]*350 \$/);
  await text("/start", /Salom/);
  assert.equal(await db.sellOffer.count(), 0); // /start chala taklifni o'chiradi
  await text("salom", /Salom/);
});

test("adminga yetib bormasa ham taklif yo'qolmaydi; to'rtinchi taklif qabul qilinmaydi; begona tugmalar ishlamaydi", async () => {
  await db.sellOffer.createMany({
    data: ["a", "b", "c"].map((id) => ({ id, telegramId: BigInt(BUYER), firstName: "Ali", photos: ["p1"], model: "Redmi 12", condition: "yaxshi", status: "new", sentAt: new Date() })),
  });
  await press("sell:start", /3 ta taklifingiz ko'rib chiqilyapti/);
  await alert(BUYER, "offer:buy:a", /Ruxsat yo'q/);
  assert.equal(await db.sellOffer.count({ where: { status: "new" } }), 3);
  const at = tg.calls.length;
  await say(ADMIN, tg.text(ADMIN, "📨 Kutilayotgan e'lonlar"), /taklif qilgan telefonlar: 3 ta/);
  await until(async () => tg.calls.slice(at).filter((c) => /taklif qilishdi/.test(String(c.body.text))).length === 3);
});
