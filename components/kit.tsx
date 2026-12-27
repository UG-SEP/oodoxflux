"use client";
import * as Dialog from "@radix-ui/react-dialog";
import { ArrowLeft, ChevronLeft, ChevronRight, X, type LucideIcon } from "lucide-react";
import Link from "next/link";
import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { ui } from "@/lib/ui";

/** The coloured band at the top of every screen: what it is, one short line about it, and its main action on the right. */
export function PageHeader({ title, note, back, actions, tall = false }: {
  title: ReactNode; note?: ReactNode; back?: { href: string; label: string }; actions?: ReactNode; tall?: boolean;
}) {
  return (
    <header className={`hero ${tall ? "tall" : ""} flex flex-wrap items-start justify-between gap-x-6 gap-y-3`}>
      <div className="min-w-0 max-w-2xl">
        {back && (
          <Link href={back.href} className="mb-2 inline-flex min-h-8 pointer-coarse:min-h-11 items-center gap-1.5 text-sm font-medium text-muted">
            <ArrowLeft size={16} aria-hidden /> {back.label}
          </Link>
        )}
        <h1>{title}</h1>
        {note && <p className="mt-1 text-muted">{note}</p>}
      </div>
      {actions && <div className="hero-actions flex flex-wrap items-center gap-2">{actions}</div>}
    </header>
  );
}

