import { BusinessView } from "@/components/BusinessView";
import { ExcelButton } from "@/components/ExcelButton";
import { requirePage } from "@/server/auth/session";
import { businessReport } from "@/server/business";
import { dieselCheck } from "@/server/business/diesel";
import { accountsWaiting } from "@/server/rates/accounts";
import { getDb } from "@/server/db";
import { periodSchema } from "@/shared/schemas/business";
import { DieselPanel } from "./DieselPanel";
import { SharePanel } from "./SharePanel";
import { ToCheck } from "./ToCheck";

export default async function BusinessPage({ searchParams }: PageProps<"/owner">) {
  const user = await requirePage(["owner"]);
  const db = getDb();
  const [report, diesel, asked] = await Promise.all([businessReport(db, periodSchema.parse((await searchParams).period)), dieselCheck(db), accountsWaiting(db, user)]);
  const machines = new Set([...diesel.machines.filter((machine) => machine.high), ...diesel.close].map((machine) => machine.code));
  return (
    <div className="grid grid-cols-1 gap-10">
      <BusinessView own report={report} path="/owner"
        toCheck={<ToCheck asked={asked} emis={report.emiOverdueCount} emiAmount={report.emiOverdueAmount} diesel={machines.size} />}
        actions={<ExcelButton href={`/api/business/export?period=${report.period}`} />} />
      <DieselPanel check={diesel} />
      <SharePanel />
    </div>
  );
}
