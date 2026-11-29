import { randomUUID } from "node:crypto";
import * as Response from "../config/response.helper.js";
import * as orders from "../repositories/order.repository.js";
import * as payments from "../repositories/payment.repository.js";
import { mediaConfig } from "../config/media.config.js";
import { createStagedUpload, inspectStagedUpload, validateStagedUploadVersion, promoteStagedUpload } from "./s3-media.service.js";
import { releaseExpiredInStockHolds } from "./in-stock-holds.service.js";
import { resolveDeliveryDetails, createOrderWithItems } from "./order.service.js";
const validId = id => typeof id === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id);
const parse = value => typeof value === "string" ? JSON.parse(value) : value;
const money = value => Number(Number(value).toFixed(2));
const summary = draft => ({ id: draft.id, status: draft.status, total_amount: Number(draft.total_amount), seconds_remaining: Math.max(0, Number(draft.seconds_remaining || 0)), items: parse(draft.items_snapshot).map(({product_name,color,size,quantity,price}) => ({product_name,color,size,quantity,price})), ...((({recipientName, delivery}) => ({recipient_name:recipientName,delivery_method:delivery.deliveryMethod,delivery_address:delivery.deliveryAddress}))(parse(draft.checkout_data))) });

export async function getPendingInStockPaymentDraft(userId) {
 let c; try { c=await orders.getCheckoutConnection(); await c.beginTransaction(); await releaseExpiredInStockHolds(c); const [rows]=await c.execute("SELECT *, TIMESTAMPDIFF(SECOND, UTC_TIMESTAMP(), expires_at) AS seconds_remaining FROM in_stock_payment_drafts WHERE active_user_id=? AND user_id=? AND status='pending' FOR UPDATE",[userId,userId]); await c.commit(); return Response.success(rows.length ? summary(rows[0]) : null); }
 catch(e){if(c)await c.rollback().catch(()=>{});console.error("getPendingInStockPaymentDraft:",e.message);return Response.internalServerError("Unable to load your checkout");} finally{c?.release();}
}

export async function getInStockPaymentDraftStatus(userId,id) {
 if(!validId(id)) return Response.badRequest("A valid checkout is required");
 let c; try { c=await orders.getCheckoutConnection(); const [rows]=await c.execute("SELECT id,status,order_id FROM in_stock_payment_drafts WHERE id=? AND user_id=?",[id,userId]); const draft=rows[0]; if(!draft)return Response.notFound("Checkout not found"); if(draft.status!=='completed')return Response.success({status:draft.status}); const [result]=await c.execute("SELECT id,order_number,fulfillment_type,total_amount,deposit_amount FROM orders WHERE id=? AND user_id=?",[draft.order_id,userId]); return result.length?Response.success({status:'completed',orders:result}):Response.conflict("Contact the shop about this checkout"); }
 catch(e){console.error("getInStockPaymentDraftStatus:",e.message);return Response.internalServerError("Unable to check checkout");}finally{c?.release();}
}

