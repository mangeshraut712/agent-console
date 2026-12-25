import { describe, expect, it } from "vitest";
import { redactSecrets } from "./redact";

describe("redactSecrets", () => {
  it("redacts Slack, Stripe, and GitHub tokens without eating surrounding text", () => {
    const input =
      "slack xoxb-1234567890-abcdefghi stripe sk_live_abc123whops hook whsec_abc123 github ghp_abcdefghijklmnopqrstuvwxyz12 and github_pat_abcdefghijklmnopqrstuv";
    const out = redactSecrets(input);
    expect(out).not.toMatch(/xoxb-/);
    expect(out).not.toMatch(/sk_live_/);
    expect(out).not.toMatch(/whsec_/);
    expect(out).not.toMatch(/ghp_/);
    expect(out).not.toMatch(/github_pat_/);
    expect(out).toContain("[redacted]");
    expect(out).toContain("slack");
    expect(out).toContain("stripe");
    expect(out).toContain("hook");
    expect(out).toContain("github");
  });

  it("redacts bearer tokens without eating surrounding text", () => {
    const out = redactSecrets("upstream denied Bearer super-secret-value retry later");
    expect(out).not.toContain("super-secret-value");
    expect(out).toContain("[redacted]");
    expect(out).toContain("upstream denied");
    expect(out).toContain("retry later");
  });

  it("redacts Authorization Basic credentials without eating surrounding text", () => {
    const out = redactSecrets("Authorization: Basic dXNlcjpwYXNz extra context");
    expect(out).not.toContain("dXNlcjpwYXNz");
    expect(out).toContain("[redacted]");
    expect(out).toContain("Authorization:");
    expect(out).toContain("extra context");
  });

  it("redacts password and passwd assignments including quoted values", () => {
    const passwordEq = redactSecrets("login failed password=hunter2secret retry");
    expect(passwordEq).not.toContain("hunter2secret");
    expect(passwordEq).toContain("[redacted]");
    expect(passwordEq).toContain("login failed");
    expect(passwordEq).toContain("retry");

    const passwdColon = redactSecrets("db error passwd: xyz done");
    expect(passwdColon).not.toContain("xyz");
    expect(passwdColon).toContain("[redacted]");
    expect(passwdColon).toContain("db error");
    expect(passwdColon).toContain("done");

    const quoted = redactSecrets('config password="quoted secret" kept');
    expect(quoted).not.toContain("quoted secret");
    expect(quoted).toContain("[redacted]");
    expect(quoted).toContain("config");
    expect(quoted).toContain("kept");

    const escaped = redactSecrets('{"error":"login failed password=\\"quoted secret\\" retry"}');
    expect(escaped).not.toContain("quoted secret");
    expect(escaped).toContain("[redacted]");
    expect(escaped).toContain("login failed");
    expect(escaped).toContain("retry");

    const escapedNearby = redactSecrets('password=\\"secret\\" later \\"keepme\\"');
    expect(escapedNearby).not.toContain("secret");
    expect(escapedNearby).toContain("[redacted]");
    expect(escapedNearby).toContain("later");
    expect(escapedNearby).toContain("keepme");

    const innerQuote = redactSecrets('password="foo\\"bar" retry');
    expect(innerQuote).not.toContain("foo");
    expect(innerQuote).not.toContain("bar");
    expect(innerQuote).toContain("[redacted]");
    expect(innerQuote).toContain("retry");

    const escapedInnerQuote = redactSecrets('{"error":"password=\\"foo\\\\\\"bar\\" retry"}');
    expect(escapedInnerQuote).not.toContain("foo");
    expect(escapedInnerQuote).not.toContain("bar");
    expect(escapedInnerQuote).toContain("[redacted]");
    expect(escapedInnerQuote).toContain("retry");

    const passwordThenBearer = redactSecrets("password=Bearer super-secret-value retry");
    expect(passwordThenBearer).not.toContain("super-secret-value");
    expect(passwordThenBearer).toContain("[redacted]");
    expect(passwordThenBearer).toContain("retry");

    const passwordThenBasic = redactSecrets("password=Basic dXNlcjpwYXNz retry");
    expect(passwordThenBasic).not.toContain("dXNlcjpwYXNz");
    expect(passwordThenBasic).toContain("[redacted]");
    expect(passwordThenBasic).toContain("retry");

    const bearerThenPassword = redactSecrets('Bearer password="quoted secret" retry');
    expect(bearerThenPassword).not.toContain("quoted secret");
    expect(bearerThenPassword).toContain("[redacted]");
    expect(bearerThenPassword).toContain("retry");

    const basicThenPassword = redactSecrets('Basic password="quoted secret" retry');
    expect(basicThenPassword).not.toContain("quoted secret");
    expect(basicThenPassword).toContain("[redacted]");
    expect(basicThenPassword).toContain("retry");

    const bearerPasswordToken = redactSecrets("Bearer password retry");
    expect(bearerPasswordToken).not.toContain("password");
    expect(bearerPasswordToken).toContain("[redacted]");
    expect(bearerPasswordToken).toContain("retry");

    const bearerPasswordPunct = redactSecrets("Bearer password.secret retry");
    expect(bearerPasswordPunct).not.toContain("password.secret");
    expect(bearerPasswordPunct).toContain("[redacted]");
    expect(bearerPasswordPunct).toContain("retry");
  });

  it("redacts Authorization Bearer and Basic tokens that start with password or passwd", () => {
    const bearerPassword = redactSecrets("Authorization: Bearer password retry");
    expect(bearerPassword).not.toContain("password");
    expect(bearerPassword).toContain("[redacted]");
    expect(bearerPassword).toContain("Authorization:");
    expect(bearerPassword).toContain("retry");

    const bearerPasswd = redactSecrets("Authorization: Bearer passwd.secret retry");
    expect(bearerPasswd).not.toContain("passwd.secret");
    expect(bearerPasswd).toContain("[redacted]");
    expect(bearerPasswd).toContain("Authorization:");
    expect(bearerPasswd).toContain("retry");

    const basicPassword = redactSecrets("Authorization: Basic password retry");
    expect(basicPassword).not.toContain("password");
    expect(basicPassword).toContain("[redacted]");
    expect(basicPassword).toContain("Authorization:");
    expect(basicPassword).toContain("retry");

    const basicPasswd = redactSecrets("Authorization: Basic passwd retry");
    expect(basicPasswd).not.toContain("passwd");
    expect(basicPasswd).toContain("[redacted]");
    expect(basicPasswd).toContain("Authorization:");
    expect(basicPasswd).toContain("retry");
  });

  it("redacts quoted passwords that contain escaped quotes without leaking the tail", () => {
    const doubleQuoted = redactSecrets('login password="abc\\"def" retry');
    expect(doubleQuoted).not.toContain("abc");
    expect(doubleQuoted).not.toContain("def");
    expect(doubleQuoted).toContain("[redacted]");
    expect(doubleQuoted).toContain("login");
    expect(doubleQuoted).toContain("retry");

    const singleQuoted = redactSecrets("login password='abc\\'def' retry");
    expect(singleQuoted).not.toContain("abc");
    expect(singleQuoted).not.toContain("def");
    expect(singleQuoted).toContain("[redacted]");
    expect(singleQuoted).toContain("login");
    expect(singleQuoted).toContain("retry");

    const jsonInnerQuote = redactSecrets('{"error":"bad password=\\"foo\\"bar\\" retry"}');
    expect(jsonInnerQuote).not.toContain("foo");
    expect(jsonInnerQuote).not.toContain("bar");
    expect(jsonInnerQuote).toContain("[redacted]");
    expect(jsonInnerQuote).toContain("retry");

    const escapedThenPunct = redactSecrets('password=\\"quoted secret\\". retry');
    expect(escapedThenPunct).not.toContain("quoted");
    expect(escapedThenPunct).not.toContain("secret");
    expect(escapedThenPunct).toContain("[redacted]");
    expect(escapedThenPunct).toContain("retry");

    const escapedThenWord = redactSecrets('password=\\"secret\\"and \\"keepme\\" retry');
    expect(escapedThenWord).not.toContain("secret");
    expect(escapedThenWord).toContain("[redacted]");
    expect(escapedThenWord).toContain("keepme");
    expect(escapedThenWord).toContain("retry");

    const gluedQuoted = redactSecrets('password="quoted secret"retry');
    expect(gluedQuoted).not.toContain("quoted");
    expect(gluedQuoted).not.toContain("secret");
    expect(gluedQuoted).toContain("[redacted]");
    expect(gluedQuoted).toContain("retry");

    const invalidJsonTail = redactSecrets('{"error":"bad password=\\"foo\\"bar\\" retry"');
    expect(invalidJsonTail).not.toContain("foo");
    expect(invalidJsonTail).not.toContain("bar");
    expect(invalidJsonTail).toContain("[redacted]");
    expect(invalidJsonTail).toContain("retry");
  });

  it("leaves plain prose such as basic setup or password policy unchanged", () => {
    expect(redactSecrets("basic setup")).toBe("basic setup");
    expect(redactSecrets("password policy")).toBe("password policy");
  });
});
