import "server-only";
import { rows, sql, type Db, type Tx } from "../db";
import { AppError } from "../errors";
import { audit, type Actor } from "../scheduling/bookings";
import { indiaDay } from "@/shared/dates";
import type { Claim, ClaimInput, ClaimStatus, Loan, LoanInput, MoveClaim, Price, PriceInput, RatesBoard } from "@/shared/schemas/rates";

// A booking copies its price when it is made, so nothing here changes an old booking or bill.

const notFound = () => new AppError(404, "NOT_FOUND", "Not found.");
const badForm = (field: string, key: string) => new AppError(400, "CHECK_FORM", "Check the form and try again.", { [field]: key });
const today = () => indiaDay(new Date());

/**
 * The next unpaid EMI month, anchored strictly on `machine_loan.first_tracked_due_on` and matched
 * against `expense.emi_due_on`, so late payments never shift the schedule or erase missed months.
 */
const loanRows = (only?: number) => sql`
  SELECT l.id, m.code AS machine, l.machine_id AS "machineId", l.lender, l.principal::text,
         l.emi_amount::text AS emi, l.ends_on::text AS "lastOn",
         next_emi.due::text AS "dueOn",
         coalesce(next_emi.due < ${today()}::date, false) AS late,
         NOT EXISTS (SELECT 1 FROM expense paid WHERE paid.machine_loan_id = l.id) AS untouched
  FROM machine_loan l
  JOIN machine m ON m.id = l.machine_id
  LEFT JOIN LATERAL (
    SELECT gs::date AS due
    FROM generate_series(l.first_tracked_due_on::timestamp, l.ends_on::timestamp, interval '1 month') gs
    WHERE NOT EXISTS (
      SELECT 1 FROM expense e
      WHERE e.machine_loan_id = l.id AND e.category = 'loan_emi' AND e.emi_due_on = gs::date
    )
    ORDER BY gs
    LIMIT 1
  ) next_emi ON true
  ${only === undefined ? sql`` : sql`WHERE l.id = ${only}`}
  ORDER BY next_emi.due IS NULL, next_emi.due, l.id`;

export async function ratesBoard(db: Db): Promise<RatesBoard> {
  const day = today();
  return {
    today: day,
    services: await rows(db, sql`SELECT id, name, name_hi AS "nameHi", billing_unit AS unit FROM rental_service ORDER BY id`),
    prices: await rows<Price>(
      db,
      sql`SELECT rc.id, rc.rental_service_id AS "serviceId", rc.farmer_group_id AS "groupId", g.name AS "group", rc.rate::text, rc.valid_from::text AS "from", rc.valid_to::text AS "to",
                 CASE WHEN rc.valid_from > ${day}::date THEN 'planned' WHEN rc.valid_to < ${day}::date THEN 'past' ELSE 'now' END AS state
          FROM rate_card rc LEFT JOIN farmer_group g ON g.id = rc.farmer_group_id ORDER BY g.name NULLS FIRST, rc.valid_from DESC`,
    ),
    groups: await rows(db, sql`SELECT id, name FROM farmer_group ORDER BY name`),
    districts: await rows(db, sql`SELECT id, name, trim_scale(acres_per_bigha)::text AS acres FROM district ORDER BY name`),
    loans: await rows<Loan>(db, loanRows()),
    claims: await rows<Claim>(
      db,
      sql`SELECT c.id, m.code AS machine, c.scheme_name AS scheme, trim_scale(c.subsidy_percent)::text AS percent, c.eligible_cost::text AS cost, c.claim_amount::text AS amount, c.status,
                 c.submitted_on::text AS "submittedOn", c.approved_on::text AS "approvedOn", c.received_on::text AS "receivedOn", c.received_amount::text AS received,
                 c.rejected_on::text AS "rejectedOn", c.rejection_reason AS "rejectionReason"
          FROM subsidy_claim c JOIN machine m ON m.id = c.machine_id ORDER BY c.status IN ('received', 'rejected'), c.id`,
    ),
    machines: await rows(db, sql`SELECT m.id, m.code FROM machine m WHERE m.status <> 'retired' ORDER BY m.machine_type_id, m.code`),
  };
}

// ---------- Prices ----------
const sameList = (serviceId: number, groupId: number | null) => sql`rental_service_id = ${serviceId} AND farmer_group_id IS NOT DISTINCT FROM ${groupId}::int`;

/** Two changes to one service's prices run one after the other. */
async function lockService(tx: Tx, id: number) {
  if ((await rows(tx, sql`SELECT 1 FROM rental_service WHERE id = ${id} FOR UPDATE`)).length === 0) throw notFound();
}

