import { Suspense } from "react";
import Link from "next/link";
import { getBrands, getProducts, parseFilters } from "@/lib/products";
import { PRICE_RANGES } from "@/lib/pricing";
import { FilterSelect } from "./filter-select";
import { MoreProducts } from "./more-products";
import { ProductCard } from "./product-card";
import { ScrollRow } from "./scroll-row";
import { SearchBox } from "./search-box";
import { TrackInterest } from "./track-interest";

export type SearchParams = Promise<Record<string, string | string[] | undefined>>;

function one(v: string | string[] | undefined) {
  return Array.isArray(v) ? v[0] : v;
}

// Qidiruv + brend/holat/tartib filtrlari + telefonlar to'ri. 
export function Catalog({ basePath, searchParams }: { basePath: string; searchParams: SearchParams }) {
  return (
    <>
      <div className="mt-4">
        <Suspense fallback={<div className="h-12 rounded-full bg-porcelain pop" />}>
          <SearchBox basePath={basePath} />
        </Suspense>
      </div>
      <Suspense fallback={<Skeleton />}>
        <Results basePath={basePath} searchParams={searchParams} />
      </Suspense>
    </>
  );
}

async function Results({ basePath, searchParams }: { basePath: string; searchParams: SearchParams }) {
  const sp = await searchParams;
  const filters = parseFilters({ q: one(sp.q), brand: one(sp.brand), sort: one(sp.sort), condition: one(sp.condition), price: one(sp.price) });
  const [{ products, total, hasMore }, brands] = await Promise.all([getProducts(filters), getBrands()]);

  const href = (patch: Partial<Record<"q" | "brand" | "sort" | "condition" | "price", string | undefined>>) => {
    const next = new URLSearchParams();
    const merged = { q: filters.q, brand: filters.brand, sort: filters.sort, condition: filters.condition, price: filters.price, ...patch };
    for (const [k, v] of Object.entries(merged)) if (v) next.set(k, v);
    const s = next.toString();
    return s ? `${basePath}?${s}` : basePath;
  };

  return (
    <>
      <ScrollRow label="Brendlar" className="mt-2">
        <Chip href={href({ brand: undefined })} active={!filters.brand}>Hammasi</Chip>
        {brands.map((b) => (
          <Chip key={b.brand} href={href({ brand: b.brand })} active={filters.brand?.toLowerCase() === b.brand.toLowerCase()}>
            {b.brand} <span className="opacity-60">{b.count}</span>
          </Chip>
        ))}
      </ScrollRow>
      <div className="mt-1 grid auto-cols-[minmax(min-content,1fr)] grid-flow-col gap-2 sm:flex" role="group" aria-label="Filtrlar">
        <FilterSelect
          name="Narx"
          value={filters.price ?? ""}
          options={[
            { value: "", label: "Har qanday narx", href: href({ price: undefined }) },
            ...PRICE_RANGES.map((r) => ({ value: r.key, label: r.label, href: href({ price: r.key }) })),
          ]}
        />
        <FilterSelect
          name="Holati"
          value={filters.condition ?? ""}
          options={[
            { value: "", label: "Yangi va ishlatilgan", href: href({ condition: undefined }) },
            { value: "NEW", label: "Yangi", href: href({ condition: "NEW" }) },
            { value: "USED", label: "Ishlatilgan", href: href({ condition: "USED" }) },
          ]}
        />
        <FilterSelect
          name="Tartib"
          value={!filters.sort || filters.sort === "new" ? "" : filters.sort}
          options={[
            { value: "", label: "Yangi qo'shilganlar", href: href({ sort: undefined }) },
            { value: "cheap", label: "Arzonroq", href: href({ sort: "cheap" }) },
            { value: "expensive", label: "Qimmatroq", href: href({ sort: "expensive" }) },
          ]}
        />
      </div>

      {filters.q && (
        <p className="mt-3 text-sm text-ink-soft">
          &laquo;{filters.q}&raquo;: {total} ta natija.{" "}
          <Link href={href({ q: undefined })} replace className="font-semibold text-ink underline">Tozalash</Link>
        </p>
      )}

      {/* Sotuvdagilar doim oldinda: birinchisi sotilgan bo'lsa, qidirilgani sotuvda yo'q */}
      {filters.q && !(products[0]?.stock > 0) && <TrackInterest kind="miss" value={filters.q} />}

      {products.length === 0 ? (
        <div className="pop mt-8 rounded-3xl bg-porcelain p-8 text-center">
          <p className="font-semibold">Bunday telefon topilmadi.</p>
          <p className="mt-1 text-sm text-ink-soft">Boshqa brend yoki so&apos;zni sinab ko&apos;ring.</p>
          <Link href={basePath} replace className="mt-4 inline-block font-semibold text-ink underline">Hammasini ko&apos;rsatish</Link>
        </div>
      ) : (
        <div className="mt-4 grid grid-cols-2 gap-x-3 gap-y-6 sm:grid-cols-3 sm:gap-x-4 lg:grid-cols-4 xl:grid-cols-5">
          {products.map((p) => (
            <ProductCard key={p.id} product={p} />
          ))}
          {hasMore && <MoreProducts key={href({})} query={href({}).split("?")[1] ?? ""} shown={products.map((p) => p.id)} />}
        </div>
      )}
    </>
  );
}

function Chip({ href, active, children }: { href: string; active: boolean; children: React.ReactNode }) {
  return (
    <Link
      href={href}
      replace
      scroll={false}
      aria-current={active ? "page" : undefined}
      className={`flex h-10 shrink-0 items-center gap-1.5 rounded-full px-4 text-sm font-bold ${
        active ? "bg-accent text-on-accent" : "pop bg-porcelain text-ink"
      }`}
    >
      {children}
    </Link>
  );
}

function Skeleton() {
  return (
    <div className="mt-6 grid grid-cols-2 gap-x-3 gap-y-6 sm:grid-cols-3 sm:gap-x-4 lg:grid-cols-4 xl:grid-cols-5">
      {Array.from({ length: 6 }).map((_, i) => (
        <div key={i}>
          <div className="aspect-[4/5] animate-pulse rounded-3xl bg-porcelain" />
          <div className="mt-3 h-4 w-2/3 rounded bg-porcelain" />
        </div>
      ))}
    </div>
  );
}
