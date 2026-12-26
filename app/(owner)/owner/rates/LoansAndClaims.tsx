"use client";
import { Plus } from "lucide-react";
import { useState, type FormEvent, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Problem } from "@/app/(office)/office/khata/parts";
import { Field } from "@/components/Field";
import { Badge, Section, Sheet, type Tone, Paged } from "@/components/kit";
import { call } from "@/lib/api-client";
import { ui } from "@/lib/ui";
import { useAction } from "@/lib/use-action";
import { rupees } from "@/shared/money";
import type { Claim, ClaimStatus, Loan, RatesBoard } from "@/shared/schemas/rates";
import { rowButton } from "./row";

const KEY = "rates";

/** With the year: loans and claims run for years. */
function FullDay({ day }: { day: string }) {
  const { i18n } = useTranslation();
  const text = new Date(`${day}T12:00:00+05:30`).toLocaleDateString(i18n.language === "hi" ? "hi-IN" : "en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", year: "numeric" });
  return <time dateTime={day}>{text}</time>;
}

const TONE: Record<ClaimStatus, Tone> = { draft: "neutral", submitted: "info", approved: "warn", received: "good", rejected: "bad" };

export function LoansAndClaims({ board }: { board: RatesBoard }) {
  const { t } = useTranslation();
  return (
    <>
      <Part title={t("rates.loans")} help={t("rates.loansHelp")} add={t("rates.newLoan")} form={(close) => <NewLoan board={board} close={close} />}>
        {board.loans.length > 0 && (
          <Paged rows={board.loans} size={6}>{(page) => (
            <table className="data">
              <thead><tr><th>{t("rates.machine")}</th><th>{t("rates.loanHead")}</th><th>{t("home.state")}</th><th className="num">EMI</th><th><span className="sr-only">{t("replan.action")}</span></th></tr></thead>
              <tbody>{page.map((loan) => <LoanLine key={loan.id} loan={loan} />)}</tbody>
            </table>
          )}</Paged>
        )}
      </Part>
      <Part title={t("rates.claims")} help={t("rates.claimsHelp")} add={t("rates.newClaim")} form={(close) => <NewClaim board={board} close={close} />}>
        {board.claims.length > 0 && (
          <Paged rows={board.claims} size={6}>{(page) => (
            <table className="data">
              <thead><tr><th>{t("rates.machine")}</th><th>{t("rates.scheme")}</th><th>{t("home.state")}</th><th className="num">{t("bill.amount")}</th><th><span className="sr-only">{t("replan.action")}</span></th></tr></thead>
              <tbody>{page.map((claim) => <ClaimLine key={`${claim.id}-${claim.status}`} claim={claim} />)}</tbody>
            </table>
          )}</Paged>
        )}
      </Part>
    </>
  );
}

function Part({ title, help, add, form, children }: { title: string; help: string; add: string; form: (close: () => void) => ReactNode; children: ReactNode }) {
  const [adding, setAdding] = useState(false);
  const close = () => setAdding(false);
  return (
    <Section title={title} note={help} actions={<button type="button" className={ui.secondary} aria-haspopup="dialog" aria-expanded={adding} onClick={() => setAdding(true)}><Plus size={17} aria-hidden /> {add}</button>}>
      {children}
      <Sheet title={add} open={adding} onClose={close}>{form(close)}</Sheet>
    </Section>
  );
}

function LoanLine({ loan }: { loan: Loan }) {
  const { t } = useTranslation();
  const { busy, problem, run } = useAction(KEY);
  return (
    <tr>
      <td className="font-medium">{loan.machine}</td>
      <td>{loan.lender}<span className="block text-sm text-muted">{t("rates.loanOf", { amount: rupees(loan.principal) })} · {t("rates.lastEmi")} <FullDay day={loan.lastOn} /></span></td>
      <td>{loan.dueOn ? <Badge tone={loan.late ? "bad" : "neutral"}>{t(loan.late ? "rates.late" : "rates.due")} <span className="ml-1"><FullDay day={loan.dueOn} /></span></Badge> : <Badge tone="good">{t("rates.allPaid")}</Badge>}</td>
      <td className="num end font-semibold">{rupees(loan.emi)}</td>
      <td className="num">
        {loan.dueOn && <button type="button" className={rowButton} disabled={busy} onClick={() => window.confirm(t("rates.sure", { amount: rupees(loan.emi), name: loan.lender })) && void run(() => call(`/api/loans/${loan.id}/pay`, { body: { dueOn: loan.dueOn } }))}>{busy ? t("auth.wait") : t("rates.markPaid")}</button>}
        {loan.untouched && <button type="button" className={`${rowButton} text-danger! hover:bg-danger-50 ml-2`} disabled={busy} onClick={() => window.confirm(t("rates.removeLoanSure", { lender: loan.lender })) && void run(() => call(`/api/loans/${loan.id}`, { method: "DELETE" }))}>{t("rates.remove")}</button>}
        <Problem text={problem} />
      </td>
    </tr>
  );
}

