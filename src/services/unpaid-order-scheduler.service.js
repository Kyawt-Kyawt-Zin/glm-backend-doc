import pool from "../helper/db_helper.js";
import { enqueueOrderEmail } from "./email-queue.service.js";

// Run from the protected cron. Lock order and payment before checking the deadline,
// so a submitted receipt and a cancellation cannot both win.
export async function processUnpaidInStockOrders() {
  const [candidates] = await pool.execute(`SELECT o.id FROM orders o
    JOIN in_stock_payment_deadlines d ON d.order_id=o.id
    WHERE o.fulfillment_type='in_stock' AND o.status='processing' AND d.started_at <= DATE_SUB(UTC_TIMESTAMP(), INTERVAL 1 DAY)
      AND (d.due_at <= UTC_TIMESTAMP() OR (? = 1 AND NOT EXISTS (SELECT 1 FROM email_notification_jobs j WHERE j.order_id=o.id AND j.kind='status' AND JSON_UNQUOTE(JSON_EXTRACT(j.payload, '$.paymentReminderCycle'))=CAST(d.processing_history_id AS CHAR))))
      AND EXISTS (SELECT 1 FROM payments p WHERE p.order_id=o.id AND p.payment_type='full_payment' AND p.payment_method='bank_transfer' AND p.status='pending' AND p.payment_proof_path IS NULL AND p.payment_proof_storage_key IS NULL)
      AND NOT EXISTS (SELECT 1 FROM order_change_requests cr WHERE cr.order_id=o.id AND cr.request_type='cancel_order' AND cr.status='pending')
    ORDER BY d.due_at, o.id LIMIT 100`,[process.env.ORDER_EMAIL_ENABLED === "true" ? 1 : 0]);
  let reminded=0, cancelled=0;
  for (const candidate of candidates) {
    const connection=await pool.getConnection();
    try {
      await connection.beginTransaction();
      const [orders]=await connection.execute("SELECT id, status, fulfillment_type, payment_status FROM orders WHERE id=? FOR UPDATE",[candidate.id]);
      const order=orders[0];
      if(!order || order.status !== "processing" || order.fulfillment_type !== "in_stock") {await connection.rollback();continue;}
      const [payments]=await connection.execute("SELECT id,status,payment_proof_path,payment_proof_storage_key FROM payments WHERE order_id=? AND payment_type='full_payment' AND payment_method='bank_transfer' FOR UPDATE",[order.id]);
      if(payments.length!==1 || payments[0].status!=="pending" || payments[0].payment_proof_path || payments[0].payment_proof_storage_key || ["payment_submitted","paid","refund_pending","refunded"].includes(order.payment_status)){await connection.rollback();continue;}
      const [pendingRequests]=await connection.execute("SELECT id FROM order_change_requests WHERE order_id=? AND request_type='cancel_order' AND status='pending' LIMIT 1",[order.id]);
      if(pendingRequests.length){await connection.rollback();continue;}
      const [cycles]=await connection.execute("SELECT processing_history_id AS id, TIMESTAMPDIFF(SECOND, started_at, UTC_TIMESTAMP()) AS age_seconds FROM in_stock_payment_deadlines WHERE order_id=? FOR UPDATE",[order.id]);
      if(!cycles.length || Number(cycles[0].age_seconds)<86400){await connection.rollback();continue;}
      const cycle=String(cycles[0].id);
      if(Number(cycles[0].age_seconds)>=259200) {
        const [items]=await connection.execute("SELECT product_variant_id, quantity FROM order_items WHERE order_id=? ORDER BY product_variant_id FOR UPDATE",[order.id]);
        for(const item of items) await connection.execute("UPDATE product_variants SET stock_quantity=stock_quantity+? WHERE id=?",[item.quantity,item.product_variant_id]);
        await connection.execute("UPDATE orders SET status='cancelled' WHERE id=? AND status='processing'",[order.id]);
        await connection.execute("INSERT INTO order_status_history (order_id,previous_status,new_status,action_type,reason,changed_by) VALUES (?,'processing','cancelled','status_update',?,NULL)",[order.id,"Automatically cancelled after the three-day bank-transfer deadline without a submitted receipt."]);
        await enqueueOrderEmail(connection,order.id,"status",{status:"cancelled"});
        await connection.commit();cancelled++;continue;
      }
      if(process.env.ORDER_EMAIL_ENABLED === "true") {
        const [sent]=await connection.execute("SELECT id FROM email_notification_jobs WHERE order_id=? AND kind='status' AND JSON_UNQUOTE(JSON_EXTRACT(payload, '$.paymentReminderCycle'))=? LIMIT 1",[order.id,cycle]);
        if(!sent.length){await enqueueOrderEmail(connection,order.id,"status",{status:"processing",paymentReminderCycle:cycle});reminded++;}
      }
      await connection.commit();
    } catch(error) {await connection.rollback().catch(()=>{});console.error("Unpaid order processing failed:",error.code || "UNKNOWN");}
    finally {connection.release();}
  }
  return {reminded,cancelled};
}
