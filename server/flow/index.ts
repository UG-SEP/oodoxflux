import "server-only";
import { range } from "../business";
import { WORK_DAY } from "../scheduling/bookings";
import { rows, sql, type Db } from "../db";
import { indiaDay } from "@/shared/dates";
import { isWaiting, type Flow, type FlowFilter, type FlowItem, type FlowLink, type FlowList, type FlowNode, type FlowTab } from "@/shared/schemas/flow";

// Every chart is made from the same kind of row: one thing, the boxes it goes through, and how much of it there is.
// The chart adds these rows up and the list behind a part shows them, so the two can never disagree.

type Fact = FlowItem & {
  /** Rows with the same key are one thing: a bill with two lines is one bill. */
  key: string;
  /** The column of the first box. */
  at: number;
  path: string[];
};
type Names = Map<string, { name: string; nameHi: string | null }>;
type Span = { from: string; to: string };
type Made = { facts: Fact[]; names?: Names; older?: Flow["older"] };

const TOP = 3;
const MOST = 5000;
const DAY = 86_400_000;
const MOST_DAYS = 1100;

/** The order of the boxes in a column, top to bottom. Services and machine types stay in the order of their ids. */
const ORDER = [
  "call", "missed_call", "whatsapp_voice", "walk_in", "group", "system_followup", "direct", "short",
  "booked", "queued", "open", "declined", "paid", "owed", "worked", "driving", "in_service", "broken", "idle",
  "billed", "to_bill", "check", "disputed", "working", "scheduled", "cancelled", "called_back", "new",
  "diesel", "pay", "repairs", "other", "left", "cash", "upi", "bank_transfer", "not_due", "late",
];

const onDay = (at: ReturnType<typeof sql>) => sql`(${at} AT TIME ZONE 'Asia/Kolkata')::date`;
const only = (column: ReturnType<typeof sql>, id: number | undefined) => (id === undefined ? sql`true` : sql`${column} = ${id}`);
const paise = (amount: string) => Math.round(Number(amount) * 100);

async function spanOf(db: Db, filter: FlowFilter): Promise<Span> {
  if (!filter.from || !filter.to) return range(db, filter.period);
  const [from, to] = [filter.from, filter.to].sort() as [string, string];
  const oldest = new Date(Date.parse(to) - MOST_DAYS * DAY).toISOString().slice(0, 10);
  return { from: from < oldest ? oldest : from, to };
}

/**
 * Every request once, and where it is now. One request can have several bookings (a group, or a field finished by a
 * second machine): it is only as far as its slowest one. Work booked without a request is there too, as "direct".
 */
