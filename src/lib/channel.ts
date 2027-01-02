import "server-only";
import { db } from "./db";
import { getChannel } from "./channel-config";
import { getFooter } from "./contact";
import { buyLink, channelPost, miniAppLink, type AdFields } from "./channel-post";
import { queueChannelResync } from "./channel-resync";

// Admin paneldan sotildi/o'chirildi qilinganda kanal e'lonini yangilash (bot bilan bir xil ko'rinish). Xatolar yutiladi:
// tahrirlab bo'lmasa, telefon navbatga qo'yiladi va bot uni o'zi qayta yangilaydi (src/lib/channel-resync.ts)

const API_ROOT = (process.env.TELEGRAM_API_ROOT || "https://api.telegram.org").replace(/\/+$/, "");

async function tg<T = unknown>(method: string, body: Record<string, unknown>): Promise<T | null> {
  const token = process.env.TELEGRAM_BOT_TOKEN?.trim();
  if (!token) return null;
  try {
    const res = await fetch(`${API_ROOT}/bot${token}/${method}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(10_000),
    });
    return res.ok ? ((await res.json()) as { result: T }).result : null;
  } catch {
    return null;
  }
}

// Bot username'i: e'londagi Mini App havolasi uchun (bot ham uni getMe'dan oladi)
let botUsername = "";
async function getBotUsername() {
  if (!botUsername) {
    const me = await tg<{ username?: string }>("getMe", {});
    botUsername = me?.username ?? "";
  }
  return botUsername || (process.env.NEXT_PUBLIC_BOT_USERNAME?.trim() ?? "");
}

type PostProduct = AdFields & {
  id: string;
  slug: string;
  telegramMessageIds: number[];
  seller: { username: string | null };
};

export async function markChannelPost(p: PostProduct, sold: boolean) {
  const first = p.telegramMessageIds[0];
  const channel = first ? await getChannel(db) : null;
  if (!channel || !first) return;
  const bot = await getBotUsername();
  const appUrl = miniAppLink(bot, process.env.MINIAPP_SHORT_NAME?.trim() ?? "", `p_${p.slug}`);
  const edited = await tg("editMessageCaption", {
    chat_id: channel.id,
    message_id: first,
    ...channelPost(p, { footer: await getFooter(db, p.seller.username), appUrl, buyUrl: buyLink(bot, p.id), sold }),
    parse_mode: "HTML",
  });
  if (!edited) await queueChannelResync(db, p.id).catch(() => {});
}

export async function deleteChannelPosts(p: Pick<PostProduct, "telegramMessageIds">) {
  const channel = p.telegramMessageIds.length ? await getChannel(db) : null;
  if (!channel) return;
  for (const id of p.telegramMessageIds) await tg("deleteMessage", { chat_id: channel.id, message_id: id });
}