/** Ends the price before it and starts the new one. The old amount is never changed. */
export async function setPrice(tx: Tx, input: PriceInput, actor: Actor): Promise<{ id: number }> {
  await lockService(tx, input.serviceId);
  if (input.from < today()) throw badForm("from", "rates.errors.past");
  if (input.groupId !== null && (await rows(tx, sql`SELECT 1 FROM farmer_group WHERE id = ${input.groupId}`)).length === 0) throw notFound();
  const later = await rows(tx, sql`SELECT 1 FROM rate_card WHERE ${sameList(input.serviceId, input.groupId)} AND valid_from >= ${input.from}::date`);
  if (later.length > 0) throw new AppError(409, "PRICE_PLANNED", "A price already starts on that day or later. Remove it, or choose a later day.", { from: "rates.errors.planned" });
  await tx.execute(sql`UPDATE rate_card SET valid_to = ${input.from}::date - 1
    WHERE ${sameList(input.serviceId, input.groupId)} AND (valid_to IS NULL OR valid_to >= ${input.from}::date)`);
  const [price] = await rows<{ id: number }>(
    tx,
    sql`INSERT INTO rate_card (rental_service_id, farmer_group_id, rate, valid_from) VALUES (${input.serviceId}, ${input.groupId}, ${input.rate}, ${input.from}) RETURNING id`,
  );
  await audit(tx, actor, "price.set", "rate_card", price!.id, input);
  return price!;
}

async function lockPrice(tx: Tx, id: number) {
  const find = () => rows<{ service: number; group: number | null; from: string; to: string | null }>(
    tx,
    sql`SELECT rental_service_id AS service, farmer_group_id AS group, valid_from::text AS from, valid_to::text AS to FROM rate_card WHERE id = ${id}`,
  );
  const [seen] = await find();
  if (!seen) throw notFound();
  await lockService(tx, seen.service);
  const [price] = await find();
  if (!price) throw notFound();
  return price;
}

/** Takes back a price that has not started. The one before it goes on. */
export async function removePlannedPrice(tx: Tx, id: number, actor: Actor): Promise<void> {
  const price = await lockPrice(tx, id);
  if (price.from <= today()) throw new AppError(409, "PRICE_STARTED", "This price has already started. Set a new price instead.");
  await tx.execute(sql`DELETE FROM rate_card WHERE id = ${id}`);
  await tx.execute(sql`UPDATE rate_card SET valid_to = NULL WHERE ${sameList(price.service, price.group)} AND valid_to = ${price.from}::date - 1`);
  await audit(tx, actor, "price.removed", "rate_card", id, price);
}

/** Today is the group's last day at its own price. After that it pays the normal one. */
export async function stopGroupPrice(tx: Tx, id: number, actor: Actor): Promise<void> {
  const price = await lockPrice(tx, id);
  if (price.group === null || price.from > today() || price.to !== null) throw new AppError(409, "PRICE_NOT_RUNNING", "Only a group price that is running now can be stopped.");
  await tx.execute(sql`UPDATE rate_card SET valid_to = ${today()}::date WHERE id = ${id}`);
  await audit(tx, actor, "price.stopped", "rate_card", id, price);
}

/** Only fields measured from now on use it. A field keeps the acres it was saved with. */
export async function setBigha(tx: Tx, districtId: number, acres: number, actor: Actor): Promise<void> {
  const [old] = await rows<{ acres: string }>(tx, sql`SELECT acres_per_bigha::text AS acres FROM district WHERE id = ${districtId} FOR UPDATE`);
  if (!old) throw notFound();
  await tx.execute(sql`UPDATE district SET acres_per_bigha = ${acres} WHERE id = ${districtId}`);
  await audit(tx, actor, "district.bigha", "district", districtId, { from: old.acres, to: acres });
}

// ---------- EMIs and subsidies ----------
async function checkMachine(tx: Tx, id: number) {
  if ((await rows(tx, sql`SELECT 1 FROM machine WHERE id = ${id} AND status <> 'retired'`)).length === 0) throw notFound();
}

export async function addLoan(tx: Tx, input: LoanInput, actor: Actor): Promise<{ id: number }> {
  await checkMachine(tx, input.machineId);
  const [loan] = await rows<{ id: number }>(
    tx,
    sql`INSERT INTO machine_loan (machine_id, lender, principal, emi_amount, emi_day, starts_on, ends_on, first_tracked_due_on)
        VALUES (${input.machineId}, ${input.lender}, ${input.principal}, ${input.emi}, ${Number(input.firstOn.slice(8))}, ${input.firstOn}, ${input.lastOn}, ${input.firstOn}) RETURNING id`,
  );
  await audit(tx, actor, "loan.added", "machine_loan", loan!.id, input);
  return loan!;
}

