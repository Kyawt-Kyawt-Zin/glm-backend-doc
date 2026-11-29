import pool from "../helper/db_helper.js";

// Each row is locked and marked expired in the same transaction as the stock release.
export async function releaseExpiredInStockHolds(connection) {
  const [drafts] = await connection.execute("SELECT id, items_snapshot FROM in_stock_payment_drafts WHERE status = 'pending' AND expires_at <= UTC_TIMESTAMP() ORDER BY expires_at LIMIT 25 FOR UPDATE");
  for (const draft of drafts) {
    const items = typeof draft.items_snapshot === "string" ? JSON.parse(draft.items_snapshot) : draft.items_snapshot;
    if (!Array.isArray(items)) throw new Error("Invalid stock hold snapshot");
    for (const item of items) {
      const quantity = Number(item.quantity), variantId = Number(item.product_variant_id);
      if (!Number.isSafeInteger(quantity) || quantity <= 0 || !Number.isSafeInteger(variantId) || variantId <= 0) throw new Error("Invalid stock hold item");
      await connection.execute("UPDATE product_variants SET stock_quantity = stock_quantity + ? WHERE id = ?", [quantity, variantId]);
    }
    await connection.execute("UPDATE in_stock_payment_drafts SET status = 'expired', active_user_id = NULL WHERE id = ? AND status = 'pending'", [draft.id]);
  }
  return drafts.length;
}

export async function clearExpiredInStockHolds() {
  let connection;
  try {
    connection = await pool.getConnection();
    await connection.beginTransaction();
    const count = await releaseExpiredInStockHolds(connection);
    await connection.commit();
    return count;
  } catch (error) {
    if (connection) await connection.rollback().catch(() => {});
    throw error;
  } finally { connection?.release(); }
}
