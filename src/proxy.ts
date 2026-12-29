import { NextResponse, type NextRequest } from "next/server";
import { allow, tooMany, visitorAddress } from "@/lib/rate-limit";

// Bitta manzildan bir daqiqada. Mobil internetda yuzlab odam bitta manzil ostida chiqadi va bitta sahifa o'nlab
// so'rov yuboradi (rasmlar bilan), shuning uchun chegara keng: oddiy xaridorlar unga yetmaydi, dastur bilan bosish to'xtaydi.
const ALL_PER_MINUTE = 3000;
const SEARCH_PER_MINUTE = 600; // har biri bazani ishlatadi

export function proxy(request: NextRequest) {
  const visitor = visitorAddress(request.headers);
  if (!visitor) return NextResponse.next();
  const { pathname, searchParams } = request.nextUrl;
  const search = pathname === "/api/products" || searchParams.has("q");
  if (!allow(`all:${visitor}`, ALL_PER_MINUTE) || (search && !allow(`search:${visitor}`, SEARCH_PER_MINUTE))) return tooMany();
  return NextResponse.next();
}

export const config = {
  // api/external bu yerga KIRMASLIGI SHART: proxy so'rov matnining faqat birinchi 10 MB ini o'tkazadi, ko'p rasmli e'lon
  // buzilib qoladi. Uning cheklovi alohida: src/lib/external-auth.ts
  matcher: ["/((?!_next/static|api/external|api/health).*)"],
};
