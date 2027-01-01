// Testlar uchun soxta Telegram serveri: bot unga TELEGRAM_API_ROOT orqali ulanadi
import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

export type Call = { method: string; body: Record<string, unknown>; at: number };
type Update = Record<string, unknown> & { update_id: number };

export class FakeTelegram {
  calls: Call[] = [];
  fileDelayMs = 0;
  photoDelayMs = 0; // sendPhoto javobi shuncha kechikadi
  editDelaysMs: number[] = []; // kanal izohini tahrirlash so'rovlari navbat bilan shuncha kechikadi
  captions = new Map<number, string>(); // kanaldagi e'lonlarning hozirgi matni
  chats = new Map<string, Record<string, unknown>>(); // getChat: id yoki "@nom" bo'yicha
  dropMethods = new Set<string>(); // shu so'rovlarda aloqa javobsiz uziladi
  botRights: Record<string, unknown> = {}; // getChatMember: botning kanaldagi huquqlari
  premium: "ok" | "dropped" | "refused" = "dropped"; // premium emojili xabar: o'tadi | oddiysi qoladi | xato qaytadi
  premiumIds = new Set<string>(); // getCustomEmojiStickers taniydigan ID'lar
  private pending: Update[] = [];
  private waiting: ServerResponse | null = null;
  private nextUpdate = 1;
  private nextMessage = 1000;
  private server = createServer((req, res) => {
    const url = req.url ?? "";
    if (url.startsWith("/file/")) {
      this.calls.push({ method: "file", body: { url }, at: Date.now() });
      setTimeout(() => res.end(`rasm:${url.split("/").pop()}`), this.fileDelayMs);
      return;
    }
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      const method = url.split("/").pop()!;
      // Rasm fayl bo'lib yuborilganda so'rov JSON emas, forma ko'rinishida keladi: undan kerakli qatorlar olinadi
      const chatId = /name="chat_id"\r\n\r\n(-?\d+)/.exec(raw)?.[1];
      const caption = /name="caption"\r\n\r\n([^]*?)\r\n--/.exec(raw)?.[1];
      const markup = /name="reply_markup"\r\n\r\n(.*)\r\n/.exec(raw)?.[1];
      const form: Record<string, unknown> = { chat_id: Number(chatId), ...(caption && { caption }), ...(markup && { reply_markup: JSON.parse(markup) }) };
      const body = raw.startsWith("{") ? (JSON.parse(raw) as Record<string, unknown>) : chatId ? form : {};
      if (method === "getUpdates") return this.poll(res, Number(body.offset ?? 0));
      this.calls.push({ method, body, at: Date.now() });
      if (this.dropMethods.has(method)) return req.socket.destroy();
      if (method === "getChat" && !this.chats.has(String(body.chat_id))) {
        res.statusCode = 400;
        return res.end(JSON.stringify({ ok: false, error_code: 400, description: "Bad Request: chat not found" }));
      }
      if (this.premium === "refused" && /tg-emoji|custom_emoji/.test(raw) && method !== "getCustomEmojiStickers") {
        res.statusCode = 400;
        return res.end(JSON.stringify({ ok: false, error_code: 400, description: "Bad Request: DOCUMENT_INVALID" }));
      }
      if (method === "sendPhoto") {
        setTimeout(() => this.reply(res, this.result(method, body)), this.photoDelayMs);
        return;
      }
      if (method !== "editMessageCaption") return this.reply(res, this.result(method, body));
      setTimeout(() => {
        this.captions.set(Number(body.message_id), String(body.caption));
        this.reply(res, this.result(method, body));
      }, this.editDelaysMs.shift() ?? 0);
    });
  });

  async start() {
    await new Promise<void>((r) => this.server.listen(0, "127.0.0.1", r));
    return `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }

  stop() {
    this.server.closeAllConnections();
    this.server.close();
  }

  // Bir nechta yangilanish bitta javobda keladi (albom ham shunday keladi)
  push(...updates: Record<string, unknown>[]) {
    this.pending.push(...updates.map((u) => ({ ...u, update_id: this.nextUpdate++ })));
    if (this.waiting) {
      const res = this.waiting;
      this.waiting = null;
      this.reply(res, this.pending);
    }
  }

  text(uid: number, text: string) {
    const entities = text.startsWith("/") ? [{ type: "bot_command", offset: 0, length: text.split(" ")[0].length }] : undefined;
    return { message: { ...this.message(uid), text, entities } };
  }

  photo(uid: number, fileId: string) {
    return { message: { ...this.message(uid), photo: [{ file_id: fileId, file_unique_id: fileId, width: 1, height: 1 }] } };
  }

  // «Kanalni tanlash» tugmasidan keyin Telegram yuboradigan xizmat xabari
  shareChannel(uid: number, chatId: number) {
    return { message: { ...this.message(uid), chat_shared: { request_id: 1, chat_id: chatId } } };
  }

  contact(uid: number, phone: string, ownerId = uid) {
    return { message: { ...this.message(uid), contact: { phone_number: phone, first_name: "U", user_id: ownerId } } };
  }

  noUsername = new Set<number>(); // Telegram username'i yo'q odamlar

  press(uid: number, data: string) {
    return {
      callback_query: { id: String(this.nextMessage++), from: this.user(uid), chat_instance: "1", data, message: { ...this.message(uid), text: "x" } },
    };
  }

  // Shu odamga yuborilgan, matni mos xabarni kutadi
  async waitFor(uid: number, pattern: RegExp, since = 0, timeoutMs = 8000): Promise<Call> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const hit = this.calls.slice(since).find((c) => c.body.chat_id === uid && pattern.test(String(c.body.text ?? c.body.caption ?? "")));
      if (hit) return hit;
      if (Date.now() > deadline) {
        const got = this.calls.slice(since).map((c) => `${c.method} ${c.body.chat_id ?? ""} ${c.body.text ?? ""}`);
        throw new Error(`${uid} uchun ${pattern} kelmadi. Kelganlari:\n${got.join("\n")}`);
      }
      await new Promise((r) => setTimeout(r, 20));
    }
  }

  // Shu turdagi so'rovlar soni yetguncha kutadi
  async waitCount(method: string, count: number, since = 0, timeoutMs = 8000) {
    const deadline = Date.now() + timeoutMs;
    while (this.calls.slice(since).filter((c) => c.method === method).length < count) {
      if (Date.now() > deadline) throw new Error(`${count} ta ${method} kelmadi`);
      await new Promise((r) => setTimeout(r, 20));
    }
  }

  private user(id: number) {
    return { id, is_bot: false, first_name: `U${id}`, username: this.noUsername.has(id) ? undefined : `user_${id}` };
  }

  private message(uid: number) {
    return { message_id: this.nextMessage++, date: Math.floor(Date.now() / 1000), from: this.user(uid), chat: { id: uid, type: "private", first_name: "U" } };
  }

  private poll(res: ServerResponse, offset: number) {
    this.pending = this.pending.filter((u) => u.update_id >= offset);
    if (this.pending.length) return this.reply(res, this.pending);
    this.waiting = res;
    res.on("close", () => {
      if (this.waiting === res) this.waiting = null;
    });
  }

  private reply(res: ServerResponse, result: unknown) {
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ ok: true, result }));
  }

  private result(method: string, body: Record<string, unknown>) {
    const kept = this.premium === "ok" && /tg-emoji|"custom_emoji"/.test(JSON.stringify(body)) ? { entities: [{ type: "custom_emoji" }] } : {};
    const message = () => ({ message_id: this.nextMessage++, date: 1, chat: { id: body.chat_id, type: "private" }, ...kept, reply_markup: body.reply_markup });
    if (method === "getCustomEmojiStickers") return (body.custom_emoji_ids as string[]).filter((id) => this.premiumIds.has(id)).map((id) => ({ custom_emoji_id: id }));
    if (method === "getMe") return { id: 1, is_bot: true, first_name: "Bot", username: "sinov_bot" };
    if (method === "getChat") return this.chats.get(String(body.chat_id));
    if (method === "getChatMember") return { user: { id: 1, is_bot: true, first_name: "Bot" }, ...this.botRights };
    if (method === "getFile") return { file_id: body.file_id, file_unique_id: "u", file_path: String(body.file_id) };
    if (method === "sendMediaGroup") return (body.media as unknown[]).map(message);
    if (method === "sendPhoto") return { ...message(), photo: [{ file_id: `sent_${this.nextMessage}`, file_unique_id: "s", width: 1, height: 1 }] };
    if (/^(send|editMessage)/.test(method)) return message();
    return true;
  }
}
