import { describe, expect, test } from "vitest";
import { scoreInvestigation } from "./eval";
import { lookupServiceHealth } from "./incidents";

describe("scorecard service catalog check", () => {
  test("treats service arguments the way the tools do (trimmed, case-insensitive)", () => {
    // The tool accepts this argument and returns real seeded data...
    const health = lookupServiceHealth("  Checkout-API ", "checkout-latency");
    expect(health.error).toBeUndefined();

    // ...so the scorecard must not report it as a service outside the catalog.
    const report = scoreInvestigation({
      incidentId: "checkout-latency",
      toolNames: ["lookup_service_health"],
      services: ["  Checkout-API "],
      verdict: null,
      narrative: "",
    });
    const check = report?.checks.find((entry) => entry.id === "known_services");
    expect(check?.pass).toBe(true);
  });

  test("still flags a service that is not in the catalog", () => {
    const report = scoreInvestigation({
      incidentId: "checkout-latency",
      toolNames: ["lookup_service_health"],
      services: [" Billing-API "],
      verdict: null,
      narrative: "",
    });
    expect(report?.checks.find((entry) => entry.id === "known_services")?.pass).toBe(false);
  });
});
