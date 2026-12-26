"use client";
import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Problem, useErrorText } from "@/app/(office)/office/khata/parts";
import { AccountEntries, BalanceSum, UnpaidJobs } from "@/components/AccountEntries";
import { Badge, Empty, Notice, PageHeader, Paged, Section, Segments, Sheet, Stats, Tabs } from "@/components/kit";
import { Field } from "@/components/Field";
import { When } from "@/components/When";
import { call } from "@/lib/api-client";
import { ui } from "@/lib/ui";
import { useAction } from "@/lib/use-action";
import { rupees } from "@/shared/money";
import type { AccountPage, OperatorAccount } from "@/shared/schemas/accounts";
import { PAYMENT_METHODS, type PaymentMethod } from "@/shared/schemas/billing";
import { rowButton } from "../rates/row";

const KEY = "accounts";
const plain = (amount: string) => rupees(amount.replace("-", ""));

/** Pay and field cash of every operator, side by side, so only the difference has to change hands. */
export function AccountsScreen() {
  const { t } = useTranslation();
  const errorText = useErrorText();
  // ?open=12 opens one account straight away.
  const params = useSearchParams();
  const [open, setOpen] = useState<number | null>(() => Number(params.get("open")) || null);
  const [showSettled, setShowSettled] = useState(false);
  const list = useQuery({ queryKey: [KEY], queryFn: () => call<OperatorAccount[]>("/api/accounts") });
  // Who owes us comes first, then whoever we owe the most. Accounts with nothing in them wait behind a button.
  const even = (account: OperatorAccount) => Number(account.pay) === 0 && Number(account.cash) === 0;
  const live = (list.data ?? []).filter((account) => !even(account)).sort((a, b) => {
    const [x, y] = [Number(a.balance), Number(b.balance)];
    return x < 0 || y < 0 ? x - y : y - x;
  });
  const settled = (list.data ?? []).filter(even);
  const shown = showSettled ? [...live, ...settled] : live;
  const count = (sign: number) => live.filter((account) => sign * Number(account.balance) > 0).length;
  const sum = (sign: number) => (list.data ?? []).reduce((total, account) => total + Math.max(0, sign * Math.round(Number(account.balance) * 100)), 0) / 100;
  const asked = (list.data ?? []).filter((account) => account.news && account.news.kind !== "officeAsks");
  const chosen = list.data?.find((account) => account.id === open);
  return (
    <div className="grid grid-cols-1 gap-8">
      <PageHeader title={t("accounts.title")} note={t("accounts.help")} />
      <Problem text={list.isError ? errorText(list.error) : undefined} />
      {list.isPending && <p className="text-muted">{t("jobs.loading")}</p>}
      {list.data && list.data.length > 0 && (
        <Stats items={[
          { label: t("accounts.totalGive"), value: rupees(sum(-1)), note: t("accounts.people", { count: count(-1) }), tone: "warn" },
          { label: t("accounts.totalGet"), value: rupees(sum(1)), note: t("accounts.people", { count: count(1) }), tone: "good" },
          ...(asked.length > 0 ? [{ label: t("accounts.toAnswer"), value: asked.length }] : []),
        ]} />
      )}
      {asked.length > 0 && (
        <Section title={t("accounts.requests")}>
          <ul className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
            {asked.map((account) => (
              <li key={account.id} className={`${ui.card} flex items-center justify-between gap-3 p-4`}>
                <div><p className="font-semibold">{account.name}</p><News account={account} /></div>
                <button type="button" className={ui.primary} aria-haspopup="dialog" onClick={() => setOpen(account.id)}>{t(account.news!.kind === "operatorAsks" ? "accounts.payNow" : "accounts.check")}</button>
              </li>
            ))}
          </ul>
        </Section>
      )}
      {list.data && (list.data.length === 0 ? <Empty>{t("accounts.nobody")}</Empty> : (
        <div>
        {shown.length === 0 && <Empty>{t("accounts.allSettled")}</Empty>}
        {shown.length > 0 && <Paged key={String(showSettled)} rows={shown}>{(page) => (
          <table className="data">
            <thead><tr><th>{t("portal.operator")}</th><th className="num">{t("accounts.pay")}</th><th className="num">{t("accounts.cash")}</th><th className="num">{t("accounts.balance")}</th><th /></tr></thead>
            <tbody>
              {page.map((account) => (
                <tr key={account.id} className="linked">
                  <td><button type="button" className="whole text-left font-medium" aria-haspopup="dialog" onClick={() => setOpen(account.id)}>{account.name}</button></td>
                  <td data-label={t("accounts.pay")} className={`num ${Number(account.pay) === 0 ? "max-md:hidden!" : ""}`}>{rupees(account.pay)}</td>
                  <td data-label={t("accounts.cash")} className={`num ${Number(account.cash) === 0 ? "max-md:hidden!" : ""}`}>{rupees(account.cash)}</td>
                  <td className="num end"><Balance account={account} /></td>
                  <td className="num"><News account={account} />{Number(account.balance) < 0 && <Ask account={account} className={`${rowButton} relative z-10`} />}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}</Paged>}
        {settled.length > 0 && live.length > 0 && (
          <button type="button" className={`${ui.secondary} mt-4`} aria-pressed={showSettled} onClick={() => setShowSettled(!showSettled)}>
            {showSettled ? t("accounts.hideSettled") : t("accounts.showSettled", { count: settled.length })}
          </button>
        )}
        </div>
      ))}
      <Sheet title={chosen?.name ?? ""} note={chosen && <a className="underline" href={`tel:+91${chosen.phone}`}>{chosen.phone}</a>} open={chosen !== undefined} onClose={() => setOpen(null)}>
        {chosen && <Account key={chosen.id} account={chosen} />}
      </Sheet>
    </div>
  );
}

function Balance({ account }: { account: OperatorAccount }) {
  const { t } = useTranslation();
  const balance = Number(account.balance);
  if (balance === 0) return <Badge>{t("accounts.settled")}</Badge>;
  return <Badge tone={balance < 0 ? "warn" : "good"}>{t(balance < 0 ? "accounts.theyGive" : "accounts.weGive", { amount: plain(account.balance) })}</Badge>;
}

/** Opens WhatsApp with the message ready, and shows the request on the operator's own page. */
function Ask({ account, className }: { account: OperatorAccount; className: string }) {
  const { t, i18n } = useTranslation();
  const { run } = useAction(KEY);
  // Messages to operators are always in Hindi, as to farmers.
  const text = i18n.getFixedT("hi")("accounts.message", { name: account.name, cash: rupees(account.cash), pay: rupees(account.pay), amount: plain(account.balance) });
  return (
    <a className={className} href={`https://wa.me/91${account.phone}?text=${encodeURIComponent(text)}`} target="_blank" rel="noreferrer"
      onClick={() => void run(() => call(`/api/accounts/${account.id}/ask`, { method: "POST" }))}>{t("accounts.ask")}</a>
  );
}

function News({ account }: { account: OperatorAccount }) {
  const { t } = useTranslation();
  if (!account.news) return null;
  return <p className="text-sm font-medium text-gold-700">{t(`accounts.news.${account.news.kind}`, { amount: rupees(account.news.amount) })}, <When at={account.news.at} /></p>;
}

function Account({ account }: { account: OperatorAccount }) {
  const { t } = useTranslation();
  const errorText = useErrorText();
  const { busy, problem, run, errorOf } = useAction(KEY);
  const [method, setMethod] = useState<PaymentMethod>("cash");
  const [reference, setReference] = useState("");
  const [saved, setSaved] = useState(false);
  const [tab, setTab] = useState<"work" | "history">("work");
  const page = useQuery({ queryKey: [KEY, account.id], queryFn: () => call<AccountPage>(`/api/accounts/${account.id}`) });
  const balance = Number(account.balance);
  const nothing = Number(account.pay) === 0 && Number(account.cash) === 0;
  const amount = plain(account.balance);
  const sure = t(balance < 0 ? "accounts.sureReceived" : balance > 0 ? "accounts.surePaid" : "accounts.sureEven", { amount, name: account.name });
  return (
    <div className="grid gap-6">
      <BalanceSum account={account} />

      <div className="grid justify-items-start gap-3">
        <News account={account} />
        {saved && <Notice tone="good" role="status">{t("accounts.saved")}</Notice>}
        {account.working && (
          <Notice tone="warn">
            <div>
              <p>{t("accounts.working")}</p>
              {page.data?.open.map((job) => (
                <Link key={job.id} href={`/office/board?day=${job.day}&booking=${job.id}`} className="block font-semibold underline underline-offset-2 pointer-coarse:py-2">{job.farmer}, <When at={job.at} /></Link>
              ))}
            </div>
          </Notice>
        )}
        {balance !== 0 && (
          <div className="grid w-full justify-items-start gap-3">
            <p className="font-medium">{t("accounts.how")}</p>
            <Segments label={t("accounts.how")} value={method} items={PAYMENT_METHODS.map((each) => ({ value: each, label: t(`khata.method.${each}`) }))} onSelect={setMethod} />
            {method !== "cash" && <Field label={t("accounts.reference")} error={errorOf("reference")}><input autoComplete="off" className={ui.input} value={reference} onChange={(event) => setReference(event.target.value)} /></Field>}
          </div>
        )}
        <div className="flex flex-wrap gap-2">
          {!nothing && (
            <button type="button" className={ui.primary} disabled={busy || account.working}
              onClick={() => window.confirm(sure) && void run(() => call(`/api/accounts/${account.id}/settle`, { body: { pay: account.pay, cash: account.cash, method, reference } }), () => setSaved(true))}>
              {busy ? t("auth.wait") : t(balance < 0 ? "accounts.received" : balance > 0 ? "accounts.paid" : "accounts.settle", { amount })}
            </button>
          )}
          {balance < 0 && <Ask account={account} className={ui.secondary} />}
        </div>
        {!nothing && <p className="text-sm text-muted">{t("accounts.settleHelp")}</p>}
        <Problem text={problem} />
      </div>
      <div className="grid gap-4">
        <Tabs label={account.name} value={tab} onSelect={setTab} items={[{ value: "work", label: t("accounts.mine.work"), count: page.data?.work.length }, { value: "history", label: t("accounts.history") }]} />
        {page.isPending && <p className="text-muted">{t("jobs.loading")}</p>}
        <Problem text={page.isError ? errorText(page.error) : undefined} />
        {page.data && (tab === "work" ? <UnpaidJobs work={page.data.work} path="/office/review" /> : <AccountEntries page={page.data} />)}
      </div>
    </div>
  );
}
