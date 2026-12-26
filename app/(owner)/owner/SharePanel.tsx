"use client";
import { useQuery } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { Field } from "@/components/Field";
import { Notice, Section, Paged } from "@/components/kit";
import { When } from "@/components/When";
import { call } from "@/lib/api-client";
import { ui } from "@/lib/ui";
import { useAction } from "@/lib/use-action";
import { dateText } from "@/shared/dates";
import type { Share } from "@/shared/schemas/business";

/** Makes, copies and switches off links that show these numbers without a login. */
export function SharePanel() {
  const { t, i18n } = useTranslation();
  const shares = useQuery({ queryKey: ["shares"], queryFn: () => call<Share[]>("/api/shares") });
  const { busy, problem, run, errorOf } = useAction("shares");
  const [copied, setCopied] = useState("");
  const [failed, setFailed] = useState(false);
  const day = (at: string) => dateText(new Date(at), i18n.language);
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const days = new FormData(event.currentTarget).get("days");
    void run(() => call("/api/shares", { body: { days } }));
  };
  // Some browsers refuse to copy, and an old page on http has no clipboard at all.
  const copy = async (share: Share) => {
    setFailed(false);
    try {
      await navigator.clipboard.writeText(share.url);
      setCopied(share.token);
    } catch {
      setCopied("");
      setFailed(true);
    }
  };
  return (
    <Section title={t("business.share.title")} note={<span className="block max-w-3xl">{t("business.share.help")}</span>}>
      <form className="flex flex-wrap items-end gap-3" onSubmit={submit}>
        <Field label={t("business.share.days")} error={errorOf("days")}>
          <select name="days" className={ui.input} defaultValue="7">{[1, 7, 30].map((days) => <option key={days} value={days}>{t("tools.days", { count: days })}</option>)}</select>
        </Field>
        <button type="submit" className={ui.primary} disabled={busy}>{busy ? t("auth.wait") : t("business.share.make")}</button>
      </form>
      {(problem || shares.isError || failed) && <div className="mt-3"><Notice tone="bad" role="alert">{problem || t(failed ? "business.share.copyFailed" : "api.SERVER_ERROR")}</Notice></div>}
      <Paged rows={shares.data ?? []} size={6}>{(page) => (
        <ul className="mt-5 divide-y divide-line border-y border-line empty:hidden">
          {page.map((share) => (
            <li key={share.token} className="flex flex-wrap items-center justify-between gap-x-6 gap-y-1 py-2.5">
              <span className="min-w-0 max-sm:w-full">
                <span className="font-medium">{t("business.share.until")} <When at={share.expiresAt} /></span>
                <a className="block truncate text-sm text-muted pointer-coarse:py-2.5 hover:underline" href={share.url} target="_blank" rel="noreferrer">{share.url}</a>
              </span>
              <span className="flex flex-wrap gap-1.5">
                <button type="button" className={ui.ghost} onClick={() => void copy(share)}>{copied === share.token ? t("business.share.copied") : t("business.share.copy")}</button>
                <a className={ui.ghost} href={`https://wa.me/?text=${encodeURIComponent(t("business.share.message", { day: day(share.expiresAt), url: share.url }))}`} target="_blank" rel="noreferrer">WhatsApp</a>
                <button type="button" className={ui.ghost} disabled={busy} onClick={() => window.confirm(t("business.share.stopSure")) && void run(() => call(`/api/shares/${share.token}`, { method: "DELETE" }))}>{t("business.share.stop")}</button>
              </span>
            </li>
          ))}
        </ul>
      )}</Paged>
    </Section>
  );
}
