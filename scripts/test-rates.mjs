// Checks prices, bigha size, operator pay, EMIs and subsidies.
//   npm run test:rates        with the app running on a LOCAL database. It changes data: run npm run db:reset after it.
import { base, book, check, code, farmerIn, finish, nextDay, one, operatorCookie, operators, q, send, services } from "./test-help.mjs";

const response = await fetch(`${base}/api/auth/login`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ phone: "9000000020", pin: process.env.DEMO_PIN || "1234" }) });
const owner = response.headers.getSetCookie()[0].split(";")[0];
const post = (path, body) => send("POST", path, body, owner);
const board = async () => (await send("GET", "/api/rates", undefined, owner)).data;
const day = (n) => new Date(Date.now() + 5.5 * 3_600_000 + n * 86_400_000).toISOString().slice(0, 10);
const plus = (date, n) => new Date(Date.parse(date) + n * 86_400_000).toISOString().slice(0, 10);

// ---------- Who may ----------
const routes = [["GET", "/api/rates"], ["POST", "/api/rates"], ["DELETE", "/api/rates/1"], ["POST", "/api/rates/1/stop"], ["PUT", "/api/districts/1"], ["GET", "/api/pay"], ["POST", "/api/pay"], ["POST", "/api/pay/1/paid"], ["POST", "/api/loans"], ["POST", "/api/loans/1/pay"], ["POST", "/api/claims"], ["POST", "/api/claims/1/move"], ["DELETE", "/api/loans/1"], ["DELETE", "/api/claims/1"]];
const refused = await Promise.all(routes.flatMap(([method, path]) => [undefined, operatorCookie, ""].map(async (as) => (await send(method, path, method === "GET" ? undefined : {}, as)).status)));
check("only the owner may open or change any of this", refused.every((status, i) => status === (i % 3 === 2 ? 401 : 403)), refused);

// ---------- Prices ----------
const service = services.tractor_rotavator;
const start = nextDay();
const old = await one("SELECT * FROM rate_card WHERE rental_service_id = $1 AND farmer_group_id IS NULL AND valid_to IS NULL", [service]);
const early = await book(start, "Kanadia");
const both = await Promise.all([1200, 1250].map((rate) => post("/api/rates", { serviceId: service, groupId: "", rate, from: start })));
check("of two changes at once, one is saved and one refused", both.filter((r) => r.status === 200).length === 1 && both.some((r) => code(r) === "PRICE_PLANNED"), both.map((r) => r.data));
const planned = both.find((r) => r.status === 200).data.id;
const rate = Number((await one("SELECT rate FROM rate_card WHERE id = $1", [planned])).rate);
const ended = await one("SELECT rate, valid_to::text AS until FROM rate_card WHERE id = $1", [old.id]);
check("the old price keeps its amount and ends the day before", ended.rate === old.rate && ended.until === plus(start, -1), ended);
check("a booking made before keeps its price", Number((await one("SELECT quoted_rate FROM booking WHERE id = $1", [early.data.id])).quoted_rate) === Number(old.rate));
const [before, after] = [await book(plus(start, -1), "Kanadia"), await book(start, "Kanadia")];
check("the new price starts on its day, not before", Number(before.data.rate) === Number(old.rate) && Number(after.data.rate) === rate, [before.data, after.data]);
check("a price in the past is refused", (await post("/api/rates", { serviceId: service, rate: 900, from: day(-1) })).data.error.fields.from === "rates.errors.past");
check("a wrong price is refused", (await Promise.all([0, -5, "abc", 10.123, ""].map((r) => post("/api/rates", { serviceId: service, rate: r, from: start })))).every((r) => r.status === 400));
await send("DELETE", `/api/rates/${planned}`, undefined, owner);
check("a planned price can be taken back, and the old one goes on", (await one("SELECT valid_to FROM rate_card WHERE id = $1", [old.id])).valid_to === null && Number((await book(start, "Kanadia")).data.rate) === Number(old.rate));
check("a price that has started cannot be removed", code(await send("DELETE", `/api/rates/${old.id}`, undefined, owner)) === "PRICE_STARTED");
const now = await post("/api/rates", { serviceId: service, rate: 1100, from: day(0) });
check("a price can start today", now.status === 200 && (await board()).prices.find((p) => p.id === now.data.id).state === "now");

