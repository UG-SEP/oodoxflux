"use client";
import Link from "next/link";
import { useTranslation } from "react-i18next";
import { Notice } from "@/components/kit";
import { rupees } from "@/shared/money";

const link = "font-semibold underline underline-offset-2 pointer-coarse:py-2.5";

/** What waits for the owner, with a way straight to it. Nothing shows when there is nothing to do. */
export function ToCheck({ asked, emis, emiAmount, diesel }: { asked: number; emis: number; emiAmount: string; diesel: number }) {
  const { t } = useTranslation();
  if (asked + emis + diesel === 0) return null;
  return (
    <Notice tone="warn">
      <strong>{t("business.check.title")}</strong>
      {emis > 0 && <Link className={link} href="/owner/rates?show=loans">{t("business.check.emi", { count: emis, amount: rupees(emiAmount) })}</Link>}
      {asked > 0 && <Link className={link} href="/owner/accounts">{t("business.check.asked", { count: asked })}</Link>}
      {diesel > 0 && <a className={link} href="#diesel">{t("business.check.diesel", { count: diesel })}</a>}
    </Notice>
  );
}
