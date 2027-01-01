// Do'kon botlarining asosiy botga kirish joyi. Do'kon botlari sayt bilan ishlamaydi: hamma narsa shu yerga keladi,
// saytga nima chiqishini asosiy bot hal qiladi. Faqat shu serverning ichidan ochiladi (127.0.0.1).
//
//   POST /api/external/listings   yangi e'lon: admin tasdiqlagach saytga chiqadi
//   POST /api/external/price      narx o'zgardi: admin tasdiqlagach saytda almashadi
//   POST /api/external/sold       sotildi: darhol bajariladi, adminga xabar boradi
//   POST /api/external/removed    sotuvdan olindi: darhol bajariladi, adminga xabar boradi
//   POST /api/external/emojis     do'kon boti har daqiqada premium emojilar ro'yxatini oladi, o'zida chiqayotganini aytadi
//
// Sarlavha: x-external-secret. Bot o'chiq bo'lsa, do'kon boti o'zida saqlab turib, keyin qayta yuboradi.
import { createServer, type IncomingMessage } from "node:http";
import { timingSafeEqual } from "node:crypto";
import { z } from "zod";
import type { ExternalListing, Prisma, PrismaClient, Product } from "../src/generated/prisma/client";
import { acceptListing, markExternalSold, removeExternal, type NewImage } from "../src/lib/external-listings";
import { requestPrice } from "../src/lib/external-prices";
import { shopName } from "../src/lib/external-shops";
import { imageType } from "../src/lib/image-type";
import { MAX_PRICE, MAX_USD, type Currency } from "../src/lib/money";
import { allow } from "../src/lib/rate-limit";
import { guessBrand } from "../src/lib/text";
import type { PremiumEmojis } from "./premium-emoji";
import type { ShopNotices } from "./shop-notices";

const MAX_BODY = 40 * 1024 * 1024; // 10 ta rasm uchun bemalol yetadi: Telegram rasmi odatda 200-300 KB
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;

// ---------- Kalit ----------

// Do'konning alohida kaliti (EXTERNAL_API_SECRET_<do'kon raqami>) bo'lsa, faqat o'sha qabul qilinadi.
// Bo'lmasa, umumiy EXTERNAL_API_SECRET ishlaydi: kalitlarni do'konma-do'kon almashtirish mumkin.
const PREFIX = "EXTERNAL_API_SECRET";

