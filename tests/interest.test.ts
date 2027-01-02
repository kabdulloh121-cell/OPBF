// Xaridorlar qiziqishi: kim sanaladi, nima saqlanmaydi, ro'yxat qanday tuziladi
import { after, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../src/generated/prisma/client";
import { telegramUserId } from "../src/lib/init-data";
import { getInterestStats, missedQuery, recordInterest, recordMiss } from "../src/lib/interest";

const DATABASE_URL = process.env.TEST_DATABASE_URL;
if (!DATABASE_URL) throw new Error("TEST_DATABASE_URL berilmagan (testlar uchun alohida, bo'sh baza)");
process.env.TELEGRAM_BOT_TOKEN = "1:SINOV";

const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: DATABASE_URL }) });
const NOW = new Date("2027-01-20T10:00:00Z");
const daysAgo = (n: number) => new Date(NOW.getTime() - n * 24 * 60 * 60 * 1000);
const iphone = { name: "iPhone 13", brand: "Apple" };

beforeEach(async () => {
  await db.interest.deleteMany();
  await db.product.deleteMany();
  await db.member.deleteMany();
  await db.member.create({ data: { telegramId: BigInt(-1) } });
});
after(() => db.$disconnect());

const addPhone = (name: string, stock: number, active = true) =>
  db.product.create({ data: { slug: name.toLowerCase().replace(/\W+/g, "-"), name, brand: "Apple", price: 1, stock, active, sellerId: BigInt(-1) } });

test("bir odam necha marta va necha kun ochsa ham bir marta sanaladi, bir model bitta qatorda", async () => {
  for (const at of [NOW, NOW, daysAgo(2), daysAgo(3)]) await recordInterest(db, 1, iphone, ["view"], at);
  await recordInterest(db, 2, { name: "Apple iPhone13 128GB", brand: "Apple" }, ["view", "buy"], NOW);
  await recordInterest(db, 3, { name: "Galaxy A55", brand: "Samsung" }, ["view"], daysAgo(10));
  const { week, month } = await getInterestStats(db, NOW);
  assert.deepEqual(week.models.map((m) => [m.name, m.views, m.buys]), [["iPhone 13", 2, 1]]);
  assert.deepEqual(month.models.map((m) => [m.name, m.views, m.buys]), [["iPhone 13", 2, 1], ["Galaxy A55", 1, 0]]);
});

test("davr Toshkent kuni bo'yicha, 90 kundan eskisi o'chadi", async () => {
  // Toshkentda 14-yanvar 00:30 (UTC'da hali 13-yanvar): 7 kunga kiradi, yarim soat oldingisi kirmaydi
  await recordInterest(db, 1, iphone, ["view"], new Date("2027-01-13T19:30:00Z"));
  await recordInterest(db, 2, iphone, ["view"], new Date("2027-01-13T18:30:00Z"));
  await recordInterest(db, 3, iphone, ["view"], daysAgo(91));
  const { week, month } = await getInterestStats(db, NOW);
  assert.equal(week.models[0].views, 1);
  assert.equal(month.models[0].views, 2);
  assert.equal(await db.interest.count(), 2);
});

test("topilmagan qidiruv: yozilishi har xil bo'lsa ham bitta, sotuvda bori yozilmaydi", async () => {
  await addPhone("iPhone 15", 1);
  await addPhone("iPhone 14 Pro", 0);
  await addPhone("iPhone 12", 1, false);
  await recordMiss(db, 1, "iPhone 14 Pro", NOW);
  await recordMiss(db, 2, "iphone14pro", NOW);
  await recordMiss(db, 3, "  IPHONE  14 pro ", NOW);
  await recordMiss(db, 1, "iphone 14 PRO", NOW); // o'sha odam
  await recordMiss(db, 1, "iPhone 12", NOW); // yashirilgan telefon xaridorga ko'rinmaydi
  await recordMiss(db, 1, "iphone 15", NOW); // sotuvda bor
  const { missed } = (await getInterestStats(db, NOW)).week;
  assert.deepEqual(missed.map((m) => [m.key, m.count]), [["iphone14pro", 3], ["iphone12", 1]]);
});

test("qidiruvga yozilgan telefon raqami, IMEI, username va havola saqlanmaydi; modellar saqlanadi", () => {
  for (const q of ["+998 90 123 45 67", "901234567", "90-123-45-67", "123 45 67", "iphone 90 123 45 67", "356789012345678", "AB1234567", "@aziz_01", "https://t.me/aziz", "a", "  !! ", "x".repeat(61)])
    assert.equal(missedQuery(q), null, q);
  for (const q of ["iPhone 13 256", "Redmi Note 13 Pro 8/256", "s24", "iPhone 13 128 256", "Samsung A55 8/256 GB", "айфон 14"])
    assert.ok(missedQuery(q), q);
  assert.equal(missedQuery("iPhone 13 256 GB")!.key, missedQuery("iphone13 256")!.key);
});

test("bazada odamning Telegram ID'si yo'q", async () => {
  await recordInterest(db, 123456789, iphone, ["view"], NOW);
  const row = await db.interest.findFirstOrThrow();
  assert.match(row.visitor, /^[0-9a-f]{16}$/);
  assert.doesNotMatch(JSON.stringify(row), /123456789/);
});

test("faqat Telegram imzolagan odam taniladi", () => {
  const sign = (user: object, token: string, at = Date.now() / 1000) => {
    const p = new URLSearchParams({ auth_date: String(Math.floor(at)), user: JSON.stringify(user) });
    const check = [...p].map(([k, v]) => `${k}=${v}`).join("\n");
    const secret = createHmac("sha256", "WebAppData").update(token).digest();
    p.set("hash", createHmac("sha256", secret).update(check).digest("hex"));
    return p.toString();
  };
  assert.equal(telegramUserId(sign({ id: 5 }, "1:SINOV")), 5);
  assert.equal(telegramUserId(sign({ id: 5 }, "1:BOSHQA")), null);
  assert.equal(telegramUserId(sign({ id: 5 }, "1:SINOV").replace("%3A5", "%3A6")), null);
  assert.equal(telegramUserId(sign({ id: 5 }, "1:SINOV", Date.now() / 1000 - 90_000)), null);
  assert.equal(telegramUserId(""), null);
});