async function requests(db: Db, { from, to }: Span, filter: FlowFilter): Promise<Made> {
  type Row = {
    key: string; channel: string; status: string; stage: string | null; bookingId: number | null; farmerId: number | null; title: string;
    village: string | null; villageHi: string | null; service: string | null; serviceHi: string | null; day: string;
    phone: string | null; isTool: boolean; workDay: string | null;
  };
  const found = await rows<Row>(
    db,
    sql`WITH RECURSIVE tree AS (
          SELECT id, id AS root, booking_request_id AS request FROM booking WHERE continues_booking_id IS NULL
          UNION ALL SELECT b.id, tree.root, tree.request FROM booking b JOIN tree ON b.continues_booking_id = tree.id
        ), stage AS (
          SELECT b.id, tree.root, tree.request, b.farmer_id, b.field_id, b.rental_service_id, b.queued_at,
                 CASE WHEN b.status = 'cancelled' THEN 'cancelled'
                      WHEN EXISTS (SELECT 1 FROM invoice_line il JOIN invoice i ON i.id = il.invoice_id AND NOT i.is_void
                                   LEFT JOIN tool_checkout tc ON tc.id = il.tool_checkout_id
                                   WHERE il.job_card_id = jc.id OR tc.booking_id = b.id) THEN 'billed'
                      WHEN jc.farmer_confirmed_at IS NOT NULL THEN 'to_bill'
                      WHEN jc.farmer_disputed_at IS NOT NULL THEN 'disputed'
                      WHEN jc.ended_at IS NOT NULL THEN 'check'
                      WHEN b.status = 'completed' THEN 'to_bill'
                      WHEN b.status = 'in_progress' OR jc.started_at IS NOT NULL THEN 'working'
                      ELSE b.status::text END AS stage
          FROM booking b JOIN tree ON tree.id = b.id LEFT JOIN job_card jc ON jc.booking_id = b.id
        ), slowest AS (
          SELECT DISTINCT ON (coalesce(request, -root)) *, coalesce(request, -root) AS one FROM stage
          ORDER BY coalesce(request, -root), array_position(ARRAY['queued','scheduled','working','check','disputed','to_bill','billed','cancelled'], stage), id
        ), asked AS (
          SELECT 'r' || br.id AS key, br.channel::text AS channel, br.status::text AS status, s.stage, s.id AS booking_id, coalesce(br.farmer_id, s.farmer_id, known.id) AS farmer_id,
                 br.caller_phone AS phone, s.field_id, coalesce(s.rental_service_id, br.rental_service_id) AS service_id, br.received_at AS at
          FROM booking_request br LEFT JOIN slowest s ON s.one = br.id LEFT JOIN farmer known ON known.phone = br.caller_phone
          UNION ALL
          SELECT 'b' || s.root, 'direct', 'booked', s.stage, s.id, s.farmer_id, NULL, s.field_id, s.rental_service_id, s.queued_at FROM slowest s WHERE s.request IS NULL
        )
        SELECT a.key, a.channel, a.status, a.stage, a.booking_id AS "bookingId", a.farmer_id AS "farmerId", coalesce(f.full_name, a.phone) AS title,
               v.name AS village, v.name_hi AS "villageHi", rs.name AS service, rs.name_hi AS "serviceHi", ${onDay(sql`a.at`)}::text AS day,
               coalesce(f.phone, a.phone) AS phone, coalesce(rs.is_take_home, false) AS "isTool",
               (SELECT ${onDay(sql`min(ms.starts_at)`)}::text FROM machine_schedule ms WHERE ms.booking_id = a.booking_id AND NOT ms.is_cancelled) AS "workDay"
        FROM asked a LEFT JOIN farmer f ON f.id = a.farmer_id LEFT JOIN field fi ON fi.id = a.field_id
        LEFT JOIN village v ON v.id = coalesce(fi.village_id, f.village_id) LEFT JOIN rental_service rs ON rs.id = a.service_id
        WHERE ${onDay(sql`a.at`)} BETWEEN ${from}::date AND ${to}::date AND ${only(sql`v.id`, filter.village)} AND ${only(sql`rs.id`, filter.service)}
        ORDER BY a.at DESC, a.key`,
  );
  const pathOf = ({ channel, status, stage }: Row) => {
    // Someone in the queue has no time yet, so they do not count as booked.
    if (stage === "queued") return [channel, "queued"];
    if (stage) return [channel, "booked", stage];
    if (status === "declined") return [channel, "declined"];
    return status === "booked" ? [channel, "booked"] : [channel, "open", status];
  };
  /** The page where this one is dealt with, open at this one. */
  const hrefOf = ({ status, stage, bookingId, farmerId, phone, isTool, workDay }: Row) => {
    if (stage === "billed" || stage === "to_bill") return `/office/khata/${farmerId}`;
    if (stage === "check" || stage === "disputed") return `/office/review/${bookingId}`;
    if (isTool && (stage === "queued" || stage === "scheduled")) return `/office/tools?booking=${bookingId}`;
    if (isTool && stage === "working") return "/office/tools";
    if (stage === "queued") return `/office/board?view=queue&booking=${bookingId}`;
    if (stage === "scheduled" || stage === "working") return `/office/board?booking=${bookingId}${workDay ? `&day=${workDay}` : ""}`;
    if (stage) return `/office/farmers/${farmerId}`;
    return `/office/requests?show=${status}&find=${phone}`;
  };
  return {
    facts: found.map((row) => ({
      key: row.key, at: 0, path: pathOf(row), value: 1, title: row.title, village: row.village, villageHi: row.villageHi, service: row.service, serviceHi: row.serviceHi,
      note: null, day: row.day, href: hrefOf(row), phone: row.phone,
    })),
  };
}

