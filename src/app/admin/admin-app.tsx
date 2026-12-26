"use client";

import { useCallback, useEffect, useState, useSyncExternalStore, useTransition } from "react";
import { formatPrice } from "@/lib/format";
import { parsePrice } from "@/lib/text";
import { clearDiscount, deletePhone, loadAdmin, setPrice, setChannel, setHidden, setSold, setContact, setInstallment, setInstallments, type AdminData, type ShopFilter } from "./actions";
import { InstallmentEditor } from "./installment-editor";
import { TopModels } from "./top-models";

type Tab = "stats" | "phones" | "settings";
const tabs: [Tab, string][] = [
  ["stats", "Statistika"],
  ["phones", "Telefonlar"],
  ["settings", "Sozlamalar"],
];

const btnBase = "h-10 shrink-0 rounded-full px-4 text-sm font-bold active:opacity-80";
const btn = `${btnBase} bg-porcelain pop`;
const btnAccent = `${btnBase} bg-accent text-on-accent`;

export function AdminApp() {
  // Serverda null, brauzerda Telegram bergan initData (bo'sh bo'lishi mumkin)
  const initData = useSyncExternalStore(
    () => () => {},
    () => window.Telegram?.WebApp?.initData ?? "",
    () => null,
  );
  const [data, setData] = useState<AdminData | null | undefined>(undefined);
  const [tab, setTab] = useState<Tab>("stats");
  const [q, setQ] = useState("");
  const [shop, setShop] = useState<ShopFilter>(null);
  const [pending, start] = useTransition();

  const reload = useCallback(
    async (query: string) => {
      if (initData === null) return;
      setData(await loadAdmin(initData, query, shop));
    },
    [initData, shop],
  );

  useEffect(() => {
    if (initData === null) return;
    const t = setTimeout(() => void reload(q), q ? 250 : 0);
    return () => clearTimeout(t);
  }, [initData, q, reload]);

  if (data === undefined) return <p className="text-ink-soft">Yuklanmoqda…</p>;
  if (data === null || initData === null) return <p className="mt-10 text-center font-semibold">Ruxsat yo&apos;q</p>;

  const run = (fn: () => Promise<unknown>) =>
    start(async () => {
      await fn();
      await reload(q);
    });

  return (
    <div className={pending ? "opacity-70" : ""}>
      <h1 className="font-display text-xl font-bold tracking-tight">Admin</h1>
      <div className="-mx-4 mt-3 flex gap-2 no-scrollbar overflow-x-auto px-4 pb-1">
        {tabs.map(([k, label]) => (
          <button
            key={k}
            onClick={() => setTab(k)}
            className={`h-10 shrink-0 rounded-full px-4 text-sm font-bold ${tab === k ? "bg-accent text-on-accent" : "pop bg-porcelain text-ink"}`}
          >
            {label}
          </button>
        ))}
      </div>

      {tab === "stats" && (
        <section className="mt-4">
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
            <Stat label="Sotuvda" value={data.stats.active} />
            <Stat label="Sotilgan" value={data.stats.sold} />
            <Stat label="Yashirin" value={data.stats.hidden} />
          </div>
          <TopModels sales={data.sales} />
        </section>
      )}

      {tab === "phones" && (
        <section className="mt-4">
          <input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Telefon qidirish"
            className="h-12 w-full sm:max-w-md rounded-2xl pop bg-porcelain px-3 text-base"
          />
          {data.shops.length > 0 && (
            <div className="-mx-4 mt-3 flex gap-2 no-scrollbar overflow-x-auto px-4 pb-1 sm:flex-wrap" aria-label="Do'kon">
              {([[null, "Hammasi"], ["own", "O'zimizniki"], ...data.shops.map((s) => [s.id, `${s.name} ${s.count}`])] as [ShopFilter, string][]).map(
                ([key, label]) => (
                  <button key={String(key)} aria-pressed={shop === key} className={shop === key ? btnAccent : btn} onClick={() => setShop(key)}>
                    {label}
                  </button>
                ),
              )}
            </div>
          )}
          {data.installments.length === 0 && data.phones.some((p) => p.installment) && (
            <p className="mt-3 text-sm text-ink-soft">
              Bo&apos;lib to&apos;lash hisobi hali ko&apos;rinmaydi: Sozlamalar bo&apos;limida muddat va foizlarni kiriting.
            </p>
          )}
          <ul className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {data.phones.map((p) => (
              <li key={p.id} className="pop rounded-2xl bg-porcelain p-3">
                <p className="font-semibold">{p.name}</p>
                <p className="mt-0.5 text-sm text-ink-soft">
                  {p.specs && `${p.specs} · `}
                  {formatPrice(p.price)} so&apos;m · {!p.active ? "yashirin" : p.stock > 0 ? "sotuvda" : "sotilgan"}
                </p>
                {data.shops.length > 0 && <p className="mt-0.5 text-sm font-bold text-accent">Do&apos;kon: {p.shop ?? "O'zimizniki"}</p>}
                <PriceEditor key={p.price} price={p.price} onSave={(price) => run(() => setPrice(initData, p.id, price))} />
                <div className="mt-2 flex flex-wrap gap-2">
                  <button className={btn} onClick={() => run(() => setSold(initData, p.id, p.stock > 0))}>
                    {p.stock > 0 ? "Sotildi" : "Yana sotuvda"}
                  </button>
                  <button className={btn} onClick={() => run(() => setHidden(initData, p.id, p.active))}>
                    {p.active ? "Yashirish" : "Ko'rsatish"}
                  </button>
                  <button
                    aria-pressed={p.installment}
                    className={p.installment ? btnAccent : btn}
                    onClick={() => run(() => setInstallment(initData, p.id, !p.installment))}
                  >
                    Bo&apos;lib to&apos;lash: {p.installment ? "bor" : "yo'q"}
                  </button>
                  {p.oldPrice !== null && p.oldPrice > p.price && (
                    <button className={btn} onClick={() => run(() => clearDiscount(initData, p.id))}>
                      Chegirmani olib tashlash
                    </button>
                  )}
                  <button
                    className={btn}
                    onClick={() => {
                      if (confirm(`«${p.name}» o'chirilsinmi? Kanal e'loni ham o'chadi.`)) run(() => deletePhone(initData, p.id));
                    }}
                  >
                    O&apos;chirish
                  </button>
                </div>
              </li>
            ))}
            {data.phones.length === 0 && <li className="text-ink-soft">Telefon topilmadi.</li>}
          </ul>
        </section>
      )}

      {tab === "settings" && (
        <section className="mt-4">
          <ContactEditor key={data.contact} initial={data.contact} onSave={(u) => run(() => setContact(initData, u))} />
          <InstallmentEditor
            key={JSON.stringify(data.installments)}
            initial={data.installments}
            onSave={(terms) => run(() => setInstallments(initData, terms))}
          />
          <p className="mt-6 text-sm">
            Kanalga e&apos;lon (hamma uchun): <b>{data.channelOn ? "yoqilgan" : "o'chirilgan"}</b>
          </p>
          <button className={`${btn} mt-3`} onClick={() => run(() => setChannel(initData, !data.channelOn))}>
            {data.channelOn ? "O'chirish" : "Yoqish"}
          </button>
        </section>
      )}
    </div>
  );
}

