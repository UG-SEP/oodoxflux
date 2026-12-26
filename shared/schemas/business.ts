import { z } from "zod";

export const PERIODS = ["today", "week", "season"] as const;
export type Period = (typeof PERIODS)[number];
/** Anything unknown in the address shows the season. */
export const periodSchema = z.enum(PERIODS).catch("season");
export const shareSchema = z.object({ days: z.coerce.number({ error: "business.errors.days" }).int().min(1, { error: "business.errors.days" }).max(90, { error: "business.errors.days" }) });

export type MachineMoney = {
  code: string; type: string; status: "available" | "under_repair" | "retired";
  /** A rotavator or drill works behind a tractor, and its income is counted there, once. */
  pulled: boolean;
  income: string; diesel: string; repairs: string; emi: string; other: string; left: string;
  daysWorked: number; hours: number; jobs: number;
  /** A job started in this period is still going on. */
  working: boolean;
};
/** Nothing here names a farmer: the same numbers are shown on a shared link. */
export type BusinessReport = {
  period: Period; from: string; to: string; days: number; season: string | null;
  income: string; machineIncome: string; toolIncome: string; otherIncome: string;
  cost: string; machineCost: string; operatorPay: string; otherCost: string;
  /** Financing (loan EMIs) reported separately from operating cost. */
  emiCost: string;
  emiOverdueCount: number;
  emiOverdueAmount: string;
  left: string; received: string;
  machines: MachineMoney[];
  owed: { total: string; farmers: number; villages: { name: string; nameHi: string | null; farmers: number; amount: string }[] };
};
export type Share = { token: string; url: string; createdAt: string; expiresAt: string };

/** Litres for each engine hour, from meter to meter. Null when there are too few fills. */
export type DieselMachine = { code: string; type: string; usual: number | null; recent: number | null; lastFill: string; high: boolean };
export type DieselCheck = {
  machines: DieselMachine[];
  /** Two fills on one job with hardly any work between them. */
  close: { code: string; at: string; operator: string; litres: string; litresBefore: string; hours: number }[];
  fills: number; percent: number; days: number;
};
