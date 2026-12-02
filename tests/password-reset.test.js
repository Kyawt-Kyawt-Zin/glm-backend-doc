import test from "node:test";
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import bcrypt from "bcrypt";
import nodemailer from "nodemailer";
let capturedMessage, savedTokenHash;
process.env.MAILER_GMAIL_USER = "sender@example.invalid";
process.env.MAILER_GMAIL_APP_PASSWORD = "test-only";
nodemailer.createTransport = () => ({ sendMail: async (message) => { capturedMessage = message; } });
process.env.VERCEL = "1";
const { default: pool } = await import("../src/helper/db_helper.js");
const { completePasswordReset, requestPasswordReset } = await import("../src/services/password-reset.service.js");
let expectedHash, active = true, passwordHash, revoked = false;
const connection = {
  beginTransaction: async () => {}, commit: async () => {}, rollback: async () => {}, release: () => {},
  execute: async (sql, args = []) => {
    if (sql.startsWith("SELECT id,email FROM users")) return [args[0] === "test@example.invalid" ? [{ id: 1, email: args[0] }] : []];
    if (sql.startsWith("SELECT user_id FROM customer_password_resets")) return [[]];
    if (sql.startsWith("INSERT INTO customer_password_resets")) { savedTokenHash = args[1]; return [{ affectedRows: 1 }]; }
    if (sql.startsWith("SELECT r.user_id")) return [active && Buffer.compare(args[0], expectedHash) === 0 ? [{ user_id: 1 }] : []];
    if (sql.startsWith("UPDATE users SET password_hash")) { passwordHash = args[0]; return [{ affectedRows: 1 }]; }
    if (sql.startsWith("UPDATE customer_refresh_sessions")) { revoked = true; return [{ affectedRows: 1 }]; }
    if (sql.startsWith("DELETE FROM customer_password_resets")) { active = false; return [{ affectedRows: 1 }]; }
    throw new Error("Unexpected test query");
  },
};
pool.getConnection = async () => connection;
test("reset links are single-use and revoke refresh sessions", async () => {
  const token = randomBytes(32).toString("base64url");
  expectedHash = createHash("sha256").update(token).digest();
  assert.equal((await completePasswordReset(token, "new-password")).code, 200);
  assert.equal(revoked, true);
  assert.ok(await bcrypt.compare("new-password", passwordHash));
  assert.equal((await completePasswordReset(token, "another-password")).code, 400);
});
test("invalid tokens are rejected and unknown accounts receive a generic response", async () => {
  assert.equal((await completePasswordReset("bad-token", "new-password")).code, 400);
  const response = await requestPasswordReset("nobody@example.invalid");
  assert.equal(response.code, 200);
  assert.match(response.message, /if an eligible account exists/i);
});
test("a reset request sends a link whose token matches the stored hash", async () => {
  const result = await requestPasswordReset("test@example.invalid");
  assert.equal(result.code, 200);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(capturedMessage.to, "test@example.invalid");
  const link = capturedMessage.text.match(/https:\/\/\S+/)?.[0];
  const token = new URLSearchParams(new URL(link).hash.slice(1)).get("token");
  assert.equal(token.length, 43);
  assert.deepEqual(createHash("sha256").update(token).digest(), savedTokenHash);
});
test.after(async () => pool.end());