function Stat({ label, value }: { label: string; value: number }) {
  return (
    <div className="pop rounded-2xl bg-porcelain p-3">
      <p className="font-display text-2xl font-bold">{value}</p>
      <p className="text-sm text-ink-soft">{label}</p>
    </div>
  );
}

function PriceEditor({ price, onSave }: { price: number; onSave: (price: number) => void }) {
  const [value, setValue] = useState<string | null>(null);
  if (value === null) {
    return (
      <button className={`${btn} mt-2`} onClick={() => setValue(formatPrice(price))}>
        Narxni o&apos;zgartirish
      </button>
    );
  }
  const next = parsePrice(value);
  return (
    <div className="mt-2">
      <label className="text-xs text-ink-soft">
        Yangi narx, so&apos;m
        <input value={value} onChange={(e) => setValue(e.target.value)} autoFocus className="mt-1 h-12 w-full rounded-2xl pop bg-porcelain px-3 text-base text-ink" />
      </label>
      <p className="mt-1 text-xs text-ink-soft">{next ? `${formatPrice(next)} so'm` : "Masalan: 8 600 000 yoki 8,6 mln"}</p>
      <div className="mt-2 flex gap-2">
        <button className={`${btnAccent} disabled:opacity-50`} disabled={!next || next === price} onClick={() => next && onSave(next)}>
          Saqlash
        </button>
        <button className={btn} onClick={() => setValue(null)}>
          Bekor qilish
        </button>
      </div>
    </div>
  );
}

function ContactEditor({ initial, onSave }: { initial: string; onSave: (u: string) => void }) {
  const [value, setValue] = useState(initial);
  const clean = value.trim().replace(/^@/, "");
  const valid = /^[A-Za-z0-9_]{5,32}$/.test(clean);
  return (
    <div>
      <p className="text-sm">
        Aloqa (xaridor «Sotuvchiga yozish» bosganda ochiladigan Telegram): <b>{initial ? `@${initial}` : "kiritilmagan"}</b>
      </p>
      <input
        value={value}
        onChange={(e) => setValue(e.target.value)}
        placeholder="Telegram username (masalan: aslbek)"
        className="mt-2 h-12 w-full sm:max-w-md rounded-2xl pop bg-porcelain px-3 text-base"
      />
      {value && !valid && <p className="mt-1 text-xs text-ink-soft">5–32 ta harf, raqam yoki _ bo&apos;lishi kerak.</p>}
      {valid && clean !== initial && (
        <button className={`${btnAccent} mt-2`} onClick={() => onSave(clean)}>
          Saqlash
        </button>
      )}
    </div>
  );
}