/** What was billed for the work of these days, and what the same days cost. The same rules as the Business page. */
async function money(db: Db, { from, to }: Span, filter: FlowFilter): Promise<Made> {
  type Row = { key: string; box: string; amount: string; title: string; village: string | null; villageHi: string | null; service: string | null; serviceHi: string | null; note: string | null; day: string; farmerId: number | null; phone: string | null };
  const within = (day: ReturnType<typeof sql>) => sql`${day} BETWEEN ${from}::date AND ${to}::date`;
  const type = only(sql`m.machine_type_id`, filter.type);
  // Pay and shared costs belong to no machine, so they are left out when one kind of machine is chosen.
  const shared = filter.type === undefined;
  const lineDay = sql`coalesce(${onDay(sql`coalesce(jc.ended_at, jc.started_at, tc.returned_at)`)}, i.issued_on)`;
  const none = sql`NULL::text AS village, NULL::text AS "villageHi", NULL::text AS service, NULL::text AS "serviceHi"`;
  const [income, costs] = await Promise.all([
    rows<Row>(
      db,
      sql`SELECT 'i' || i.id AS key, coalesce('s' || coalesce(b.rental_service_id, tool.rental_service_id), 'other_bills') AS box, il.amount::text AS amount, f.full_name AS title,
                 v.name AS village, v.name_hi AS "villageHi", rs.name AS service, rs.name_hi AS "serviceHi", i.invoice_no AS note, ${lineDay}::text AS day, f.id AS "farmerId", f.phone
          FROM invoice_line il JOIN invoice i ON i.id = il.invoice_id AND NOT i.is_void JOIN farmer f ON f.id = i.farmer_id JOIN village v ON v.id = f.village_id
          LEFT JOIN job_card jc ON jc.id = il.job_card_id LEFT JOIN booking b ON b.id = jc.booking_id LEFT JOIN machine m ON m.id = jc.machine_id
          LEFT JOIN tool_checkout tc ON tc.id = il.tool_checkout_id LEFT JOIN tool ON tool.id = tc.tool_id
          LEFT JOIN rental_service rs ON rs.id = coalesce(b.rental_service_id, tool.rental_service_id)
          WHERE ${within(lineDay)} AND ${type}`,
    ),
    rows<Row>(
      db,
      sql`SELECT 'f' || fl.id AS key, 'diesel' AS box, fl.amount::text AS amount, m.code AS title, ${none}, trim_scale(fl.litres)::text || ' L' AS note, ${onDay(sql`fl.filled_at`)}::text AS day, NULL::bigint AS "farmerId", NULL::text AS phone
          FROM fuel_log fl JOIN machine m ON m.id = fl.machine_id WHERE ${within(onDay(sql`fl.filled_at`))} AND ${type}
          UNION ALL
          SELECT 'e' || e.id, CASE e.category WHEN 'repair' THEN 'repairs' ELSE 'other' END, e.amount::text, coalesce(m.code, ''), ${none}, e.note, e.spent_on::text, NULL, NULL
          FROM expense e LEFT JOIN machine m ON m.id = e.machine_id WHERE e.category <> 'loan_emi' AND ${within(sql`e.spent_on`)} AND ${type}
          UNION ALL
          SELECT 'r' || me.id, 'repairs', cost.amount::text, m.code, ${none}, me.description, ${onDay(sql`me.reported_at`)}::text, NULL, NULL
          FROM maintenance_event me JOIN machine m ON m.id = me.machine_id
          CROSS JOIN LATERAL (SELECT me.labour_cost + coalesce(sum(-p.quantity * p.unit_cost), 0) AS amount FROM spare_part_movement p WHERE p.maintenance_event_id = me.id AND p.kind = 'used') cost
          WHERE cost.amount <> 0 AND ${within(onDay(sql`me.reported_at`))} AND ${type}
          UNION ALL
          SELECT 'p' || op.id, 'pay', op.amount::text, u.full_name, ${none}, trim_scale(op.hours)::text || ' h', ${onDay(sql`op.paid_at`)}::text, NULL, NULL
          FROM operator_payout op JOIN app_user u ON u.id = op.operator_id WHERE ${shared} AND op.amount > 0 AND ${within(onDay(sql`op.paid_at`))}`,
    ),
  ]);
  const fact = (row: Row, at: number, path: string[], href: string): Fact => ({
    key: row.key, at, path, value: paise(row.amount), title: row.title, village: row.village, villageHi: row.villageHi, service: row.service, serviceHi: row.serviceHi, note: row.note, day: row.day, href, phone: row.phone,
  });
  const facts = [
    ...income.map((row) => fact(row, 0, [row.box, "billed"], `/office/khata/${row.farmerId}`)),
    ...costs.map((row) => fact(row, 1, ["billed", row.box], row.box === "pay" ? "/owner/rates?show=pay" : row.box === "repairs" ? "/office/machines" : "/owner")),
  ];
  // Both sides must match: what is left goes out on the right, and a loss comes in on the left.
  const left = facts.reduce((sum, { at, value }) => sum + (at === 0 ? value : -value), 0);
  const rest = { key: "rest", title: "", village: null, villageHi: null, service: null, serviceHi: null, note: null, day: null, href: null, phone: null, value: Math.abs(left) };
  if (left > 0) facts.push({ ...rest, at: 1, path: ["billed", "left"] });
  if (left < 0) facts.push({ ...rest, at: 0, path: ["short", "billed"] });
  return { facts, names: await serviceNames(db) };
}

