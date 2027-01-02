// Mijozning pasporti, tug'ilgan sanasi va kartasi bazada shifrlangan turadi: bazaning zaxira nusxasi birovga tushsa ham,
// kalitsiz o'qib bo'lmaydi. Kalit .info-key faylida (bot o'zi yaratadi), bazaga va zaxiraga tushmaydi.
// Fayl yo'qolsa, eski javoblarni o'qib bo'lmaydi: server ko'chirilganda uni ham olib o'tish kerak.
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const PREFIX = "enc1:";
let key: Buffer | undefined;

function getKey() {
  if (key) return key;
  const file = resolve(process.env.INFO_KEY_FILE || ".info-key");
  if (!existsSync(file)) writeFileSync(file, randomBytes(32).toString("base64") + "\n", { mode: 0o600, flag: "wx" });
  const read = Buffer.from(readFileSync(file, "utf8").trim(), "base64");
  if (read.length !== 32) throw new Error("Shifrlash kaliti buzuq: .info-key");
  return (key = read);
}

// place: qaysi mijozning qaysi javobi. Shifr boshqa qatorga ko'chirilsa, ochilmaydi
export function seal(text: string, place: string) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", getKey(), iv).setAAD(Buffer.from(place));
  const body = Buffer.concat([cipher.update(text, "utf8"), cipher.final()]);
  return PREFIX + Buffer.concat([iv, cipher.getAuthTag(), body]).toString("base64");
}

export const isSealed = (value: string) => value.startsWith(PREFIX);

// Ochib bo'lmasa (kalit almashgan), null
export function unseal(sealed: string, place: string) {
  if (!isSealed(sealed)) return sealed;
  try {
    const raw = Buffer.from(sealed.slice(PREFIX.length), "base64");
    const decipher = createDecipheriv("aes-256-gcm", getKey(), raw.subarray(0, 12)).setAAD(Buffer.from(place));
    decipher.setAuthTag(raw.subarray(12, 28));
    return Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString("utf8");
  } catch {
    return null;
  }
}
