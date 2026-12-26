// Checks that mistakes can be put right: a wrong payment, a wrong start reading, work that arrives after payday.
//   npm run test:corrections with the app running on a LOCAL database. It adds rows: run npm run db:reset after it.
import { createHmac } from "node:crypto";
import { base, book, check, code, farmerIn, finish, machine, nextDay, one, operatorCookie, q, send, services, slot } from "./test-help.mjs";

const cents = (value) => Math.round(Number(value) * 100);
const owner = (await send("POST", "/api/auth/login", { phone: "9000000020", pin: process.env.DEMO_PIN || "1234" }, "")).headers.getSetCookie()[0].split(";")[0];

// ---------- A wrong payment ----------
{
  const farmer = Number((await one("SELECT farmer_id AS id FROM farmer_balance WHERE balance_due > 1000 ORDER BY farmer_id LIMIT 1")).id);
  const khata = async () => (await send("GET", `/api/khata/${farmer}`)).data;
  const report = async () => (await send("GET", "/api/business?period=today", undefined, owner)).data;
  const [before, money] = [await khata(), await report()];
  const paid = await send("POST", "/api/payments", { farmerId: farmer, amount: "50000", method: "cash", key: crypto.randomUUID() });
  check("a payment typed with an extra zero is saved", paid.status === 200 && cents((await khata()).farmer.due) === cents(before.farmer.due) - 5_000_000, paid.data);
  const owed = async () => (await send("GET", "/api/flow/payments?from=2026-01-01&to=2026-12-31")).data.nodes?.find((n) => n.id === "owed")?.value;
  const owedPaid = await owed();
  const cancel = (reason, as) => send("POST", `/api/payments/${paid.data.id}/cancel`, { reason }, as);
  check("cancelling it needs a reason", (await cancel("")).status === 400);
  check("an operator cannot cancel it", (await cancel("typed wrong", operatorCookie)).status === 403);
  check("nobody can without signing in", (await cancel("typed wrong", "")).status === 401);
  const taps = await Promise.all([1, 2, 3].map(() => cancel("typed 50000 for 5000")));
  const after = await khata();
  check("staff cancel it, once", taps.every((r) => r.status === 200) && (await q("SELECT 1 FROM audit_log WHERE action = 'payment.cancelled' AND entity_id = $1", [paid.data.id])).length === 1, taps.map((r) => r.data));
  const owedAfter = await owed();
  check("the Flow page counts it as owed again", owedPaid > 0 && owedAfter > owedPaid, { owedPaid, owedAfter });
  check("the farmer owes the money again", cents(after.farmer.due) === cents(before.farmer.due) && cents(after.farmer.paid) === cents(before.farmer.paid), after.farmer);
  check("the bills are paid as before", JSON.stringify(after.invoices.map((bill) => bill.paid)) === JSON.stringify(before.invoices.map((bill) => bill.paid)));
  const { v } = await one("SELECT link_version AS v FROM farmer WHERE id = $1", [farmer]);
  const token = `${farmer}-${v}-${createHmac("sha256", process.env.SESSION_SECRET).update(`farmer-link:${farmer}:${v}`).digest("base64url").slice(0, 22)}`;
  const own = (await send("GET", `/api/f/${token}`, undefined, "")).data.invoices.map((bill) => [bill.id, cents(bill.totalAmount), cents(bill.paid)]);
  check("the farmer sees the same amount paid on each bill as the office", own.length > 0 && JSON.stringify(own) === JSON.stringify(after.invoices.filter((bill) => bill.voidReason === null).slice(0, 20).map((bill) => [bill.id, cents(bill.total), cents(bill.paid)])), own);
  check("it stays in the list with its reason", after.payments.find((p) => p.id === paid.data.id)?.cancelReason === "typed 50000 for 5000", after.payments[0]);
  if (money) check("the owner's money received does not count it", cents((await report()).received) === cents(money.received), money.received);
  check("a payment that does not exist is not found", (await send("POST", "/api/payments/99999999/cancel", { reason: "wrong" })).status === 404);
}

// ---------- A wrong start reading, and cash typed wrong ----------
const act = (id, what, body = {}, more = {}) =>
  fetch(`${base}/api/jobs/${id}/${what}`, {
    method: "POST", headers: { cookie: operatorCookie, "Content-Type": body instanceof Uint8Array ? "image/jpeg" : "application/json", ...more }, body: body instanceof Uint8Array ? body : JSON.stringify(body),
  }).then(async (r) => ({ status: r.status, data: await r.json().catch(() => null) }));
