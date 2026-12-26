import "server-only";
import { rows, sql, type Db } from "../db";
import { indiaDay } from "@/shared/dates";
import { fromPaise, toPaise } from "@/shared/money";
import type { BusinessReport, MachineMoney, Period } from "@/shared/schemas/business";

// Income is what was billed, on the day the work was done. Money received is a different number: farmers often pay months later.
// A deposit is never income. Costs of one machine are on that machine; pay and shared costs are on their own lines.

/** From the first day of the period to today, on India days. A week starts on Monday. */
export async function range(db: Db, period: Period): Promise<{ from: string; to: string; season: string | null }> {
  const to = indiaDay(new Date());
  if (period === "today") return { from: to, to, season: null };
  if (period === "week") {
    const weekday = (new Date(`${to}T00:00:00Z`).getUTCDay() + 6) % 7;
    return { from: new Date(Date.parse(`${to}T00:00:00Z`) - weekday * 86_400_000).toISOString().slice(0, 10), to, season: null };
  }
  const [season] = await rows<{ name: string; from: string }>(
    db,
    sql`SELECT name, starts_on::text AS from FROM season WHERE starts_on <= ${to}::date ORDER BY starts_on DESC LIMIT 1`,
  );
  return { from: season?.from ?? `${to.slice(0, 4)}-01-01`, to, season: season?.name ?? null };
}

/** Rupees added in exact BigInt paise, so nothing is lost to floating-point math. */
const add = (amounts: string[]) => fromPaise(amounts.reduce((sum, amount) => sum + toPaise(amount), BigInt(0)));

