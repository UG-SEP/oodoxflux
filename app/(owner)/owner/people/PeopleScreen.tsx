"use client";
import { useQuery } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { Problem, useErrorText } from "@/app/(office)/office/khata/parts";
import { Field } from "@/components/Field";
import { Badge, Empty, Face, Notice, PageHeader, Paged, Sheet, Tabs } from "@/components/kit";
import { call } from "@/lib/api-client";
import { ui } from "@/lib/ui";
import { useAction } from "@/lib/use-action";
import { useUrlTab } from "@/lib/useUrlTab";
import { rupees } from "@/shared/money";
import { ROLES } from "@/shared/roles";
import type { Person } from "@/shared/schemas/people";

const KEY = "people";
const SHOW = ["all", ...ROLES, "closed"] as const;
/** The owner reads a new PIN out to the person, so it can be seen while it is typed. */
const pinInput = { inputMode: "numeric", autoComplete: "off", maxLength: 12, className: ui.input } as const;

/** `locked`: the one-tap demo logins are on, and then the server refuses every change here. */
export function PeopleScreen({ locked }: { locked: boolean }) {
  const { t } = useTranslation();
  const errorText = useErrorText();
  const people = useQuery({ queryKey: [KEY], queryFn: () => call<Person[]>("/api/people") });
  const [show, setShow] = useUrlTab("show", SHOW, "all");
  const [adding, setAdding] = useState(false);
  const [open, setOpen] = useState<number | null>(null);
  const [added, setAdded] = useState<{ name: string; phone: string } | null>(null);
  const all = people.data ?? [];
  const inTab = (tab: (typeof SHOW)[number]) => all.filter((person) => (tab === "closed" ? !person.isActive : person.isActive && (tab === "all" || person.role === tab)));
  const rows = inTab(show);
  const chosen = all.find((person) => person.id === open);
  return (
    <div className="grid grid-cols-1 gap-5">
      <PageHeader title={t("menu.people")} note={t("people.intro")}
        actions={!locked && <button type="button" className={ui.primary} onClick={() => { setAdded(null); setAdding(true); }}>{t("people.add")}</button>} />
      <Sheet title={t("people.add")} open={adding} onClose={() => setAdding(false)}>
        <AddPerson close={() => setAdding(false)} done={(name, phone) => { setAdding(false); setAdded({ name, phone }); }} />
      </Sheet>
      {locked && <Notice tone="warn">{t("people.locked")}</Notice>}
      {added && <Notice tone="good" role="status">{t("people.added", added)}</Notice>}
      <Problem text={people.isError ? errorText(people.error) : undefined} />
      {people.isPending && <p className="text-muted">{t("jobs.loading")}</p>}
      {people.data && (
        <>
          <Tabs label={t("menu.people")} value={show} onSelect={setShow}
            items={SHOW.filter((tab) => tab === "all" || tab === show || inTab(tab).length > 0).map((tab) => ({ value: tab, count: inTab(tab).length, label: t(tab === "all" ? "people.all" : tab === "closed" ? "people.closedTab" : `people.many.${tab}`) }))} />
          {rows.length === 0 && <Empty>{t("people.nobody")}</Empty>}
          <Paged key={show} rows={rows} size={12}>{(page) => (
            <ul className="grid gap-x-12 md:grid-cols-2">{page.map((person) => <PersonLine key={person.id} person={person} open={locked ? undefined : () => setOpen(person.id)} />)}</ul>
          )}</Paged>
        </>
      )}
      <Sheet title={chosen?.fullName ?? ""} note={chosen && <>{t(`people.roles.${chosen.role}`)}, <a className="underline" href={`tel:+91${chosen.phone}`}>{chosen.phone}</a></>} open={chosen !== undefined} onClose={() => setOpen(null)}>
        {chosen && <PersonForms key={chosen.id} person={chosen} />}
      </Sheet>
    </div>
  );
}

function AddPerson({ close, done }: { close: () => void; done: (name: string, phone: string) => void }) {
  const { t } = useTranslation();
  const { busy, problem, run, errorOf } = useAction(KEY);
  const [role, setRole] = useState<Person["role"]>("operator");
  function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const body = Object.fromEntries([...new FormData(event.currentTarget)].filter(([, value]) => value !== ""));
    void run(() => call("/api/people", { body }), () => done(String(body.fullName), String(body.phone)));
  }
  return (
    <form className="grid gap-4" noValidate onSubmit={send}>
      <Field label={t("people.name")} error={errorOf("fullName")}><input name="fullName" autoComplete="off" className={ui.input} maxLength={100} /></Field>
      <Field label={t("auth.phone")} error={errorOf("phone")}><input name="phone" type="tel" inputMode="numeric" autoComplete="off" maxLength={10} className={ui.input} /></Field>
      <Field label={t("people.role")} error={errorOf("role")}>
        <select name="role" className={ui.input} value={role} onChange={(event) => setRole(event.target.value as Person["role"])}>
          {ROLES.map((one) => <option key={one} value={one}>{t(`people.roles.${one}`)}</option>)}
        </select>
      </Field>
      {role === "operator" && <Field label={t("people.wage")} error={errorOf("wage")}><input name="wage" inputMode="decimal" autoComplete="off" className={ui.input} /></Field>}
      <Field label={t("people.pin")} error={errorOf("pin")}><input name="pin" {...pinInput} /></Field>
      <div className="grid gap-3">
        <Problem text={problem} />
        <div className="flex flex-wrap gap-2">
          <button type="submit" className={ui.primary} disabled={busy}>{t(busy ? "auth.wait" : "people.save")}</button>
          <button type="button" className={ui.secondary} disabled={busy} onClick={close}>{t("jobs.farmer.cancel")}</button>
        </div>
      </div>
    </form>
  );
}