const group = await one("SELECT id FROM farmer_group ORDER BY id LIMIT 1");
const member = { ...(await farmerIn("Rau")) };
await q("UPDATE farmer SET farmer_group_id = $1 WHERE id = $2", [group.id, member.farmerId]);
const groupPrice = await post("/api/rates", { serviceId: service, groupId: group.id, rate: 875, from: start });
check("a group price wins for its farmers only", Number((await book(start, "Rau", {}, member)).data.rate) === 875 && Number((await book(start, "Rau")).data.rate) === 1100, groupPrice.data);
await send("DELETE", `/api/rates/${groupPrice.data.id}`, undefined, owner);
const running = (await board()).prices.find((p) => p.serviceId === service && p.groupId === group.id && p.state === "now");
await post(`/api/rates/${running.id}/stop`);
const stopped = await book(plus(start, 1), "Rau", {}, member);
check("a stopped group price ends today, then the normal price is used", Number(stopped.data.rate) === 1100, [running, stopped.data]);
check("the normal price cannot be stopped", code(await post(`/api/rates/${now.data.id}/stop`)) === "PRICE_NOT_RUNNING");

// ---------- Bigha ----------
const district = (await board()).districts[0];
const acresBefore = await one("SELECT sum(area_acres) AS acres FROM field");
await send("PUT", `/api/districts/${district.id}`, { acres: 0.3125 }, owner);
check("a new bigha size is saved, and saved fields keep their acres", (await board()).districts[0].acres === "0.3125" && (await one("SELECT sum(area_acres) AS acres FROM field")).acres === acresBefore.acres);
check("a wrong bigha size is refused", (await Promise.all([0, 3, "x"].map((acres) => send("PUT", `/api/districts/${district.id}`, { acres }, owner)))).every((r) => r.status === 400));

// ---------- Pay ----------
const pay = async (from, to) => (await send("GET", `/api/pay${from ? `?from=${from}&to=${to}` : ""}`, undefined, owner)).data;
const first = await pay();
const expectedFrom = await one(
  `SELECT least(coalesce(
     (SELECT min((jc.started_at AT TIME ZONE 'Asia/Kolkata')::date)::text
      FROM job_card jc JOIN app_user u ON u.id = jc.operator_id AND u.role = 'operator'
      WHERE (jc.started_at AT TIME ZONE 'Asia/Kolkata')::date <= $1::text::date
        AND NOT EXISTS (SELECT 1 FROM operator_payout p WHERE p.operator_id = jc.operator_id
                        AND (jc.started_at AT TIME ZONE 'Asia/Kolkata')::date BETWEEN p.period_start AND p.period_end)),
     (SELECT (max(period_end) + 1)::text FROM operator_payout),
     substr($1::text, 1, 8) || '01'
   ), $1::text) AS d`,
  [day(-1)],
);
check("it starts at the earliest unpaid day (or after the last payout) and ends yesterday", first.range.to === day(-1) && first.range.from === expectedFrom.d, first.range);
const unpaid = first.payouts.find((p) => !p.paidAt);
await Promise.all([1, 2].map(() => post(`/api/pay/${unpaid.id}/paid`)));
check("a waiting payout is marked as paid, once", (await one("SELECT paid_at FROM operator_payout WHERE id = $1", [unpaid.id])).paid_at !== null && (await one("SELECT count(*)::int AS n FROM audit_log WHERE action = 'pay.paid' AND entity_id = $1", [unpaid.id])).n === 1);