function same(given: string, expected: string | undefined) {
  if (!expected || expected.length < 16) return false;
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

// shopId berilmasa: kalit umuman tanishmi (so'rov matnini o'qishdan oldin)
export function validSecret(given: string, shopId?: number) {
  if (shopId !== undefined) return same(given, process.env[`${PREFIX}_${shopId}`]?.trim() || process.env[PREFIX]?.trim());
  return Object.keys(process.env).some((k) => (k === PREFIX || /^EXTERNAL_API_SECRET_\d+$/.test(k)) && same(given, process.env[k]?.trim()));
}

// ---------- So'rov ko'rinishi ----------

const key = { shopId: z.number().int().min(1).max(999), externalPhoneId: z.number().int().min(1) };
const keySchema = z.object(key);

// Narx do'konniki, ustamasiz. currency yozilmasa, so'm deb olinadi (juda kichik bo'lsa, admin aniqlaydi)
const currency = z.enum(["UZS", "USD"]).optional();
const priceSchema = z
  .object({ ...key, price: z.number().int().min(1).max(MAX_PRICE), currency })
  .refine((b) => b.currency !== "USD" || b.price <= MAX_USD, { path: ["price"], message: "Dollardagi narx juda katta" });

// Uzun javob e'lonni qaytarib yubormasin: qisqartiriladi
const answer = z.string().transform((s) => s.slice(0, 120)).nullish();
const detailsSchema = z.object({
  platform: z.enum(["ios", "android"]).optional(), // yo'q bo'lsa, post matnini do'kon admini o'zi yozgan
  battery_condition: answer,
  condition: answer,
  repaired: answer,
  repaired_detail: answer,
  faceid: answer,
  truetone: answer,
  fingerprint: answer,
  kit: answer,
  kit_detail: answer,
  warranty: answer,
  imei_registered: answer,
  installment: answer,
  delivery: answer,
});
const imageSchema = z.object({
  mimeType: z.string().min(1).max(100), // ishonilmaydi: turi faylning o'zidan aniqlanadi
  dataBase64: z.string().min(1),
});
const listingSchema = z
  .object({
    ...key,
    shopName: z.string().min(1).max(60).optional(),
    name: z.string().min(1).max(120),
    brand: z.string().max(40).optional(),
    description: z.string().max(3000).optional(),
    price: z.number().int().min(1).max(MAX_PRICE),
    currency, // price va markupAmount shu valyutada
    markupMode: z.enum(["auto", "manual"]),
    markupAmount: z.number().int().min(0).max(100_000_000).optional(),
    storage: z.string().max(40).nullish(),
    ram: z.string().max(40).nullish(),
    color: z.string().max(60).nullish(),
    condition: z.enum(["NEW", "USED"]).nullish(),
    screen: z.string().max(60).nullish(),
    camera: z.string().max(120).nullish(),
    battery: z.string().max(60).nullish(),
    processor: z.string().max(60).nullish(),
    installment: z.boolean().optional(),
    details: detailsSchema.optional(),
    images: z.array(imageSchema).min(1).max(10),
  })
  // Ustama so'mda qolib ketsa (masalan 350 $ + 100 000), telefon noto'g'ri narxda chiqmasin
  .refine((b) => b.currency !== "USD" || b.price + (b.markupAmount ?? 0) <= MAX_USD, {
    path: ["price"],
    message: "Dollardagi narx yoki ustama juda katta (ustama ham dollarda bo'lishi kerak)",
  });

const emojisSchema = z.object({ shopId: key.shopId, rights: z.object({ private: z.boolean().optional(), channel: z.boolean().optional() }).optional() });

// ---------- Ishlar ----------

type Answer = { status: number; json: Record<string, unknown> };
const ok = (json: Record<string, unknown>): Answer => ({ status: 200, json: { ok: true, ...json } });
const refuse = (status: number, error: string, details?: unknown): Answer => ({ status, json: { error, details } });

export type SoldProduct = Prisma.ProductGetPayload<{ include: { seller: true } }>;
export type ShopDeps = {
  db: PrismaClient;
  notices: ShopNotices;
  emojis: PremiumEmojis;
  onSold(products: SoldProduct[]): Promise<unknown>; // sayt va kanalni yangilaydi, adminga aytadi (products: bitta telefonning nusxalari)
  onRemoved(products: Product[], shop: string): Promise<unknown>;
};

export function shopRoutes({ db, notices, emojis, onSold, onRemoved }: ShopDeps) {
  async function price(k: { shopId: number; externalPhoneId: number }, value: number, given?: Currency) {
    const r = await requestPrice(db, k, value, given);
    if (r.kind === "listing") {
      notices.updateListings(r.listings);
      return { note: "navbatdagi e'lon narxi yangilandi", waiting: true };
    }
    if (r.kind === "waiting" || r.kind === "reverted") {
      void notices.prices(r.batchId);
      return r.kind === "waiting" ? { note: "narx admin tasdig'ini kutyapti", waiting: true } : { note: "narx eskisiga qaytdi" };
    }
    return { note: r.kind === "same" ? "narx o'zgarmagan" : "topilmadi (navbatda ham, sotuvda ham yo'q)" };
  }

  async function listing(body: z.output<typeof listingSchema>): Promise<Answer> {
    const images: NewImage[] = [];
    for (const img of body.images) {
      const buf = Buffer.from(img.dataBase64, "base64");
      if (buf.length === 0 || buf.length > MAX_IMAGE_BYTES) return refuse(400, "Rasm hajmi noto'g'ri (bo'sh yoki 10 MB dan katta)");
      const mimeType = imageType(buf);
      if (!mimeType) return refuse(400, "Bu fayl rasm emas (JPEG, PNG yoki WebP kerak)");
      images.push({ mimeType, data: new Uint8Array(buf) });
    }
    const { shopId, externalPhoneId } = body;
    const result = await acceptListing(
      db,
      {
        shopId,
        shopName: body.shopName || shopName(shopId),
        externalPhoneId,
        name: body.name,
        brand: body.brand || guessBrand(body.name) || "Boshqa",
        description: body.description ?? "",
        price: body.price,
        currency: body.currency ?? "UZS",
        markupMode: body.markupMode,
        markupAmount: body.markupMode === "auto" ? (body.markupAmount ?? 0) : 0,
        storage: body.storage ?? null,
        ram: body.ram ?? null,
        color: body.color ?? null,
        condition: body.condition ?? null,
        screen: body.screen ?? null,
        camera: body.camera ?? null,
        battery: body.battery ?? null,
        processor: body.processor ?? null,
        installment: body.installment ?? false,
        details: body.details,
      },
      images,
    );
    if (result.kind === "pending") return ok({ id: result.id, note: "bu e'lon allaqachon navbatda" });
    if (result.kind === "onSale") {
      // Do'kon narxini o'zgartirib qayta yuborgan bo'lishi mumkin
      const { note } = await price({ shopId, externalPhoneId }, body.price, body.currency);
      return ok({ id: result.id, note: `bu telefon allaqachon sotuvda, ${note}` });
    }
    notices.updateListings(result.replaced, "replaced");
    notices.listing(result.listing.id);
    return ok({ id: result.listing.id });
  }

  const closed = (kind: "cancelled" | "removed", cancelled: ExternalListing[]) => {
    notices.updateListings(cancelled, kind);
    return ok({ note: cancelled.length ? "navbatdagi e'lon bekor qilindi" : "topilmadi (asosiy botda bu telefon yo'q)" });
  };

  // So'rov turi -> [matn tekshiruvi, bir daqiqadagi chegara, ish]. Do'kon boti uzilishdan keyin 20 tagacha e'lonni birdan
  // yuboradi: chegara bundan ancha yuqori. Oshib ketsa, do'kon boti 429 ni ko'rib keyinroq qayta yuboradi
  const route = <T extends z.ZodType<{ shopId: number }>>(schema: T, perMinute: number, run: (body: z.output<T>) => Promise<Answer>) => ({
    perMinute,
    async handle(raw: unknown, secret: string) {
      const parsed = schema.safeParse(raw);
      if (!parsed.success) return refuse(400, "Ma'lumot noto'g'ri", z.flattenError(parsed.error));
      return validSecret(secret, parsed.data.shopId) ? run(parsed.data) : refuse(403, "Ruxsat yo'q");
    },
  });

  return {
    emojis: route(emojisSchema, 30, async (b) => {
      emojis.learn(b.shopId, b.rights ?? {});
      return ok({ emojis: emojis.ids() });
    }),
    listings: route(listingSchema, 60, listing),
    price: route(priceSchema, 200, async (b) => ok(await price({ shopId: b.shopId, externalPhoneId: b.externalPhoneId }, b.price, b.currency))),
    sold: route(keySchema, 200, async (b) => {
      const { sold, cancelled, soldBefore } = await markExternalSold(db, b);
      if (sold.length) {
        notices.updateListings(cancelled, "cancelled");
        notices.add(() => onSold(sold));
        return ok({ productId: sold[0].id });
      }
      return soldBefore ? ok({ note: "allaqachon sotilgan" }) : closed("cancelled", cancelled);
    }),
    removed: route(keySchema, 200, async (b) => {
      const { removed, cancelled } = await removeExternal(db, b);
      if (!removed.length) return closed("removed", cancelled);
      notices.updateListings(cancelled, "removed");
      notices.add(() => onRemoved(removed, shopName(b.shopId)));
      return ok({ note: "saytdan va kanaldan o'chirildi" });
    }),
  };
}

// ---------- Server ----------

// Chegaradan oshsa ham oxirigacha o'qiladi (saqlamasdan): aks holda do'kon boti javob o'rniga uzilish ko'radi
async function readBody(req: IncomingMessage, max = MAX_BODY) {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size <= max) chunks.push(chunk as Buffer);
    else chunks.length = 0;
  }
  return size <= max ? Buffer.concat(chunks).toString("utf8") : null;
}

