import { z } from "zod";
import { idSchema } from "./bookings";

// Messages are keys in locales/.
const money = z.coerce.number({ error: "rates.errors.money" }).gt(0, { error: "rates.errors.money" }).max(99_999_999, { error: "rates.errors.money" }).multipleOf(0.01, { error: "rates.errors.money" });
const day = z.iso.date({ error: "rates.errors.day" });
const text = (error: string) => z.string().trim().min(2, { error }).max(120, { error });

export const priceSchema = z.object({
  serviceId: idSchema,
  /** Null is the normal price. */
  groupId: z.preprocess((value) => (value === "" || value === undefined || value === null ? null : value), idSchema.nullable()),
  rate: money.max(100_000, { error: "rates.errors.money" }),
  from: day,
});
export const bighaSchema = z.object({
  acres: z.coerce.number({ error: "rates.errors.bigha" }).min(0.05, { error: "rates.errors.bigha" }).max(2, { error: "rates.errors.bigha" }).multipleOf(0.0001, { error: "rates.errors.bigha" }),
});
export const payRangeSchema = z.object({ from: day, to: day }).refine((range) => range.from <= range.to, { error: "rates.errors.order", path: ["to"] });
/** The amount on the screen comes back, so nobody pays a sum they did not see. */
export const paySchema = z.object({ operatorId: idSchema, from: day, to: day, amount: z.string() }).refine((range) => range.from <= range.to, { error: "rates.errors.order", path: ["to"] });
export const loanSchema = z
  .object({ machineId: idSchema, lender: text("rates.errors.name"), principal: money, emi: money, firstOn: day, lastOn: day })
  .refine((loan) => Number(loan.firstOn.slice(8)) <= 28, { error: "rates.errors.emiDay", path: ["firstOn"] })
  .refine((loan) => loan.lastOn > loan.firstOn, { error: "rates.errors.order", path: ["lastOn"] });
/** The due date on the screen comes back, so a second tap does not pay the next month too. */
export const payEmiSchema = z.object({ dueOn: day });
export const claimSchema = z.object({
  machineId: idSchema,
  scheme: text("rates.errors.name"),
  percent: z.coerce.number({ error: "rates.errors.percent" }).gt(0, { error: "rates.errors.percent" }).max(100, { error: "rates.errors.percent" }).multipleOf(0.01, { error: "rates.errors.percent" }),
  cost: money,
});
export const moveClaimSchema = z.discriminatedUnion("to", [
  z.object({ to: z.enum(["submitted", "approved"]) }),
  z.object({ to: z.literal("rejected"), reason: z.string().trim().max(300).optional() }),
  z.object({ to: z.literal("received"), amount: money }),
]);

export type PriceInput = z.infer<typeof priceSchema>;
export type PayRange = z.infer<typeof payRangeSchema>;
export type PayInput = z.infer<typeof paySchema>;
export type LoanInput = z.infer<typeof loanSchema>;
export type ClaimInput = z.infer<typeof claimSchema>;
export type MoveClaim = z.infer<typeof moveClaimSchema>;

export type ClaimStatus = "draft" | "submitted" | "approved" | "received" | "rejected";
export type Price = { id: number; serviceId: number; groupId: number | null; group: string | null; rate: string; from: string; to: string | null; state: "past" | "now" | "planned" };
export type Loan = { id: number; machine: string; lender: string; principal: string; emi: string; lastOn: string; /** Null when every EMI is paid. */ dueOn: string | null; late: boolean; /** No EMI is saved yet, so a loan typed by mistake can go. */ untouched: boolean };
export type Claim = {
  id: number; machine: string; scheme: string; percent: string; cost: string; amount: string; status: ClaimStatus;
  submittedOn: string | null; approvedOn: string | null; receivedOn: string | null; received: string | null;
  rejectedOn: string | null; rejectionReason: string | null;
};
export type RatesBoard = {
  today: string;
  services: { id: number; name: string; nameHi: string | null; unit: "hour" | "acre" | "day" }[];
  prices: Price[];
  groups: { id: number; name: string }[];
  districts: { id: number; name: string; acres: string }[];
  loans: Loan[]; claims: Claim[];
  machines: { id: number; code: string }[];
};
export type PayRow = {
  operatorId: number; name: string; wage: string; hours: number; meterHours: number; stuckMinutes: number; amount: string;
  /** paid: some of these days are already in a payout. working: a job from these days is not finished. */
  state: "ready" | "paid" | "working";
  /** Earliest unpaid job day for this operator (H9). */
  firstUnpaid: string | null;
};
export type Payout = { id: number; operatorId: number; name: string; from: string; to: string; hours: number; amount: string; paidAt: string | null };
export type PayBoard = { range: PayRange; rows: PayRow[]; payouts: Payout[] };
