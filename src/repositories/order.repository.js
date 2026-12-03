import pool from "../helper/db_helper.js";

export const getCheckoutConnection = async () => {
  return pool.getConnection();
};

export const getConnection = async () => {
  return pool.getConnection();
};

export const findActiveCartForCheckout = async (connection, userId) => {
  const [carts] = await connection.execute(
    `SELECT
      id,
      user_id,
      status
    FROM carts
    WHERE user_id = ?
      AND status = 'active'
    LIMIT 1
    FOR UPDATE`,
    [userId],
  );

  return carts[0] || null;
};

export const getCartItemsForCheckout = async (connection, cartId) => {
  const [items] = await connection.execute(
    `SELECT
      cart_items.id AS cart_item_id,
      cart_items.product_variant_id,
      cart_items.quantity,

      product_variants.product_id,
      product_variants.color,
      product_variants.size,
      product_variants.sku,
      product_variants.price,
      product_variants.fulfillment_type,
      product_variants.stock_quantity,
      product_variants.preorder_lead_days,
      product_variants.deposit_percentage,
      product_variants.is_active AS variant_is_active,

      products.name AS product_name,
      products.slug AS product_slug,
      products.is_active AS product_is_active,

      categories.name AS category_name,
      categories.is_active AS category_is_active
    FROM cart_items
    INNER JOIN product_variants
      ON product_variants.id = cart_items.product_variant_id
    INNER JOIN products
      ON products.id = product_variants.product_id
    INNER JOIN categories
      ON categories.id = products.category_id
    WHERE cart_items.cart_id = ?
    FOR UPDATE`,
    [cartId],
  );

  return items;
};

export const createOrder = async (connection, order) => {
  const [result] = await connection.execute(
    `INSERT INTO orders (
      order_number,
      user_id,
      fulfillment_type,
      status,
      payment_method,
      payment_status,
      delivery_method,
      delivery_zone_id,
      delivery_zone_name,
      recipient_name,
      recipient_phone,
      delivery_address,
      pickup_time_slot,
      subtotal,
      delivery_fee,
      total_amount,
      deposit_percentage,
      deposit_amount,
      estimated_ready_date,
      preorder_terms_accepted_at,
      preorder_terms_version
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      order.orderNumber,
      order.userId,
      order.fulfillmentType,
      order.status,
      order.paymentMethod,
      order.paymentStatus,
      order.deliveryMethod,
      order.deliveryZoneId,
      order.deliveryZoneName,
      order.recipientName,
      order.recipientPhone,
      order.deliveryAddress,
      order.pickupTimeSlot,
      order.subtotal,
      order.deliveryFee,
      order.totalAmount,
      order.depositPercentage,
      order.depositAmount,
      order.estimatedReadyDate,
      order.preorderTermsAcceptedAt,
      order.preorderTermsVersion,
    ],
  );

  return result.insertId;
};

export const createOrderItem = async (connection, item) => {
  const [result] = await connection.execute(
    `INSERT INTO order_items (
      order_id,
      product_id,
      product_variant_id,
      product_name,
      product_slug,
      category_name,
      color,
      size,
      sku,
      unit_price,
      quantity,
      line_total,
      preorder_lead_days,
      deposit_percentage
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      item.orderId,
      item.productId,
      item.productVariantId,
      item.productName,
      item.productSlug,
      item.categoryName,
      item.color,
      item.size,
      item.sku,
      item.unitPrice,
      item.quantity,
      item.lineTotal,
      item.preorderLeadDays,
      item.depositPercentage,
    ],
  );

  return result.insertId;
};

export const createPayment = async (connection, payment) => {
  const [result] = await connection.execute(
    `INSERT INTO payments (
      order_id,
      payment_type,
      payment_method,
      amount,
      status
    )
    VALUES (?, ?, ?, ?, ?)`,
    [
      payment.orderId,
      payment.paymentType,
      payment.paymentMethod,
      payment.amount,
      payment.status,
    ],
  );

  return result.insertId;
};

export const decreaseVariantStock = async (
  connection,
  productVariantId,
  quantity,
) => {
  const [result] = await connection.execute(
    `UPDATE product_variants
    SET stock_quantity = stock_quantity - ?
    WHERE id = ?
      AND stock_quantity >= ?`,
    [quantity, productVariantId, quantity],
  );

  return result.affectedRows > 0;
};

export const deleteCartItemsByCartId = async (connection, cartId) => {
  await connection.execute(
    `DELETE FROM cart_items
    WHERE cart_id = ?`,
    [cartId],
  );
};

