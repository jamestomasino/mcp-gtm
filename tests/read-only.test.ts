import { describe, expect, it } from "vitest";
import { getToolCapability } from "../src/tools/capabilities";

describe("Tool capabilities", () => {
  it("fails closed for unclassified tools, even with a familiar prefix", () => {
    expect(() => getToolCapability("gtm_list_unclassified")).toThrow(
      "No tool capability declared"
    );
  });

  it("allows the session to select an input file in read-only mode", () => {
    const load = getToolCapability("gtm_load_container");
    expect(load.availableInReadOnly).toBe(true);
    expect(load.annotations.readOnlyHint).toBe(false);
  });
});
