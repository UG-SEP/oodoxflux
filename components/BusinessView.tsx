"use client";
import Link from "next/link";
import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { HandCoins, PiggyBank, Receipt, Wallet } from "lucide-react";
import { PageHeader, Section, Stats, Tabs, Paged } from "@/components/kit";
import { ui } from "@/lib/ui";
import { dateText } from "@/shared/dates";
import { fromPaise, rupees, toPaise } from "@/shared/money";
import { PERIODS, type BusinessReport, type MachineMoney } from "@/shared/schemas/business";

/** Paise only make these numbers harder to read. The bills keep them. */
const whole = (amount: string | number) => rupees(Math.round(Number(amount)));
const ICONS = { income: Receipt, cost: Wallet, left: PiggyBank, received: HandCoins };

/** The owner's numbers. Also shown on a shared link, so nothing here may name a farmer. `own`: the owner is reading, so it links to other screens. */
export function BusinessView({ report, path, actions, toCheck, own = false }: { report: BusinessReport; path: string; actions?: ReactNode; toCheck?: ReactNode; own?: boolean }) {
  const { t, i18n } = useTranslation();
  const day = (value: string) => dateText(new Date(`${value}T12:00:00+05:30`), i18n.language);
  const highest = Math.max(...report.machines.map((machine) => Number(machine.income)), 1);
  const mostOwed = Math.max(...report.owed.villages.map((village) => Number(village.amount)), 1);
  // A pulled implement works through its tractor, so its own days are not counted.
  const idle = report.machines.filter((machine) => !machine.pulled && machine.daysWorked === 0 && !machine.working);
  // A rotavator earns through its tractor, so most of its row is zero.
  const [allMachines, setAllMachines] = useState(false);
  const earning = report.machines.filter((machine) => Number(machine.income) !== 0 || Number(machine.left) !== 0);
  const some = earning.length > 0 && earning.length < report.machines.length;
  const machines = allMachines || earning.length === 0 ? report.machines : earning;
  const sum = (key: "diesel" | "repairs" | "other") => report.machines.reduce((total, machine) => total + Math.round(Number(machine[key]) * 100), 0) / 100;
  const spent = [
    { label: t("business.costs.diesel"), amount: sum("diesel"), fill: "bg-gold" },
    { label: t("business.pay"), amount: Number(report.operatorPay), fill: "bg-brand-600" },
    { label: t("business.costs.repairs"), amount: sum("repairs"), fill: "bg-clay" },
    { label: t("business.costs.other"), amount: sum("other") + Number(report.otherCost), fill: "bg-info" },
  ].filter((part) => part.amount > 0);
  return (
    <div className="grid gap-10">
      <div className="grid gap-8">
        <PageHeader
          title={t("business.title")}
          actions={actions}
          note={<>{report.season ? `${report.season}: ` : ""}{report.from === report.to ? day(report.to) : `${day(report.from)} – ${day(report.to)}`}</>}
        />
        <Stats
          items={(["income", "cost", "left", "received"] as const).map((key) => ({
            icon: ICONS[key],
            label: t(`business.${key}`),
            value: whole(report[key]),
            note: t(`business.${key}Help`),
            tone: Number(report[key]) < 0 ? "bad" as const : key === "left" ? "good" as const : key === "received" ? "info" as const : undefined,
          }))}
        />
        <div>
        <Tabs
          label={t("business.period")}
          value={report.period}
          items={PERIODS.map((period) => ({ value: period, label: t(`business.${period}`), href: `${path}?period=${period}` }))}
        />
        </div>
        {toCheck}
      </div>

      {Number(report.cost) > 0 && (
        <Section title={t("business.spent")} note={whole(report.cost)}>
          <div aria-hidden className="flex h-7 gap-0.5 overflow-hidden rounded-lg">
            {spent.map((part) => <span key={part.label} className={part.fill} style={{ width: `${(part.amount / Number(report.cost)) * 100}%` }} />)}
          </div>
          <ul className="mt-3 grid grid-cols-2 gap-x-6 gap-y-3 md:grid-cols-4">
            {spent.map((part) => (
              <li key={part.label} className="flex gap-2.5">
                <span aria-hidden className={`mt-1.5 size-3 shrink-0 rounded-sm ${part.fill}`} />
                <span><span className="block text-sm text-muted first-letter:uppercase">{part.label}</span><strong className="font-semibold">{whole(part.amount)}</strong> <span className="text-sm text-muted">{Math.round((part.amount / Number(report.cost)) * 100)}%</span></span>
              </li>
            ))}
          </ul>
        </Section>
      )}

      <Section title={t("business.machines")} note={t("business.pulled")} actions={<Key />}>
        <Paged key={machines.length} rows={machines} size={6}>{(page) => (
          <table className="data">
            <thead>
              <tr>
                <th>{t("business.machine")}</th>
                <th className="w-[28%]">{t("business.income")}</th>
                <th className="num">{t("business.cost")}</th>
                <th className="num">{t("business.left")}</th>
                <th className="num">{t("business.busy")}</th>
              </tr>
            </thead>
            <tbody>{page.map((machine) => <MachineRow key={machine.code} machine={machine} highest={highest} days={report.days} />)}</tbody>
            {/* The sum stands under the last machine, so nobody adds up half a list. */}
            {page.at(-1) === machines.at(-1) && <tfoot>
              {Number(report.toolIncome) > 0 && <Extra label={t("business.tools")} income={report.toolIncome} />}
              {Number(report.otherIncome) > 0 && <Extra label={t("business.otherIncome")} income={report.otherIncome} />}
              {Number(report.operatorPay) > 0 && <Extra label={t("business.payOverhead")} cost={report.operatorPay} />}
              {Number(report.otherCost) > 0 && <Extra label={t("business.shared")} cost={report.otherCost} />}
              <Extra label={t("business.total")} income={report.income} cost={report.cost} left={report.left} strong />
            </tfoot>}
          </table>
        )}</Paged>
        {some && (
          <button type="button" className={`${ui.secondary} mt-4`} aria-pressed={allMachines} onClick={() => setAllMachines(!allMachines)}>
            {allMachines ? t("business.onlyMoney") : t("business.noMoney", { count: report.machines.length - machines.length })}
          </button>
        )}
      </Section>

      {(toPaise(report.emiCost) > BigInt(0) || report.emiOverdueCount > 0) && (
        <Section title={t("business.emiTitle")} note={t("business.emiSeparateNote")} actions={own && <Link href="/owner/rates?show=loans" className={ui.ghost}>{t("business.emiOpen")}</Link>}>
          <dl className="grid gap-4 sm:max-w-xl sm:grid-cols-2">
            <div><dt className="text-sm text-muted">{t("business.emiPaidPeriod")}</dt><dd className="text-xl font-semibold">{whole(report.emiCost)}</dd></div>
            {report.emiOverdueCount > 0 && <div><dt className="text-sm text-muted">{t("business.emiOverdueLabel", { count: report.emiOverdueCount })}</dt><dd className="text-xl font-semibold text-danger">{whole(report.emiOverdueAmount)}</dd></div>}
          </dl>
        </Section>
      )}

      <Section title={t(report.period === "today" ? "business.idleToday" : "business.idle", { count: idle.length })}>
        <p className="text-muted">{idle.length === 0 ? t("business.noneIdle") : idle.map((machine) => (machine.status === "under_repair" ? `${machine.code} (${t("machines.broken")})` : machine.code)).join(", ")}</p>
      </Section>

      <Section title={t("business.owed")} note={t("business.owedNow", { count: report.owed.farmers, amount: whole(report.owed.total) })}>
        <Paged rows={report.owed.villages} size={6}>{(page) => (
          <ul className="grid gap-x-12 md:grid-cols-2">
            {page.map((village) => (
              <li key={village.name} className="relative border-b border-line py-2.5">
                <span className="flex justify-between gap-3">
                  <span>{own ? <Link href={`/office/khata?find=${encodeURIComponent(village.name)}`} className="whole">{(i18n.language === "hi" && village.nameHi) || village.name}</Link> : (i18n.language === "hi" && village.nameHi) || village.name} <span className="text-muted">({village.farmers})</span></span>
                  <span className="font-semibold">{whole(village.amount)}</span>
                </span>
                <Bar share={Number(village.amount) / mostOwed} />
              </li>
            ))}
          </ul>
        )}</Paged>
      </Section>
    </div>
  );
}