export const deleteCartItemsByIds = async (connection, cartId, itemIds) => {
  if (!itemIds.length) return;
  const placeholders = itemIds.map(() => "?").join(", ");
  await connection.execute(
    `DELETE FROM cart_items WHERE cart_id = ? AND id IN (${placeholders})`,
    [cartId, ...itemIds],
  );
};

export const markCartCheckedOut = async (connection, cartId) => {
  await connection.execute(
    `UPDATE carts
    SET status = 'checked_out'
    WHERE id = ?`,
    [cartId],
  );
};

export const findAllByUserId = async (userId) => {
  const [orders] = await pool.execute(
    `SELECT
      id,
      order_number,
      fulfillment_type,
      status,
      payment_method,
      payment_status,
      delivery_method,
      delivery_zone_name,
      total_amount,
      deposit_amount,
      estimated_ready_date,
      created_at,

      COALESCE(
        (
          SELECT SUM(order_items.quantity)
          FROM order_items
          WHERE order_items.order_id = orders.id
        ),
        0
      ) AS total_item_quantity,

      (
        SELECT CONCAT(
          order_items.product_name,
          ' · ',
          order_items.color,
          ' · ',
          order_items.size,
          ' × ',
          order_items.quantity
        )
        FROM order_items
        WHERE order_items.order_id = orders.id
        ORDER BY order_items.id ASC
        LIMIT 1
      ) AS first_item_summary

    FROM orders
    WHERE user_id = ?
    ORDER BY created_at DESC`,
    [userId],
  );

  if (orders.length === 0) {
    return orders;
  }

  // Read the purchase-time snapshots for this customer in one query, so the
  // list remains recognizable even if products or variants later change.
  const [items] = await pool.execute(
    `SELECT order_items.order_id, order_items.product_name, order_items.color,
            order_items.size, order_items.quantity
     FROM order_items
     INNER JOIN orders ON orders.id = order_items.order_id
     WHERE orders.user_id = ?
     ORDER BY order_items.order_id, order_items.id`,
    [userId],
  );

  const itemsByOrder = new Map();
  for (const item of items) {
    const key = String(item.order_id);
    if (!itemsByOrder.has(key)) itemsByOrder.set(key, []);
    const { order_id, ...snapshot } = item;
    itemsByOrder.get(key).push(snapshot);
  }

  return orders.map((order) => ({
    ...order,
    items: itemsByOrder.get(String(order.id)) || [],
  }));
};

export const findByIdAndUserId = async (orderId, userId) => {
  const [orders] = await pool.execute(
    `SELECT
      id,
      order_number,
      user_id,
      fulfillment_type,
      status,
      payment_method,
      payment_status,
      delivery_method,
      delivery_zone_name,
      recipient_name,
      recipient_phone,
      delivery_address,
      pickup_time_slot,
      UNIX_TIMESTAMP(confirmed_at) * 1000 AS pickup_confirmed_ms,
      (CASE WHEN orders.fulfillment_type = 'in_stock' THEN (SELECT UNIX_TIMESTAMP(d.started_at)*1000 FROM in_stock_payment_deadlines d WHERE d.order_id=orders.id LIMIT 1) WHEN orders.delivery_method = 'pickup' THEN (SELECT UNIX_TIMESTAMP(h.created_at)*1000 FROM order_status_history h WHERE h.order_id=orders.id AND h.new_status='ready_for_pickup' ORDER BY h.id DESC LIMIT 1) ELSE NULL END) AS bank_payment_ready_ms,
      (SELECT UNIX_TIMESTAMP(h.created_at) * 1000 FROM order_status_history h
       WHERE h.order_id = orders.id AND h.new_status = 'ready_for_pickup'
       ORDER BY h.id DESC LIMIT 1) AS pickup_ready_ms,
      subtotal,
      delivery_fee,
      total_amount,
      deposit_percentage,
      deposit_amount,
      estimated_ready_date,
      cancellation_deadline,
      created_at,
      updated_at
    FROM orders
    WHERE id = ?
      AND user_id = ?
    LIMIT 1`,
    [orderId, userId],
  );

  return orders[0] || null;
};

export const findItemsByOrderId = async (orderId) => {
  const [items] = await pool.execute(
    `SELECT
      id,
      product_variant_id,
      product_name,
      product_slug,
      category_name,
      color,
      size,
      sku,
      unit_price,
      quantity,
      line_total,
      preorder_lead_days,
      deposit_percentage,
      preorder_received_quantity,
      created_at
    FROM order_items
    WHERE order_id = ?
    ORDER BY id ASC`,
    [orderId],
  );

  return items;
};

