// Bot logida token ko'rinmasin. Telegram bilan aloqa uzilsa, grammY xatosining ichida to'liq so'rov manzili
// (https://api.telegram.org/bot<TOKEN>/...) bo'ladi va console.error uni logga yozib yuboradi.
// Kutubxonalar (masalan @grammyjs/runner) ham console ishlatadi, shuning uchun himoya bitta joyda, console'ning o'zida.
import { format } from "node:util";

// Mijoz pasporti va kartasi («Ma'lumotnoma»): yuborib bo'lmagan xabar matni grammY xatosining ichida turadi
const PASSPORT = /\b[A-Z]{2}\s?\d{7}\b/gi;
const CARD = /\b\d{4}(?:[ -]?\d{4}){3}\b/g;

const HIDDEN = "<TOKEN YASHIRILDI>";
const ANY_TOKEN = /\d{6,}:[A-Za-z0-9_-]{30,}/g; // boshqa botning tokeni ham («Yangi bot qo'shish»dan)

export function hideTokens(text: string, token = process.env.TELEGRAM_BOT_TOKEN?.trim()) {
  return (token ? text.replaceAll(token, HIDDEN) : text).replace(ANY_TOKEN, HIDDEN);
}

export const hidePersonal = (text: string) => text.replace(PASSPORT, "<PASPORT YASHIRILDI>").replace(CARD, "<KARTA YASHIRILDI>");

for (const level of ["log", "info", "warn", "error", "debug"] as const) {
  const write = console[level].bind(console);
  console[level] = (...args: unknown[]) => write("%s", hidePersonal(hideTokens(format(...args))));
}

// Hech kim ushlamagan xatoni Node o'zi, console'siz yozadi. Bot avvalgidek to'xtaydi, faqat token yashiriladi
process.on("uncaughtException", (e) => {
  console.error(e);
  process.exit(1);
});