// In the demo every worked day is in a payout, so free one operator's oldest month.
const open = await one("DELETE FROM operator_payout WHERE id = (SELECT id FROM operator_payout ORDER BY period_start, id LIMIT 1) RETURNING operator_id::int AS id, period_start::text AS from, period_end::text AS to");
const mine = (rows) => rows.find((r) => r.operatorId === open.id);
const row = mine((await pay(open.from, open.to)).rows);
const clock = await one(
  `SELECT round(sum(extract(epoch FROM ended_at - started_at) / 3600)::numeric, 1)::float8 AS hours, max(u.hourly_wage)::float8 AS wage FROM job_card jc JOIN app_user u ON u.id = jc.operator_id
   WHERE operator_id = $1 AND (started_at AT TIME ZONE 'Asia/Kolkata')::date BETWEEN $2 AND $3`, [open.id, open.from, open.to]);
check("pay is clock hours times the wage", row.state === "ready" && row.hours === clock.hours && Math.abs(Number(row.amount) - clock.hours * clock.wage) < 0.006, [row, clock]);
const body = { operatorId: open.id, from: open.from, to: open.to, amount: row.amount };
check("an amount the owner did not see is refused", code(await post("/api/pay", { ...body, amount: "1.00" })) === "PAY_CHANGED");
const taps = await Promise.all([1, 2, 3].map(() => post("/api/pay", body)));
check("three taps pay once", taps.filter((r) => r.status === 200).length === 1 && taps.filter((r) => code(r) === "DAYS_PAID").length === 2, taps.map((r) => r.data));
check("days that overlap are not paid again", code(await post("/api/pay", { ...body, from: plus(open.from, -1) })) === "DAYS_PAID" && mine((await pay(open.from, open.to)).rows).state === "paid");
const unfinished = await one("UPDATE job_card SET started_at = started_at - interval '1 day' WHERE id = (SELECT id FROM job_card WHERE ended_at IS NULL ORDER BY id LIMIT 1) RETURNING operator_id::int AS id, (started_at AT TIME ZONE 'Asia/Kolkata')::date::text AS day");
check("days with an unfinished job wait", code(await post("/api/pay", { operatorId: unfinished.id, from: unfinished.day, to: unfinished.day, amount: "0.00" })) === "STILL_WORKING", unfinished);
check("today is not over, so it cannot be paid", (await post("/api/pay", { ...body, from: day(0), to: day(0) })).data.error.fields?.to === "rates.errors.notOver");
check("dates the wrong way round are refused", (await send("GET", `/api/pay?from=${day(-1)}&to=${day(-5)}`, undefined, owner)).status === 400);
const idle = operators.at(-1);
check("no hours, no payout", code(await post("/api/pay", { operatorId: idle, from: "2026-01-01", to: "2026-01-02", amount: "0.00" })) === "NOTHING_TO_PAY");

