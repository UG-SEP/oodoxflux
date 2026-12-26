import "server-only";
import bcrypt from "bcryptjs";
import { rows, sql, type Db, type Tx } from "../db";
import { AppError } from "../errors";
import { isUniqueViolation } from "../farmers/pg-errors";
import { audit } from "../scheduling/bookings";
import { ROLES } from "@/shared/roles";
import type { Person, PersonChange, PersonInput } from "@/shared/schemas/people";
import { demoLoginOn } from "./demo";
import type { User } from "./session";

/** With one-tap logins anyone can be the owner, so nobody may lock the others out. */
function notInDemo() {
  if (demoLoginOn()) throw new AppError(403, "DEMO_LOGINS", "Logins cannot be changed while the one-tap demo logins are on.");
}

export const listPeople = (db: Db, me: number) =>
  rows<Person>(
    db,
    sql`SELECT id, full_name AS "fullName", phone, role, hourly_wage::text AS wage, is_active AS "isActive", id = ${me} AS "isMe"
        FROM app_user WHERE role::text = ANY(${sql.param([...ROLES])}::text[]) ORDER BY is_active DESC, role, full_name`,
  );

export async function addPerson(tx: Tx, input: PersonInput, user: User): Promise<{ id: number }> {
  notInDemo();
  const hash = await bcrypt.hash(input.pin, 10);
  const wage = input.role === "operator" ? input.wage! : null;
  try {
    const [made] = await tx.transaction((step) =>
      rows<{ id: number }>(step, sql`INSERT INTO app_user (full_name, phone, role, password_hash, hourly_wage) VALUES (${input.fullName}, ${input.phone}, ${input.role}::user_role, ${hash}, ${wage}::numeric) RETURNING id`),
    );
    await audit(tx, user, "person.added", "app_user", made!.id, { role: input.role });
    return made!;
  } catch (error) {
    if (isUniqueViolation(error, "app_user_phone_key")) throw phoneUsed();
    throw error;
  }
}

const phoneUsed = () => new AppError(409, "PHONE_USED", "This number already has a login.", { phone: "fieldErrors.phoneUsed" });

/** Closing a login or changing its PIN also signs that person out everywhere, at once. */
export async function changePerson(tx: Tx, id: number, input: PersonChange, user: User): Promise<void> {
  notInDemo();
  const [person] = await rows<{ role: string; is_active: boolean }>(
    tx,
    sql`SELECT role, is_active FROM app_user WHERE id = ${id} AND role::text = ANY(${sql.param([...ROLES])}::text[]) FOR UPDATE`,
  );
  if (!person) throw new AppError(404, "NOT_FOUND", "Not found.");
  if (input.change === "details") {
    // Pay is worked out when it is paid, so a new wage also counts for the hours that are not paid yet. The screen says so.
    if (person.role === "operator" && input.wage === undefined) throw new AppError(400, "CHECK_FORM", "Check the form and try again.", { wage: "people.errors.wage" });
    const wage = person.role === "operator" ? input.wage! : null;
    try {
      await tx.transaction((step) => step.execute(sql`UPDATE app_user SET full_name = ${input.fullName}, phone = ${input.phone}, hourly_wage = ${wage}::numeric WHERE id = ${id}`));
    } catch (error) {
      if (isUniqueViolation(error, "app_user_phone_key")) throw phoneUsed();
      throw error;
    }
    return audit(tx, user, "person.details", "app_user", id, { wage });
  }
  if (input.change === "pin") {
    await tx.execute(sql`UPDATE app_user SET password_hash = ${await bcrypt.hash(input.pin, 10)}, session_version = session_version + 1 WHERE id = ${id}`);
  } else {
    const open = input.change === "open";
    if (person.is_active === open) return;
    if (id === user.id) throw new AppError(409, "OWN_LOGIN", "You cannot close your own login.");
    if (!open) {
      const work = await rows(
        tx,
        sql`SELECT 1 FROM operator_schedule s JOIN booking b ON b.id = s.booking_id
            WHERE s.operator_id = ${id} AND NOT s.is_cancelled AND b.status IN ('scheduled', 'in_progress') LIMIT 1`,
      );
      if (work.length > 0) throw new AppError(409, "HAS_JOBS", "This operator still has jobs. Move them to someone else first.");
    }
    await tx.execute(sql`UPDATE app_user SET is_active = ${open}, session_version = session_version + 1 WHERE id = ${id}`);
  }
  await audit(tx, user, `person.${input.change}`, "app_user", id, {});
}
