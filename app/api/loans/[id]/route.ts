import { api, readId } from "@/server/api";
import { withTransaction } from "@/server/db";
import { removeLoan } from "@/server/rates";

export const DELETE = api<{ params: Promise<{ id: string }> }>(["owner"], async ({ user, context }) => {
  const id = await readId(context.params);
  await withTransaction((tx) => removeLoan(tx, id, user));
});
