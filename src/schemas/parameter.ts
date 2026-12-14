import { z } from "zod";

/**
 * Shared ParameterSchema — used by tags, triggers, and variables.
 * GTM parameters are key/value pairs with optional type hints.
 * Real exports may use 'list' instead of 'value' for complex types (LIST, MAP, etc.).
 */
export const ParameterSchema = z
  .object({
    key: z.string(),
    type: z.string().optional(),
    value: z.any().optional(),
    list: z.array(z.any()).optional()
  })
  .passthrough();

export const ParameterListSchema: z.ZodOptional<
  z.ZodArray<typeof ParameterSchema>
> = z.array(ParameterSchema).optional();

export type Parameter = z.infer<typeof ParameterSchema>;
export type ParameterList = z.infer<typeof ParameterListSchema>;

// GTM requires keys at the top level and for map entries. List items
// can omit them, including items which contain maps or other lists.
const ParameterInputFields = z.object({
  key: z.string().optional(),
  type: z.string().optional(),
  value: z
    .union([
      z.string(),
      z.number(),
      z.boolean(),
      z.object({ field: z.string() }).passthrough(),
      z.array(z.unknown())
    ])
    .optional(),
  isWeakReference: z.boolean().optional()
});

type ParameterInput = z.infer<typeof ParameterInputFields> & {
  list?: ParameterInput[];
  map?: (ParameterInput & { key: string })[];
};

const NestedParameterInputSchema: z.ZodType<ParameterInput> = z.lazy(
  () => ParameterInputSchema
);
const NestedMapEntrySchema: z.ZodType<ParameterInput & { key: string }> =
  z.lazy(() => KeyedParameterInputSchema);
const ParameterInputSchema = ParameterInputFields.extend({
  list: z.array(NestedParameterInputSchema).optional(),
  map: z.array(NestedMapEntrySchema).optional()
});
const KeyedParameterInputSchema = ParameterInputSchema.extend({
  key: z.string()
});

export const ParameterInputListSchema = z
  .array(KeyedParameterInputSchema)
  .optional();
