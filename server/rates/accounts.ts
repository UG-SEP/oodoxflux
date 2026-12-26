import "server-only";
import { countedCash } from "../billing";
import { upiAccount } from "../billing/upi";
import { handOverCash } from "../billing/field-cash";
import { rows, sql, type Db, type Tx } from "../db";
import { AppError } from "../errors";
import { audit } from "../scheduling/bookings";
import type { User } from "../auth/session";
import { indiaDay } from "@/shared/dates";
import type { AccountEntry, AccountNews, AccountPage, OpenWork, OperatorAccount, SettleInput, UnpaidWork } from "@/shared/schemas/accounts";
import { markPaid, payOperator } from "./pay";

// One account for each operator: the pay Dharti owes, less the farmers' cash the operator still holds.
// Nothing new is stored. The two sides are the payouts and the field cash the app already keeps, so they can never disagree with it.

const yesterday = () => indiaDay(Date.now() - 86_400_000);

/** Hours are rounded once and then multiplied, exactly as when they are paid. Today's work is not counted yet. */
const accounts = (only?: number) => sql`
  SELECT a.id, a.name, a.phone, a.wage::text, a.hours::float8 AS hours, a.pay::text, a.cash::text, (a.pay - a.cash)::text AS balance, a.working, a.first::text,
         CASE WHEN (a.news ->> 'kind' = 'operatorAsks') = (a.pay > a.cash) AND a.pay <> a.cash THEN a.news END AS news
  FROM (
    SELECT u.id, u.full_name AS name, u.phone, u.is_active, u.hourly_wage AS wage, coalesce(work.hours, 0) AS hours, coalesce(work.working, false) AS working, work.first,
           round(coalesce(work.hours, 0) * u.hourly_wage, 2) + coalesce(waiting.amount, 0) AS pay, coalesce(held.amount, 0)::numeric(12,2) AS cash,
           -- The last thing said since money last changed hands.
           (SELECT json_build_object('kind', al.details ->> 'kind', 'at', al.at, 'amount', al.details ->> 'amount') FROM audit_log al
            WHERE al.entity = 'app_user' AND al.entity_id = u.id AND al.action = 'account.told'
              AND al.at > ALL (SELECT paid_at FROM operator_payout WHERE operator_id = u.id AND paid_at IS NOT NULL UNION ALL SELECT handed_over_at FROM field_cash WHERE collected_by = u.id AND handed_over_at IS NOT NULL)
            ORDER BY al.at DESC, al.id DESC LIMIT 1) AS news
    FROM app_user u
    LEFT JOIN (
      SELECT operator_id, round((coalesce(sum(extract(epoch FROM ended_at - started_at)), 0) / 3600)::numeric, 1) AS hours, bool_or(ended_at IS NULL) AS working,
             min((started_at AT TIME ZONE 'Asia/Kolkata')::date) AS first
      FROM job_card WHERE payout_id IS NULL AND (started_at AT TIME ZONE 'Asia/Kolkata')::date <= ${yesterday()}::date GROUP BY operator_id
    ) work ON work.operator_id = u.id
    LEFT JOIN (SELECT operator_id, sum(amount) AS amount FROM operator_payout WHERE paid_at IS NULL GROUP BY operator_id) waiting ON waiting.operator_id = u.id
    LEFT JOIN (SELECT fc.collected_by, sum(fc.amount) AS amount FROM field_cash fc WHERE fc.handed_over_at IS NULL AND ${countedCash} GROUP BY fc.collected_by) held ON held.collected_by = u.id
    WHERE u.role = 'operator' ${only === undefined ? sql`` : sql`AND u.id = ${only}`}
  ) a
  WHERE ${only === undefined ? sql`a.is_active OR a.pay <> 0 OR a.cash <> 0` : sql`true`}
  ORDER BY a.pay - a.cash, a.name`;

type Row = OperatorAccount & { first: string | null };
const shown = (row: Row): OperatorAccount => {
  const { id, name, phone, wage, hours, pay, cash, balance, working, news } = row;
  return { id, name, phone, wage, hours, pay, cash, balance, working, news };
};