/** The number is always written beside it, so the bar is only for comparing. */
const Bar = ({ share }: { share: number }) => (
  <span aria-hidden className="mt-1.5 block h-1.5 rounded-full bg-canvas"><span className="block h-1.5 rounded-full bg-brand-600" style={{ width: `${Math.max(share, 0) * 100}%` }} /></span>
);

function Key() {
  const { t } = useTranslation();
  return (
    <span className="flex gap-4 text-sm text-muted">
      <span className="flex items-center gap-1.5"><span aria-hidden className="size-3 rounded-sm bg-gold" /> {t("business.cost")}</span>
      <span className="flex items-center gap-1.5"><span aria-hidden className="size-3 rounded-sm bg-brand-600" /> {t("business.left")}</span>
    </span>
  );
}

/** One machine's bill total as a bar: gold is what it cost to run, green is what was left. */
const Split = ({ share, left }: { share: number; left: number }) => (
  <span aria-hidden className="mt-1.5 flex h-2.5 gap-0.5 overflow-hidden rounded-full" style={{ width: `${share * 100}%` }}>
    <span className={left < 0 ? "flex-1 bg-clay" : "flex-1 bg-gold"} />{left > 0 && <span className="bg-brand-600" style={{ width: `${left * 100}%` }} />}
  </span>
);

