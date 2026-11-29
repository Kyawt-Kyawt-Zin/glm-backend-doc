export const canSubmitBankTransferProof = (payment) => {
  if (!payment || payment.payment_method !== "bank_transfer" || payment.order_status === "cancelled" || payment.payment_record_status !== "pending") return false;
  if (payment.payment_type === "deposit") return payment.fulfillment_type === "preorder";
  return ["ready_for_delivery", "ready_for_pickup"].includes(payment.order_status) &&
    ((payment.payment_type === "full_payment" && payment.fulfillment_type === "in_stock") ||
     (payment.payment_type === "remaining_balance" && payment.fulfillment_type === "preorder"));
};
