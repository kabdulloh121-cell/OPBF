// Do'kon botlaridan kelgan ishlar haqida adminlarga xabarlar: yangi e'lon, narx so'rovi, sotildi, olib tashlandi.
// Xabarlar navbat bilan ketadi: 13 ta do'kon birdan yozsa ham Telegram chegarasidan oshmaydi.
import { GrammyError, InputFile, type Api } from "grammy";
import type { ExternalListing, PrismaClient } from "../src/generated/prisma/client";
import { pendingListingButtons, pendingListingText } from "../src/lib/external-listing-view";
import { priceBatchView } from "../src/lib/external-prices";

type Notified = { adminId: number; messageId: number }[];
type Buttons = { text: string; callback_data: string }[][];

const DAY_MS = 24 * 60 * 60 * 1000;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const why = (e: unknown) => (e instanceof Error ? e.message : e);
const notifiedOf = (value: unknown) => (Array.isArray(value) ? (value as Notified) : []);

// Telegram «sekinroq» desa (429), aytgan vaqtini kutib qayta yuboradi
async function patient<T>(call: () => Promise<T>): Promise<T> {
  for (let left = 3; ; left--) {
    try {
      return await call();
    } catch (e) {
      if (!left || !(e instanceof GrammyError) || e.error_code !== 429) throw e;
      await sleep((e.parameters.retry_after ?? 1) * 1000);
    }
  }
}

export class ShopNotices {
  private queue: Promise<unknown> = Promise.resolve();
  private listings = new Set<string>(); // xabari hozir navbatda turgan e'lonlar
  private batches = new Map<string, Promise<void>>(); // narx xabari ikki marta yuborilmasin: bitta xabar bo'yicha navbat

  constructor(
    private db: PrismaClient,
    private api: Api,
    private admins: Iterable<number>,
  ) {}

  add(job: () => Promise<unknown>) {
    this.queue = this.queue.then(job).catch((e) => console.error("[do'kon] xabar yuborilmadi:", why(e)));
  }

  // Bot to'xtashidan oldin: boshlangan xabarlar tugasin
  async idle() {
    await this.queue;
    await Promise.all(this.batches.values());
  }

