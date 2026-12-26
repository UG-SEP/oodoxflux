"use client";
import * as Tabs from "@radix-ui/react-tabs";
import { useQuery } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { Day, Problem, useErrorText } from "@/app/(office)/office/khata/parts";
import { Field } from "@/components/Field";
import { Badge, PageHeader, Section, Sheet } from "@/components/kit";
import { call } from "@/lib/api-client";
import { ui } from "@/lib/ui";
import { useAction } from "@/lib/use-action";
import { useUrlTab } from "@/lib/useUrlTab";
import { rupees } from "@/shared/money";
import type { Price, RatesBoard } from "@/shared/schemas/rates";
import { LoansAndClaims } from "./LoansAndClaims";
import { PaySection } from "./PaySection";

const KEY = "rates";
const TABS = ["prices", "pay", "loans", "bigha"] as const;
type Unit = RatesBoard["services"][number]["unit"];
/** A small action under a price. */
const small = "ml-auto block text-sm font-medium text-brand-700 underline underline-offset-2 pointer-coarse:py-2.5";

export function RatesScreen() {
  const { t } = useTranslation();
  const errorText = useErrorText();
  const [tab, setTab] = useUrlTab("show", TABS, "prices");
  const board = useQuery({ queryKey: [KEY], queryFn: () => call<RatesBoard>("/api/rates") });
  return (
    <div className="grid grid-cols-1 gap-5">
      <PageHeader title={t("rates.title")} note={t("rates.intro")} />
      <Problem text={board.isError ? errorText(board.error) : undefined} />
      {board.isPending && <p className="text-muted">{t("jobs.loading")}</p>}
      <Tabs.Root value={tab} onValueChange={(next) => setTab(next as (typeof TABS)[number])} className="grid gap-6">
        <Tabs.List aria-label={t("rates.title")} className="tabs">
          {TABS.map((key) => <Tabs.Trigger className="data-[state=active]:border-brand-600! data-[state=active]:font-semibold! data-[state=active]:text-ink!" key={key} value={key}>{t(`rates.tab.${key}`)}</Tabs.Trigger>)}
        </Tabs.List>
        <Tabs.Content value="prices">{board.data && <Prices board={board.data}/>}</Tabs.Content>
        <Tabs.Content value="pay"><PaySection/></Tabs.Content>
        <Tabs.Content value="loans" className="grid gap-10 data-[state=inactive]:hidden">{board.data && <LoansAndClaims board={board.data}/>}</Tabs.Content>
        <Tabs.Content value="bigha">{board.data && <Bigha board={board.data}/>}</Tabs.Content>
      </Tabs.Root>
    </div>
  );
}

function Prices({ board }: { board: RatesBoard }) {
  const { t, i18n } = useTranslation();
  const [changing, setChanging] = useState<number | null>(null);
  const [showOld, setShowOld] = useState(false);
  const nameOf = (service: RatesBoard["services"][number]) => (i18n.language === "hi" && service.nameHi) || service.name;
  const chosen = board.services.find((service) => service.id === changing);
  return (
    <Section
      title={t("rates.prices")}
      actions={<button type="button" className={ui.secondary} aria-pressed={showOld} onClick={() => setShowOld(!showOld)}>{t(showOld ? "rates.hideOld" : "rates.showOld")}</button>}
    >
      <ul className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
        {board.services.map((service) => {
          const prices = board.prices.filter((price) => price.serviceId === service.id && (showOld || price.state !== "past"));
          return (
            <li key={service.id} className={`${ui.card} px-4 py-3`}>
              <div className="flex items-center justify-between gap-3">
                <h3 className="font-semibold">{nameOf(service)}</h3>
                <button type="button" className={ui.ghost} aria-haspopup="dialog" onClick={() => setChanging(service.id)}>{t("rates.change")}</button>
              </div>
              {!prices.some((price) => price.groupId === null && price.state === "now") && <p className="mt-1"><Badge tone="bad">{t("rates.noPrice")}</Badge></p>}
              <ul className="mt-1 divide-y divide-line">{prices.map((price) => <PriceLine key={price.id} price={price} unit={service.unit} />)}</ul>
            </li>
          );
        })}
      </ul>
      <Sheet title={t("rates.change")} note={chosen && nameOf(chosen)} open={chosen !== undefined} onClose={() => setChanging(null)}>
        {chosen && <PriceForm board={board} service={chosen} close={() => setChanging(null)} />}
      </Sheet>
    </Section>
  );
}