/** A part of a screen. Space and a heading set it apart, not a box. */
export function Section({ title, note, actions, children, className = "" }: {
  title?: ReactNode; note?: ReactNode; actions?: ReactNode; children: ReactNode; className?: string;
}) {
  return (
    <section className={`min-w-0 ${className}`}>
      {(title || actions) && (
        <div className="mb-3 flex flex-wrap items-end justify-between gap-x-4 gap-y-2">
          <div className="min-w-0">
            {title && <h2>{title}</h2>}
            {note && <p className="mt-0.5 text-sm text-muted">{note}</p>}
          </div>
          {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
        </div>
      )}
      {children}
    </section>
  );
}

export type Tone = "neutral" | "good" | "warn" | "bad" | "info";

/** A few key numbers in one row, each in its own colour. With onSelect the whole card is a button that filters what is below. */
export function Stats({ items }: { items: { label: ReactNode; value: ReactNode; note?: ReactNode; href?: string; onSelect?: () => void; active?: boolean; tone?: Tone; icon?: LucideIcon }[] }) {
  return (
    <dl className="stats">
      {items.map((item, index) => (
        <div key={index} className="relative" data-tone={item.tone}>
          <dt>
            {item.icon && <item.icon size={17} aria-hidden className="mr-1.5 -mt-0.5 inline" />}
            {item.href ? <Link href={item.href} className="after:absolute after:inset-0 hover:underline">{item.label}</Link>
              : item.onSelect ? <button type="button" aria-pressed={item.active ?? false} onClick={item.onSelect} className="text-left after:absolute after:inset-0 after:rounded-[0.875rem] hover:underline">{item.label}</button>
                : item.label}
          </dt>
          <dd className="value mt-1">{item.value}</dd>
          {item.note && <dd className="mt-0.5 text-sm">{item.note}</dd>}
        </div>
      ))}
    </dl>
  );
}

const BADGE: Record<Tone, string> = {
  neutral: "bg-canvas text-ink", good: "bg-brand-100 text-brand-800", warn: "bg-gold-50 text-gold-700", bad: "bg-danger-50 text-danger", info: "bg-info-50 text-info",
};
/** A short state, such as "Late" or "Booked". */
export function Badge({ tone = "neutral", children }: { tone?: Tone; children: ReactNode }) {
  return <span className={`inline-flex items-center gap-1.5 rounded-full whitespace-nowrap px-2.5 py-0.5 font-sans tracking-normal text-[0.8125rem] font-semibold ${BADGE[tone]}`}>{children}</span>;
}

const FACES = ["bg-brand-100 text-brand-800", "bg-gold-50 text-gold-700", "bg-info-50 text-info", "bg-clay-50 text-[#933a19]", "bg-[#ece4f5] text-[#5b3d86]", "bg-[#d8eff0] text-[#12595e]"];
/** A person's first letters on a colour that stays the same for that name. */
export function Face({ name }: { name: string }) {
  const sum = [...name].reduce((total, letter) => total + letter.codePointAt(0)!, 0);
  return (
    <span aria-hidden data-face className={`grid size-9 shrink-0 place-items-center rounded-full text-[0.8125rem] font-bold ${FACES[sum % FACES.length]}`}>
      {name.split(" ").filter(Boolean).slice(0, 2).map((word) => [...word][0]).join("")}
    </span>
  );
}

/** Views of one screen. Pass href for links, or onSelect for buttons. */
export function Tabs<V extends string>({ label, value, items, onSelect }: {
  label: string; value: V; items: { value: V; label: ReactNode; count?: number; href?: string }[]; onSelect?: (value: V) => void;
}) {
  return (
    <div role="group" aria-label={label} className="tabs">
      {items.map((item) => {
        const text = <>{item.label}{item.count !== undefined && <span className="ml-1.5 font-normal text-muted">{item.count}</span>}</>;
        return item.href ? (
          <Link key={item.value} href={item.href} scroll={false} aria-current={value === item.value ? "true" : undefined}>{text}</Link>
        ) : (
          <button key={item.value} type="button" aria-pressed={value === item.value} onClick={() => onSelect?.(item.value)}>{text}</button>
        );
      })}
    </div>
  );
}

/** Which rows are shown, and buttons to the rows before and after. Put data-paged on the box around the list. */
export function Pager({ page, size, total, busy = false, onPage }: { page: number; size: number; total: number; busy?: boolean; onPage: (page: number) => void }) {
  const { t } = useTranslation();
  if (total <= size) return null;
  const last = Math.ceil(total / size);
  // aria-disabled, not disabled: on the last page the button keeps the keyboard's place.
  const button = (to: number, text: string, Icon: LucideIcon) => (
    <button
      type="button"
      aria-disabled={busy || to < 1 || to > last}
      aria-label={text}
      title={text}
      className={`${ui.quiet} w-9 px-0! pointer-coarse:w-11 aria-disabled:cursor-not-allowed aria-disabled:opacity-45`}
      onClick={(event) => {
        if (busy || to < 1 || to > last) return;
        const list = event.currentTarget.closest("[data-paged]");
        onPage(to);
        // The next rows are read from the top.
        if (list && list.getBoundingClientRect().top < 0) requestAnimationFrame(() => list.scrollIntoView({ block: "start" }));
      }}
    >
      <Icon aria-hidden size={18} />
    </button>
  );
  return (
    <nav aria-label={t("design.pages")} className="mt-3 flex flex-wrap items-center justify-end gap-3">
      <span role="status" className="text-sm text-muted">{t("design.rows", { from: (page - 1) * size + 1, to: Math.min(page * size, total), total })}</span>
      <span className="flex gap-1.5">{button(page - 1, t("design.prevPage"), ChevronLeft)}{button(page + 1, t("design.nextPage"), ChevronRight)}</span>
    </nav>
  );
}

/** A long list, a few rows at a time: 10 short rows, or 6 tall ones. Give it a key that changes with the filter, to start again at the first page. */
export function Paged<T>({ rows, size = 10, children }: { rows: readonly T[]; size?: number; children: (page: T[]) => ReactNode }) {
  const [wanted, setPage] = useState(1);
  // Rows can leave the list while someone is on its last page.
  const page = Math.min(wanted, Math.max(1, Math.ceil(rows.length / size)));
  return (
    <div data-paged className="min-w-0 scroll-mt-20">
      {children(rows.slice((page - 1) * size, page * size))}
      <Pager page={page} size={size} total={rows.length} onPage={setPage} />
    </div>
  );
}

/** One choice from a few, such as cash, UPI or bank. */
export function Segments<V extends string>({ label, value, items, onSelect }: {
  label: string; value: V | null; items: { value: V; label: ReactNode; icon?: LucideIcon }[]; onSelect: (value: V) => void;
}) {
  return (
    <div role="group" aria-label={label} className="segments">
      {items.map(({ value: each, label: text, icon: Icon }) => (
        <button key={each} type="button" aria-pressed={value === each} onClick={() => onSelect(each)}>
          {Icon && <Icon size={17} aria-hidden className="shrink-0" />}{text}
        </button>
      ))}
    </div>
  );
}

const NOTICE: Record<Tone, string> = {
  neutral: "bg-canvas", good: "bg-brand-50 text-brand-800", warn: "bg-gold-50 text-gold-700", bad: "bg-danger-50 text-danger", info: "bg-info-50 text-info",
};
/** Something to read before going on. Use role="alert" for errors and role="status" for good news. */
export function Notice({ tone = "neutral", role, children }: { tone?: Tone; role?: "alert" | "status"; children: ReactNode }) {
  return <div role={role} className={`flex flex-wrap items-center gap-x-4 gap-y-2 rounded-lg px-4 py-2.5 text-sm ${NOTICE[tone]}`}>{children}</div>;
}

export function Empty({ icon: Icon, children }: { icon?: LucideIcon; children: ReactNode }) {
  return (
    <div className="grid justify-items-center gap-3 border-y border-line px-4 py-12 text-center text-muted">
      {Icon && <Icon size={26} strokeWidth={1.5} aria-hidden />}
      <div>{children}</div>
    </div>
  );
}

/** A form or details that slide in over the screen: from the right on a computer, from below on a phone. */
export function Sheet({ title, note, open, onClose, children }: {
  title: ReactNode; note?: ReactNode; open: boolean; onClose: () => void; children: ReactNode;
}) {
  const { t } = useTranslation();
  return (
    <Dialog.Root open={open} onOpenChange={(next) => !next && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="sheet-shade" />
        <Dialog.Content className="sheet" {...(note ? {} : { "aria-describedby": undefined })}>
          <div className="flex items-start justify-between gap-4 bg-brand-800 px-5 py-4 text-white sm:px-6">
            <div className="min-w-0">
              <Dialog.Title className="font-serif text-xl font-semibold">{title}</Dialog.Title>
              {note && <Dialog.Description className="mt-0.5 text-sm text-brand-100">{note}</Dialog.Description>}
            </div>
            <Dialog.Close aria-label={t("design.close")} className="-mr-2 grid size-10 shrink-0 place-items-center rounded-lg text-brand-100 hover:bg-white/10 hover:text-white">
              <X size={20} />
            </Dialog.Close>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto px-5 py-5 sm:px-6">{children}</div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