const photo = (n) => Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 74, 70, 73, 70, 0, 1, n, n, n, 77, 0xff, 0xd9]);
const me = Number((await one("SELECT id FROM app_user WHERE phone = '9000000030'")).id);
await q("UPDATE job_card SET started_at = least(started_at, now() - interval '1 hour'), ended_at = now(), hour_meter_end = hour_meter_start WHERE ended_at IS NULL");
const tractor = await machine("TR-04");
const newJob = async () => {
  const booked = await book(nextDay(), "Rau");
  const day = (await one("SELECT preferred_date::text AS day FROM booking WHERE id = $1", [booked.data.id])).day;
  const set = await send("POST", `/api/bookings/${booked.data.id}/reschedule`, slot(day, 9, 3, { machineIds: [tractor], operatorId: me }));
  if (set.status !== 200) throw new Error(`Could not book a job: ${JSON.stringify([booked.data, set.data])}`);
  return booked.data.id;
};
const meter = async () => (await one("SELECT engine_hours::float8 AS h FROM machine WHERE id = $1", [tractor])).h;
const planned = async () => (await one("SELECT machine_planned_engine_hours($1)::float8 AS h", [tractor])).h;
{
  const [real, plannedBefore] = [await meter(), await planned()];
  const id = await newJob();
  check("a job that waits uses up service hours", (await planned()) > plannedBefore, [plannedBefore, await planned()]);
  check("a start reading typed 81 hours too high is taken", (await act(id, "start", { hourMeterStart: real + 81 })).status === 200);
  await act(id, "photos", photo(1));
  const end = { hourMeterEnd: real + 1.5, acres: 2 };
  check("the true end reading is then refused", code(await act(id, "finish", end)) === "METER_ORDER");
  const staff = await send("POST", `/api/jobs/${id}/start-meter`, { hourMeterStart: real });
  check("only the operator reads the meter", staff.status === 403, staff.data);
  check("a reading below the machine's last job is refused", ["METER_ALREADY_USED", "METER_START"].includes(code(await act(id, "start-meter", { hourMeterStart: real - 60 }))));
  const fixed = await act(id, "start-meter", { hourMeterStart: real });
  check("the operator puts the start right", fixed.status === 200 && Number(fixed.data.hourMeterStart) === real, fixed.data);
  check("the log keeps both readings", Boolean(await one("SELECT 1 FROM audit_log WHERE action = 'job.start_corrected' AND entity_id = $1", [id])));
  const done = await act(id, "finish", end);
  check("the job can be finished with the true reading", done.status === 200, done.data);
  check("the machine's meter is right", (await meter()) === real + 1.5, await meter());
  check("a finished job uses up no more service hours", (await planned()) === plannedBefore, [plannedBefore, await planned()]);
  check("it is too late to change the start", code(await act(id, "start-meter", { hourMeterStart: real })) === "JOB_FINISHED");

  const HOUR = 3600;
  const key = crypto.randomUUID();
  await act(id, "cash", { amount: "900", key }, { "x-done-ago": String(48 * HOUR) });
  const cash = await one("SELECT extract(epoch FROM now() - fc.collected_at)::float8 / 3600 AS cash, extract(epoch FROM now() - p.received_at)::float8 / 3600 AS paid, p.id::int AS id FROM field_cash fc JOIN payment p ON p.reference = 'FIELD CASH ' || fc.id ORDER BY fc.id DESC LIMIT 1");
  check("cash sent two days late keeps its own day", Math.abs(cash.cash - 48) < 0.1 && Math.abs(cash.paid - 48) < 0.1, cash);
  await act(id, "fuel", { litres: 7, amount: 640, hourMeter: real + 1 }, { "x-done-ago": String(30 * HOUR) });
  const fuel = await one("SELECT extract(epoch FROM now() - filled_at)::float8 / 3600 AS ago FROM fuel_log ORDER BY id DESC LIMIT 1");
  check("so does diesel", Math.abs(fuel.ago - 30) < 0.1, fuel);
  const list = async () => (await send("GET", "/api/khata")).data.cash.length;
  const withOperators = await list();
  await send("POST", `/api/payments/${cash.id}/cancel`, { reason: "typed 900 for 90" });
  check("cancelled field cash is no longer with the operator", (await list()) === withOperators - 1, withOperators);
}

