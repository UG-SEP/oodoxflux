import { z } from "zod";
import type { UpiAccount } from "../upi";
import { PAYMENT_METHODS, REFERENCE, referenceSchema, type PaymentMethod } from "./billing";

/** Both sums on the screen come back, so nobody settles an amount they did not see. */
export const settleSchema = z
  .object({
    pay: z.string().max(20), cash: z.string().max(20),
    /** How the difference changed hands. */
    method: z.enum(PAYMENT_METHODS, { error: "khata.errors.method" }).default("cash"),
    reference: referenceSchema.optional(),
  })
  .refine((settled) => settled.method === "cash" || REFERENCE.test(settled.reference ?? ""), { error: "accounts.referenceError", path: ["reference"] });
export type SettleInput = z.infer<typeof settleSchema>;

/** What one side last told the other, until the account is settled. It moves no money by itself. */
export type AccountNews = { kind: "operatorAsks" | "officeAsks" | "operatorGave"; at: string; amount: string };

/** One operator's account with Dharti. */
export type OperatorAccount = {
  id: number; name: string; phone: string;
  wage: string;
  /** Hours worked up to yesterday that no payout covers yet. */
  hours: number;
  /** Dharti owes this for work: those hours, and payouts not handed over yet. */
  pay: string;
  /** The operator still holds this cash from farmers. */
  cash: string;
  /** pay minus cash. Below zero the operator owes Dharti. */
  balance: string;
  /** A job from before today is still running, so the hours are not final. */
  working: boolean;
  news: AccountNews | null;
};
/** One line of the ledger. Plus: Dharti owes the operator more. Minus: the operator owes Dharti more. `after` is the balance after it. */
export type AccountEntry = { key: string; at: string; kind: "payEarned" | "payGiven" | "cashTaken" | "cashGiven"; amount: string; after: string; farmer: string | null; hours: number | null; how: { method: PaymentMethod; reference: string | null } | null };
/** Since the beginning: cash taken from farmers, cash given to the office, and pay received. */
export type AccountTotals = { taken: string; given: string; paid: string };
/** One job. `minutes` is from its start to its end. */
export type UnpaidWork = { id: number; at: string; farmer: string; minutes: number };
/** A job from an earlier day that nobody finished. Until then the account cannot be settled. */
export type OpenWork = { id: number; at: string; day: string; farmer: string };
export type AccountPage = { account: OperatorAccount; totals: AccountTotals; entries: AccountEntry[]; /** The work behind the hours that are not paid yet, newest first. */ work: UnpaidWork[]; /** The jobs that hold the account up. */ open: OpenWork[]; /** Where an operator can send the money by UPI. */ upi: UpiAccount | null };
