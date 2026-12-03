CREATE TABLE IF NOT EXISTS in_stock_payment_deadlines (
  order_id BIGINT UNSIGNED NOT NULL PRIMARY KEY,
  processing_history_id BIGINT UNSIGNED NOT NULL,
  started_at DATETIME NOT NULL,
  due_at DATETIME NOT NULL,
  INDEX idx_payment_deadline_due (due_at),
  CONSTRAINT fk_in_stock_deadline_order FOREIGN KEY (order_id) REFERENCES orders(id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
