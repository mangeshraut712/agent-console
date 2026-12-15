import { describe, expect, test } from "vitest";
import { getIncident, isToolName, matchIncidentId, unknownIncidentMessage } from "./incidents";

describe("incident lookup", () => {
  test("getIncident returns seeded incidents and null otherwise", () => {
    expect(getIncident("auth-5xx")?.id).toBe("auth-5xx");
    expect(getIncident("nope")).toBeNull();
    expect(getIncident("")).toBeNull();
    expect(getIncident(null)).toBeNull();
    expect(getIncident(undefined)).toBeNull();
  });

  test("matchIncidentId prefers an explicit id", () => {
    expect(matchIncidentId("Please look at QUEUE-LAG-ish auth-5xx")).toBe("auth-5xx");
    expect(matchIncidentId("Investigate Queue-Lag")).toBe("queue-lag");
  });

  test("matchIncidentId maps free-form alerts by signal on token boundaries", () => {
    expect(matchIncidentId("oauth login failures at the identity-gateway")).toBe("auth-5xx");
    expect(matchIncidentId("payments-db connections saturated")).toBe("checkout-latency");
    expect(matchIncidentId("poison message causing consumer lag")).toBe("queue-lag");
    expect(matchIncidentId("the delayed pipeline")).toBeNull();
    expect(matchIncidentId("")).toBeNull();
  });

  test("isToolName and unknownIncidentMessage", () => {
    expect(isToolName("search_logs")).toBe(true);
    expect(isToolName("drop_database")).toBe(false);
    const message = unknownIncidentMessage();
    for (const id of ["checkout-latency", "auth-5xx", "queue-lag"]) expect(message).toContain(id);
  });
});