/**
 * The bills of these days, and how each rupee was paid. A payment has no bill of its own: it clears the farmer's
 * oldest bill first, as in the khata. So bills and payments are laid end to end, and where they overlap, one paid the other.
 */
async function payments(db: Db, { from, to }: Span, filter: FlowFilter): Promise<Made> {
  type Row = { phone: string; invoiceId: number; invoiceNo: string; box: string; day: string; late: boolean; farmerId: number; title: string; village: string; villageHi: string | null; service: string | null; serviceHi: string | null; amount: string; method: string | null };
  const found = await rows<Row>(
    db,
    sql`WITH line AS (
          SELECT il.id, il.amount, i.id AS invoice_id, i.invoice_no, i.issued_on, i.due_on, i.farmer_id, coalesce(b.rental_service_id, tool.rental_service_id) AS service_id,
                 sum(il.amount) OVER (PARTITION BY i.farmer_id ORDER BY i.issued_on, i.id, il.id) AS upto
          FROM invoice_line il JOIN invoice i ON i.id = il.invoice_id AND NOT i.is_void
          LEFT JOIN job_card jc ON jc.id = il.job_card_id LEFT JOIN booking b ON b.id = jc.booking_id
          LEFT JOIN tool_checkout tc ON tc.id = il.tool_checkout_id LEFT JOIN tool ON tool.id = tc.tool_id
        ), paid AS (
          SELECT farmer_id, method, amount, sum(amount) OVER (PARTITION BY farmer_id ORDER BY received_at, id) AS upto FROM payment WHERE cancelled_at IS NULL
        ), part AS (
          SELECT line.id, paid.method::text AS method, least(line.upto, paid.upto) - greatest(line.upto - line.amount, paid.upto - paid.amount) AS amount
          FROM line JOIN paid ON paid.farmer_id = line.farmer_id AND paid.upto > line.upto - line.amount AND paid.upto - paid.amount < line.upto
          UNION ALL
          SELECT line.id, NULL, least(line.upto - coalesce(sum(paid.amount), 0), line.amount)
          FROM line LEFT JOIN paid ON paid.farmer_id = line.farmer_id GROUP BY line.id, line.upto, line.amount
          HAVING line.upto > coalesce(sum(paid.amount), 0)
        )
        SELECT line.invoice_id AS "invoiceId", line.invoice_no AS "invoiceNo", coalesce('s' || line.service_id, 'other_bills') AS box, line.issued_on::text AS day,
               line.due_on < (now() AT TIME ZONE 'Asia/Kolkata')::date AS late, f.id AS "farmerId", f.full_name AS title, v.name AS village, v.name_hi AS "villageHi",
               rs.name AS service, rs.name_hi AS "serviceHi", part.amount::text AS amount, part.method, f.phone
        FROM part JOIN line ON line.id = part.id JOIN farmer f ON f.id = line.farmer_id JOIN village v ON v.id = f.village_id LEFT JOIN rental_service rs ON rs.id = line.service_id
        WHERE part.amount > 0 AND line.issued_on <= ${to}::date AND (line.issued_on >= ${from}::date OR part.method IS NULL) AND ${only(sql`v.id`, filter.village)} AND ${only(sql`rs.id`, filter.service)}`,
  );
  // Late money on bills made before these days is not in the chart, but nobody may think it is not there.
  const before = found.filter((row) => row.day < from && row.late);
  return {
    names: await serviceNames(db),
    older: before.length === 0 ? null : { value: before.reduce((sum, row) => sum + paise(row.amount), 0), farmers: new Set(before.map((row) => row.farmerId)).size },
    facts: found.filter((row) => row.day >= from).map((row) => ({
      key: String(row.invoiceId), at: 0, path: row.method ? [row.box, "paid", row.method] : [row.box, "owed", row.late ? "late" : "not_due"], value: paise(row.amount),
      title: row.title, village: row.village, villageHi: row.villageHi, service: row.service, serviceHi: row.serviceHi, note: row.invoiceNo, day: row.day, href: `/office/khata/${row.farmerId}`, phone: row.phone,
    })),
  };
}

