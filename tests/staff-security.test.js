import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
process.env.VERCEL="1"; process.env.JWT_SECRET="staff-test-only-secret";
const {default:jwt}=await import("jsonwebtoken");
const {default:pool}=await import("../src/helper/db_helper.js");
const {default:app}=await import("../src/app.js");
const {completePassword,completeEmail}=await import("../src/services/staff-account.service.js");
const raw="A".repeat(43); const rawHash=createHash("sha256").update(raw).digest("hex");
let record; let writes; let version=0; let active=1;
function resetRecord(purpose="password") {record={user_id:5,new_email:"new@example.invalid",purpose,hash:rawHash};writes=[];version=0;active=1;}
resetRecord();
pool.execute=async (sql,values)=>{
  if(sql.includes("SELECT role, is_active, email, auth_version FROM users")) return [[{role:values[0]===1?"admin":values[0]===2?"customer":"staff",is_active:active,email:"staff@example.invalid",auth_version:version}]];
  if(sql.includes("SELECT id, full_name, email")) return [[]];
  throw new Error(`Unexpected SQL: ${sql}`);
};
pool.getConnection=async()=>({async beginTransaction(){},async commit(){},async rollback(){},release(){},async execute(sql,values){
  if(sql.includes("SELECT t.user_id")) {const matches=record && record.hash===values[0].toString("hex") && sql.includes(`t.purpose='${record.purpose}'`);return [matches ? [{user_id:record.user_id,new_email:record.new_email}] : []];}
  if(sql.startsWith("UPDATE users SET password_hash=")){writes.push({type:"password",values});version++;return [{affectedRows:1}];}
  if(sql.startsWith("UPDATE users SET email=")){writes.push({type:"email",values});version++;return [{affectedRows:1}];}
  if(sql.startsWith("DELETE FROM staff_account_tokens")){record=null;return [{affectedRows:1}];}
  throw new Error(`Unexpected SQL: ${sql}`);
}});
const server=app.listen(0,"127.0.0.1");await new Promise(resolve=>server.once("listening",resolve));
const base=`http://127.0.0.1:${server.address().port}/api/staff`;
const auth=(userId,role,authVersion=0)=>({authorization:`Bearer ${jwt.sign({userId,role,authVersion},process.env.JWT_SECRET)}`});
test("only administrators can list or manage staff",async()=>{assert.equal((await fetch(base)).status,401);assert.equal((await fetch(base,{headers:auth(2,"customer")})).status,403);assert.equal((await fetch(base,{headers:auth(5,"staff")})).status,403);assert.equal((await fetch(base,{headers:auth(1,"admin")})).status,200);});
test("password setup rejects invalid and short inputs without database writes",async()=>{resetRecord();assert.equal((await completePassword("bad","long-enough-password")).code,400);assert.equal((await completePassword(raw,"short")).code,400);assert.equal(writes.length,0);});
test("password link is single-use, hashes the password and invalidates old sessions",async()=>{resetRecord();assert.equal((await completePassword(raw,"a-long-test-password")).code,200);assert.equal(writes.length,1);assert.match(writes[0].values[0],/^\$2[aby]\$/);assert.equal((await completePassword(raw,"a-long-test-password")).code,400);assert.equal((await fetch(base,{headers:auth(1,"admin",0)})).status,401);});
test("email verification requires the correct purpose and consumes the link",async()=>{resetRecord("email");assert.equal((await completePassword(raw,"a-long-test-password")).code,400);assert.equal((await completeEmail(raw)).code,200);assert.equal(writes[0].values[0],"new@example.invalid");assert.equal((await completeEmail(raw)).code,400);});
test.after(async()=>{await new Promise(resolve=>server.close(resolve));await pool.end();});
