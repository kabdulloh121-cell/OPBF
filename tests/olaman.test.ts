// Kanaldagi «🛒 Olaman» havolasi o'sha telefon sahifasini ochishi
import assert from "node:assert/strict";
import { test } from "node:test";
import { NextRequest } from "next/server";
import { miniAppLink } from "../src/lib/channel-post";
import { slugify } from "../src/lib/slug";
import { startPath } from "../src/lib/start-path";
import { proxy } from "../src/proxy";

const open = (path: string, headers = {}) => proxy(new NextRequest(`https://sinov.example${path}`, { headers }));

test("«Olaman»: ro'yxat ko'rinmasdan telefon sahifasi ochiladi", () => {
  for (const headers of [{}, { "x-forwarded-for": "1.2.3.4" }]) {
    const res = open("/?tgWebAppStartParam=p_iphone-13-pro-2", headers);
    assert.equal(res.status, 307);
    assert.equal(new URL(res.headers.get("location")!).pathname, "/phones/iphone-13-pro-2");
    assert.equal(res.headers.get("cache-control"), "no-store");
  }
  // Oddiy ochilish, begona yoki buzuq parametr: ro'yxat o'z holicha
  for (const path of ["/", "/?q=iphone", "/?tgWebAppStartParam=boshqa", "/?tgWebAppStartParam=p_//evil.com", "/phones/a?tgWebAppStartParam=p_b"])
    assert.equal(open(path).headers.get("location"), null, path);
});

test("har qanday nomli telefonning havolasi o'z sahifasiga olib boradi", () => {
  for (const name of ["iPhone 13 Pro 256 GB Ko'k", "Samsung Galaxy S23+ (Ultra)", "Самсунг A55", "Redmi Note 13 ".repeat(20)]) {
    const slug = `${slugify(name) || "telefon"}-2`;
    const param = new URL(miniAppLink("bot", "", `p_${slug}`)!).searchParams.get("startapp");
    assert.equal(startPath(param), `/phones/${slug}`);
  }
});
