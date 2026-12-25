import "server-only";

// @Onlinephonerobot'ning o'z Bot API'si — bot/index.ts (long polling jarayoni) ishlamay
// tursa ham, bu yerdan (Next.js tomonidan) to'g'ridan-to'g'ri xabar yuborish/tahrirlash
// uchun. Faqat sendMessage/editMessageText/sendPhoto/sendMediaGroup — callback tugmalarni
// ESHITISH (qabul qilish) hamon bot/index.ts'ning o'zida, chunki faqat o'sha jarayon
// Telegram'dan yangilanishlarni polling qiladi.
const TOKEN = process.env.TELEGRAM_BOT_TOKEN ?? "";
const API_ROOT = (process.env.TELEGRAM_API_ROOT || "https://api.telegram.org").replace(/\/+$/, "");

type InlineButton = { text: string } & ({ callback_data: string } | { url: string });
type TgResult<T> = { ok: true; result: T } | { ok: false; description?: string };

async function call<T>(method: string, body: Record<string, unknown>, timeoutMs = 10_000): Promise<T> {
  const res = await fetch(`${API_ROOT}/bot${TOKEN}/${method}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const json = (await res.json()) as TgResult<T>;
  if (!json.ok) throw new Error(`Telegram ${method}: ${json.description ?? res.status}`);
  return json.result;
}

export async function sendTelegramMessage(chatId: number | string, text: string, buttons?: InlineButton[][]) {
  return call<{ message_id: number; chat: { id: number } }>("sendMessage", {
    chat_id: chatId,
    text,
    parse_mode: "HTML",
    reply_markup: buttons ? { inline_keyboard: buttons } : undefined,
  });
}

export async function editTelegramMessage(
  chatId: number | string,
  messageId: number,
  text: string,
  buttons?: InlineButton[][],
) {
  try {
    await call("editMessageText", {
      chat_id: chatId,
      message_id: messageId,
      text,
      parse_mode: "HTML",
      reply_markup: { inline_keyboard: buttons ?? [] },
    });
  } catch (e) {
    if (!/message is not modified/i.test(e instanceof Error ? e.message : String(e))) throw e;
  }
}

// Rasm: Buffer bo'lsa yangidan yuklanadi, string bo'lsa Telegram file_id sifatida qayta ishlatiladi.
export async function sendTelegramPhoto(chatId: number | string, photo: Buffer | string, caption?: string) {
  if (typeof photo === "string") {
    return call<{ message_id: number }>("sendPhoto", {
      chat_id: chatId,
      photo,
      caption,
      parse_mode: caption ? "HTML" : undefined,
    });
  }
  const form = new FormData();
  form.append("chat_id", String(chatId));
  if (caption) {
    form.append("caption", caption);
    form.append("parse_mode", "HTML");
  }
  form.append("photo", new Blob([new Uint8Array(photo)]), "photo.jpg");
  const res = await fetch(`${API_ROOT}/bot${TOKEN}/sendPhoto`, {
    method: "POST",
    body: form,
    signal: AbortSignal.timeout(20_000),
  });
  const json = (await res.json()) as TgResult<{ message_id: number }>;
  if (!json.ok) throw new Error(`Telegram sendPhoto: ${json.description ?? res.status}`);
  return json.result;
}

export async function sendTelegramMediaGroup(chatId: number | string, photos: (Buffer | string)[]) {
  if (photos.every((p) => typeof p === "string")) {
    return call<Array<{ message_id: number }>>("sendMediaGroup", {
      chat_id: chatId,
      media: photos.map((media) => ({ type: "photo", media })),
    });
  }
  const form = new FormData();
  form.append("chat_id", String(chatId));
  const media = photos.map((p, i) => (typeof p === "string" ? { type: "photo", media: p } : { type: "photo", media: `attach://photo${i}` }));
  form.append("media", JSON.stringify(media));
  photos.forEach((p, i) => {
    if (typeof p !== "string") form.append(`photo${i}`, new Blob([new Uint8Array(p)]), `photo${i}.jpg`);
  });
  const res = await fetch(`${API_ROOT}/bot${TOKEN}/sendMediaGroup`, {
    method: "POST",
    body: form,
    signal: AbortSignal.timeout(30_000),
  });
  const json = (await res.json()) as TgResult<Array<{ message_id: number }>>;
  if (!json.ok) throw new Error(`Telegram sendMediaGroup: ${json.description ?? res.status}`);
  return json.result;
}

export async function editTelegramCaption(
  chatId: number | string,
  messageId: number,
  caption: string,
  buttons?: InlineButton[][],
) {
  try {
    await call("editMessageCaption", {
      chat_id: chatId,
      message_id: messageId,
      caption,
      parse_mode: "HTML",
      reply_markup: { inline_keyboard: buttons ?? [] },
    });
    return "ok" as const;
  } catch (e) {
    if (/message is not modified/i.test(e instanceof Error ? e.message : String(e))) return "ok" as const;
    console.error("Kanal e'lonini tahrirlab bo'lmadi:", e instanceof Error ? e.message : e);
    return "failed" as const;
  }
}

export function externalAdminIds(): number[] {
  return (process.env.TELEGRAM_ADMIN_IDS ?? "")
    .split(/[,\s]+/)
    .filter(Boolean)
    .map(Number)
    .filter(Number.isSafeInteger);
}