/** For a loan typed by mistake. Once an EMI is saved it stays, because that money is in the books. */
export async function removeLoan(tx: Tx, id: number, actor: Actor): Promise<void> {
  const [loan] = await rows(tx, sql`SELECT machine_id, lender, principal::text, emi_amount::text FROM machine_loan WHERE id = ${id} FOR UPDATE`);
  if (!loan) throw notFound();
  if ((await rows(tx, sql`SELECT 1 FROM expense WHERE machine_loan_id = ${id} LIMIT 1`)).length > 0) throw new AppError(409, "LOAN_USED", "An EMI of this loan is already saved, so it cannot be removed.");
  await tx.execute(sql`DELETE FROM machine_loan WHERE id = ${id}`);
  await audit(tx, actor, "loan.removed", "machine_loan", id, loan);
}

/** Saves the EMI as a cost of its machine, paid today, tagged with its exact due month. */
export async function payEmi(tx: Tx, id: number, dueOn: string, actor: Actor): Promise<void> {
  if ((await rows(tx, sql`SELECT 1 FROM machine_loan WHERE id = ${id} FOR UPDATE`)).length === 0) throw notFound();
  const [loan] = await rows<Loan & { machineId: number }>(tx, loanRows(id));
  if (loan!.dueOn !== dueOn) throw new AppError(409, "EMI_PAID", "This EMI is already saved as paid.");
  await tx.execute(sql`INSERT INTO expense (machine_id, machine_loan_id, category, amount, spent_on, emi_due_on, note, recorded_by)
    VALUES (${loan!.machineId}, ${id}, 'loan_emi', ${loan!.emi}, ${today()}, ${dueOn}::date, ${`EMI due ${dueOn}`}, ${actor.id})`);
  await audit(tx, actor, "loan.emi_paid", "machine_loan", id, { dueOn, amount: loan!.emi });
}

export async function addClaim(tx: Tx, input: ClaimInput, actor: Actor): Promise<{ id: number }> {
  await checkMachine(tx, input.machineId);
  const [claim] = await rows<{ id: number }>(
    tx,
    sql`INSERT INTO subsidy_claim (machine_id, scheme_name, subsidy_percent, eligible_cost) VALUES (${input.machineId}, ${input.scheme}, ${input.percent}, ${input.cost}) RETURNING id`,
  );
  await audit(tx, actor, "claim.added", "subsidy_claim", claim!.id, input);
  return claim!;
}

/** Only a draft can go. After that the claim is with the department, and it is rejected instead. */
export async function removeClaim(tx: Tx, id: number, actor: Actor): Promise<void> {
  const [claim] = await rows<{ status: ClaimStatus }>(tx, sql`SELECT status, machine_id, scheme_name, eligible_cost::text FROM subsidy_claim WHERE id = ${id} FOR UPDATE`);
  if (!claim) throw notFound();
  if (claim.status !== "draft") throw new AppError(409, "CLAIM_MOVED", "This claim is not at that step. Refresh and check.");
  await tx.execute(sql`DELETE FROM subsidy_claim WHERE id = ${id}`);
  await audit(tx, actor, "claim.removed", "subsidy_claim", id, claim);
}

/** What a claim must be before each step. */
const BEFORE: Record<MoveClaim["to"], ClaimStatus[]> = { submitted: ["draft"], approved: ["submitted"], received: ["approved"], rejected: ["submitted", "approved"] };

export async function moveClaim(tx: Tx, id: number, input: MoveClaim, actor: Actor): Promise<void> {
  const [claim] = await rows<{ status: ClaimStatus }>(tx, sql`SELECT status FROM subsidy_claim WHERE id = ${id} FOR UPDATE`);
  if (!claim) throw notFound();
  if (!BEFORE[input.to].includes(claim.status)) throw new AppError(409, "CLAIM_MOVED", "This claim is not at that step. Refresh and check.");
  const step = {
    submitted: sql`submitted_on = ${today()}`,
    approved: sql`approved_on = ${today()}`,
    received: sql`received_on = ${today()}, received_amount = ${input.to === "received" ? input.amount : null}`,
    rejected: sql`approved_on = NULL, rejected_on = ${today()}, rejection_reason = ${input.to === "rejected" ? (input.reason ?? null) : null}`,
  }[input.to];
  await tx.execute(sql`UPDATE subsidy_claim SET status = ${input.to}, ${step} WHERE id = ${id}`);
  await audit(tx, actor, `claim.${input.to}`, "subsidy_claim", id, input);
}
