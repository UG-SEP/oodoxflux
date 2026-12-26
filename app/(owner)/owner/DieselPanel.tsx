"use client";
import { useTranslation } from "react-i18next";
import { machineType } from "@/lib/machine-text";
import { Badge, Notice, Paged, Section } from "@/components/kit";
import { When } from "@/components/When";
import type { DieselCheck } from "@/shared/schemas/business";

/** Machines that use more diesel than they usually do. A question to ask, never a verdict: a leak or hard soil looks the same. */
export function DieselPanel({ check }: { check: DieselCheck }) {
  const { t } = useTranslation();
  const high = check.machines.filter((machine) => machine.high);
  // The rows named in the warnings stand out in the table too, and come first.
  const twice = new Set(check.close.map((pair) => pair.code));
  const toCheck = (machine: DieselCheck["machines"][number]) => machine.high || twice.has(machine.code);
  const rows = [...check.machines.filter(toCheck), ...check.machines.filter((machine) => !toCheck(machine))];
  const quiet = high.length === 0 && check.close.length === 0;
  return (
    <div id="diesel" className="min-w-0 scroll-mt-20">
    <Section title={t("diesel.title")} note={<span className="block max-w-3xl">{t("diesel.help", { fills: check.fills, percent: check.percent })}</span>}>
      {quiet && <p>{t("diesel.fine")}</p>}
      <ul className="grid gap-2 empty:hidden">
        {high.map((machine) => (
          <li key={machine.code}>
            <Notice tone="warn"><p><strong>{t("diesel.high", { code: machine.code })}</strong> {t("diesel.highWhy", { recent: machine.recent, usual: machine.usual })}</p></Notice>
          </li>
        ))}
        {check.close.map((pair) => (
          <li key={`${pair.code}-${pair.at}`}>
            <Notice tone="warn"><p><strong>{t("diesel.close", { code: pair.code })}</strong> {t("diesel.closeWhy", { first: pair.litresBefore, second: pair.litres, hours: pair.hours, operator: pair.operator })} <When at={pair.at} /></p></Notice>
          </li>
        ))}
      </ul>
      <details className="mt-2">
        <summary className="min-h-11 py-2.5 font-medium text-brand-700">{t("diesel.all")}</summary>
        <Paged rows={rows} size={6}>{(page) => (
          <table className="data">
            <thead>
              <tr>
                <th>{t("business.machine")}</th>
                <th className="num">{t("diesel.usual")}</th>
                <th className="num">{t("diesel.recent", { fills: check.fills })}</th>
                <th className="num">{t("diesel.last")}</th>
              </tr>
            </thead>
            <tbody>
              {page.map((machine) => (
                <tr key={machine.code} className={toCheck(machine) ? "bg-gold-50" : undefined}>
                  <td>
                    <span className="font-medium">{machine.code}</span> <span className="text-muted">{machineType(t, machine.type)}</span>
                    {toCheck(machine) && (
                      <span className="ml-2 inline-flex flex-wrap gap-1.5 align-middle">
                        {machine.high && <Badge tone="bad">{t("diesel.flagHigh")}</Badge>}
                        {twice.has(machine.code) && <Badge tone="bad">{t("diesel.flagTwice")}</Badge>}
                      </span>
                    )}
                  </td>
                  <td data-label={t("diesel.usual")} className="num">{machine.usual === null ? t("diesel.few") : t("diesel.rate", { n: machine.usual })}</td>
                  <td data-label={t("diesel.recent", { fills: check.fills })} className={`num ${machine.high ? "font-semibold text-gold-700!" : ""}`}>{machine.recent === null ? "–" : t("diesel.rate", { n: machine.recent })}</td>
                  <td data-label={t("diesel.last")} className="num"><When at={machine.lastFill} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}</Paged>
      </details>
    </Section>
    </div>
  );
}
