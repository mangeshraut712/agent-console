import { describe, expect, test } from "vitest";
import { scoreInvestigation } from "./eval";
import type { Verdict } from "./types";

const PASSING: Verdict = {
  severity: "sev2",
  likely_cause: "The connection pool is saturated.",
  evidence_ids: ["ev-checkout-pool"],
  recommended_action: "Roll the checkout-api pool size back to 20 and watch p99.",
  confidence: "high",
  summary: "Checkout latency is a connection pool problem.",
};

describe("scoreInvestigation", () => {
  test("returns null for an incident outside the seed", () => {
    expect(
      scoreInvestigation({
        incidentId: "not-a-seed",
        toolNames: ["lookup_service_health"],
        services: ["checkout-api"],
        verdict: PASSING,
        narrative: "pool",
      }),
    ).toBeNull();
  });

  test("fails each check when tools, cause, evidence, action, or services are wrong", () => {
    const report = scoreInvestigation({
      incidentId: "checkout-latency",
      toolNames: [],
      services: ["billing-api"],
      verdict: {
        ...PASSING,
        likely_cause: "mystery",
        summary: "unknown",
        evidence_ids: [],
        recommended_action: "wait",
      },
      narrative: "nothing useful",
    });
    expect(report?.total).toBe(6);
    expect(report?.passed).toBe(0);
    expect(report?.checks.map((check) => check.id)).toEqual([
      "required_tools",
      "cause",
      "evidence",
      "action",
      "known_services",
      "step_budget",
    ]);
    expect(report?.checks.find((check) => check.id === "known_services")?.detail).toContain("billing-api");
    expect(report?.checks.find((check) => check.id === "required_tools")?.detail).toContain("lookup_service_health");
  });

  test("does not treat a keyword fragment as the seeded cause", () => {
    const uncertain = scoreInvestigation({
      incidentId: "auth-5xx",
      toolNames: ["lookup_service_health", "search_logs", "read_runbook", "web_search"],
      services: ["identity-gateway", "edge-proxy"],
      verdict: {
        severity: "sev1",
        likely_cause: "The cause remains uncertain.",
        evidence_ids: ["ev-idp-cert"],
        recommended_action: "Keep reading the gateway logs before restarting it.",
        confidence: "low",
        summary: "We are not certain which upstream failed.",
      },
      narrative: "Still uncertain.",
    });
    expect(uncertain?.checks.find((check) => check.id === "cause")?.pass).toBe(false);

    const real = scoreInvestigation({
      incidentId: "auth-5xx",
      toolNames: ["lookup_service_health", "search_logs", "read_runbook", "web_search"],
      services: ["identity-gateway"],
      verdict: {
        severity: "sev1",
        likely_cause: "The upstream certificate expired.",
        evidence_ids: ["ev-idp-cert"],
        recommended_action: "Trust the new Harbor ID chain and retry token requests.",
        confidence: "high",
        summary: "Login 500s are an expired upstream certificate.",
      },
      narrative: "",
    });
    expect(real?.checks.find((check) => check.id === "cause")?.pass).toBe(true);
  });

  test("rejects a tool list that runs past the step budget", () => {
    const report = scoreInvestigation({
      incidentId: "checkout-latency",
      toolNames: Array.from({ length: 9 }, () => "lookup_service_health"),
      services: ["checkout-api"],
      verdict: PASSING,
      narrative: "pool ev-checkout-pool",
    });
    expect(report?.checks.find((check) => check.id === "step_budget")?.pass).toBe(false);
    expect(report?.checks.find((check) => check.id === "required_tools")?.pass).toBe(false);
    expect(report?.checks.find((check) => check.id === "cause")?.pass).toBe(true);
  });
});

test("narrative evidence must be a whole identifier", () => {
  const score = (narrative: string) => scoreInvestigation({
    incidentId: "checkout-latency",
    toolNames: [],
    services: [],
    verdict: null,
    narrative,
  })?.checks.find(check => check.id === "evidence")?.pass;
  expect(score("See ev-checkout-pool-old.")).toBe(false);
  expect(score("prefix_ev-checkout-pool")).toBe(false);
  expect(score("_ev-checkout-pool_")).toBe(true);
  expect(score("-ev-checkout-pool-")).toBe(true);
  expect(score("ev-checkout-pool__backup")).toBe(false);
  expect(score("See [EV-CHECKOUT-POOL].")).toBe(true);
});
