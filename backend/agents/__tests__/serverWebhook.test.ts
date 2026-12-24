import { test, describe } from "node:test";
import assert from "node:assert/strict";
import crypto from "crypto";

// Historical isolated cryptographic examples, NOT HTTP route tests. Stage 6 native
// acceptance confirms the retired webhook always returns 410, even with a signature.

function generateSignature(payload: string, secret: string) {
  return crypto.createHmac("sha256", secret).update(payload).digest("hex");
}

describe("Historical webhook crypto examples", () => {
  test("matches a valid fixture HMAC", () => {
    const payload = JSON.stringify({ event: "payment_link.paid" });
    const secret = "test_secret";
    const signature = generateSignature(payload, secret);
    
    const isValid = crypto.createHmac("sha256", secret).update(payload).digest("hex") === signature;
    assert.ok(isValid);
  });

  test("detects a mismatched fixture HMAC", () => {
    const payload = JSON.stringify({ event: "payment_link.paid" });
    const secret = "test_secret";
    const badSignature = "abcdef1234567890";
    
    const isValid = crypto.createHmac("sha256", secret).update(payload).digest("hex") === badSignature;
    assert.equal(isValid, false);
  });

  test("recognizes historical unique constraint code", () => {
    // Legacy demonstration only; actual durable idempotency is tested separately.
    const isP2002 = (errCode: string) => errCode === "P2002";
    assert.ok(isP2002("P2002"));
  });
});