export async function prepareInStockPaymentDraft(userId,data) {
 const recipientName=String(data?.recipientName||"").trim(), recipientPhone=String(data?.recipientPhone||"").trim();
 if(!recipientName||!recipientPhone)return Response.badRequest("Recipient details are required");
 let c;try{
  c=await orders.getCheckoutConnection();await c.beginTransaction();await releaseExpiredInStockHolds(c);
  const [users]=await c.execute("SELECT is_active FROM users WHERE id=? FOR UPDATE",[userId]);if(!users.length||!Number(users[0].is_active)){await c.rollback();return Response.unauthorized();}
  const [existing]=await c.execute("SELECT *, TIMESTAMPDIFF(SECOND, UTC_TIMESTAMP(), expires_at) AS seconds_remaining FROM in_stock_payment_drafts WHERE active_user_id=? AND user_id=? FOR UPDATE",[userId,userId]);if(existing.length){await c.rollback();return Response.success(summary(existing[0]),"Existing payment checkout");}
  const [preorderDrafts]=await c.execute("SELECT id FROM preorder_checkout_drafts WHERE active_user_id=? AND status='pending' FOR UPDATE",[userId]);if(preorderDrafts.length){await c.rollback();return Response.conflict("Complete or cancel your preorder checkout first.");}
  const cart=await orders.findActiveCartForCheckout(c,userId);if(!cart){await c.rollback();return Response.badRequest("Your cart is empty");}
  const items=(await orders.getCartItemsForCheckout(c,cart.id)).filter(item=>item.fulfillment_type==="in_stock");
  if(!items.length||items.some(item=>!Number(item.variant_is_active)||!Number(item.product_is_active)||!Number(item.category_is_active)||Number(item.stock_quantity)<Number(item.quantity))){await c.rollback();return Response.badRequest("One or more items are unavailable. Please review your cart.");}
  const delivery=await resolveDeliveryDetails(data.inStockDelivery,"in_stock");if(delivery.error||delivery.data.paymentMethod!=="bank_transfer"){await c.rollback();return Response.badRequest(delivery.error||"Bank transfer is required");}
  const total=money(items.reduce((sum,item)=>sum+Number(item.price)*Number(item.quantity),0)+Number(delivery.data.deliveryFee));
  for(const item of items)if(!await orders.decreaseVariantStock(c,item.product_variant_id,item.quantity))throw Error("IN_STOCK_QUANTITY_CHANGED");
  const draft={id:randomUUID(),user_id:userId,cart_id:cart.id,checkout_data:JSON.stringify({recipientName,recipientPhone,delivery:delivery.data}),items_snapshot:JSON.stringify(items),total_amount:total,status:"pending",seconds_remaining:3600};
  await c.execute("INSERT INTO in_stock_payment_drafts (id,user_id,active_user_id,cart_id,checkout_data,items_snapshot,total_amount,expires_at) VALUES (?,?,?,?,?,?,?,DATE_ADD(UTC_TIMESTAMP(), INTERVAL 1 HOUR))",[draft.id,userId,userId,cart.id,draft.checkout_data,draft.items_snapshot,total]);await c.commit();return Response.created(summary(draft));
 }catch(e){if(c)await c.rollback().catch(()=>{});console.error("prepareInStockPaymentDraft:",e.message);return e.message==="IN_STOCK_QUANTITY_CHANGED"?Response.conflict("Stock changed. Please review your cart."):Response.internalServerError("Unable to prepare payment checkout");}finally{c?.release();}
}

export async function cancelInStockPaymentDraft(userId,id,acknowledgedNoTransfer) {
 if(!validId(id)||acknowledgedNoTransfer!==true)return Response.badRequest("Confirm that no payment has been transferred");let c;try{c=await orders.getCheckoutConnection();await c.beginTransaction();await releaseExpiredInStockHolds(c);const [rows]=await c.execute("SELECT *, (expires_at > UTC_TIMESTAMP()) AS is_unexpired FROM in_stock_payment_drafts WHERE id=? AND user_id=? FOR UPDATE",[id,userId]);const draft=rows[0];if(!draft){await c.rollback();return Response.notFound("Checkout not found");}if(draft.status==="expired"){await c.execute("UPDATE in_stock_payment_drafts SET status='cancelled', active_user_id=NULL WHERE id=? AND status='expired'",[id]);await c.commit();return Response.success(null,"Expired checkout dismissed");}if(draft.status!=="pending"){await c.rollback();return Response.conflict("This checkout cannot be cancelled online. Contact the shop if you have paid.");}for(const item of parse(draft.items_snapshot))await c.execute("UPDATE product_variants SET stock_quantity=stock_quantity+? WHERE id=?",[item.quantity,item.product_variant_id]);await c.execute("UPDATE in_stock_payment_drafts SET status='cancelled', active_user_id=NULL WHERE id=? AND status='pending'",[id]);await c.commit();return Response.success(null,"Checkout cancelled; the hold was released");}catch(e){if(c)await c.rollback().catch(()=>{});console.error("cancelInStockPaymentDraft:",e.message);return Response.internalServerError("Unable to cancel checkout");}finally{c?.release();}
}