/** Every machine's working hours, 6 am to 8 pm each day until now: at work, driving, in service, broken down or idle. In minutes. */
async function machines(db: Db, { from, to }: Span, filter: FlowFilter): Promise<Made> {
  type Row = { id: number; code: string; model: string | null; type: string; typeName: string; state: string; service: number | null; minutes: number };
  const start = sql`greatest(ms.starts_at, hours.opens)`;
  const end = sql`least(ms.ends_at, hours.closes)`;
  const arrived = sql`ms.starts_at + make_interval(mins => ms.travel_minutes::int)`;
  const minutes = (since: ReturnType<typeof sql>, until: ReturnType<typeof sql>) => sql`greatest(extract(epoch FROM ${until} - ${since}) / 60, 0)`;
  const found = await rows<Row>(
    db,
    sql`WITH hours AS (
          SELECT m.id AS machine_id, (d.day::date + ${WORK_DAY.start} * interval '1 hour') AT TIME ZONE 'Asia/Kolkata' AS opens,
                 least((d.day::date + ${WORK_DAY.end} * interval '1 hour') AT TIME ZONE 'Asia/Kolkata', now()) AS closes
          FROM machine m CROSS JOIN generate_series(greatest(${from}::date, m.purchased_on), least(${to}::date, ${indiaDay(new Date())}::date), interval '1 day') AS d(day)
          WHERE m.status <> 'retired' AND ${only(sql`m.machine_type_id`, filter.type)}
        ), open AS (
          SELECT * FROM hours WHERE closes > opens
        ), used AS (
          SELECT hours.machine_id, part.state, part.service, sum(part.minutes) AS minutes
          FROM open AS hours JOIN machine_schedule ms ON ms.machine_id = hours.machine_id AND NOT ms.is_cancelled AND ms.starts_at < hours.closes AND ms.ends_at > hours.opens
          LEFT JOIN booking b ON b.id = ms.booking_id
          CROSS JOIN LATERAL (VALUES
            ('worked', b.rental_service_id, CASE WHEN ms.kind = 'job' THEN ${minutes(sql`greatest(${start}, ${arrived})`, end)} ELSE 0 END),
            ('driving', NULL::smallint, CASE WHEN ms.kind = 'job' THEN ${minutes(start, sql`least(${end}, ${arrived})`)} ELSE 0 END),
            ('in_service', NULL, CASE WHEN ms.kind = 'service' THEN ${minutes(start, end)} ELSE 0 END),
            ('broken', NULL, CASE WHEN ms.kind = 'breakdown' THEN ${minutes(start, end)} ELSE 0 END)
          ) AS part(state, service, minutes)
          GROUP BY hours.machine_id, part.state, part.service
        ), spent AS (
          SELECT * FROM used
          UNION ALL
          SELECT open.machine_id, 'idle', NULL, sum(extract(epoch FROM open.closes - open.opens) / 60) - coalesce((SELECT sum(used.minutes) FROM used WHERE used.machine_id = open.machine_id), 0)
          FROM open GROUP BY open.machine_id
        )
        SELECT m.id, m.code, m.make_model AS model, mt.code AS type, mt.name AS "typeName", spent.state, spent.service, round(spent.minutes)::int AS minutes
        FROM spent JOIN machine m ON m.id = spent.machine_id JOIN machine_type mt ON mt.id = m.machine_type_id
        WHERE round(spent.minutes) > 0 ORDER BY m.code`,
  );
  const names = await serviceNames(db);
  for (const row of found) names.set(`type_${row.type}`, { name: row.typeName, nameHi: null });
  return {
    names,
    facts: found.map((row) => ({
      key: String(row.id), at: 0, path: [`type_${row.type}`, row.state, ...(row.service === null ? [] : [`s${row.service}`])], value: row.minutes,
      title: row.code, village: null, villageHi: null, service: null, serviceHi: null, note: row.model, day: null, href: row.state === "worked" || row.state === "driving" ? "/office/board" : row.state === "broken" ? "/office/machines#broken" : "/office/machines#service", phone: null,
    })),
  };
}

