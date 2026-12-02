ALTER TABLE users ADD COLUMN auth_version INT UNSIGNED NOT NULL DEFAULT 0;
CREATE TABLE staff_account_tokens (
  user_id BIGINT UNSIGNED NOT NULL PRIMARY KEY,
  token_hash BINARY(32) NOT NULL UNIQUE,
  purpose ENUM('password', 'email') NOT NULL,
  new_email VARCHAR(255) NULL,
  expires_at DATETIME NOT NULL,
  requested_at DATETIME NOT NULL,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
