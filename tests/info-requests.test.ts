// «Ma'lumotnoma»: havola orqali naqd/muddatli to'lov savollari. Haqiqiy PostgreSQL va soxta Telegram bilan (bot.test.ts kabi).
import { after, afterEach, before, beforeEach, test } from "node:test";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../src/generated/prisma/client";
import { readBirth } from "../bot/info-requests";
import { seal } from "../bot/secret-box";
import { hidePersonal } from "../bot/safe-log";
import { FakeTelegram } from "./fake-telegram";

const DATABASE_URL = process.env.TEST_DATABASE_URL;
if (!DATABASE_URL) throw new Error("TEST_DATABASE_URL berilmagan (testlar uchun alohida, bo'sh baza)");

const ADMIN = 1001;
const ADMIN2 = 1002;
const BUYER = 2001;
const OTHER = 2002;
const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: DATABASE_URL }) });
const KEY_FILE = join(mkdtempSync(join(tmpdir(), "info-")), "key");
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
      INFO_KEY_FILE: KEY_FILE,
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

before(async () => {
  tg = new FakeTelegram();
  root = await tg.start();
});
beforeEach(async () => {
  for (const t of [db.product, db.image, db.botDraft, db.sellOffer, db.customerForm, db.infoRequest, db.externalListing, db.member, db.setting]) await (t as typeof db.image).deleteMany();
  tg.calls = [];
  tg.noUsername.clear();
  tg.dropMethods.clear();
  await startBot();
});
afterEach(stopBot);
after(async () => {
  rmSync(KEY_FILE, { force: true });
  tg.stop();
  await db.$disconnect();
});


async function newLink() {
  const c = await say(ADMIN, tg.press(ADMIN, "iq:link"), /Yangi havola tayyor/);
  assert.match(buttons(c), /t\.me\/share\/url/);
  return /start=q_([\w-]+)/.exec(String(c.body.text))![1];
}
const saved = (id: string) => db.infoRequest.findUniqueOrThrow({ where: { id } });
const start = (id: string, uid = BUYER, expect = /qanday olmoqchisiz/) => say(uid, tg.text(uid, `/start q_${id}`), expect);

// Karta va pasport to'qima
const CARD = "8600 1111 2222 3456";