export async function businessReport(db: Db, period: Period): Promise<BusinessReport> {
  const { from, to, season } = await range(db, period);
  const today = indiaDay(new Date());
  const within = (at: ReturnType<typeof sql>) => sql`(${at} AT TIME ZONE 'Asia/Kolkata')::date BETWEEN ${from}::date AND ${to}::date`;
  // Separate operating costs (diesel, repairs including expense.category='repair', other) from financing (loan_emi),
  // and compute daysWorked / idle strictly from completed job_card activity.
  const machines = await rows<MachineMoney>(
    db,
    sql`WITH worked AS (
          SELECT jc.machine_id,
                 count(DISTINCT (jc.ended_at AT TIME ZONE 'Asia/Kolkata')::date)::int AS days_worked,
                 coalesce(sum(jc.hour_meter_end - jc.hour_meter_start), 0)::float8 AS meter_hours,
                 count(*)::int AS jobs
          FROM job_card jc
          WHERE jc.ended_at IS NOT NULL AND ${within(sql`jc.ended_at`)}
          GROUP BY jc.machine_id
        ),
        exp AS (
          SELECT e.machine_id,
                 coalesce(sum(e.amount) FILTER (WHERE e.category = 'repair'), 0)::text AS exp_repairs,
                 coalesce(sum(e.amount) FILTER (WHERE e.category = 'loan_emi'), 0)::text AS exp_emi,
                 coalesce(sum(e.amount) FILTER (WHERE e.category NOT IN ('repair', 'loan_emi')), 0)::text AS exp_other
          FROM expense e
          WHERE e.machine_id IS NOT NULL AND e.spent_on BETWEEN ${from}::date AND ${to}::date
          GROUP BY e.machine_id
        ),
        maint AS (
          SELECT me.machine_id,
                 coalesce(sum(me.labour_cost), 0)
                   + coalesce((SELECT sum(abs(spm.quantity) * spm.unit_cost) FROM spare_part_movement spm WHERE spm.maintenance_event_id = me.id AND spm.kind = 'used'), 0) AS cost
          FROM maintenance_event me
          WHERE ${within(sql`me.reported_at`)}
          GROUP BY me.id, me.machine_id
        ),
        maint_sum AS (
          SELECT machine_id, coalesce(sum(cost), 0)::text AS repair_cost FROM maint GROUP BY machine_id
        )
        SELECT p.code, mt.name AS type, m.status, NOT mt.has_engine AS pulled,
               p.income::text,
               p.diesel_cost::text AS diesel,
               (coalesce(ms.repair_cost::numeric, 0) + coalesce(ex.exp_repairs::numeric, 0))::text AS repairs,
               coalesce(ex.exp_emi, '0.00') AS emi,
               coalesce(ex.exp_other, '0.00') AS other,
               (p.income - p.diesel_cost - coalesce(ms.repair_cost::numeric, 0) - coalesce(ex.exp_repairs::numeric, 0) - coalesce(ex.exp_other::numeric, 0))::text AS left,
               coalesce(w.days_worked, 0)::int AS "daysWorked",
               coalesce(w.meter_hours, 0)::float8 AS hours,
               coalesce(w.jobs, 0)::int AS jobs,
               -- On a job that is not finished: it did not sit idle, but the job counts only when it is done.
               EXISTS (SELECT 1 FROM job_card open_job WHERE open_job.machine_id = m.id AND open_job.ended_at IS NULL AND ${within(sql`open_job.started_at`)}) AS working
        FROM machine_profit_between(${from}::date, ${to}::date) p
        JOIN machine m ON m.id = p.machine_id
        JOIN machine_type mt ON mt.id = m.machine_type_id
        LEFT JOIN worked w ON w.machine_id = m.id
        LEFT JOIN exp ex ON ex.machine_id = m.id
        LEFT JOIN maint_sum ms ON ms.machine_id = m.id
        WHERE m.status <> 'retired' OR p.income <> 0 OR p.profit <> 0
        ORDER BY p.income DESC, coalesce(w.meter_hours, 0) DESC, p.code`,
  );
  const [money] = await rows<{ tools: string; other: string; received: string; pay: string; shared: string; emiOverdueCount: number; emiOverdueAmount: string }>(
    db,
    sql`SELECT (SELECT coalesce(sum(il.amount), 0) FROM invoice_line il JOIN invoice i ON i.id = il.invoice_id AND NOT i.is_void
                JOIN tool_checkout tc ON tc.id = il.tool_checkout_id WHERE ${within(sql`tc.returned_at`)})::text AS tools,
               (SELECT coalesce(sum(il.amount), 0) FROM invoice_line il JOIN invoice i ON i.id = il.invoice_id AND NOT i.is_void
                WHERE il.tool_checkout_id IS NULL AND il.job_card_id IS NULL AND i.issued_on BETWEEN ${from}::date AND ${to}::date)::text AS other,
               (SELECT coalesce(sum(amount), 0) FROM payment WHERE cancelled_at IS NULL AND ${within(sql`received_at`)})::text AS received,
               (SELECT coalesce(sum(amount), 0) FROM operator_payout WHERE ${within(sql`paid_at`)})::text AS pay,
               (SELECT coalesce(sum(amount), 0) FROM expense WHERE machine_id IS NULL AND category <> 'loan_emi' AND spent_on BETWEEN ${from}::date AND ${to}::date)::text AS shared,
               (SELECT count(*)::int FROM machine_loan l
                  CROSS JOIN LATERAL generate_series(l.first_tracked_due_on::timestamp, least(l.ends_on, ${today}::date - 1)::timestamp, interval '1 month') gs
                  WHERE NOT EXISTS (SELECT 1 FROM expense e WHERE e.machine_loan_id = l.id AND e.category = 'loan_emi' AND e.emi_due_on = gs::date)) AS "emiOverdueCount",
               (SELECT coalesce(sum(l.emi_amount), 0)::text FROM machine_loan l
                  CROSS JOIN LATERAL generate_series(l.first_tracked_due_on::timestamp, least(l.ends_on, ${today}::date - 1)::timestamp, interval '1 month') gs
                  WHERE NOT EXISTS (SELECT 1 FROM expense e WHERE e.machine_loan_id = l.id AND e.category = 'loan_emi' AND e.emi_due_on = gs::date)) AS "emiOverdueAmount"`,
  );
  const villages = await rows<BusinessReport["owed"]["villages"][number]>(
    db,
    sql`SELECT d.village_name AS name, v.name_hi AS "nameHi", d.farmers_owing::int AS farmers, d.amount_owed::text AS amount
        FROM dues_by_village d JOIN village v ON v.id = d.village_id WHERE d.amount_owed > 0 ORDER BY d.amount_owed DESC, d.village_name`,
  );
  const machineIncome = add(machines.map((machine) => machine.income));
  const machineCost = add(machines.flatMap((machine) => [machine.diesel, machine.repairs, machine.other]));
  const emiCost = add(machines.map((machine) => machine.emi));
  const income = add([machineIncome, money!.tools, money!.other]);
  const cost = add([machineCost, money!.pay, money!.shared]);
  return {
    period, from, to, season,
    days: Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000) + 1,
    income, machineIncome, toolIncome: money!.tools, otherIncome: money!.other,
    cost, machineCost, operatorPay: money!.pay, otherCost: money!.shared,
    emiCost,
    emiOverdueCount: money!.emiOverdueCount,
    emiOverdueAmount: money!.emiOverdueAmount,
    left: fromPaise(toPaise(income) - toPaise(cost)), received: money!.received,
    machines,
    owed: { total: add(villages.map((village) => village.amount)), farmers: villages.reduce((sum, village) => sum + village.farmers, 0), villages },
  };
}
