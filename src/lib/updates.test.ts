import { describe, expect, it } from "vitest";
import type { UpdateStatus } from "@/ipc/bindings/UpdateStatus";
import { updateDetail, updateHeadline } from "./updates";

const status = (patch: Partial<UpdateStatus>): UpdateStatus => ({
  current: "0.1.0",
  latest: "0.1.0",
  available: false,
  checkedAt: 1_800_000_000,
  ...patch,
});
const when = (seconds: number) => `at ${seconds}`;

describe("update check wording", () => {
  it("claims nothing before the first check", () => {
    const never = status({ latest: null, checkedAt: null });
    expect(updateHeadline(never)).toBe("You have version 0.1.0");
    expect(updateDetail(never, when)).toBe("Not checked yet.");
  });

  it("says so when there is nothing newer", () => {
    expect(updateHeadline(status({}))).toBe("You have the latest version, 0.1.0");
    expect(updateDetail(status({}), when)).toBe("Last checked at 1800000000.");
  });

  it("names both versions when there is", () => {
    const newer = status({ latest: "0.2.0", available: true });
    expect(updateHeadline(newer)).toBe("vihpluh 0.2.0 is available");
    expect(updateDetail(newer, when)).toBe("You have 0.1.0. Last checked at 1800000000.");
  });

  it("has a readable date without a formatter", () => {
    expect(updateDetail(status({}))).toMatch(/^Last checked .*20\d\d.*\.$/);
  });
});