/** One person. The whole row opens the forms. */
function PersonLine({ person, open }: { person: Person; open?: () => void }) {
  const { t } = useTranslation();
  const name = <>{person.fullName}{person.isMe && <span className="font-normal text-muted"> ({t("people.me")})</span>}</>;
  return (
    <li className={`relative flex items-center gap-3 border-b border-line py-3 ${open ? "hover:bg-canvas" : ""}`}>
      <Face name={person.fullName} />
      <div className="min-w-0 flex-1">
        {open ? <button type="button" className="whole text-left font-medium" aria-haspopup="dialog" onClick={open}>{name}</button> : <span className="font-medium">{name}</span>}
        <span className="block text-sm text-muted">{t(`people.roles.${person.role}`)}, {person.phone}</span>
      </div>
      {person.isActive ? person.wage && <span className="text-sm text-muted">{t("people.perHour", { wage: rupees(person.wage) })}</span> : <Badge>{t("people.closed")}</Badge>}
    </li>
  );
}

function PersonForms({ person }: { person: Person }) {
  const { t } = useTranslation();
  const details = useAction(KEY);
  const pin = useAction(KEY);
  const login = useAction(KEY);
  const [saved, setSaved] = useState<"details" | "pin" | null>(null);
  const router = useRouter();
  const change = (body: object) => call(`/api/people/${person.id}`, { body });
  function saveDetails(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const body = Object.fromEntries([...new FormData(event.currentTarget)].filter(([, value]) => value !== ""));
    void details.run(() => change({ change: "details", ...body }), () => setSaved("details"));
  }
  function savePin(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    void pin.run(() => change({ change: "pin", pin: new FormData(form).get("pin") }), () => {
      form.reset();
      setSaved("pin");
      // A new PIN signs that login out everywhere, this one too.
      if (person.isMe) router.replace("/login");
    });
  }
  return (
    <div className="grid gap-8">
      <form className="grid gap-4" noValidate onSubmit={saveDetails} onChange={() => setSaved(null)}>
        <h3 className="font-semibold">{t("people.details")}</h3>
        <Field label={t("people.name")} error={details.errorOf("fullName")}><input name="fullName" autoComplete="off" className={ui.input} maxLength={100} defaultValue={person.fullName} /></Field>
        <Field label={t("auth.phone")} error={details.errorOf("phone")}><input name="phone" type="tel" inputMode="numeric" autoComplete="off" maxLength={10} className={ui.input} defaultValue={person.phone} /></Field>
        {person.role === "operator" && (
          <div className="grid gap-1.5">
            <Field label={t("people.wage")} error={details.errorOf("wage")}><input name="wage" inputMode="decimal" autoComplete="off" className={ui.input} defaultValue={Number(person.wage)} /></Field>
            <p className="text-sm text-muted">{t("people.wageNow")}</p>
          </div>
        )}
        <Problem text={details.problem} />
        {saved === "details" && <Notice tone="good" role="status">{t("people.saved")}</Notice>}
        <button type="submit" className={`${ui.primary} justify-self-start`} disabled={details.busy}>{t(details.busy ? "auth.wait" : "people.saveDetails")}</button>
      </form>
      {person.isActive && (
        <form className="grid gap-3" noValidate onSubmit={savePin} onChange={() => setSaved(null)}>
          <h3 className="font-semibold">{t("people.newPin")}</h3>
          <Field label={t("people.pin")} error={pin.errorOf("pin")}><input name="pin" {...pinInput} /></Field>
          <p className="text-sm text-muted">{t("people.pinHelp")}</p>
          <Problem text={pin.problem} />
          {saved === "pin" && <Notice tone="good" role="status">{t("people.pinSaved")}</Notice>}
          <button type="submit" className={`${ui.secondary} justify-self-start`} disabled={pin.busy}>{t(pin.busy ? "auth.wait" : "people.savePin")}</button>
        </form>
      )}
      {!person.isMe && (
        <div className="grid justify-items-start gap-3">
          <h3 className="font-semibold">{t("people.loginTitle")}</h3>
          <Problem text={login.problem} />
          {person.isActive
            ? <button type="button" className={ui.danger} disabled={login.busy} onClick={() => window.confirm(t("people.closeSure", { name: person.fullName })) && void login.run(() => change({ change: "close" }))}>{t("people.close")}</button>
            : <button type="button" className={ui.secondary} disabled={login.busy} onClick={() => void login.run(() => change({ change: "open" }))}>{t("people.open")}</button>}
        </div>
      )}
    </div>
  );
}