  private async edit(n: Notified[number], text: string, buttons: Buttons = []) {
    try {
      await patient(() => this.api.editMessageText(n.adminId, n.messageId, text, { parse_mode: "HTML", reply_markup: { inline_keyboard: buttons } }));
      return true;
    } catch (e) {
      if (e instanceof GrammyError && /not modified/i.test(e.description)) return true;
      if (e instanceof GrammyError && /message to edit not found|can't be edited/i.test(e.description)) return false;
      throw e;
    }
  }

  tell(text: string, buttons: Buttons = []) {
    this.add(async () => {
      for (const id of this.admins) {
        await patient(() => this.api.sendMessage(id, text, { parse_mode: "HTML", reply_markup: { inline_keyboard: buttons } })).catch((e) =>
          console.error(`[do'kon] admin ${id} ga xabar yuborilmadi:`, why(e)),
        );
      }
    });
  }

  // ---------- Yangi e'lon ----------

  listing(id: string) {
    if (this.listings.has(id)) return;
    this.listings.add(id);
    this.add(() => this.sendListing(id).finally(() => this.listings.delete(id)));
  }

  private async sendListing(id: string) {
    const listing = await this.db.externalListing.findUnique({ where: { id } });
    if (listing?.status !== "pending" || notifiedOf(listing.notifiedMessages).length) return;
    const rows = await this.db.image.findMany({ where: { id: { in: listing.imageIds } } });
    const photos = listing.imageIds.flatMap((i) => rows.find((r) => r.id === i) ?? []);
    const notified: Notified = [];
    for (const adminId of this.admins) {
      try {
        const file = (i: number) => new InputFile(photos[i].data, `photo${i}.jpg`);
        if (photos.length === 1) await patient(() => this.api.sendPhoto(adminId, file(0)));
        else if (photos.length) await patient(() => this.api.sendMediaGroup(adminId, photos.map((_, i) => ({ type: "photo" as const, media: file(i) }))));
        const reply_markup = { inline_keyboard: pendingListingButtons(listing) };
        const msg = await patient(() => this.api.sendMessage(adminId, pendingListingText(listing), { parse_mode: "HTML", reply_markup }));
        notified.push({ adminId, messageId: msg.message_id });
      } catch (e) {
        console.error(`[do'kon] admin ${adminId} ga xabar yuborilmadi:`, why(e));
      }
    }
    const now = await this.db.externalListing.update({ where: { id }, data: { notifiedMessages: notified } });
    // Xabar ketayotganda e'lon bekor bo'lgan yoki narxi o'zgargan bo'lishi mumkin
    if (now.status === "cancelled") await this.editListing(now, "cancelled");
    else if (now.status === "pending" && (now.price !== listing.price || now.currency !== listing.currency)) await this.editListing(now);
  }

  private async editListing(l: ExternalListing, status?: "cancelled" | "removed" | "replaced") {
    for (const n of notifiedOf(l.notifiedMessages)) {
      await this.edit(n, pendingListingText(l, status), status ? [] : pendingListingButtons(l)).catch((e) => console.error("[do'kon] e'lon xabari yangilanmadi:", why(e)));
    }
  }

  // status: navbatdan chiqdi (tugmalari olinadi); yo'q bo'lsa, narxi o'zgargan
  updateListings(listings: ExternalListing[], status?: "cancelled" | "removed" | "replaced") {
    for (const l of listings) this.add(() => this.editListing(l, status));
  }

  // ---------- Narx so'rovi ----------

  // Xabarni bazadagi holatga keltiradi: hali yuborilmagan bo'lsa yuboradi, bo'lsa tahrirlaydi.
  // freshFor: shu adminga eskisining o'rniga pastdan yangisi yuboriladi («Kutilayotgan e'lonlar»)
  prices(batchId: string, freshFor?: number) {
    const run = (this.batches.get(batchId) ?? Promise.resolve())
      .then(() => this.showPrices(batchId, freshFor))
      .catch((e) => console.error("[do'kon] narx xabari yangilanmadi:", why(e)))
      .finally(() => {
        if (this.batches.get(batchId) === run) this.batches.delete(batchId);
      });
    this.batches.set(batchId, run);
    return run;
  }

  private async showPrices(batchId: string, freshFor?: number) {
    const view = await priceBatchView(this.db, batchId);
    if (!view) return;
    const notified = notifiedOf(view.batch.notifiedMessages);
    const result: Notified = [];
    for (const adminId of this.admins) {
      const old = notified.find((n) => n.adminId === adminId);
      try {
        const fresh = freshFor === adminId && view.waiting > 0;
        if (old && !fresh && (await this.edit(old, view.text, view.buttons))) {
          result.push(old);
          continue;
        }
        if (!view.waiting) continue;
        const reply_markup = { inline_keyboard: view.buttons };
        const msg = await patient(() => this.api.sendMessage(adminId, view.text, { parse_mode: "HTML", reply_markup }));
        result.push({ adminId, messageId: msg.message_id });
        if (old) await this.api.deleteMessage(adminId, old.messageId).catch(() => {});
      } catch (e) {
        if (old) result.push(old);
        console.error(`[do'kon] admin ${adminId} ga narx xabari yuborilmadi:`, why(e));
      }
    }
    await this.db.externalPriceBatch.update({ where: { id: batchId }, data: { notifiedMessages: result } });
  }

  // Bot o'chib qolgani yoki Telegram ishlamagani uchun adminga yetmagan so'rovlar (ishga tushganda va har daqiqada)
  async catchUp() {
    const recent = { createdAt: { gt: new Date(Date.now() - DAY_MS) }, notifiedMessages: { equals: [] } };
    const [listings, batches] = await Promise.all([
      this.db.externalListing.findMany({ where: { ...recent, status: "pending" }, orderBy: { createdAt: "asc" }, select: { id: true } }),
      this.db.externalPriceBatch.findMany({ where: { ...recent, changes: { some: { status: "pending" } } }, select: { id: true } }),
    ]);
    for (const l of listings) this.listing(l.id);
    for (const b of batches) if (!this.batches.has(b.id)) void this.prices(b.id);
  }
}