/** The operators who owe Dharti the most come first. */
export const operatorAccounts = async (db: Db): Promise<OperatorAccount[]> => (await rows<Row>(db, accounts())).map(shown);

/** For the owner: operators who asked for pay or say they gave cash. For an operator: the office asked them for cash. */
export async function accountsWaiting(db: Db, user: User): Promise<number> {
  if (user.role === "operator") return (await readAccount(db, user.id)).news?.kind === "officeAsks" ? 1 : 0;
  return (await operatorAccounts(db)).filter((account) => account.news && account.news.kind !== "officeAsks").length;
}

async function readAccount(db: Db | Tx, id: number): Promise<Row> {
  const [account] = await rows<Row>(db, accounts(id));
  if (!account) throw new AppError(404, "NOT_FOUND", "Not found.");
  return account;
}

/** Every plus and minus, with the balance after each. The last balance is always the account's own. */
export async function accountPage(db: Db, id: number): Promise<AccountPage> {
  const account = await readAccount(db, id);
  const midnight = (day: ReturnType<typeof sql>) => sql`((${day})::timestamp AT TIME ZONE 'Asia/Kolkata')`;
  const ledger = sql`WITH cash AS (
      SELECT fc.id, fc.amount, fc.collected_at, fc.handed_over_at, f.full_name AS farmer
      FROM field_cash fc JOIN job_card jc ON jc.id = fc.job_card_id JOIN booking b ON b.id = jc.booking_id JOIN farmer f ON f.id = b.farmer_id
      WHERE fc.collected_by = ${id} AND ${countedCash}
    ), line AS (
      SELECT 'taken-' || id AS key, collected_at AS at, 1 AS step, 'cashTaken' AS kind, -amount AS amount, farmer, NULL::numeric AS hours FROM cash
      UNION ALL SELECT 'given-' || id, handed_over_at, 2, 'cashGiven', amount, farmer, NULL FROM cash WHERE handed_over_at IS NOT NULL
      UNION ALL SELECT 'earned-' || id, least(${midnight(sql`period_end + 1`)}, paid_at), 0, 'payEarned', amount, NULL, hours FROM operator_payout WHERE operator_id = ${id}
      UNION ALL SELECT 'paid-' || id, paid_at, 3, 'payGiven', -amount, NULL, NULL FROM operator_payout WHERE operator_id = ${id} AND paid_at IS NOT NULL
      UNION ALL SELECT 'earned-now', ${midnight(sql`${yesterday()}::date + 1`)}, 0, 'payEarned', round(${account.hours}::numeric * ${account.wage}::numeric, 2), NULL, ${account.hours}::numeric WHERE ${account.hours}::numeric > 0
    )`;
  const [entries, [totals], work, open] = await Promise.all([
    rows<AccountEntry>(
      db,
      sql`${ledger} SELECT key, to_json(at) #>> '{}' AS at, kind, amount::text, sum(amount) OVER (ORDER BY at, step, key)::text AS after, farmer, hours::float8 AS hours,
              -- Only the difference changed hands, so only its side says how.
              (SELECT json_build_object('method', al.details ->> 'method', 'reference', al.details ->> 'reference') FROM audit_log al
               WHERE al.entity = 'app_user' AND al.entity_id = ${id} AND al.action = 'account.settled' AND al.at = line.at AND al.details ? 'method'
                 AND CASE line.kind WHEN 'payGiven' THEN (al.details ->> 'balance')::numeric > 0 WHEN 'cashGiven' THEN (al.details ->> 'balance')::numeric < 0 ELSE false END LIMIT 1) AS how
          FROM line ORDER BY line.at DESC, step DESC, key DESC LIMIT 200`,
    ),
    rows<AccountPage["totals"]>(
      db,
      sql`${ledger} SELECT coalesce(-sum(amount) FILTER (WHERE kind = 'cashTaken'), 0)::text AS taken, coalesce(sum(amount) FILTER (WHERE kind = 'cashGiven'), 0)::text AS given,
                           coalesce(-sum(amount) FILTER (WHERE kind = 'payGiven'), 0)::text AS paid FROM line`,
    ),
    rows<UnpaidWork>(
      db,
      sql`SELECT b.id, to_json(jc.started_at) #>> '{}' AS at, f.full_name AS farmer, round(extract(epoch FROM jc.ended_at - jc.started_at) / 60)::int AS minutes
          FROM job_card jc JOIN booking b ON b.id = jc.booking_id JOIN farmer f ON f.id = b.farmer_id
          WHERE jc.operator_id = ${id} AND jc.payout_id IS NULL AND jc.ended_at IS NOT NULL AND (jc.started_at AT TIME ZONE 'Asia/Kolkata')::date <= ${yesterday()}::date
          ORDER BY jc.started_at DESC`,
    ),
    rows<OpenWork>(
      db,
      sql`SELECT b.id, to_json(jc.started_at) #>> '{}' AS at, (jc.started_at AT TIME ZONE 'Asia/Kolkata')::date::text AS day, f.full_name AS farmer
          FROM job_card jc JOIN booking b ON b.id = jc.booking_id JOIN farmer f ON f.id = b.farmer_id
          WHERE jc.operator_id = ${id} AND jc.payout_id IS NULL AND jc.ended_at IS NULL AND (jc.started_at AT TIME ZONE 'Asia/Kolkata')::date <= ${yesterday()}::date
          ORDER BY jc.started_at`,
    ),
  ]);
  return { account: shown(account), totals: totals!, entries, work, open, upi: upiAccount() };
}