function PriceLine({ price, unit }: { price: Price; unit: Unit }) {
  const { t } = useTranslation();
  const { busy, problem, run } = useAction(KEY);
  const stoppable = price.state === "now" && price.groupId !== null && price.to === null;
  const dates = <>{t(`rates.state.${price.state}`)} <Day day={price.from} />{price.to && <> – <Day day={price.to} /></>}</>;
  return (
    <li className={`py-2 ${price.state === "past" ? "text-muted" : ""}`}>
      <div className="flex items-start justify-between gap-3">
        <span className="min-w-0">{price.group ?? t("rates.everyone")}<span className="block text-sm text-muted">{price.state === "planned" ? <Badge tone="info"><span>{dates}</span></Badge> : dates}</span></span>
        <span className="text-right whitespace-nowrap"><span className="font-semibold">{rupees(price.rate)}</span> <span className="text-sm text-muted">{t(`rates.per.${unit}`)}</span>
          {stoppable && <button type="button" className={small} disabled={busy} onClick={() => window.confirm(t("rates.stopSure", { group: price.group })) && void run(() => call(`/api/rates/${price.id}/stop`, { method: "POST" }))}>{t("rates.stop")}</button>}
          {price.state === "planned" && <button type="button" className={small} disabled={busy} onClick={() => window.confirm(t("rates.removeSure", { amount: rupees(price.rate) })) && void run(() => call(`/api/rates/${price.id}`, { method: "DELETE" }))}>{t("rates.remove")}</button>}
        </span>
      </div>
      <Problem text={problem} />
    </li>
  );
}

function PriceForm({ board, service, close }: { board: RatesBoard; service: RatesBoard["services"][number]; close: () => void }) {
  const { t } = useTranslation();
  const { busy, problem, run, errorOf } = useAction(KEY);
  const [group, setGroup] = useState("");
  const running = (groupId: number | null) => board.prices.find((price) => price.serviceId === service.id && price.groupId === groupId && price.state === "now");
  const own = group === "" ? undefined : running(Number(group));
  const now = own ?? running(null);
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    void run(() => call("/api/rates", { body: { serviceId: service.id, ...Object.fromEntries(new FormData(event.currentTarget)) } }), close);
  };
  return (
    <form className="grid gap-4" onSubmit={submit} noValidate>
      <Field label={t("rates.who")}>
        <select name="groupId" className={ui.input} value={group} onChange={(event) => setGroup(event.target.value)}><option value="">{t("rates.everyone")}</option>{board.groups.map((group) => <option key={group.id} value={group.id}>{group.name}</option>)}</select>
      </Field>
      {now && <p className="text-sm text-muted">{t(group !== "" && !own ? "rates.nowNormal" : "rates.nowPrice", { price: `${rupees(now.rate)} ${t(`rates.per.${service.unit}`)}` })}</p>}
      <Field label={t("rates.newPrice", { per: t(`rates.per.${service.unit}`) })} error={errorOf("rate")}><input autoComplete="off" name="rate" inputMode="decimal" className={ui.input} /></Field>
      <Field label={t("rates.from")} error={errorOf("from")}><input name="from" type="date" min={board.today} defaultValue={board.today} className={ui.input} /></Field>
      <p className="text-sm text-muted">{t("rates.oldKept")}</p>
      <Problem text={problem} />
      <button type="submit" className={`${ui.primary} justify-self-start`} disabled={busy}>{busy ? t("auth.wait") : t("rates.savePrice")}</button>
    </form>
  );
}

function Bigha({ board }: { board: RatesBoard }) {
  const { t } = useTranslation();
  return (
    <Section title={t("rates.bigha")} note={t("rates.bighaHelp")} className="max-w-xl">
      <div className="divide-y divide-line border-y border-line">{board.districts.map((district) => <BighaForm key={district.id} district={district} />)}</div>
    </Section>
  );
}

function BighaForm({ district }: { district: RatesBoard["districts"][number] }) {
  const { t } = useTranslation();
  const { busy, problem, run, errorOf } = useAction(KEY);
  const [saved, setSaved] = useState(false);
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const acres = new FormData(event.currentTarget).get("acres");
    void run(() => call(`/api/districts/${district.id}`, { method: "PUT", body: { acres } }), () => setSaved(true));
  };
  const id = `bigha-${district.id}`;
  return (
    <form className="grid gap-1.5 py-3" onSubmit={submit} onChange={() => setSaved(false)} noValidate>
      <div className="flex items-center gap-2">
        <label htmlFor={id} className="flex-1 font-medium">{t("rates.bighaIn", { district: district.name })}</label>
        <input autoComplete="off" id={id} name="acres" inputMode="decimal" className={`${ui.input} w-24!`} defaultValue={district.acres} aria-describedby={errorOf("acres") && `${id}-error`} />
        <button type="submit" className={ui.secondary} disabled={busy}>{busy ? t("auth.wait") : t(saved ? "rates.saved" : "rates.save")}</button>
      </div>
      {errorOf("acres") ? <p id={`${id}-error`} className="text-sm text-danger">{errorOf("acres")}</p> : <Problem text={problem} />}
    </form>
  );
}
