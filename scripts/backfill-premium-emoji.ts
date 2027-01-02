// Kanalga allaqachon joylangan postlarni matnini o'zgartirmasdan qayta "edit" qiladi: shu paytda bot/premium-emoji.ts
// ularga premium emoji qo'yadi. Ishlab turgan botga tegmaydi, uni to'xtatish shart emas.
// Kanalda premium emoji chiqishi uchun botga Fragment username kerak. U olingach, skript IKKI MARTA ishga tushiriladi:
// birinchisida matn o'zgaradi va bot kanalda premium o'tishini biladi, ikkinchisida hamma tugma belgisi ham almashadi.
// Ishga tushirish: node22 --env-file=.env node_modules/tsx/dist/cli.mjs scripts/backfill-premium-emoji.ts [nechta post]
import { Bot, GrammyError } from "grammy";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../src/generated/prisma/client";
import { channelPost, buyLink, miniAppLink } from "../src/lib/channel-post";
import { getFooter } from "../src/lib/contact";
import { getChannel } from "../src/lib/channel-config";
import { PremiumEmojis, Labels } from "../bot/premium-emoji";

const MINIAPP_SHORT_NAME = process.env.MINIAPP_SHORT_NAME?.trim() ?? "";
const EDIT_GAP_MS = 3000; // Telegram kanalda daqiqasiga taxminan 20 ta amalga ruxsat beradi
const limit = Number(process.argv[2]) || undefined;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const API_ROOT = (process.env.TELEGRAM_API_ROOT || "https://api.telegram.org").replace(/\/+$/, "");
const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }) });
const bot = new Bot(process.env.TELEGRAM_BOT_TOKEN!, { client: { apiRoot: API_ROOT } });

async function main() {
  const botUsername = (await bot.api.getMe()).username ?? "";
  const emojis = new PremiumEmojis(db);
  await emojis.load();
  bot.api.config.use(emojis.transformer(new Labels([])));

  const channel = await getChannel(db);
  if (!channel) throw new Error("Kanal ulanmagan, to'xtatildi.");

  const rows = await db.product.findMany({
    where: { telegramMessageIds: { isEmpty: false } },
    select: { id: true },
    orderBy: { id: "asc" },
    take: limit,
  });
  console.log(`${rows.length} ta post qayta "edit" qilinadi (kanal: ${channel.id}).`);
  let ok = 0;
  let notModified = 0;
  let failed = 0;
  for (const { id } of rows) {
    // Kutish paytida sotilgan yoki narxi o'zgargan bo'lishi mumkin: har safar yangisini o'qiymiz
    const p = await db.product.findUnique({ where: { id }, include: { seller: true } });
    const first = p?.telegramMessageIds[0];
    if (!p || !first) continue;
    const post = channelPost(p, {
      footer: await getFooter(db, p.seller.username),
      appUrl: miniAppLink(botUsername, MINIAPP_SHORT_NAME, `p_${p.slug}`),
      buyUrl: buyLink(botUsername, p.id),
      sold: p.stock === 0,
    });
    try {
      await bot.api.editMessageCaption(channel.id, first, { ...post, parse_mode: "HTML" });
      console.log(`OK   #${p.id} ${p.name}`);
      ok++;
    } catch (e) {
      if (e instanceof GrammyError && /not modified/i.test(e.description)) {
        console.log(`= =  #${p.id} ${p.name} (o'zgarishsiz)`);
        notModified++;
      } else {
        console.error(`XATO #${p.id} ${p.name}:`, e instanceof Error ? e.message : e);
        failed++;
      }
    }
    await sleep(EDIT_GAP_MS); // oxirgi postdan keyin ham: premium o'tgani fonda bazaga yoziladi
  }
  console.log(`\nYakun: ${ok} yangilandi, ${notModified} o'zgarishsiz, ${failed} xato.`);
  console.log("Huquqlar (premium chiqyaptimi):", JSON.stringify(emojis.rights()));
}

main()
  .catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exitCode = 1;
  })
  .finally(() => db.$disconnect());
