import { z } from "zod";
import { ParameterInputListSchema, ParameterListSchema } from "./parameter.js";

/**
 * ConditionSchema — used by trigger filters.
 * A condition is a pair of arguments compared by an operator (equals, not_equals, etc.).
 */
export const ConditionSchema = z
  .object({
    type: z.string(), // equals, not_equals, contains, matches, etc.
    parameter: ParameterListSchema
  })
  .passthrough();

export const ConditionListSchema = z.array(ConditionSchema).optional();

export type Condition = z.infer<typeof ConditionSchema>;
export type ConditionList = z.infer<typeof ConditionListSchema>;

// Accept the earlier flat shape alongside GTM's native condition arguments.
// A complete legacy key/value pair describes the left and right operands.
const ConditionInputSchema = z.object({
  type: z.string(),
  parameter: ParameterInputListSchema,
  key: z.string().optional(),
  value: z.string().optional(),
  condition: z.string().optional()
});
export const ConditionInputListSchema = z
  .array(ConditionInputSchema)
  .optional();

export function normalizeCondition({
  key,
  value,
  condition,
  ...native
}: z.infer<typeof ConditionInputSchema>): Condition {
  if (native.parameter !== undefined) return native;
  if (key === undefined || value === undefined) {
    return { ...native, key, value, condition };
  }
  return {
    ...native,
    parameter: [
      { key: "arg0", type: "TEMPLATE", value: key },
      { key: "arg1", type: "TEMPLATE", value }
    ]
  };
}