export const findPreorderReceiptsByOrderId = async (orderId) => {
  const [rows] = await pool.execute(
    "SELECT id, preorder_received_quantity FROM order_items WHERE order_id = ?",
    [orderId],
  );
  return rows;
};

export const findPaymentsByOrderId = async (orderId) => {
  const [payments] = await pool.execute(
    `SELECT
      id,
      payment_type,
      payment_method,
      amount,
      status,
      transaction_reference,
      confirmed_at,
      created_at,
      updated_at
    FROM payments
    WHERE order_id = ?
    ORDER BY id ASC`,
    [orderId],
  );

  return payments;
};

export const findStatusHistoryByOrderId = async (orderId) => {
  const [history] = await pool.execute(
    `
      SELECT
        order_status_history.id,
        order_status_history.previous_status,
        order_status_history.new_status,
        order_status_history.action_type,
        order_status_history.reason,
        order_status_history.created_at,

        users.full_name AS changed_by_name,
        users.role AS changed_by_role
      FROM order_status_history
      LEFT JOIN users
        ON users.id = order_status_history.changed_by
      WHERE order_status_history.order_id = ?
      ORDER BY
        order_status_history.created_at DESC,
        order_status_history.id DESC
    `,
    [orderId],
  );

  return history;
};

export const findAllForManagement = async () => {
  const [orders] = await pool.execute(
    `SELECT
      orders.id,
      orders.order_number,
      orders.user_id,
      orders.fulfillment_type,
      orders.status,
      orders.payment_method,
      orders.payment_status,
      orders.delivery_method,
      orders.delivery_zone_name,
      orders.total_amount,
      orders.deposit_amount,
      orders.estimated_ready_date,
      orders.created_at,
      (CASE WHEN orders.fulfillment_type = 'in_stock' THEN (SELECT UNIX_TIMESTAMP(d.started_at)*1000 FROM in_stock_payment_deadlines d WHERE d.order_id=orders.id LIMIT 1) WHEN orders.delivery_method = 'pickup' THEN (SELECT UNIX_TIMESTAMP(h.created_at)*1000 FROM order_status_history h WHERE h.order_id=orders.id AND h.new_status='ready_for_pickup' ORDER BY h.id DESC LIMIT 1) ELSE NULL END) AS bank_payment_ready_ms,
      EXISTS (SELECT 1 FROM payments p WHERE p.order_id = orders.id AND p.payment_method = 'bank_transfer' AND p.payment_type IN ('full_payment', 'remaining_balance') AND p.status = 'pending') AS pending_bank_payment,

      EXISTS (SELECT 1 FROM order_change_requests cr WHERE cr.order_id = orders.id AND cr.request_type = 'cancel_order' AND cr.status = 'pending') AS cancellation_pending,
      users.full_name AS customer_name,
      users.email AS customer_email,
      users.phone AS customer_phone
    FROM orders
    INNER JOIN users
      ON users.id = orders.user_id
    WHERE NOT EXISTS (SELECT 1 FROM order_change_requests cr WHERE cr.order_id = orders.id AND cr.request_type = 'cancel_order' AND cr.status = 'pending')
    ORDER BY orders.created_at DESC`,
  );

  return orders;
};

export const findByIdForManagement = async (orderId, executor = pool, { forUpdate = false } = {}) => {
  const [orders] = await executor.execute(
    `SELECT
      orders.id,
      orders.order_number,
      orders.user_id,
      orders.fulfillment_type,
      orders.status,
      orders.payment_method,
      orders.payment_status,
      orders.delivery_method,
      orders.delivery_zone_name,
      orders.recipient_name,
      orders.recipient_phone,
      orders.delivery_address,
      orders.pickup_time_slot,
      orders.subtotal,
      orders.delivery_fee,
      orders.total_amount,
      orders.deposit_percentage,
      orders.deposit_amount,
      orders.estimated_ready_date,
      orders.created_at,
      orders.updated_at,

      EXISTS (SELECT 1 FROM order_change_requests cr WHERE cr.order_id = orders.id AND cr.request_type = 'cancel_order' AND cr.status = 'pending') AS cancellation_pending,
      users.full_name AS customer_name,
      users.email AS customer_email,
      users.phone AS customer_phone
    FROM orders
    INNER JOIN users
      ON users.id = orders.user_id
    WHERE orders.id = ?
    LIMIT 1 ${forUpdate ? "FOR UPDATE" : ""}`,
    [orderId],
  );

  return orders[0] || null;
};