// ---------- Work that arrives after payday ----------
{
  await q("DELETE FROM operator_payout WHERE operator_id = $1", [me]);
  const day = (n) => new Date(Date.now() + (5.5 + n * 24) * 3_600_000).toISOString().slice(0, 10);
  const pay = async (from, to) => (await send("GET", `/api/pay?from=${from}&to=${to}`, undefined, owner)).data.rows.find((row) => Number(row.operatorId) === me);
  const save = (row, from, to) => send("POST", "/api/pay", { operatorId: me, from, to, amount: row.amount }, owner);
  const [from, to] = [day(-9), day(-1)];
  const finishedJob = async (startAgo, endAgo, n) => {
    const [id, start] = [await newJob(), await meter()];
    await act(id, "start", { hourMeterStart: start }, { "x-done-ago": String(startAgo * 3600) });
    await act(id, "photos", photo(n));
    const done = await act(id, "finish", { hourMeterEnd: start + 2, acres: 2 }, { "x-done-ago": String(endAgo * 3600) });
    if (done.status !== 200) throw new Error(JSON.stringify(done.data));
    return id;
  };
  // Earlier work of this test would sit between the late jobs.
  await q("ALTER TABLE job_card DISABLE TRIGGER USER");
  await q("UPDATE job_card SET started_at = started_at - interval '40 days', ended_at = ended_at - interval '40 days' WHERE machine_id = $1 OR operator_id = $2", [tractor, me]);
  await q("ALTER TABLE job_card ENABLE TRIGGER USER");
  await finishedJob(150, 146, 2);
  const first = await pay(from, to);
  check("work sent 6 days late keeps its hours", first?.state === "ready" && Math.abs(first.hours - 4) < 0.11, first);
  check("the owner pays it", (await save(first, from, to)).status === 200);
  check("those days are then paid", (await pay(from, to)).state === "paid" && code(await save(first, from, to)) === "DAYS_PAID");
  await finishedJob(100, 97, 3);
  const late = await pay(from, to);
  check("a job from those days that arrives later is still to pay, alone", late.state === "ready" && Math.abs(late.hours - 3) < 0.11, late);
  const board = (await send("GET", "/api/pay", undefined, owner)).data;
  check("the pay page finds it without being asked", board.range.from <= day(-4), board.range);
  const taps = await Promise.all([1, 2, 3].map(() => save(late, from, to)));
  check("it is paid once", taps.filter((r) => r.status === 200).length === 1 && taps.filter((r) => code(r) === "DAYS_PAID").length === 2, taps.map((r) => r.data));
}