/** One side tells the other: pay is asked for, cash is asked for, or cash was given. Saying the same thing twice changes nothing. */
export async function tellAccount(tx: Tx, id: number, kind: AccountNews["kind"], user: User): Promise<void> {
  await tx.execute(sql`SELECT 1 FROM app_user WHERE id = ${id} FOR UPDATE`);
  const account = await readAccount(tx, id);
  const balance = Number(account.balance);
  if (kind === "operatorAsks" ? balance <= 0 : balance >= 0) throw new AppError(409, "PAY_CHANGED", "The amounts have changed. Check them again.");
  const amount = account.balance.replace("-", "");
  // Asking again after the operator said they gave it would hide that from the owner.
  if (account.news?.amount === amount && (account.news.kind === kind || account.news.kind === "operatorGave")) return;
  await audit(tx, user, "account.told", "app_user", id, { kind, amount });
}

/** Both sides at once: the pay is given and the farmers' cash is received, so only the difference changes hands. */
export async function settleAccount(tx: Tx, id: number, input: SettleInput, user: User): Promise<void> {
  await tx.execute(sql`SELECT 1 FROM app_user WHERE id = ${id} FOR UPDATE`);
  const held = await rows<{ id: number }>(tx, sql`SELECT fc.id FROM field_cash fc WHERE fc.collected_by = ${id} AND fc.handed_over_at IS NULL AND ${countedCash} ORDER BY fc.id FOR UPDATE`);
  const account = await readAccount(tx, id);
  if (account.working) throw new AppError(409, "STILL_WORKING", "A job from these days is not finished yet.");
  if (account.pay !== input.pay || account.cash !== input.cash) throw new AppError(409, "PAY_CHANGED", "The amounts have changed. Check them again.");
  if (Number(account.pay) === 0 && Number(account.cash) === 0) throw new AppError(409, "NOTHING_TO_SETTLE", "This account is already settled.");
  for (const payout of await rows<{ id: number }>(tx, sql`SELECT id FROM operator_payout WHERE operator_id = ${id} AND paid_at IS NULL ORDER BY id`)) await markPaid(tx, payout.id, user);
  if (account.hours > 0) {
    const [due] = await rows<{ amount: string }>(tx, sql`SELECT round(${account.hours}::numeric * ${account.wage}::numeric, 2)::text AS amount`);
    await payOperator(tx, { operatorId: id, from: account.first!, to: yesterday(), amount: due!.amount }, user);
  }
  for (const cash of held) await handOverCash(tx, cash.id, user);
  await audit(tx, user, "account.settled", "app_user", id, { pay: account.pay, cash: account.cash, balance: account.balance, method: input.method, reference: input.method === "cash" ? null : input.reference });
}
