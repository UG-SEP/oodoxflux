import { z } from "zod";
import { ROLES, type Role } from "../roles";
import { phoneSchema } from "./auth";

const fullName = z.string({ error: "people.errors.name" }).trim().min(2, { error: "people.errors.name" }).max(100, { error: "people.errors.name" });
/** Rupees an hour, for operators. */
const wage = z.string().trim().regex(/^\d{1,5}(\.\d{1,2})?$/, { error: "people.errors.wage" }).optional();
/** New PINs are longer than the demo ones: four digits are quick to guess. */
const pin = z.string({ error: "people.errors.pin" }).regex(/^\d{6,12}$/, { error: "people.errors.pin" });

export const personSchema = z
  .object({
    fullName,
    phone: phoneSchema,
    role: z.enum(ROLES, { error: "people.errors.role" }),
    pin,
    wage,
  })
  .refine((person) => person.role !== "operator" || person.wage !== undefined, { error: "people.errors.wage", path: ["wage"] });
export type PersonInput = z.infer<typeof personSchema>;

export const personChangeSchema = z.discriminatedUnion("change", [
  z.object({ change: z.literal("close") }),
  z.object({ change: z.literal("open") }),
  z.object({ change: z.literal("pin"), pin }),
  z.object({ change: z.literal("details"), fullName, phone: phoneSchema, wage }),
]);
export type PersonChange = z.infer<typeof personChangeSchema>;

export type Person = { id: number; fullName: string; phone: string; role: Role; wage: string | null; isActive: boolean; isMe: boolean };
