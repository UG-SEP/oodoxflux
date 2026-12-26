// Checks the operators' accounts: pay owed, farmers' cash held, and settling both at once.
//   npm run test:accounts     with the app running on a LOCAL database. It changes data: run npm run db:reset after it.
import { base, check, code, finish, one, operatorCookie, q, send } from "./test-help.mjs";

const response = await fetch(`${base}/api/auth/login`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ phone: "9000000020", pin: process.env.DEMO_PIN || "1234" }) });
const owner = response.headers.getSetCookie()[0].split(";")[0];
const get = async (path, as = owner) => (await send("GET", path, undefined, as)).data;
const me = Number((await one("SELECT id FROM app_user WHERE phone = '9000000030'")).id);
const account = async () => (await get("/api/accounts")).find((a) => a.id === me);
const settle = (sums) => send("POST", `/api/accounts/${me}/settle`, sums, owner);
const paise = (amount) => Math.round(Number(amount) * 100);

// ---------- Who may ----------
const routes = [["GET", "/api/accounts"], ["GET", `/api/accounts/${me}`], ["POST", `/api/accounts/${me}/settle`]];
const refused = await Promise.all(routes.flatMap(([method, path]) => [undefined, operatorCookie, ""].map(async (as) => (await send(method, path, method === "GET" ? undefined : {}, as)).status)));
check("only the owner may open or settle accounts", refused.every((status, i) => status === (i % 3 === 2 ? 401 : 403)), refused);
check("an operator sees only their own account", (await get("/api/accounts/me", operatorCookie)).account.id === me && (await send("GET", "/api/accounts/me", undefined, owner)).status === 403);

// ---------- A known start: 8 hours of unpaid work yesterday, and cash from a farmer ----------
await q("UPDATE field_cash SET handed_over_at = now(), handed_over_to = (SELECT id FROM app_user WHERE role = 'owner' LIMIT 1) WHERE collected_by = $1 AND handed_over_at IS NULL", [me]);
await q("UPDATE operator_payout SET paid_at = now() WHERE operator_id = $1 AND paid_at IS NULL", [me]);
const cards = await q("SELECT id FROM job_card WHERE operator_id = $1 AND ended_at IS NOT NULL ORDER BY started_at DESC LIMIT 1", [me]);
const before = await account();
const wage = Number(before.wage);
await q("INSERT INTO operator_payout (operator_id, period_start, period_end, hours, amount) VALUES ($1, current_date - 900, current_date - 899, 10, 1500)", [me]);
const cash = (amount) => one("INSERT INTO field_cash (job_card_id, amount, collected_by, collected_at) VALUES ($1, $2, $3, now() - interval '1 hour') RETURNING id", [cards[0].id, amount, me]);
await cash(400);
const now = await account();
check("pay is the unpaid hours times the wage, plus payouts not handed over", paise(now.pay) === Math.round(now.hours * wage * 100) + 150_000 && now.hours === before.hours, now);
check("the balance is the pay less the farmers' cash", now.cash === "400.00" && paise(now.balance) === paise(now.pay) - 40_000, now);
const held = (await get(`/api/accounts/${me}`)).open;
const unfinished = await q("SELECT booking_id::int AS id FROM job_card WHERE operator_id = $1 AND payout_id IS NULL AND ended_at IS NULL AND (started_at AT TIME ZONE 'Asia/Kolkata')::date < (now() AT TIME ZONE 'Asia/Kolkata')::date ORDER BY started_at", [me]);
check("the jobs that hold the account up are named", held.map((job) => job.id).join() === unfinished.map((job) => job.id).join() && now.working === held.length > 0, [held, unfinished]);
check("the operator sees the same numbers", JSON.stringify((await get("/api/accounts/me", operatorCookie)).account) === JSON.stringify(now));
const page = await get(`/api/accounts/${me}`);
check("the cash is in the history, with the farmer", page.entries.some((entry) => entry.kind === "cashTaken" && entry.amount === "-400.00" && entry.farmer), page.entries.slice(0, 3));
check("the jobs behind the unpaid hours add up to them", Math.abs(page.work.reduce((sum, job) => sum + job.minutes, 0) / 60 - page.account.hours) < 0.1 + page.work.length / 60, [page.work, page.account.hours]);
const adds = (p) => p.entries.every((entry, i, all) => paise(entry.after) === paise(entry.amount) + (all[i + 1] ? paise(all[i + 1].after) : 0));
check("every line adds up, and the last balance is the account's", adds(page) && paise(page.entries[0].after) === paise(page.account.balance), page);
const wrong = await one("INSERT INTO payment (farmer_id, amount, method, reference, received_by, cancelled_at, cancelled_by, cancel_reason) SELECT b.farmer_id, 50, 'cash', 'FIELD CASH ' || $2::text, $3, now(), $3, 'Typed twice' FROM job_card jc JOIN booking b ON b.id = jc.booking_id WHERE jc.id = $1 RETURNING id", [cards[0].id, (await cash(50)).id, me]);
check("cash that was cancelled as a mistake is not counted", wrong && (await account()).cash === "400.00");

