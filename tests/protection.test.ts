// Rasm turi va so'rovlar cheklovi (bazasiz)
import { test } from "node:test";
import assert from "node:assert/strict";
import { imageHeaders, imageType } from "../src/lib/image-type";
import { allow, visitorAddress } from "../src/lib/rate-limit";

test("faqat haqiqiy rasm taniladi, nomi emas, ichi tekshiriladi", () => {
  const bytes = (hex: string) => new Uint8Array(Buffer.from(hex, "hex"));
  assert.equal(imageType(bytes("ffd8ffe000104a464946")), "image/jpeg");
  assert.equal(imageType(bytes("89504e470d0a1a0a0000")), "image/png");
  assert.equal(imageType(new Uint8Array(Buffer.from("RIFF\0\0\0\0WEBPVP8 "))), "image/webp");
  for (const fake of ["<html><script>alert(1)</script>", "<svg xmlns='x'/>", "GIF89a", "RIFF\0\0\0\0WAVE", ""]) {
    assert.equal(imageType(new Uint8Array(Buffer.from(fake))), null, fake);
  }
});

test("ilgari saqlangan begona fayl sahifa bo'lib ochilmaydi", () => {
  assert.equal(imageHeaders("text/html")["Content-Type"], "application/octet-stream");
  assert.equal(imageHeaders("image/jpeg")["Content-Type"], "image/jpeg");
  assert.equal(imageHeaders("image/jpeg")["X-Content-Type-Options"], "nosniff");
});

test("chegara har bir kalitga alohida va bir daqiqadan keyin yangilanadi", () => {
  const t = 1_000_000;
  assert.deepEqual([1, 2, 3].map(() => allow("a", 2, t)), [true, true, false]);
  assert.equal(allow("b", 2, t), true);
  assert.equal(allow("a", 2, t + 60_000), true);
});

test("manzil: nginx yozgani olinadi, server ichidan kelgan so'rov cheklanmaydi", () => {
  const from = (v?: string) => visitorAddress(new Headers(v ? { "x-forwarded-for": v } : {}));
  assert.equal(from("84.54.70.1"), "84.54.70.1");
  assert.equal(from("1.1.1.1, 84.54.70.1"), "84.54.70.1", "odam o'zi yozgan manzilga ishonilmaydi");
  for (const local of [undefined, "127.0.0.1", "::ffff:127.0.0.1", "::1", "192.168.1.5"]) assert.equal(from(local), null, local);
  assert.equal(from("2a02:1:2:3:4:5:6:7"), from("2a02:1:2:3:ffff::1"), "IPv6: bitta tarmoq bitta odam");
  assert.notEqual(from("2a02:1:2:3::1"), from("2a02:1:2:4::1"));
  assert.equal(from("2a02::1"), "2a02:0:0:0");
  assert.notEqual(from("2a02::5:1:2:3:4"), from("2a02::6:1:2:3:4"));
  assert.doesNotThrow(() => from("noma'lum"));
});