function ClaimLine({ claim }: { claim: Claim }) {
  const { t } = useTranslation();
  const { busy, problem, run, errorOf } = useAction(KEY);
  const [receiving, setReceiving] = useState(false);
  const move = (to: string, amount?: FormDataEntryValue | null) => void run(() => call(`/api/claims/${claim.id}/move`, { body: { to, amount } }), () => setReceiving(false));
  // A step cannot be taken back, so each one asks first.
  const sure = (to: "submitted" | "approved" | "rejected") => window.confirm(t("rates.sureMove", { machine: claim.machine, state: t(`rates.claim.${to}`) })) && move(to);
  const receive = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    move("received", new FormData(event.currentTarget).get("amount"));
  };
  const date = claim.receivedOn ?? claim.approvedOn ?? claim.submittedOn;
  return (
    <tr>
      <td className="font-medium">{claim.machine}</td>
      <td>{claim.scheme}<span className="block text-sm text-muted">{t("rates.claimSum", { percent: claim.percent, cost: rupees(claim.cost) })}</span></td>
      <td><Badge tone={TONE[claim.status]}>{t(`rates.claim.${claim.status}`)}{date && claim.status !== "rejected" && <span className="ml-1"><FullDay day={date} /></span>}</Badge></td>
      <td className="num end font-semibold">{rupees(claim.received ?? claim.amount)}</td>
      <td className="num">
        <div className="flex flex-wrap gap-x-2 md:justify-end">
          {claim.status === "draft" && <button type="button" className={rowButton} disabled={busy} onClick={() => sure("submitted")}>{t("rates.move.submitted")}</button>}
          {claim.status === "submitted" && <button type="button" className={rowButton} disabled={busy} onClick={() => sure("approved")}>{t("rates.move.approved")}</button>}
          {claim.status === "approved" && <button type="button" className={rowButton} disabled={busy} aria-haspopup="dialog" onClick={() => setReceiving(true)}>{t("rates.move.received")}</button>}
          {(claim.status === "submitted" || claim.status === "approved") && <button type="button" className={`${rowButton} text-danger! hover:bg-danger-50`} disabled={busy} onClick={() => sure("rejected")}>{t("rates.move.rejected")}</button>}
          {claim.status === "draft" && <button type="button" className={`${rowButton} text-danger! hover:bg-danger-50`} disabled={busy} onClick={() => window.confirm(t("rates.removeClaimSure", { scheme: claim.scheme })) && void run(() => call(`/api/claims/${claim.id}`, { method: "DELETE" }))}>{t("rates.remove")}</button>}
        </div>
        {!receiving && <Problem text={problem} />}
        <Sheet title={t("rates.move.received")} note={`${claim.machine}, ${claim.scheme}`} open={receiving} onClose={() => setReceiving(false)}>
          <form className="grid gap-4" onSubmit={receive} noValidate>
            <Field label={t("rates.receivedAmount")} error={errorOf("amount")}><input autoComplete="off" name="amount" inputMode="decimal" className={ui.input} defaultValue={Number(claim.amount)} /></Field>
            <Problem text={problem} />
            <button type="submit" className={`${ui.primary} justify-self-start`} disabled={busy}>{busy ? t("auth.wait") : t("rates.save")}</button>
          </form>
        </Sheet>
      </td>
    </tr>
  );
}

function NewLoan({ board, close }: { board: RatesBoard; close: () => void }) {
  const { t } = useTranslation();
  const { busy, problem, run, errorOf } = useAction(KEY);
  return (
    <AddForm busy={busy} problem={problem} submit={(body) => void run(() => call("/api/loans", { body }), close)}>
      <MachineSelect board={board} />
      <Field label={t("rates.lender")} error={errorOf("lender")}><input autoComplete="off" name="lender" className={ui.input} maxLength={120} /></Field>
      <Field label={t("rates.principal")} error={errorOf("principal")}><input autoComplete="off" name="principal" inputMode="decimal" className={ui.input} /></Field>
      <Field label={t("rates.emi")} error={errorOf("emi")}><input autoComplete="off" name="emi" inputMode="decimal" className={ui.input} /></Field>
      <Field label={t("rates.firstOn")} error={errorOf("firstOn")}><input name="firstOn" type="date" className={ui.input} /></Field>
      <Field label={t("rates.lastOn")} error={errorOf("lastOn")}><input name="lastOn" type="date" className={ui.input} /></Field>
    </AddForm>
  );
}

function NewClaim({ board, close }: { board: RatesBoard; close: () => void }) {
  const { t } = useTranslation();
  const { busy, problem, run, errorOf } = useAction(KEY);
  return (
    <AddForm busy={busy} problem={problem} submit={(body) => void run(() => call("/api/claims", { body }), close)}>
      <MachineSelect board={board} />
      <Field label={t("rates.scheme")} error={errorOf("scheme")}><input autoComplete="off" name="scheme" className={ui.input} maxLength={120} /></Field>
      <Field label={t("rates.cost")} error={errorOf("cost")}><input autoComplete="off" name="cost" inputMode="decimal" className={ui.input} /></Field>
      <Field label={t("rates.percent")} error={errorOf("percent")}><input autoComplete="off" name="percent" inputMode="decimal" className={ui.input} defaultValue={40} /></Field>
    </AddForm>
  );
}

function MachineSelect({ board }: { board: RatesBoard }) {
  const { t } = useTranslation();
  return <Field label={t("rates.machine")}><select name="machineId" className={ui.input}>{board.machines.map((machine) => <option key={machine.id} value={machine.id}>{machine.code}</option>)}</select></Field>;
}

function AddForm({ busy, problem, submit, children }: { busy: boolean; problem: string; submit: (body: Record<string, FormDataEntryValue>) => void; children: ReactNode }) {
  const { t } = useTranslation();
  return (
    <form className="grid gap-4" noValidate onSubmit={(event) => { event.preventDefault(); submit(Object.fromEntries(new FormData(event.currentTarget))); }}>
      {children}
      <Problem text={problem} />
      <button type="submit" className={`${ui.primary} justify-self-start`} disabled={busy}>{busy ? t("auth.wait") : t("rates.save")}</button>
    </form>
  );
}
