import test from "node:test";
import assert from "node:assert/strict";
process.env.VERCEL="1";process.env.ORDER_EMAIL_ENABLED="true";
const {default:pool}=await import("../src/helper/db_helper.js");
const {processUnpaidInStockOrders}=await import("../src/services/unpaid-order-scheduler.service.js");
let state;
function init(age,status="pending",proof=null){state={age,status,proof,orderStatus:"processing",stock:2,history:[],jobs:[],rollbacks:0};}
pool.execute=async sql=>sql.includes("SELECT o.id FROM orders") ? [[{id:42}]] : Promise.reject(new Error("Unexpected candidate query"));
pool.getConnection=async()=>({beginTransaction:async()=>{},commit:async()=>{},rollback:async()=>{state.rollbacks++;},release(){},execute:async(sql,args)=>{
 if(sql.startsWith("SELECT id, status, fulfillment_type"))return [[{id:42,status:state.orderStatus,fulfillment_type:"in_stock",payment_status:"unpaid"}]];
 if(sql.startsWith("SELECT id,status,payment_proof_path"))return [[{id:2,status:state.status,payment_proof_path:state.proof,payment_proof_storage_key:null}]];
 if(sql.startsWith("SELECT id FROM order_change_requests"))return [[]];
 if(sql.startsWith("SELECT processing_history_id"))return [[{id:51,age_seconds:state.age}]];
 if(sql.startsWith("SELECT product_variant_id"))return [[{product_variant_id:9,quantity:2}]];
 if(sql.startsWith("UPDATE product_variants")){state.stock+=args[0];return [{affectedRows:1}];}
 if(sql.startsWith("UPDATE orders SET status")){state.orderStatus="cancelled";return [{affectedRows:1}];}
 if(sql.startsWith("INSERT INTO order_status_history")){state.history.push(args);return [{affectedRows:1}];}
 if(sql.startsWith("SELECT id FROM email_notification_jobs"))return [state.jobs.filter(j=>j.payload.paymentReminderCycle===args[1])];
 if(sql.startsWith("INSERT INTO email_notification_jobs")){state.jobs.push({payload:JSON.parse(args[3])});return [{affectedRows:1}];}
 throw new Error("Unexpected query: "+sql);
}});
test("reminds only once before the deadline",async()=>{init(90000);assert.deepEqual(await processUnpaidInStockOrders(),{reminded:1,cancelled:0});assert.deepEqual(await processUnpaidInStockOrders(),{reminded:0,cancelled:0});assert.equal(state.orderStatus,"processing");});
test("submitted receipts and stored proofs prevent cancellation",async()=>{for(const [status,proof] of [["submitted",null],["pending","receipt.jpg"]]){init(300000,status,proof);assert.equal((await processUnpaidInStockOrders()).cancelled,0);assert.equal(state.stock,2);}});
test("overdue unpaid order cancels once and returns stock",async()=>{init(300000);assert.equal((await processUnpaidInStockOrders()).cancelled,1);assert.equal(state.orderStatus,"cancelled");assert.equal(state.stock,4);assert.equal(state.history.length,1);assert.equal((await processUnpaidInStockOrders()).cancelled,0);assert.equal(state.stock,4);});
test.after(()=>pool.end());