export const findOrderNotificationContext = async (orderId) => {
  const [rows] = await pool.execute(
    `SELECT orders.id, orders.order_number, orders.status, orders.fulfillment_type,
            orders.delivery_method, orders.pickup_time_slot,
            (EXISTS (SELECT 1 FROM order_items oi WHERE oi.order_id=orders.id) AND NOT EXISTS (SELECT 1 FROM order_items oi WHERE oi.order_id=orders.id AND oi.preorder_received_quantity < oi.quantity)) AS preorder_all_received,
            (SELECT p.amount FROM payments p WHERE p.order_id = orders.id AND p.payment_method = 'bank_transfer' AND p.payment_type IN ('full_payment', 'remaining_balance') AND p.status = 'pending' LIMIT 1) AS pending_bank_amount,
            (CASE WHEN orders.fulfillment_type = 'in_stock' THEN (SELECT UNIX_TIMESTAMP(d.started_at)*1000 FROM in_stock_payment_deadlines d WHERE d.order_id=orders.id LIMIT 1) WHEN orders.delivery_method = 'pickup' THEN (SELECT UNIX_TIMESTAMP(h.created_at)*1000 FROM order_status_history h WHERE h.order_id=orders.id AND h.new_status='ready_for_pickup' ORDER BY h.id DESC LIMIT 1) ELSE NULL END) AS bank_payment_ready_ms,
            users.full_name AS customer_name, users.email AS customer_email
     FROM orders
     INNER JOIN users ON users.id = orders.user_id
     WHERE orders.id = ? AND users.role = 'customer' AND users.is_active = TRUE
     LIMIT 1`,
    [orderId],
  );
  return rows[0] || null;
};

export const updateOrderStatus = async (
  orderId,
  status,
  confirmationDetails = null,
  executor = pool,
) => {
  if (confirmationDetails) {
    await executor.execute(
      `
        UPDATE orders
        SET
          status = ?,
          confirmed_at = ?,
          cancellation_deadline = ?
        WHERE id = ?
      `,
      [
        status,
        confirmationDetails.confirmedAt,
        confirmationDetails.cancellationDeadline,
        orderId,
      ],
    );

    return;
  }

  await executor.execute(
    `
      UPDATE orders
      SET status = ?, confirmed_at = CASE WHEN ? = 'confirmed' THEN CURRENT_TIMESTAMP ELSE confirmed_at END
      WHERE id = ?
    `,
    [status, status, orderId],
  );
};

export const lockCustomerPickupOrder = async (connection, orderId, userId) => {
  const [rows] = await connection.execute(
    `SELECT id, fulfillment_type, delivery_method, status, pickup_time_slot,
      UNIX_TIMESTAMP(confirmed_at) * 1000 AS pickup_confirmed_ms,
      (SELECT UNIX_TIMESTAMP(h.created_at) * 1000 FROM order_status_history h
       WHERE h.order_id = orders.id AND h.new_status = 'ready_for_pickup'
       ORDER BY h.id DESC LIMIT 1) AS pickup_ready_ms
     FROM orders WHERE id = ? AND user_id = ? FOR UPDATE`,
    [orderId, userId],
  );
  return rows[0] || null;
};

export const updatePickupSlot = async (connection, orderId, slot) => {
  await connection.execute('UPDATE orders SET pickup_time_slot = ? WHERE id = ?', [slot, orderId]);
};

export const correctOrderStatus = async (
  orderId,
  correctedStatus,
  connection,
) => {
  await connection.execute(
    `
      UPDATE orders
      SET
        status = ?,
        confirmed_at = CASE
          WHEN ? = 'pending' THEN NULL
          ELSE confirmed_at
        END,
        cancellation_deadline = CASE
          WHEN ? = 'pending' THEN NULL
          ELSE cancellation_deadline
        END
      WHERE id = ?
    `,
    [correctedStatus, correctedStatus, correctedStatus, orderId],
  );
};

export const createOrderStatusHistory = async (
  connection,
  {
    orderId,
    previousStatus,
    newStatus,
    actionType = "status_update",
    reason = null,
    changedBy,
  },
) => {
  await connection.execute(
    `
      INSERT INTO order_status_history (
        order_id,
        previous_status,
        new_status,
        action_type,
        reason,
        changed_by
      )
      VALUES (?, ?, ?, ?, ?, ?)
    `,
    [orderId, previousStatus, newStatus, actionType, reason, changedBy],
  );
};