// ---------- Asking for pay ----------
const waiting = async (as = owner) => (await get("/api/accounts/waiting", as))?.count;
const waitingBefore = await waiting();
const mine = (path) => send("POST", `/api/accounts/me/${path}`, undefined, operatorCookie);
check("an operator with pay due asks for it, and the owner sees it", (await mine("ask")).status === 200 && (await account()).news?.kind === "operatorAsks" && (await account()).news.amount === (await account()).balance, await account());
check("the owner's menu counts the request", (await waiting()) === waitingBefore + 1, [waitingBefore, await waiting()]);
check("staff and visitors cannot read that count", (await send("GET", "/api/accounts/waiting")).status === 403 && (await send("GET", "/api/accounts/waiting", undefined, "")).status === 401);
await mine("ask");
check("asking twice is one request", Number((await one("SELECT count(*) AS n FROM audit_log WHERE action = 'account.told' AND entity_id = $1", [me])).n) === 1);
check("cash that is not owed cannot be asked for or given", code(await mine("gave")) === "PAY_CHANGED" && code(await send("POST", `/api/accounts/${me}/ask`, undefined, owner)) === "PAY_CHANGED");
check("only the owner asks an operator for cash", (await send("POST", `/api/accounts/${me}/ask`, undefined, operatorCookie)).status === 403 && (await send("POST", "/api/accounts/me/ask", undefined, owner)).status === 403);

// ---------- Settling ----------
if (now.working) {
  check("an unfinished job stops it", code(await settle({ pay: now.pay, cash: now.cash })) === "STILL_WORKING");
  await q("UPDATE job_card SET operator_id = (SELECT id FROM app_user WHERE role = 'operator' AND id <> $1 LIMIT 1) WHERE operator_id = $1 AND ended_at IS NULL", [me]);
}
check("sums that have changed are refused", code(await settle({ pay: now.pay, cash: "0.00" })) === "PAY_CHANGED" && (await account()).cash === "400.00");
check("a wrong operator is refused", (await send("POST", "/api/accounts/99999999/settle", { pay: "0", cash: "0" }, owner)).status === 404);
const paidBefore = paise((await one("SELECT coalesce(sum(amount), 0) AS sum FROM operator_payout WHERE operator_id = $1 AND paid_at IS NOT NULL", [me])).sum);
const sums = await account();
const byUpi = { pay: sums.pay, cash: sums.cash, method: "upi", reference: "upi 4412 3098" };
const noReference = await settle({ ...byUpi, reference: "" });
check("UPI or a bank transfer needs its reference number", noReference.status === 400 && (await settle({ ...byUpi, method: "bank_transfer", reference: "12" })).status === 400 && paise((await account()).pay) === paise(sums.pay), noReference);
check("a made-up way to pay is refused", (await settle({ ...byUpi, method: "gold" })).status === 400);
const both = await Promise.all([settle(byUpi), settle(byUpi)]);
check("of two taps at once, one settles", both.filter((r) => r.status === 200).length === 1 && both.some((r) => r.status === 409), both.map((r) => r.data));
const after = await account();
check("the request is answered", after.news === null, after);
check("nothing is owed on either side", paise(after.pay) === 0 && paise(after.cash) === 0 && after.hours === 0, after);
check("the pay is recorded once", paise((await one("SELECT coalesce(sum(amount), 0) AS sum FROM operator_payout WHERE operator_id = $1 AND paid_at IS NOT NULL", [me])).sum) === paidBefore + paise(sums.pay));
check("the office has the cash", Number((await one("SELECT count(*) AS n FROM field_cash fc WHERE collected_by = $1 AND handed_over_at IS NULL AND amount = 400", [me])).n) === 0);
const paidLine = async (as, path) => (await get(path, as)).entries.find((entry) => entry.kind === "payGiven");
const [ownerLine, theirLine] = [await paidLine(owner, `/api/accounts/${me}`), await paidLine(operatorCookie, "/api/accounts/me")];
check("both ledgers show how it was paid, with the reference", [ownerLine, theirLine].every((line) => line.how?.method === "upi" && line.how.reference === "UPI44123098"), ownerLine);
check("a settled account cannot be settled again", code(await settle({ pay: "0.00", cash: "0.00" })) === "NOTHING_TO_SETTLE");

// ---------- More cash than pay ----------
await cash(900);
const owes = await account();
check("an operator with more cash than pay owes the difference", owes.balance === "-900.00", owes);
check("an operator who owes money cannot ask for pay", code(await mine("ask")) === "PAY_CHANGED");
check("the owner asks for it, and the operator sees it", (await send("POST", `/api/accounts/${me}/ask`, undefined, owner)).status === 200 && (await get("/api/accounts/me", operatorCookie)).account.news.kind === "officeAsks");
check("their menu counts what the office asked for", (await waiting(operatorCookie)) === 1);
check("the operator says they gave it, but only the owner settles it", (await mine("gave")).status === 200 && (await account()).news.kind === "operatorGave" && (await account()).balance === "-900.00");
check("what they said waits for the owner", (await waiting()) === waitingBefore + 1);
await send("POST", `/api/accounts/${me}/ask`, undefined, owner);
check("asking again does not hide what they said", (await account()).news.kind === "operatorGave");
check("answered, it leaves the operator's count", (await waiting(operatorCookie)) === 0);
check("their payment is received", (await settle({ pay: owes.pay, cash: owes.cash })).status === 200 && paise((await account()).balance) === 0);
const history = (await get("/api/accounts/me", operatorCookie)).entries.map((entry) => entry.kind);
check("cash and pay are all in the history", ["payEarned", "cashTaken", "cashGiven", "payGiven"].every((kind) => history.includes(kind)), history);
const end = await get("/api/accounts/me", operatorCookie);
check("the ledger ends at zero", adds(end) && paise(end.entries[0].after) === 0 && end.totals.taken === end.totals.given, [end.totals, end.entries.slice(0, 4)]);
await finish();
