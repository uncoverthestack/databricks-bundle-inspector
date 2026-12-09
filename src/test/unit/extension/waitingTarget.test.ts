import { describe, expect, it } from "@jest/globals";
import { WAITING_VALUE, waitingTargetLabel } from "../../../webview/lib/waitingTarget.js";

const base = {
  inspectedTargetMode: "probe",
  requestedTarget: "ambiguous",
  signIn: null,
  fallbackMessage: null,
  profileChoice: null,
};

describe("waitingTargetLabel (#969)", () => {
  it("names the target while the sign-in banner waits", () => {
    expect(waitingTargetLabel({ ...base, signIn: { target: "ambiguous" } })).toBe("ambiguous · needs sign-in");
  });

  it("names the target while the 'Couldn't check' note shows", () => {
    expect(waitingTargetLabel({ ...base, fallbackMessage: "host is not reachable" })).toBe("ambiguous · couldn't check");
  });

  it("is empty when nothing waits, so the dropdown is unchanged", () => {
    expect(waitingTargetLabel(base)).toBeNull();
    expect(waitingTargetLabel({ ...base, requestedTarget: undefined, fallbackMessage: "x" })).toBeNull();
  });

  it("is empty on the preview that was asked for and on a real target", () => {
    expect(waitingTargetLabel({ ...base, inspectedTargetMode: "target", signIn: { target: "dev" } })).toBeNull();
    expect(waitingTargetLabel({ ...base, inspectedTargetMode: null, fallbackMessage: "x" })).toBeNull();
  });

  it("leaves several matching profiles to their own note", () => {
    expect(waitingTargetLabel({ ...base, fallbackMessage: "x", profileChoice: { profiles: [] } })).toBeNull();
  });

  it("the sign-in banner wins over the note", () => {
    expect(waitingTargetLabel({ ...base, fallbackMessage: "x", signIn: { target: "ambiguous" } })).toBe("ambiguous · needs sign-in");
  });

  it("uses a value no target can have", () => {
    expect(WAITING_VALUE).not.toBe("");
    expect(WAITING_VALUE).toContain("\u0000");
  });
});