// ---------- Bills and seasons ----------
check("the bill message is there in both languages", (await q("SELECT 1 FROM message_template WHERE code = 'bill_ready'")).length === 2);
{
  const may = `${new Date().getFullYear() + 1}-05-10`;
  const booked = await Promise.all([book(may, "Rau"), book(`${may.slice(0, 4)}-06-10`, "Rau"), book(`${may.slice(0, 4)}-05-11`, "Mhow")]);
  check("bookings go on after the last season", booked.every((r) => r.status === 200), booked.map((r) => r.data));
  const seasons = await q("SELECT s.name FROM booking b JOIN season s ON s.id = b.season_id WHERE b.id = ANY($1::bigint[]) ORDER BY b.preferred_date", [booked.map((r) => r.data.id)]);
  check("each in its own season", seasons.map((s) => s.name.split(" ")[0]).join() === "Zaid,Zaid,Kharif", seasons);
  check("a year far ahead is still refused", (await book("2039-07-01", "Rau")).status === 400);
}
// ---------- Fair queue and free times ----------
{
  const [service] = await q("SELECT id FROM rental_service WHERE code = 'tractor_rotavator'");
  const staffId = (await one("SELECT id FROM app_user WHERE phone = '9000000021'")).id;
  const group = await one("SELECT fg.id, fg.village_id FROM farmer_group fg LIMIT 1");
  const asked = (await one("INSERT INTO booking_request (channel, caller_phone, farmer_group_id, rental_service_id, received_at) VALUES ('group', '9812345678', $1, $2, now() - interval '3 days') RETURNING id, received_at", [group.id, service.id]));
  const [first, second] = [await farmerIn("Rau"), await farmerIn("Rau")];
  const booked = await send("POST", `/api/groups/${group.id}/book`, {
    serviceId: service.id, preferredDate: nextDay(), rows: [first, second].map((one) => ({ farmerId: one.farmerId, fieldId: one.fieldId, crop: "wheat", estimatedQuantity: 2 })),
  });
  const kept = await q("SELECT queued_at FROM booking WHERE id = ANY($1::bigint[])", [(booked.data.bookings ?? []).map((b) => b.bookingId)]);
  check("families keep the place of the sarpanch's call", kept.length === 2 && kept.every((b) => +b.queued_at === +asked.received_at), [booked.data, kept]);
  check("and that request is done", (await one("SELECT status FROM booking_request WHERE id = $1", [asked.id])).status === "booked");

  const id = kept.length ? booked.data.bookings[0].bookingId : 0;
  const planned = async () => (await send("POST", "/api/queue/plan/preview", {})).data?.rows?.find((row) => row.bookingId === id);
  // The plan only looks 10 days ahead.
  await q("UPDATE booking SET preferred_date = current_date + 3 WHERE id = $1", [id]);
  const offered = await planned();
  if (offered?.job) {
    const { id: replan } = await one("INSERT INTO replan (cause, starts_at, ends_at, created_by) VALUES ('rain', now() - interval '2 days', now() - interval '1 day', $1) RETURNING id", [staffId]);
    await q("INSERT INTO replan_item (replan_id, booking_id, old_starts_at, new_starts_at, result, answer, answered_at) VALUES ($1, $2, now(), $3, 'moved', 'another_time', now())", [replan, id, offered.job.startsAt]);
    const again = await planned();
    check("a time the farmer refused is not offered again", !again.job || Math.abs(Date.parse(again.job.startsAt) - Date.parse(offered.job.startsAt)) >= 3 * 3_600_000, [offered.job, again.job]);
  } else check("the plan finds a time to refuse", false, offered);
  await q("UPDATE booking SET estimated_quantity = 20 WHERE id = $1", [id]);
  const long = await planned();
  check("the plan says when the work is longer than a day", long?.fullHours === 20 && long.hours === 12, long);
}
{
  await q("UPDATE job_card SET started_at = least(started_at, now() - interval '1 hour'), ended_at = now(), hour_meter_end = hour_meter_start WHERE ended_at IS NULL");
  const id = await newJob();
  // The job was booked from 5 hours ago to 2 hours ago, and is still running.
  await q("UPDATE machine_schedule SET starts_at = now() - interval '5 hours', ends_at = now() - interval '2 hours', travel_minutes = 10 WHERE booking_id = $1", [id]);
  await q("UPDATE operator_schedule SET starts_at = now() - interval '5 hours', ends_at = now() - interval '2 hours' WHERE booking_id = $1", [id]);
  await act(id, "start", { hourMeterStart: await meter() });
  const village = (await one("SELECT id FROM village WHERE name = 'Rau'")).id;
  const look = async () => (await send("GET", `/api/availability?serviceId=${services.tractor_rotavator}&villageId=${village}&startsAt=${encodeURIComponent(new Date(Date.now() + 20 * 60_000).toISOString())}&hours=1`)).data;
  const names = (found) => found.operators.map((o) => Number(o.operatorId));
  check("a job that runs late keeps its operator busy", !names(await look()).includes(me), await look());
}

// ---------- EMIs ----------
{
  const day = (n) => new Date(Date.now() + 5.5 * 3_600_000 + n * 86_400_000).toISOString().slice(0, 10);
  const firstOn = `${day(0).slice(0, 7)}-05`;
  const added = await send("POST", "/api/loans", { machineId: tractor, lender: "Test bank", principal: "100000", emi: "5000", firstOn, lastOn: day(900) }, owner);
  await q("UPDATE machine_loan SET starts_on = (starts_on - interval '4 months')::date, first_tracked_due_on = (first_tracked_due_on - interval '4 months')::date WHERE id = $1", [added.data.id]);
  await q("UPDATE audit_log SET at = at - interval '4 months' WHERE action = 'loan.added' AND entity_id = $1", [added.data.id]);
  const due = async () => (await send("GET", "/api/rates", undefined, owner)).data.loans.find((loan) => loan.id === added.data.id)?.dueOn;
  const start = await due();
  await send("POST", `/api/loans/${added.data.id}/pay`, { dueOn: start }, owner);
  const months = (a, b) => (Number(b.slice(0, 4)) - Number(a.slice(0, 4))) * 12 + Number(b.slice(5, 7)) - Number(a.slice(5, 7));
  check("a first EMI paid late does not skip the ones after it", months(firstOn, start) === -4 && months(start, await due()) === 1, [firstOn, start, await due()]);
}

