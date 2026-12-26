"use client";
import Link from "next/link";
import { useTranslation } from "react-i18next";
import { ui } from "@/lib/ui";
import { dateText } from "@/shared/dates";
import { rupees } from "@/shared/money";
import type { AccountPage, OperatorAccount, UnpaidWork } from "@/shared/schemas/accounts";
import { Empty, Paged } from "./kit";
import { When } from "./When";

/** How the pay adds up: the new hours, and older pay that was not handed over yet. */
export function PaySum({ account }: { account: OperatorAccount }) {
  const { t } = useTranslation();
  const earlier = Math.round(Number(account.pay) * 100) - Math.round(account.hours * Number(account.wage) * 100);
  return (
    <>
      {account.hours > 0 && <span className="block">{t("rates.sum", { hours: account.hours, wage: rupees(account.wage) })}</span>}
      {earlier > 0 && <span className="block">{t("accounts.earlier", { amount: rupees(earlier / 100) })}</span>}
    </>
  );
}

/** The whole account as one sum, so anyone can see who gives money to whom. `mine`: the operator is the one reading. */
export function BalanceSum({ account, mine = false }: { account: OperatorAccount; mine?: boolean }) {
  const { t } = useTranslation();
  const balance = Number(account.balance);
  const who = mine ? "accounts.mine" : "accounts";
  const result = balance === 0 ? "accounts.even" : balance < 0 ? `${who}.resultGive` : `${who}.resultGet`;
  return (
    <dl className={`${ui.card} grid gap-3 p-4`}>
      <div className="flex items-start justify-between gap-3">
        <dt className="font-medium">{t(`${who}.pay`)}<span className="block text-sm font-normal text-muted"><PaySum account={account} /></span></dt>
        <dd className="font-semibold whitespace-nowrap">{rupees(account.pay)}</dd>
      </div>
      <div className="flex items-start justify-between gap-3">
        <dt className="font-medium">{t(`${who}.cash`)}</dt>
        <dd className="font-semibold whitespace-nowrap">− {rupees(account.cash)}</dd>
      </div>
      <div className={`-mx-4 -mb-4 flex items-center justify-between gap-3 rounded-b-xl px-4 py-3 font-semibold ${balance < 0 ? "bg-gold-50 text-gold-700" : "bg-brand-50 text-brand-800"}`}>
        <dt>{t(result)}</dt>
        <dd className="text-xl whitespace-nowrap">{rupees(account.balance.replace("-", ""))}</dd>
      </div>
    </dl>
  );
}

const signed = (amount: string) => `${Number(amount) < 0 ? "−" : "+"} ${rupees(amount.replace("-", ""))}`;

/** The ledger, newest first: a plus or a minus on every line, and the balance after it. `mine`: the operator is the one reading. */
export function AccountEntries({ page, mine = false }: { page: AccountPage; mine?: boolean }) {
  const { t, i18n } = useTranslation();
  const who = mine ? "mine" : "theirs";
  return (
    <div className="grid gap-4">
      <dl className="divide-y divide-line border-y border-line">
        {(["taken", "given", "paid"] as const).map((total) => (
          <div key={total} className="flex justify-between gap-3 py-2.5">
            <dt>{t(`accounts.${who}.${total}`)}</dt>
            <dd className="font-semibold whitespace-nowrap">{rupees(page.totals[total])}</dd>
          </div>
        ))}
      </dl>

      <p className="text-sm text-muted">{t(`accounts.${who}.signs`)}</p>
      {page.entries.length === 0 ? <Empty>{t("accounts.none")}</Empty> : (
        <Paged rows={page.entries} size={8}>{(entries) => (
          <ul className="divide-y divide-line border-y border-line">
            {entries.map((entry) => (
              <li key={entry.key} className="flex items-start justify-between gap-3 py-3">
                <div>
                  <p className="font-medium">{t(`accounts.${who}.${entry.kind}`)}</p>
                  <p className="text-sm text-muted">{entry.farmer && `${entry.farmer}, `}{entry.hours !== null && `${t("rates.hours", { hours: entry.hours })}, `}{entry.kind === "payEarned" ? t("accounts.upTo", { day: dateText(new Date(Date.parse(entry.at) - 60_000), i18n.language) }) : <When at={entry.at} />}{entry.how && `, ${t(`portal.paymentMethods.${entry.how.method}`)}${entry.how.reference ? ` ${entry.how.reference}` : ""}`}</p>
                </div>
                <p className="text-right whitespace-nowrap">
                  <span className={`font-semibold ${Number(entry.amount) < 0 ? "text-gold-700" : "text-brand-700"}`}>{signed(entry.amount)}</span>
                  <span className="block text-sm text-muted">{t("accounts.after", { amount: Number(entry.after) === 0 ? rupees(0) : signed(entry.after) })}</span>
                </p>
              </li>
            ))}
          </ul>
        )}</Paged>
      )}
    </div>
  );
}

/** The jobs the pay is for, so anyone can check the hours. `path`: where one job opens. */
export function UnpaidJobs({ work, path }: { work: UnpaidWork[]; path: string }) {
  const { t } = useTranslation();
  if (work.length === 0) return <Empty>{t("accounts.none")}</Empty>;
  return (
    <Paged rows={work} size={6}>{(page) => (
      <ul className="divide-y divide-line border-b border-line">
        {page.map((job) => (
          <li key={job.id} className="flex items-start justify-between gap-3 py-3">
            <Link href={`${path}/${job.id}`} className="min-w-0 hover:underline"><span className="block font-medium">{job.farmer}</span><span className="block text-sm text-muted"><When at={job.at} /></span></Link>
            <span className="font-semibold whitespace-nowrap">{job.minutes % 60 === 0 ? t("rates.hours", { hours: job.minutes / 60 }) : t("accounts.mine.time", { hours: Math.floor(job.minutes / 60), minutes: job.minutes % 60 })}</span>
          </li>
        ))}
      </ul>
    )}</Paged>
  );
}
