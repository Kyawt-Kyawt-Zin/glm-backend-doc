import { createHash, randomBytes } from "node:crypto";
import bcrypt from "bcrypt";
import { waitUntil } from "@vercel/functions";
import pool from "../helper/db_helper.js";
import { sendEmail } from "./email.service.js";
import * as Response from "../config/response.helper.js";

const generic = "If an eligible account exists, a reset link will be sent to its email.";
const hash = (token) => createHash("sha256").update(token).digest();
const origin = () => {
  const url = new URL(process.env.CUSTOMER_SITE_URL || "https://golden-loom-myanmar.vercel.app");
  const local = ["localhost", "127.0.0.1"].includes(url.hostname);
  if ((!local && url.protocol !== "https:") || (local && !["http:","https:"].includes(url.protocol)) || url.username || url.password || url.pathname !== "/" || url.search || url.hash) throw new Error("Invalid customer site origin");
  return url.origin;
};
export async function requestPasswordReset(email) {
  const normalized = typeof email === "string" ? email.trim().toLowerCase().slice(0,255) : "";
  let connection;
  try {
    connection = await pool.getConnection(); await connection.beginTransaction();
    const [users] = await connection.execute("SELECT id,email FROM users WHERE email=? AND role='customer' AND is_active=1 FOR UPDATE", [normalized]);
    if (!users.length) { await connection.commit(); return Response.success(null,generic); }
    const [recent] = await connection.execute("SELECT user_id FROM customer_password_resets WHERE user_id=? AND requested_at > DATE_SUB(UTC_TIMESTAMP(), INTERVAL 1 MINUTE)", [users[0].id]);
    if (recent.length) { await connection.commit(); return Response.success(null,generic); }
    const token = randomBytes(32).toString("base64url");
    await connection.execute("INSERT INTO customer_password_resets (user_id,token_hash,expires_at,requested_at) VALUES (?,?,DATE_ADD(UTC_TIMESTAMP(),INTERVAL 30 MINUTE),UTC_TIMESTAMP()) ON DUPLICATE KEY UPDATE token_hash=VALUES(token_hash),expires_at=VALUES(expires_at),requested_at=VALUES(requested_at)", [users[0].id,hash(token)]);
    await connection.commit();
    connection.release(); connection = null;
    const link = `${origin()}/reset-password#token=${encodeURIComponent(token)}`;
    const delivery = sendEmail({to:users[0].email,message:{subject:"Reset your Golden Loom Myanmar password",text:`Use this link to reset your password within 30 minutes:\n\n${link}\n\nIf you did not request this, you can ignore this email.`}}).catch((error) => console.error("Password reset email could not be sent:", error.code || "UNKNOWN"));
    try { waitUntil(delivery); } catch { /* The delivery promise is already running locally. */ }
    return Response.success(null,generic);
  } catch(error) { if(connection) await connection.rollback().catch(()=>{}); console.error("Password reset request failed:",error.code || "UNKNOWN"); return Response.success(null,generic); }
  finally { connection?.release(); }
}
export async function completePasswordReset(token,password) {
  if(typeof token !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(token) || typeof password !== "string" || password.length < 6 || Buffer.byteLength(password,"utf8") > 72) return Response.badRequest("Invalid reset link or password. Use at least 6 characters.");
  let connection;
  try {
    const passwordHash=await bcrypt.hash(password,12);
    connection=await pool.getConnection();await connection.beginTransaction();
    const [rows]=await connection.execute("SELECT r.user_id FROM customer_password_resets r JOIN users u ON u.id=r.user_id WHERE r.token_hash=? AND r.expires_at>UTC_TIMESTAMP() AND u.role='customer' AND u.is_active=1 FOR UPDATE",[hash(token)]);
    if(!rows.length){await connection.rollback();return Response.badRequest("This reset link is invalid or expired. Please request a new one.");}
    const userId=rows[0].user_id;
    await connection.execute("UPDATE users SET password_hash=? WHERE id=?",[passwordHash,userId]);
    await connection.execute("UPDATE customer_refresh_sessions SET revoked_at=UTC_TIMESTAMP() WHERE user_id=? AND revoked_at IS NULL",[userId]);
    await connection.execute("DELETE FROM customer_password_resets WHERE user_id=?",[userId]);
    await connection.commit();return Response.success(null,"Password updated. Please sign in.");
  }catch(error){if(connection)await connection.rollback().catch(()=>{});console.error("Password reset failed:",error.code || "UNKNOWN");return Response.internalServerError("Unable to reset your password. Please try again.");}
  finally{connection?.release();}
}