function MachineRow({ machine, highest, days }: { machine: MachineMoney; highest: number; days: number }) {
  const { t } = useTranslation();
  const income = Number(machine.income);
  const parts = ([["diesel", machine.diesel], ["repairs", machine.repairs], ["other", machine.other]] as const).filter(([, amount]) => toPaise(amount) > BigInt(0));
  const cost = fromPaise(parts.reduce((sum, [, amount]) => sum + toPaise(amount), BigInt(0)));
  return (
    <tr>
      <td><span className="font-medium">{machine.code}</span><span className="text-sm text-muted max-md:ml-1.5 md:block">{t(`machineType.${machine.type.toLowerCase().replaceAll(" ", "_")}`, machine.type)}</span></td>
      <td className="md:pr-10!">{machine.pulled && income === 0 ? <span className="text-muted">{t("business.onTractor")}</span> : <><span className="text-muted md:hidden">{t("business.income")}: </span>{whole(income)}{income > 0 && <Split share={income / highest} left={Number(machine.left) / income} />}</>}</td>
      <td data-label={t("business.cost")} className="num">{whole(cost)}<span className="text-sm text-muted before:content-['_·_'] empty:hidden md:block md:before:content-none">{parts.map(([name, amount]) => t(`business.costs.${name}`) + (parts.length > 1 ? ` ${whole(amount)}` : "")).join(", ")}</span></td>
      <td className={`num end font-semibold ${Number(machine.left) < 0 ? "text-danger!" : ""}`}>{whole(machine.left)}<span className="block text-xs font-normal text-muted md:hidden">{t("business.left")}</span></td>
      <td data-label={t("business.busy")} className="num md:whitespace-nowrap">{machine.pulled ? "–" : machine.working && machine.daysWorked === 0 ? <span className="font-medium text-brand-700">{t("business.workingNow")}</span> : machine.daysWorked === 0 ? <span className="font-medium text-gold-700">{t("business.satIdle")}</span> : t("business.daysOf", { worked: machine.daysWorked, days })}<span className="text-sm text-muted before:content-['_·_'] empty:hidden md:block md:before:content-none">{machine.hours > 0 && t("business.hours", { hours: machine.hours })}</span></td>
    </tr>
  );
}

function Extra({ label, income, cost, left, strong }: { label: string; income?: string; cost?: string; left?: string; strong?: boolean }) {
  const { t } = useTranslation();
  return (
    <tr className={strong ? "font-semibold" : ""}>
      <td>{label}</td>
      <td data-label={t("business.income")}>{income !== undefined && whole(income)}</td>
      <td data-label={t("business.cost")} className="num">{cost !== undefined && whole(cost)}</td>
      <td className={`num end ${Number(left) < 0 ? "text-danger!" : ""}`}>{left !== undefined && whole(left)}</td>
      <td />
    </tr>
  );
}
