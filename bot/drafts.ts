// Botda boshlangan e'lonlar. Tez ishlashi uchun xotirada, bot qayta ishga tushganda yo'qolmasligi uchun bazada ham turadi.
import type { Prisma, PrismaClient } from "../src/generated/prisma/client";
import type { Platform } from "../src/lib/listing-details";
import type { Money } from "../src/lib/money";
import type { Answers } from "./listing-fields";

export type Draft = {
  step: string; // "photos", savol kaliti (bot/listing-fields.ts) yoki "confirm"
  editing: boolean; // bitta maydonni tahrirlayapti: javobdan keyin tasdiqlashga qaytadi
  platform?: Platform; // savol-javob turi; yo'q bo'lsa, post matnini admin o'zi yozadi
  photos: string[]; // Telegram file_id
  answers: Answers; // narx va tannarxdan boshqa javoblar; null: o'tkazib yuborilgan
  price?: number; // so'mda
  priceUsd?: number | null; // narx dollarda qo'yilgan bo'lsa; price shundan hisoblanadi
  cost?: Money;
  photoTimer?: ReturnType<typeof setTimeout>;
  publishing?: boolean;
  productId: string; // telefonning bazadagi id'si, e'lon boshlanganda tanlanadi: qayta urinish ikkinchi telefon yaratmaydi
};

// Restartdan keyin tiklangan e'lon va uzilib qolgan ish (bo'lsa)
export type Restored = { uid: number; draft: Draft; interrupted: "publishing" | "photos" | null };

const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000; // bir haftadan eski chala e'lon tiklanmaydi

export class DraftStore {
  private drafts = new Map<number, Draft>();
  private saved = new Map<number, string>(); // bazadagi oxirgi nusxa: o'zgarmagan bo'lsa, qayta yozilmaydi
  private queue = new Map<number, Promise<void>>(); // bitta odamning yozuvlari tartib bilan boradi

  constructor(private db: Pick<PrismaClient, "botDraft">) {}

  get(uid: number) {
    return this.drafts.get(uid);
  }

  set(uid: number, d: Draft) {
    this.drafts.set(uid, d);
  }

  delete(uid: number) {
    this.drafts.delete(uid);
  }

  // Hozirgi holatni bazaga yozadi. Baza xatosi suhbatni to'xtatmaydi: e'lon xotirada qoladi.
  save(uid: number): Promise<void> {
    const d = this.drafts.get(uid);
    let json: string | undefined;
    if (d) {
      const { photoTimer, ...rest } = d;
      json = JSON.stringify({ ...rest, photosPending: !!photoTimer });
    }
    const task = (this.queue.get(uid) ?? Promise.resolve()).then(async () => {
      if (this.saved.get(uid) === json) return;
      const telegramId = BigInt(uid);
      try {
        if (json === undefined) {
          await this.db.botDraft.deleteMany({ where: { telegramId } });
          this.saved.delete(uid);
        } else {
          const data = JSON.parse(json) as Prisma.InputJsonObject;
          await this.db.botDraft.upsert({ where: { telegramId }, update: { data }, create: { telegramId, data } });
          this.saved.set(uid, json);
        }
      } catch (e) {
        console.error("Chala e'lonni saqlab bo'lmadi:", e instanceof Error ? e.message : e);
      }
    });
    this.queue.set(uid, task);
    void task.then(() => {
      if (this.queue.get(uid) === task) this.queue.delete(uid);
    });
    return task;
  }

  // Boshlangan yozuvlar tugashini kutadi (bot to'xtashidan oldin)
  async flush() {
    await Promise.all(this.queue.values());
  }

  async load(allowed: ReadonlySet<number>): Promise<Restored[]> {
    await this.db.botDraft.deleteMany({ where: { updatedAt: { lt: new Date(Date.now() - MAX_AGE_MS) } } });
    const restored: Restored[] = [];
    for (const row of await this.db.botDraft.findMany()) {
      const uid = Number(row.telegramId);
      const { photosPending, publishing, ...draft } = row.data as unknown as Draft & { photosPending?: boolean };
      // answers yo'q: bot yangilanishidan oldingi savollar bilan boshlangan e'lon, davom ettirib bo'lmaydi
      if (!allowed.has(uid) || !draft.answers || !Array.isArray(draft.photos)) continue;
      this.drafts.set(uid, draft);
      this.saved.set(uid, JSON.stringify(row.data));
      restored.push({ uid, draft, interrupted: publishing ? "publishing" : photosPending ? "photos" : null });
    }
    return restored;
  }
}
