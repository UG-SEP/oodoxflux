import { api, readId } from "@/server/api";
import { withTransaction } from "@/server/db";
import { removeClaim } from "@/server/rates";

export const DELETE = api<{ params: Promise<{ id: string }> }>(["owner"], async ({ user, context }) => {
  const id = await readId(context.params);
  await withTransaction((tx) => removeClaim(tx, id, user));
});