async function serviceNames(db: Db): Promise<Names> {
  const services = await rows<{ id: number; name: string; nameHi: string | null }>(db, sql`SELECT id, name, name_hi AS "nameHi" FROM rental_service`);
  return new Map(services.map(({ id, name, nameHi }) => [`s${id}`, { name, nameHi }]));
}

const MAKE: Record<FlowTab, (db: Db, span: Span, filter: FlowFilter) => Promise<Made>> = { requests, money, payments, machines };

/** One line for each thing, the largest first, then the newest. For work that waits, the oldest first. */
function itemsOf(facts: Fact[], oldest: boolean): FlowItem[] {
  const found = new Map<string, Fact>();
  for (const fact of facts) {
    const same = found.get(fact.key);
    found.set(fact.key, same ? { ...same, value: same.value + fact.value } : fact);
  }
  return [...found.values()]
    .sort((a, b) => b.value - a.value || (b.day ?? "").localeCompare(a.day ?? "") * (oldest ? -1 : 1) || a.title.localeCompare(b.title))
    .map(({ title, village, villageHi, service, serviceHi, note, day, value, href, phone }) => ({ title, village, villageHi, service, serviceHi, note, day, value, href, phone }));
}
const pairs = ({ path }: Fact) => path.slice(1).map((to, i) => `${path[i]}>${to}`);
const add = (facts: Fact[]) => facts.reduce((sum, { value }) => sum + value, 0);

export async function readFlow(db: Db, tab: FlowTab, filter: FlowFilter): Promise<Flow> {
  const span = await spanOf(db, filter);
  const { facts, names, older = null } = await MAKE[tab](db, span, filter);
  const boxes = new Map<string, { column: number; facts: Fact[] }>();
  const bands = new Map<string, Fact[]>();
  for (const fact of facts) {
    fact.path.forEach((id, i) => {
      const box = boxes.get(id) ?? { column: fact.at + i, facts: [] };
      box.facts.push(fact);
      boxes.set(id, box);
    });
    for (const pair of pairs(fact)) bands.set(pair, [...(bands.get(pair) ?? []), fact]);
  }
  const part = (id: string, list: Fact[]) => {
    const items = itemsOf(list, isWaiting(tab, id));
    return { value: add(list), count: items.length, top: items.slice(0, TOP) };
  };
  const place = (id: string) => (ORDER.includes(id) ? ORDER.indexOf(id) : -1);
  const nodes: FlowNode[] = [...boxes].map(([id, box]) => {
    // Money goes into "billed" and out again: it is counted once.
    const own = tab === "money" && id === "billed" ? box.facts.filter(({ at }) => at === 0) : box.facts;
    return { id, column: box.column, name: names?.get(id)?.name ?? null, nameHi: names?.get(id)?.nameHi ?? null, ...part(id, own) };
  });
  nodes.sort((a, b) => a.column - b.column || place(a.id) - place(b.id) || a.id.localeCompare(b.id));
  const links: FlowLink[] = [...bands].map(([pair, list]) => ({ from: pair.split(">")[0]!, to: pair.split(">")[1]!, ...part(pair, list) }));
  const worked = new Set(facts.filter(({ path }) => path.includes("worked")).map(({ title }) => title));
  const unused = tab === "machines" ? [...new Set(facts.map(({ title }) => title))].filter((code) => !worked.has(code)).sort() : [];
  return { from: span.from, to: span.to, older, unused, total: nodes.filter(({ column }) => column === 0).reduce((sum, { value }) => sum + value, 0), nodes, links };
}

/** What is behind one part of the chart. */
export async function readFlowList(db: Db, tab: FlowTab, filter: FlowFilter, wanted: string): Promise<FlowList> {
  const { facts } = await MAKE[tab](db, await spanOf(db, filter), filter);
  const hub = tab === "money" && wanted === "billed";
  const items = itemsOf(facts.filter((fact) => (wanted.includes(">") ? pairs(fact).includes(wanted) : fact.path.includes(wanted) && !(hub && fact.at !== 0))), isWaiting(tab, wanted));
  return { count: items.length, items: items.slice(0, MOST) };
}

export const flowTypes = (db: Db) => rows<{ id: number; code: string; name: string }>(db, sql`SELECT id, code, name FROM machine_type ORDER BY id`);
