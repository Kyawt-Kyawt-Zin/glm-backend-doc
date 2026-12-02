import { createHash, randomBytes } from "node:crypto";
import bcrypt from "bcrypt";
import pool from "../helper/db_helper.js";
import { isValidEmail, isValidPhone } from "../helper/validation.helper.js";
import { sendEmail } from "./email.service.js";
import * as Response from "../config/response.helper.js";

const generic = "If an active account exists, an email will be sent.";
const digest = token => createHash("sha256").update(token).digest();
const validToken = token => typeof token === "string" && /^[A-Za-z0-9_-]{43}$/.test(token);
const validPassword = password => typeof password === "string" && password.length >= 12 && Buffer.byteLength(password, "utf8") <= 72;
const cleanEmail = email => typeof email === "string" ? email.trim().toLowerCase() : "";
function adminOrigin() {
  const url = new URL(process.env.ADMIN_SITE_URL || "https://golden-loom-admin-dashboard.vercel.app");
  const local = ["localhost", "127.0.0.1"].includes(url.hostname);
  if ((!local && url.protocol !== "https:") || (local && !["http:", "https:"].includes(url.protocol)) || url.username || url.password || url.pathname !== "/" || url.search || url.hash) throw new Error("Invalid admin site origin");
  return url.origin;
}
async function createToken(connection, userId, purpose, newEmail = null) {
  const token = randomBytes(32).toString("base64url");
  await connection.execute("INSERT INTO staff_account_tokens (user_id,token_hash,purpose,new_email,expires_at,requested_at) VALUES (?,?,?,?,DATE_ADD(UTC_TIMESTAMP(), INTERVAL 30 MINUTE),UTC_TIMESTAMP()) ON DUPLICATE KEY UPDATE token_hash=VALUES(token_hash),purpose=VALUES(purpose),new_email=VALUES(new_email),expires_at=VALUES(expires_at),requested_at=VALUES(requested_at)", [userId,digest(token),purpose,newEmail]);
  return token;
}
async function sendLink(email, token, purpose) {
  const link = `${adminOrigin()}/${purpose === "email" ? "verify-email" : "reset-password"}#token=${encodeURIComponent(token)}`;
  await sendEmail({to:email, message:{subject:purpose === "email" ? "Confirm your Golden Loom admin email" : "Set your Golden Loom dashboard password", text:`${purpose === "email" ? "Confirm your new dashboard email address" : "Set or reset your dashboard password"} using this link within 30 minutes:\n\n${link}\n\nIf you did not request this, ignore this email.`}});
}
export async function listStaff() {
  try { const [rows] = await pool.execute("SELECT id, full_name, email, phone, is_active, created_at FROM users WHERE role='staff' ORDER BY created_at DESC, id DESC"); return Response.success(rows); }
  catch (error) { console.error("Staff list failed:", error.code || "UNKNOWN"); return Response.internalServerError("Unable to load staff."); }
}
export async function invite({fullName,email,phone} = {}) {
  const name = typeof fullName === "string" ? fullName.trim() : ""; email = cleanEmail(email); phone = typeof phone === "string" ? phone.trim() : "";
  if (!name || name.length > 255 || !isValidEmail(email) || email.length > 255 || !isValidPhone(phone)) return Response.badRequest("Enter a valid name, email and optional phone number.");
  let connection; let userId; let token;
  try {
    const passwordHash = await bcrypt.hash(randomBytes(32).toString("base64url"), 12);
    connection = await pool.getConnection(); await connection.beginTransaction();
    const [result] = await connection.execute("INSERT INTO users (full_name,email,phone,role,password_hash,is_active) VALUES (?,?,?,'staff',?,1)", [name,email,phone || null,passwordHash]); userId=result.insertId;
    token=await createToken(connection,userId,"password"); await connection.commit(); connection.release(); connection=null;
    try { await sendLink(email,token,"password"); return Response.created({id:userId},"Staff account created and invitation sent."); }
    catch (error) { console.error("Staff invitation email failed:",error.code || "UNKNOWN"); return Response.success({id:userId,emailSent:false},"Staff account created, but email failed. Use Resend invitation."); }
  } catch(error) { if(connection) await connection.rollback().catch(()=>{}); if(error.code === "ER_DUP_ENTRY") return Response.conflict("This email is already in use."); console.error("Staff invitation failed:",error.code || "UNKNOWN"); return Response.internalServerError("Unable to create staff account."); }
  finally { connection?.release(); }
}
async function issuePasswordLink(email, id, revealFailure) {
  let connection; let token; let destination;
  try {
    connection=await pool.getConnection(); await connection.beginTransaction();
    const [rows] = id ? await connection.execute("SELECT id,email FROM users WHERE id=? AND role='staff' AND is_active=1 FOR UPDATE",[id]) : await connection.execute("SELECT id,email FROM users WHERE email=? AND role IN ('staff','admin') AND is_active=1 FOR UPDATE",[email]);
    if (!rows.length) { await connection.commit(); return revealFailure ? Response.notFound("Active staff account not found.") : Response.success(null,generic); }
    const [recent]=await connection.execute("SELECT user_id FROM staff_account_tokens WHERE user_id=? AND requested_at > DATE_SUB(UTC_TIMESTAMP(), INTERVAL 1 MINUTE)",[rows[0].id]);
    if (recent.length) { await connection.commit(); return revealFailure ? Response.badRequest("Please wait one minute before resending.") : Response.success(null,generic); }
    token=await createToken(connection,rows[0].id,"password"); destination=rows[0].email; await connection.commit(); connection.release(); connection=null;
    try { await sendLink(destination,token,"password"); } catch(error) { console.error("Staff reset email failed:",error.code || "UNKNOWN"); if(revealFailure) return Response.internalServerError("Email could not be sent. Please try again later."); }
    return Response.success(null,revealFailure ? "Invitation sent." : generic);
  } catch(error) { if(connection) await connection.rollback().catch(()=>{}); console.error("Staff reset request failed:",error.code || "UNKNOWN"); return revealFailure ? Response.internalServerError("Unable to send invitation.") : Response.success(null,generic); }
  finally { connection?.release(); }
}
export const requestReset = email => issuePasswordLink(cleanEmail(email),null,false);
export const resend = id => Number.isSafeInteger(Number(id)) && Number(id)>0 ? issuePasswordLink(null,Number(id),true) : Promise.resolve(Response.badRequest("Invalid staff ID."));
export async function completePassword(token,password) {
  if (!validToken(token) || !validPassword(password)) return Response.badRequest("Invalid link or password. Use 12 or more characters (maximum 72 UTF-8 bytes).");
  let connection;
  try {
    const passwordHash=await bcrypt.hash(password,12); connection=await pool.getConnection(); await connection.beginTransaction();
    const [rows]=await connection.execute("SELECT t.user_id FROM staff_account_tokens t JOIN users u ON u.id=t.user_id WHERE t.token_hash=? AND t.purpose='password' AND t.expires_at>UTC_TIMESTAMP() AND u.role IN ('admin','staff') AND u.is_active=1 FOR UPDATE",[digest(token)]);
    if(!rows.length){await connection.rollback();return Response.badRequest("This link is invalid or expired. Please request a new one.");}
    await connection.execute("UPDATE users SET password_hash=?, auth_version=auth_version+1 WHERE id=?",[passwordHash,rows[0].user_id]);
    await connection.execute("DELETE FROM staff_account_tokens WHERE user_id=?",[rows[0].user_id]); await connection.commit(); return Response.success(null,"Password saved. Please sign in.");
  } catch(error) { if(connection) await connection.rollback().catch(()=>{}); console.error("Staff reset failed:",error.code || "UNKNOWN"); return Response.internalServerError("Unable to reset password."); }
  finally { connection?.release(); }
}
export async function setStatus(id,isActive) {
  if(!Number.isSafeInteger(Number(id)) || Number(id)<1 || typeof isActive !== "boolean") return Response.badRequest("Invalid staff account or status.");
  let connection;
  try { connection=await pool.getConnection(); await connection.beginTransaction();
    const [result]=await connection.execute("UPDATE users SET is_active=?, auth_version=auth_version+1 WHERE id=? AND role='staff'",[isActive,Number(id)]);
    if(!result.affectedRows){await connection.rollback();return Response.notFound("Staff account not found.");}
    await connection.execute("DELETE FROM staff_account_tokens WHERE user_id=?",[Number(id)]); await connection.commit(); return Response.success(null,isActive ? "Staff account activated. Send a new invitation if needed." : "Staff account deactivated.");
  } catch(error) {if(connection) await connection.rollback().catch(()=>{}); console.error("Staff status failed:",error.code || "UNKNOWN");return Response.internalServerError("Unable to update staff.");} finally{connection?.release();}
}
export async function requestEmailChange(userId,{email,password} = {}) {
  email=cleanEmail(email); if(!isValidEmail(email) || email.length>255 || typeof password !== "string" || Buffer.byteLength(password,"utf8")>72) return Response.badRequest("Enter a valid email and your current password.");
  let connection; let token;
  try { connection=await pool.getConnection(); await connection.beginTransaction();
    const [rows]=await connection.execute("SELECT email,password_hash FROM users WHERE id=? AND role='admin' AND is_active=1 FOR UPDATE",[userId]);
    if(!rows.length || !(await bcrypt.compare(password,rows[0].password_hash))) {await connection.rollback();return Response.badRequest("Current password is incorrect.");}
    const [existing]=await connection.execute("SELECT id FROM users WHERE email=? LIMIT 1",[email]); if(existing.length){await connection.rollback();return Response.conflict("This email is already in use.");}
    token=await createToken(connection,userId,"email",email); await connection.commit(); connection.release(); connection=null;
    try {await sendLink(email,token,"email");} catch(error){console.error("Admin email verification failed:",error.code || "UNKNOWN");return Response.internalServerError("Verification email could not be sent. Your current email is unchanged.");}
    return Response.success(null,"Check your new email for the confirmation link.");
  } catch(error){if(connection) await connection.rollback().catch(()=>{});console.error("Admin email change failed:",error.code || "UNKNOWN");return Response.internalServerError("Unable to request the email change.");} finally{connection?.release();}
}
export async function completeEmail(token) {
  if(!validToken(token)) return Response.badRequest("Invalid or expired link."); let connection;
  try {connection=await pool.getConnection();await connection.beginTransaction();
    const [rows]=await connection.execute("SELECT t.user_id,t.new_email FROM staff_account_tokens t JOIN users u ON u.id=t.user_id WHERE t.token_hash=? AND t.purpose='email' AND t.expires_at>UTC_TIMESTAMP() AND u.role='admin' AND u.is_active=1 FOR UPDATE",[digest(token)]);
    if(!rows.length){await connection.rollback();return Response.badRequest("This link is invalid or expired.");}
    await connection.execute("UPDATE users SET email=?, auth_version=auth_version+1 WHERE id=?",[rows[0].new_email,rows[0].user_id]); await connection.execute("DELETE FROM staff_account_tokens WHERE user_id=?",[rows[0].user_id]);await connection.commit();return Response.success(null,"Email updated. Please sign in with your new email.");
  } catch(error){if(connection)await connection.rollback().catch(()=>{}); if(error.code==='ER_DUP_ENTRY')return Response.conflict("This email is already in use.");console.error("Admin email verification failed:",error.code || "UNKNOWN");return Response.internalServerError("Unable to confirm email.");}finally{connection?.release();}
}