test("muddatli to'lov: MIB, pasport va karta; adminga yashirin boradi, bazada shifrlangan; o'chirsa bo'ladi", async () => {
  assert.match(buttons(await say(ADMIN, tg.text(ADMIN, "❓ Ma'lumotnoma"), /Ma'lumotnoma/)), /iq:link.*iq:list/);
  const id = await newLink();
  assert.notEqual(await newLink(), id); // har safar yangi
  await start(id);
  assert.match(buttons(await press(`info:installment:${id}`, /1\/11\. MIBda/)), /Yo'q.*Bor/);
  await text("bilmadim", /1\/11\. MIBda/);
  await press(`info:a:${id}:mib:Yo'q`, /2\/11\. Ism va familiyangiz/);
  await text("Ali <b>", /3\/11\. Telefon raqamingiz/);
  await text("salom", /tushunmadim/);
  await say(BUYER, tg.contact(BUYER, "998901112233"), /4\/11\. Qayerdansiz/);
  await press(`info:a:${id}:district:Quva`, /5\/11\. Qanday telefon/);
  await text("iPhone 13 & qora", /6\/11\. Boshida/);
  assert.match(buttons(await text("2 mln", /7\/11\. Necha oyga/)), /3 oy.*6 oy.*12 oy/);
  await alert(BUYER, `info:a:${id}:months:99 oy`, /eskirgan/);
  await alert(BUYER, `info:a:${id}:district:Quva`, /eskirgan/);
  await press(`info:a:${id}:months:6 oy`, /8\/11\. Pasport/);
  let at = tg.calls.length;
  await text("AB 123", /Ikki harf va yetti raqam/);
  await text("ab 1234567", /9\/11\. Tug'ilgan/);
  await text("31.02.1995", /Kun, oy va yilni/);
  assert.match(buttons(await text("5.3.1995", /10\/11\. Kartangiz shu raqamlardan/)), /Ha.*Yo'q/);
  await text("8600", /10\/11\. Kartangiz shu raqamlardan/); // matn emas, faqat tugma
  const last = await press(`info:a:${id}:card:Ha`, /11\/11\. Shu kartaga/);
  assert.equal(tg.calls.slice(at).filter((c) => c.method === "deleteMessage").length, 5); // pasport, tug'ilgan sana (noto'g'risi ham) va so'ralmasa ham yozilgan karta raqami o'chadi
  assert.match(buttons(last), /\+998901112233/);
  at = tg.calls.length;
  tg.push(tg.press(BUYER, `info:a:${id}:cardPhone:☎ +998901112233`));
  await tg.waitFor(BUYER, /Rahmat/, at);
  const c = await tg.waitFor(ADMIN, /muddatli to'lov/, at);
  await tg.waitFor(ADMIN2, /muddatli to'lov/, at);
  assert.match(
    String(c.body.text),
    /MIBda qarzi: Yo'q\n👤 <a [^>]*>Ali &lt;b&gt;<\/a>, @user_2001\n☎ \+998901112233\n📍 Quva\n📱 iPhone 13 &amp; qora\n💰 Boshida: 2 mln\n📅 Muddat: 6 oy\n🪪 Pasport: •••• 567\n🎂 Tug'ilgan sana: ••\.••\.••••\n💳 Karta: Ha\n📲 Kartaga ulangan raqam: •••• 2233$/,
  );
  assert.match(buttons(c), new RegExp(`iq:full:${id}.*user_2001.*iq:del`));
  // Bazada ochiq holda yo'q
  const row = JSON.stringify((await saved(id)).answers);
  assert.doesNotMatch(row, /1234567|3456|1995/);
  assert.equal(statSync(KEY_FILE).mode & 0o777, 0o600);
  // Ochish va yashirish shu xabarning o'zida
  const edited = async (data: string) => {
    const from = tg.calls.length;
    tg.push(tg.press(ADMIN, data));
    await tg.waitCount("editMessageText", 1, from);
    return String(tg.calls.slice(from).find((x) => x.method === "editMessageText")!.body.text);
  };
  await stopBot();
  await startBot(); // kalit faylda: qayta yonsa ham ochiladi
  assert.match(await edited(`iq:full:${id}`), /AB1234567\n🎂 Tug'ilgan sana: 05\.03\.1995\n💳 Karta: Ha\n📲 Kartaga ulangan raqam: \+998901112233$/);
  assert.match(await edited(`iq:hide:${id}`), /Karta: Ha/);
  // Ilgari karta raqami to'liq so'ralgan edi: eski javob shifr bo'lib emas, yashirilgan holda ko'rinadi
  const now = (await saved(id)).answers as Record<string, string>;
  process.env.INFO_KEY_FILE = KEY_FILE;
  await db.infoRequest.update({ where: { id }, data: { answers: { ...now, card: seal("8600 1111 2222 3456", `${id}:card`) } } });
  assert.match(await edited(`iq:full:${id}`), /Karta: 8600 1111 2222 3456/);
  assert.match(await edited(`iq:hide:${id}`), /Karta: •••• 3456/);
  await db.infoRequest.update({ where: { id }, data: { answers: now } });
  await alert(BUYER, `iq:full:${id}`, /Ruxsat yo'q/);
  assert.match(buttons(await say(ADMIN, tg.press(ADMIN, "iq:list"), /Mijozlar: 1 ta/)), new RegExp(`Muddatli.*iq:view:${id}`));
  await say(ADMIN, tg.press(ADMIN, `iq:view:${id}`), /Karta: Ha/);
  await until(async () => ((await saved(id)).messages as unknown[]).length === 3);
  await start(id, BUYER, /javob bergansiz/);
  await text("salom", /Salom! Bu telefonlar bozori/); // tugagach, bot odatdagidek ishlaydi
  // O'chirish: avval so'raydi, keyin bazadan va uchala nusxadan o'chiradi
  at = tg.calls.length;
  tg.push(tg.press(ADMIN, `iq:del:${id}`));
  await tg.waitCount("editMessageReplyMarkup", 1, at);
  assert.equal(await db.infoRequest.count({ where: { id } }), 1);
  at = tg.calls.length;
  await say(ADMIN, tg.press(ADMIN, `iq:delok:${id}`), /bazadan o'chirildi\.$/);
  assert.equal(tg.calls.slice(at).filter((x) => x.method === "editMessageText").length, 3);
  assert.equal(await db.infoRequest.count({ where: { id } }), 0);
});

test("MIBda qarzi bor: muddatli to'lov berilmaydi, faqat naqd", async () => {
  const id = await newLink();
  await start(id);
  await press(`info:installment:${id}`, /MIBda/);
  assert.doesNotMatch(buttons(await press(`info:a:${id}:mib:Bor`, /muddatli to'lovga bera olmaymiz/)), /installment/);
  await press(`info:installment:${id}`, /bera olmaymiz/); // eski tugma ham, havola ham aylanib o'tishga yo'l bermaydi
  await start(id, BUYER, /bera olmaymiz/);
  await press(`info:cash:${id}`, /1\/5\. Ismingiz/);
  await text("Ali", /2\/5/);
  await text("901112233", /3\/5/);
  await text("Quva", /4\/5/);
  await text("Redmi", /5\/5/);
  const c = await say(BUYER, tg.text(BUYER, "3 mln"), /naqd<\/b>[^]*3 mln\n⚖️ MIBda qarzi: Bor$/, ADMIN);
  assert.doesNotMatch(buttons(c), /iq:full/);
});

test("sana tekshiruvi; pasport va karta logga tushmaydi", () => {
  assert.equal(readBirth("25/03/1995"), "25.03.1995");
  for (const bad of ["25.13.1995", "29.02.1995", "25.03.95", "25.03.2999", "salom"]) assert.equal(readBirth(bad), null);
  assert.equal(hidePersonal(`Pasport: AB1234567, ab 7654321, ${CARD}, 8600111122223456 tugadi`), "Pasport: <PASPORT YASHIRILDI>, <PASPORT YASHIRILDI>, <KARTA YASHIRILDI>, <KARTA YASHIRILDI> tugadi");
});

test("naqd: qayta yonsa davom etadi; boshqa odamga va adminga ochilmaydi", async () => {
  const id = await newLink();
  await start(id, ADMIN, /mijoz uchun/);
  await start(id, OTHER);
  await start(id);
  await press(`info:cash:${id}`, /1\/5\. Ismingiz/);
  await alert(OTHER, `info:cash:${id}`, /boshqa odam/);
  await start(id, OTHER, /boshqa odam/);
  await press(`info:a:${id}:name:tg`, /2\/5/);
  await stopBot();
  await startBot();
  await text("901112233", /3\/5/);
  await text("Toshkent", /4\/5/);
  await text("Redmi", /5\/5/);
  await say(BUYER, tg.press(BUYER, `info:a:${id}:budget:2–4 mln`), /naqd<\/b>[^]*U2001[^]*Toshkent[^]*2–4 mln/, ADMIN);
  await start("yoqbunday", BUYER, /eskirgan/);
});

test("to'xtatilsa, havola bilan davom etadi; boshqa suhbatlar bilan aralashmaydi; muddatlar sozlamadan", async () => {
  await db.setting.create({ data: { key: "installmentTerms", value: JSON.stringify([{ months: 4, percent: 10 }]) } });
  const id = await newLink();
  await start(id);
  await press(`info:cash:${id}`, /Ismingiz/);
  await text("Ali", /raqamingiz/);
  await text("❌ Bekor qilish", /To'xtatildi/);
  await text("salom", /Bu telefonlar bozori/);
  await start(id);
  await press(`info:installment:${id}`, /1\/11/); // turini almashtirdi
  await press("form:start", /1\/5\. Ismingiz/);
  await text("Vali", /2\/5/);
  assert.equal((await saved(id)).status, "paused");
  await start(id);
  await press(`info:installment:${id}`, /1\/11/);
  await press(`info:a:${id}:mib:Yo'q`, /2\/11/);
  await text("Ali Valiyev", /3\/11/);
  assert.equal(await db.customerForm.count(), 0);
  await text("901112233", /4\/11/);
  await text("Quva", /5\/11/);
  await text("iPhone", /6\/11/);
  assert.match(buttons(await press(`info:a:${id}:down:To'lovsiz`, /7\/11/)), /4 oy/);
  await text("/start", /Bu telefonlar bozori/);
  assert.equal((await saved(id)).status, "paused");
});

test("xaridor admin tugmalarini ishlata olmaydi; eski javobsiz havola o'chadi", async () => {
  await alert(BUYER, "iq:link", /Ruxsat yo'q/);
  await alert(BUYER, "iq:list", /Ruxsat yo'q/);
  await db.infoRequest.create({ data: { id: "eski", createdBy: BigInt(ADMIN), createdAt: new Date(Date.now() - 31 * 86400e3) } });
  await stopBot();
  await startBot();
  assert.equal(await db.infoRequest.count(), 0);
});
