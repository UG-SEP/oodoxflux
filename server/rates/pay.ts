import "server-only";
import { rows, sql, type Db, type Tx } from "../db";
import { AppError } from "../errors";
import { audit, type Actor } from "../scheduling/bookings";
import { indiaDay } from "@/shared/dates";
import { toPaise } from "@/shared/money";
import type { PayBoard, PayInput, PayRange, PayRow, Payout } from "@/shared/schemas/rates";

// ASSUMPTION: pay uses clock hours, from start to finish, so an operator is also paid while the machine is stuck.
// A job counts on the India day it started. Each job is paid once: the database links it to its payout when that is saved,
// so work that arrives after payday goes on the next one.

const yesterday = () => indiaDay(Date.now() - 86_400_000);

/** Hours are rounded once, and the amount is those hours times the wage, so anyone can check it by hand.
 *  Pay is by the clock. The meter hours and stuck minutes are shown beside it. */
const payRows = (range: PayRange, only?: number) => sql`
  SELECT u.id AS "operatorId", u.full_name AS name, u.hourly_wage::text AS wage, round(w.hours, 1)::float8 AS hours,
         round(w.meter_hours, 1)::float8 AS "meterHours", w.stuck_minutes AS "stuckMinutes", round(round(w.hours, 1) * u.hourly_wage, 2)::text AS amount,
         CASE WHEN w.working THEN 'working' WHEN w.all_paid THEN 'paid' ELSE 'ready' END AS state,
         (SELECT min((late.started_at AT TIME ZONE 'Asia/Kolkata')::date)::text FROM job_card late
          WHERE late.operator_id = u.id AND late.payout_id IS NULL AND (late.started_at AT TIME ZONE 'Asia/Kolkata')::date <= ${yesterday()}::date) AS "firstUnpaid"
  FROM app_user u JOIN (
    -- Only what is not paid yet. Once everything is paid, the hours that were.
    SELECT operator_id, bool_or(ended_at IS NULL) AS working, bool_and(payout_id IS NOT NULL) AS all_paid,
           coalesce(sum(extract(epoch FROM ended_at - started_at) / 3600) FILTER (WHERE payout_id IS NULL),
                    sum(extract(epoch FROM ended_at - started_at) / 3600), 0)::numeric AS hours,
           -- Of the same jobs, only to compare. Pay is by the clock.
           coalesce(sum(hour_meter_end - hour_meter_start) FILTER (WHERE payout_id IS NULL), sum(hour_meter_end - hour_meter_start), 0)::numeric AS meter_hours,
           coalesce(sum(downtime_minutes) FILTER (WHERE payout_id IS NULL), sum(downtime_minutes), 0)::int AS stuck_minutes
    FROM job_card WHERE (started_at AT TIME ZONE 'Asia/Kolkata')::date BETWEEN ${range.from}::date AND ${range.to}::date GROUP BY operator_id
  ) w ON w.operator_id = u.id
  WHERE u.role = 'operator' ${only === undefined ? sql`` : sql`AND u.id = ${only}`}
  ORDER BY u.full_name`;

/** Without dates, prefer the earliest unpaid window across ready operators (without letting an already-paid range trap another). */
async function defaultRange(db: Db): Promise<PayRange> {
  const to = yesterday();
  const [unpaid] = await rows<{ first_unpaid: string | null }>(
    db,
    sql`SELECT min((jc.started_at AT TIME ZONE 'Asia/Kolkata')::date)::text AS first_unpaid
        FROM job_card jc
        JOIN app_user u ON u.id = jc.operator_id AND u.role = 'operator'
        WHERE (jc.started_at AT TIME ZONE 'Asia/Kolkata')::date <= ${to}::date
          AND jc.payout_id IS NULL`,
  );
  let from = unpaid?.first_unpaid;
  if (!from) {
    const [last] = await rows<{ next: string | null }>(db, sql`SELECT (max(period_end) + 1)::text AS next FROM operator_payout`);
    from = last?.next ?? `${to.slice(0, 8)}01`;
  }
  return { from: from < to ? from : to, to };
}

export async function payBoard(db: Db, chosen: PayRange | null): Promise<PayBoard> {
  const range = chosen ?? (await defaultRange(db));
  return {
    range,
    rows: await rows<PayRow>(db, payRows(range)),
    // Everything still to be paid, then the latest ones.
    payouts: await rows<Payout>(
      db,
      sql`SELECT p.id, p.operator_id AS "operatorId", u.full_name AS name, p.period_start::text AS "from", p.period_end::text AS "to", p.hours::float8 AS hours, p.amount::text, to_json(p.paid_at) #>> '{}' AS "paidAt"
          FROM operator_payout p JOIN app_user u ON u.id = p.operator_id
          WHERE p.paid_at IS NULL OR p.id IN (SELECT id FROM operator_payout WHERE paid_at IS NOT NULL ORDER BY paid_at DESC, id DESC LIMIT 10)
          ORDER BY p.paid_at DESC NULLS FIRST, u.full_name`,
    ),
  };
}

export async function payOperator(tx: Tx, input: PayInput, actor: Actor): Promise<{ id: number }> {
  if ((await rows(tx, sql`SELECT 1 FROM app_user WHERE id = ${input.operatorId} AND role = 'operator' FOR UPDATE`)).length === 0) throw new AppError(404, "NOT_FOUND", "Not found.");
  // More work may still be done today, and it would never be paid.
  if (input.to > yesterday()) throw new AppError(400, "CHECK_FORM", "Check the form and try again.", { to: "rates.errors.notOver" });
  const [row] = await rows<PayRow>(tx, payRows(input, input.operatorId));
  if (row?.state === "paid") throw new AppError(409, "DAYS_PAID", "Some of these days are already in a payout.");
  if (row?.state === "working") throw new AppError(409, "STILL_WORKING", "A job from these days is not finished yet.");
  if (!row || row.hours <= 0) throw new AppError(409, "NOTHING_TO_PAY", "There are no hours to pay for these days.");
  if (toPaise(row.amount) !== toPaise(input.amount)) throw new AppError(409, "PAY_CHANGED", "The hours have changed. Check the new amount.");
  const [payout] = await rows<{ id: number }>(
    tx,
    sql`INSERT INTO operator_payout (operator_id, period_start, period_end, hours, amount, paid_at)
        VALUES (${input.operatorId}, ${input.from}, ${input.to}, ${row.hours}, ${row.amount}, now()) RETURNING id`,
  );
  await audit(tx, actor, "pay.paid", "operator_payout", payout!.id, { ...input, hours: row.hours });
  return payout!;
}

/** For a payout that was worked out earlier and not handed over yet. A second tap changes nothing. */
export async function markPaid(tx: Tx, id: number, actor: Actor): Promise<void> {
  const [payout] = await rows<{ paid: boolean }>(tx, sql`SELECT paid_at IS NOT NULL AS paid FROM operator_payout WHERE id = ${id} FOR UPDATE`);
  if (!payout) throw new AppError(404, "NOT_FOUND", "Not found.");
  if (payout.paid) return;
  await tx.execute(sql`UPDATE operator_payout SET paid_at = now() WHERE id = ${id}`);
  await audit(tx, actor, "pay.paid", "operator_payout", id, {});
}