// ---------- EMIs ----------
const loans = (await board()).loans;
const loan = loans.find((l) => l.machine.startsWith("TR"));
const last = await one("SELECT max(spent_on)::text AS day FROM expense WHERE machine_loan_id = $1", [loan.id]);
check("the next EMI is one month after the last one", loan.dueOn.slice(8) === last.day.slice(8) && (Date.parse(loan.dueOn) - Date.parse(last.day)) / 86_400_000 <= 31 && loan.dueOn > last.day, [loan, last]);
const emis = await Promise.all([1, 2, 3].map(() => post(`/api/loans/${loan.id}/pay`, { dueOn: loan.dueOn })));
const cost = await one("SELECT count(*)::int AS n, max(amount) AS amount, max(machine_id) AS machine FROM expense WHERE note = $1 AND machine_loan_id = $2", [`EMI due ${loan.dueOn}`, loan.id]);
check("three taps save one EMI, as a cost of its machine", emis.filter((r) => r.status === 200).length === 1 && cost.n === 1 && cost.amount === loan.emi && cost.machine !== null, [emis.map((r) => r.data), cost]);
check("then the month after is next", (await board()).loans.find((l) => l.id === loan.id).dueOn > loan.dueOn);
const machineId = (await board()).machines[1].id;
const first10 = `${day(-20).slice(0, 8)}10`;
const lastOn = `${plus(first10, 31).slice(0, 8)}10`;
const added = await post("/api/loans", { machineId, lender: "Test bank", principal: 200000, emi: 9000, firstOn: first10, lastOn });
const mineLoan = async () => (await board()).loans.find((l) => l.id === added.data.id);
check("a new loan starts with its first EMI", (await mineLoan()).dueOn === first10, await mineLoan());
await post(`/api/loans/${added.data.id}/pay`, { dueOn: first10 });
check("paid late, it still counts for its own month", (await mineLoan()).dueOn === lastOn, await mineLoan());
await post(`/api/loans/${added.data.id}/pay`, { dueOn: lastOn });
check("after the last EMI nothing is due", (await mineLoan()).dueOn === null && !(await mineLoan()).late);
// Regression (C4): paying the first EMI 3+ months late must NOT skip the missed months in between.
const oldLoan = await post("/api/loans", { machineId, lender: "Late bank", principal: 100000, emi: 5000, firstOn: "2026-01-05", lastOn: "2026-06-05" });
await post(`/api/loans/${oldLoan.data.id}/pay`, { dueOn: "2026-01-05" });
const afterLatePay = (await board()).loans.find((l) => l.id === oldLoan.data.id);
check("paying an old EMI late does not erase missed EMIs", afterLatePay?.dueOn === "2026-02-05" && afterLatePay?.late === true, afterLatePay);
check("an EMI on the 31st is refused, and so is a loan that ends before it starts", (await post("/api/loans", { machineId, lender: "Test bank", principal: 1000, emi: 100, firstOn: "2027-01-31", lastOn: "2028-01-10" })).status === 400 && (await post("/api/loans", { machineId, lender: "Test bank", principal: 1000, emi: 100, firstOn: "2027-01-10", lastOn: "2026-01-10" })).status === 400);

const wrong = await post("/api/loans", { machineId, lender: "Typed wrong", principal: 1000, emi: 100, firstOn: first10, lastOn });
const drop = (path) => send("DELETE", path, undefined, owner);
check("a loan typed by mistake can be removed", (await drop(`/api/loans/${wrong.data.id}`)).status === 200 && !(await board()).loans.some((l) => l.id === wrong.data.id) && (await drop(`/api/loans/${wrong.data.id}`)).status === 404);
check("a loan with a paid EMI stays", code(await drop(`/api/loans/${added.data.id}`)) === "LOAN_USED" && !(await mineLoan()).untouched);

// ---------- Subsidies ----------
const claim = await post("/api/claims", { machineId, scheme: "Test scheme", percent: 40, cost: 2800000 });
const claimed = async () => (await board()).claims.find((c) => c.id === claim.data.id);
check("a subsidy is 40% of the cost", (await claimed()).amount === "1120000.00" && (await claimed()).status === "draft");
const move = (to, amount) => post(`/api/claims/${claim.data.id}/move`, { to, amount });
check("a step cannot be skipped", code(await move("approved")) === "CLAIM_MOVED" && code(await move("received", 5)) === "CLAIM_MOVED");
const draft = await post("/api/claims", { machineId, scheme: "Typed wrong", percent: 40, cost: 1000 });
check("a draft claim can be removed", (await drop(`/api/claims/${draft.data.id}`)).status === 200 && !(await board()).claims.some((c) => c.id === draft.data.id));
const steps = [await move("submitted"), await move("approved"), await move("received"), await move("received", 1100000)];
check("submitted, approved, received with its amount", steps.map((r) => r.status).join() === "200,200,400,200" && (await claimed()).received === "1100000.00" && (await claimed()).receivedOn === day(0), await claimed());
check("a claim that was sent cannot be removed", code(await drop(`/api/claims/${claim.data.id}`)) === "CLAIM_MOVED");
check("a finished claim does not move again", code(await move("rejected")) === "CLAIM_MOVED");
await finish();