const RETRY_LISTEN_MS = 5000;

export function startShopServer(port: number, deps: ShopDeps) {
  const routes = new Map(Object.entries(shopRoutes(deps)));

  async function respond(req: IncomingMessage): Promise<Answer> {
    if (req.method === "GET" && req.url === "/api/health") return ok({});
    const name = /^\/api\/external\/(\w+)$/.exec(req.url ?? "")?.[1];
    const r = name && req.method === "POST" ? routes.get(name) : undefined;
    const secret = String(req.headers["x-external-secret"] ?? "");
    const denied = !r
      ? refuse(404, "Topilmadi")
      : !validSecret(secret)
        ? refuse(403, "Ruxsat yo'q")
        : allow(`${name}:${secret}`, r.perMinute)
          ? null
          : refuse(429, "So'rovlar juda ko'p. Bir daqiqadan keyin qayta urining.");
    if (denied || !r) {
      await readBody(req, 0);
      return denied!;
    }
    const text = await readBody(req);
    if (text === null) return refuse(413, "So'rov juda katta");
    let raw: unknown = null;
    try {
      raw = JSON.parse(text);
    } catch {
      // pastdagi tekshiruv 400 qaytaradi
    }
    return r.handle(raw, secret);
  }

  const server = createServer((req, res) => {
    respond(req)
      .catch((e) => {
        console.error("[do'kon] so'rovni bajarib bo'lmadi:", e instanceof Error ? e.message : e);
        return refuse(500, "Ichki xato");
      })
      .then(({ status, json }) => {
        res.writeHead(status, { "Content-Type": "application/json", ...(status === 429 && { "Retry-After": "60" }) });
        res.end(JSON.stringify(json));
      });
  });

  // Port band bo'lsa, bot ishlayveradi va bo'shashini kutadi; do'kon botlari shu orada o'zida saqlab turadi
  let retry: NodeJS.Timeout | undefined;
  const listen = () => server.listen(port, "127.0.0.1");
  server.on("error", (e) => {
    console.error(`[do'kon] ${port}-port ochilmadi, 5 soniyadan keyin qayta urinaman:`, e.message);
    retry = setTimeout(listen, RETRY_LISTEN_MS);
  });
  server.on("listening", () => console.log(`Do'kon botlari uchun tayyor: http://127.0.0.1:${port}`));
  listen();

  return {
    // Yangi so'rov olinmaydi, boshlangani oxirigacha bajariladi
    stop: () =>
      new Promise<void>((resolve) => {
        clearTimeout(retry);
        if (!server.listening) return resolve();
        server.close(() => resolve());
        server.closeIdleConnections();
      }),
  };
}