// ---------- Logins ----------
{
  const signIn = async (phone, pin) => {
    const r = await send("POST", "/api/auth/login", { phone, pin }, "");
    return r.status === 200 ? r.headers.getSetCookie()[0].split(";")[0] : null;
  };
  const person = { fullName: "Test Person", phone: "9777700001", role: "operator", pin: "482913", wage: "95" };
  const add = (body, as = owner) => send("POST", "/api/people", body, as);
  check("staff cannot see or add logins", (await send("POST", "/api/people", person)).status === 403 && (await send("GET", "/api/people")).status === 403);
  check("a four digit PIN is refused", (await add({ ...person, pin: "1234" })).data.error.fields.pin === "people.errors.pin");
  check("an operator needs a wage", Boolean((await add({ ...person, wage: undefined })).data.error.fields.wage));
  const made = await add(person);
  check("the owner adds an operator", made.status === 200, made.data);
  check("the same number cannot have two logins", code(await add(person)) === "PHONE_USED");
  const change = (id, body, as = owner) => send("POST", `/api/people/${id}`, body, as);
  const details = { change: "details", fullName: "Test Person Two", phone: "9777700009", wage: "110.50" };
  check("staff cannot change a person", (await send("POST", `/api/people/${made.data.id}`, details)).status === 403);
  check("an operator cannot be left without a wage, or take a number in use", Boolean((await change(made.data.id, { ...details, wage: undefined })).data.error.fields.wage) && code(await change(made.data.id, { ...details, phone: "9000000021" })) === "PHONE_USED");
  await change(made.data.id, details);
  const changed = (await send("GET", "/api/people", undefined, owner)).data.find((one) => one.id === made.data.id);
  check("a name, number and wage can be corrected", changed.fullName === details.fullName && changed.phone === details.phone && Number(changed.wage) === 110.5 && changed.role === "operator", changed);
  await change(made.data.id, { ...details, fullName: person.fullName, phone: person.phone });
  const cookie = await signIn(person.phone, person.pin);
  const works = async (as) => (await send("GET", `/api/jobs?date=${nextDay()}`, undefined, as)).status;
  check("they can sign in", cookie !== null && (await works(cookie)) === 200);
  check("a new PIN signs them out and replaces the old one", (await change(made.data.id, { change: "pin", pin: "592837" })).status === 200 && (await works(cookie)) === 401 && (await signIn(person.phone, person.pin)) === null);
  const again = await signIn(person.phone, "592837");
  check("closing the login stops it at once", (await change(made.data.id, { change: "close" })).status === 200 && (await works(again)) === 401 && (await signIn(person.phone, "592837")) === null);
  check("it can be opened again", (await change(made.data.id, { change: "open" })).status === 200 && (await signIn(person.phone, "592837")) !== null);
  const list = (await send("GET", "/api/people", undefined, owner)).data;
  check("the owner cannot close their own login", code(await change(list.find((p) => p.isMe).id, { change: "close" })) === "OWN_LOGIN");
  check("an operator with jobs cannot be closed", code(await change(me, { change: "close" })) === "HAS_JOBS");
  check("the list has no PINs", !JSON.stringify(list).includes("$2"));
}

// ---------- Long lists ----------
{
  for (let i = 0; i < 8; i++) await send("POST", "/api/requests", { channel: "missed_call", callerPhone: `98${String(Date.now()).slice(-6)}${10 + i}` });
  const page = async (n, size = 3) => (await send("GET", `/api/requests?status=new&page=${n}&pageSize=${size}`)).data;
  const whole = await page(1, 100);
  const parts = [];
  for (let n = 1; n <= Math.ceil(whole.total / 3); n++) parts.push(...(await page(n)).items);
  const ids = (list) => list.map((r) => r.id).join();
  check("the pages of the requests hold every request once, in the same order", whole.total >= 8 && whole.total <= 100 && ids(parts) === ids(whole.items), [whole.total, ids(parts), ids(whole.items)]);
  const past = await page(999);
  check("a page past the end gives the last page", past.page === Math.ceil(whole.total / 3) && past.items.length > 0 && past.items.at(-1).id === whole.items.at(-1).id, past.page);
}

// ---------- Words ----------
{
  const { readFileSync } = await import("node:fs");
  const words = ["hi", "en"].map((l) => JSON.parse(readFileSync(new URL(`../locales/${l}.json`, import.meta.url), "utf8")));
  const has = (key) => words.every((all) => typeof key.split(".").reduce((at, part) => at?.[part], all) === "string");
  const bad = await Promise.all([
    send("POST", "/api/farmers", {}), send("POST", "/api/requests", {}), send("POST", "/api/rain", {}), send("POST", "/api/groups", {}), send("POST", "/api/bookings", {}),
    send("POST", "/api/requests", { channel: "call", callerPhone: "12" }), book("2020-01-01", "Rau"), send("POST", "/api/people", {}, owner),
  ]);
  const wrong = bad.flatMap((r) => Object.values(r.data?.error?.fields ?? {})).filter((text) => !has(text));
  check("every message beside an input is there in Hindi and English", bad.every((r) => r.status === 400) && wrong.length === 0, [bad.map((r) => r.status), wrong]);
}
await finish();
