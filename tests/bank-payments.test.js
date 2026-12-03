import test from "node:test";
import assert from "node:assert/strict";
process.env.VERCEL = "1";
const { default: pool } = await import("../src/helper/db_helper.js");
const { canSubmitBankTransferProof } = await import("../src/services/bank-payment-policy.js");
const { releaseExpiredInStockHolds } = await import("../src/services/in-stock-holds.service.js");
const { createOrderStatusEmail } = await import("../src/services/order-email.template.js");

test("bank receipts are accepted for deposits or ready full and remaining payments", () => {
  const base = { payment_method:"bank_transfer", payment_record_status:"pending", order_status:"ready_for_delivery" };
  assert.equal(canSubmitBankTransferProof({...base,payment_type:"full_payment",fulfillment_type:"in_stock"}),true);
  assert.equal(canSubmitBankTransferProof({...base,payment_type:"full_payment",fulfillment_type:"in_stock",order_status:"processing"}),true);
  assert.equal(canSubmitBankTransferProof({...base,payment_type:"remaining_balance",fulfillment_type:"preorder"}),true);
  assert.equal(canSubmitBankTransferProof({...base,payment_type:"remaining_balance",fulfillment_type:"preorder",order_status:"processing",delivery_method:"standard",preorder_all_received:0}),false);
  assert.equal(canSubmitBankTransferProof({...base,payment_type:"remaining_balance",fulfillment_type:"preorder",order_status:"processing",delivery_method:"standard",preorder_all_received:1}),true);
  assert.equal(canSubmitBankTransferProof({...base,payment_type:"remaining_balance",fulfillment_type:"preorder",order_status:"processing",delivery_method:"pickup",preorder_all_received:1}),false);
  assert.equal(canSubmitBankTransferProof({...base,payment_type:"deposit",fulfillment_type:"preorder",order_status:"pending"}),true);
  assert.equal(canSubmitBankTransferProof({...base,payment_type:"deposit",fulfillment_type:"preorder",order_status:"cancelled"}),false);
  assert.equal(canSubmitBankTransferProof({...base,payment_type:"remaining_balance",fulfillment_type:"preorder",payment_record_status:"submitted"}),false);
  assert.equal(canSubmitBankTransferProof({...base,payment_type:"full_payment",fulfillment_type:"in_stock",payment_method:"cash_on_delivery"}),false);
});

test("expired holds restore reserved quantities once and are marked expired", async () => {
  let pending=true, stock=3;
  const connection={ execute:async(sql,args)=>{
    if(sql.startsWith("SELECT id, items_snapshot"))return [pending?[{id:"draft",items_snapshot:JSON.stringify([{product_variant_id:7,quantity:2}])}]:[]];
    if(sql.startsWith("UPDATE product_variants")){assert.deepEqual(args,[2,7]);stock+=args[0];return [{affectedRows:1}];}
    if(sql.startsWith("UPDATE in_stock_payment_drafts")){pending=false;return [{affectedRows:1}];}
    throw Error("Unexpected query");
  }};
  assert.equal(await releaseExpiredInStockHolds(connection),1);
  assert.equal(stock,5);
  assert.equal(await releaseExpiredInStockHolds(connection),0);
  assert.equal(stock,5);
});

test("payment-ready emails include the amount, deadline, and payment link", () => {
  const message=createOrderStatusEmail({orderId:42,orderNumber:"TEST",status:"ready_for_delivery",pendingBankAmount:145,bankPaymentReadyMs:Date.parse("2026-11-29T08:00:00Z")});
  assert.match(message.text,/AED 145\.00/);
  assert.match(message.text,/Dubai time/);
  assert.match(message.text,/account\/orders\/42#bank-payment/);
});
test.after(async()=>pool.end());