export async function prepareInStockProofUpload(userId,id,contentType) {
 if(!validId(id)||!mediaConfig.allowedMimeTypes.includes(contentType))return Response.badRequest("A valid checkout and image type are required");let c;try{c=await orders.getCheckoutConnection();await c.beginTransaction();await releaseExpiredInStockHolds(c);const [rows]=await c.execute("SELECT *, (expires_at > UTC_TIMESTAMP()) AS is_unexpired FROM in_stock_payment_drafts WHERE id=? AND user_id=? FOR UPDATE",[id,userId]);if(!rows.length||rows[0].status!=="pending"||!Number(rows[0].is_unexpired)){await c.rollback();return Response.conflict("The hold expired. If you paid, contact the shop before trying again.");}const upload=await createStagedUpload({mediaKind:"paymentProof",contentType});await c.execute("UPDATE in_stock_payment_drafts SET staging_key=?,content_type=? WHERE id=? AND user_id=?",[upload.key,contentType,id,userId]);await c.commit();return Response.success({uploadUrl:upload.uploadUrl,fields:upload.fields,expiresIn:upload.expiresIn});}catch(e){if(c)await c.rollback().catch(()=>{});console.error("prepareInStockProofUpload:",e.message);return Response.internalServerError("Unable to prepare receipt upload");}finally{c?.release();}
}

export async function completeInStockPaymentDraft(userId,id,transactionReference) {
 const reference=typeof transactionReference==='string'?transactionReference.trim():"";if(!validId(id)||!reference||reference.length>100)return Response.badRequest("A valid checkout and transaction reference are required");let c;try{
 c=await orders.getCheckoutConnection();await c.beginTransaction();await releaseExpiredInStockHolds(c);const [rows]=await c.execute("SELECT *, (expires_at > UTC_TIMESTAMP()) AS is_unexpired FROM in_stock_payment_drafts WHERE id=? AND user_id=? FOR UPDATE",[id,userId]);const draft=rows[0];if(!draft){await c.rollback();return Response.notFound("Checkout not found");}
 if(draft.status==='completed'){const [result]=await c.execute("SELECT id,order_number,fulfillment_type,total_amount,deposit_amount FROM orders WHERE id=? AND user_id=?",[draft.order_id,userId]);await c.rollback();return result.length?Response.success({orders:result},"Order already placed"):Response.conflict("Please contact the shop about this checkout");}
 if(draft.status!=='pending'||!Number(draft.is_unexpired)){await c.rollback();return Response.conflict("The hold expired. If you paid, contact the shop before trying again.");}if(!draft.staging_key||!draft.content_type){await c.rollback();return Response.badRequest("Upload your receipt first");}
 const [users]=await c.execute("SELECT is_active FROM users WHERE id=? FOR UPDATE",[userId]);if(!users.length||!Number(users[0].is_active)){await c.rollback();return Response.unauthorized();}
 const inspected=await inspectStagedUpload({mediaKind:"paymentProof",key:draft.staging_key,contentType:draft.content_type});await validateStagedUploadVersion({mediaKind:"paymentProof",stagingKey:draft.staging_key,contentType:draft.content_type,versionId:inspected.versionId});const finalKey=await promoteStagedUpload({mediaKind:"paymentProof",stagingKey:draft.staging_key,contentType:draft.content_type,versionId:inspected.versionId,uploadId:draft.id});
 const data=parse(draft.checkout_data),items=parse(draft.items_snapshot);const order=await createOrderWithItems({connection:c,userId,recipientName:data.recipientName,recipientPhone:data.recipientPhone,fulfillmentType:'in_stock',items,delivery:data.delivery,stockAlreadyReserved:true});if(money(order.total_amount)!==money(draft.total_amount)||!order.full_payment_id)throw Error("Checkout total mismatch");
 await payments.submitDepositProof({connection:c,paymentId:order.full_payment_id,transactionReference:reference,paymentProofPath:null,paymentProofDriver:'s3',paymentProofStorageKey:finalKey});for(const item of items){await c.execute("DELETE FROM cart_items WHERE cart_id=? AND id=? AND quantity<=?",[draft.cart_id,item.cart_item_id,item.quantity]);await c.execute("UPDATE cart_items SET quantity=quantity-? WHERE cart_id=? AND id=? AND quantity>?",[item.quantity,draft.cart_id,item.cart_item_id,item.quantity]);}
 await c.execute("UPDATE in_stock_payment_drafts SET status='completed',active_user_id=NULL,order_id=? WHERE id=? AND user_id=?",[order.id,id,userId]);await c.commit();return Response.created({orders:[order]},"Order placed and receipt submitted");
 }catch(e){if(c)await c.rollback().catch(()=>{});console.error("completeInStockPaymentDraft:",e.message);return Response.internalServerError("Unable to submit the receipt. If you paid, contact the shop before trying again.");}finally{c?.release();}
}
