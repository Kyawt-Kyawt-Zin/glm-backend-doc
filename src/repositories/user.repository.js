import pool from "../helper/db_helper.js";
import { randomBytes } from "node:crypto";
import { enqueueWelcomeEmail } from "../services/email-queue.service.js";

const emailLockName = (marker) => `glm-delete-${marker.slice(0, 48)}`;

export const withEmailLock = async (marker, action) => {
  const connection = await pool.getConnection();
  let locked = false;
  try {
    const [rows] = await connection.execute("SELECT GET_LOCK(?, 10) AS acquired", [emailLockName(marker)]);
    if (Number(rows[0].acquired) !== 1) throw new Error("Unable to acquire account lock");
    locked = true;
    return await action(connection);
  } finally {
    try {
      if (locked) await connection.execute("SELECT RELEASE_LOCK(?)", [emailLockName(marker)]);
    } finally {
      connection.release();
    }
  }
};

export const registerCustomerLocked = async (marker, { fullName, email, passwordHash, phone }) =>
  withEmailLock(marker, async (connection) => {
    const [existing] = await connection.execute("SELECT id FROM users WHERE email IN (?, ?) LIMIT 1", [email, marker]);
    if (existing.length) return null;
    try {
      await connection.beginTransaction();
      const [result] = await connection.execute(
        "INSERT INTO users (full_name, email, password_hash, phone, role) VALUES (?, ?, ?, ?, 'customer')",
        [fullName, email, passwordHash, phone],
      );
      const emailJobId = await enqueueWelcomeEmail(connection, result.insertId);
      await connection.commit();
      return { userId: result.insertId, emailJobId };
    } catch (error) {
      await connection.rollback();
      if (error.code === "ER_DUP_ENTRY") return null;
      throw error;
    }
  });

export const getAccountForDeletion = async (userId) => {
  const [rows] = await pool.execute("SELECT id, email, role, is_active, password_hash FROM users WHERE id = ? LIMIT 1", [userId]);
  return rows[0] || null;
};

export const deleteCustomerProfile = async (userId, email, marker, passwordHash) =>
  withEmailLock(marker, async (connection) => {
    await connection.beginTransaction();
    try {
      const [users] = await connection.execute("SELECT id FROM users WHERE id = ? AND email = ? AND password_hash = ? AND role = 'customer' AND is_active = 1 FOR UPDATE", [userId, email, passwordHash]);
      if (!users.length) { await connection.rollback(); return "account_changed"; }
      const [active] = await connection.execute("SELECT id FROM orders WHERE user_id = ? AND status NOT IN ('delivered', 'picked_up', 'cancelled') LIMIT 1 FOR UPDATE", [userId]);
      if (active.length) { await connection.rollback(); return "active_order"; }
      const [drafts] = await connection.execute("SELECT id FROM preorder_checkout_drafts WHERE user_id = ? AND status = 'pending' LIMIT 1 FOR UPDATE", [userId]);
      if (drafts.length) { await connection.rollback(); return "pending_checkout"; }
      const [stockDrafts] = await connection.execute("SELECT id FROM in_stock_payment_drafts WHERE user_id = ? AND status IN ('pending', 'expired') LIMIT 1 FOR UPDATE", [userId]);
      if (stockDrafts.length) { await connection.rollback(); return "pending_checkout"; }
      await connection.execute("DELETE FROM in_stock_payment_drafts WHERE user_id = ?", [userId]);
      await connection.execute("DELETE FROM preorder_checkout_drafts WHERE user_id = ?", [userId]);
      await connection.execute("DELETE ci FROM cart_items ci INNER JOIN carts c ON c.id = ci.cart_id WHERE c.user_id = ?", [userId]);
      await connection.execute("UPDATE users SET full_name = 'Deleted customer', email = ?, phone = NULL, password_hash = ?, is_active = 0 WHERE id = ?", [marker, randomBytes(48).toString("hex"), userId]);
      await connection.commit();
      return "deleted";
    } catch (error) {
      await connection.rollback();
      throw error;
    }
  });

export const findAuthenticationState = async (userId) => {
  const [rows] = await pool.execute("SELECT role, is_active, email, auth_version FROM users WHERE id = ? LIMIT 1", [userId]);
  return rows[0] || null;
};

export const updateOwnCustomerProfile = async (userId, { fullName, phone }) => {
  const [result] = await pool.execute(
    `UPDATE users SET full_name = ?, phone = ?
     WHERE id = ? AND role = 'customer' AND is_active = TRUE`,
    [fullName, phone || null, userId],
  );
  return result.affectedRows > 0;
};

const buildCustomerFilters = ({ search = "", status = "all" }) => {
  const conditions = ["role = 'customer'"];
  const values = [];

  if (search) {
    const searchValue = `%${search}%`;

    conditions.push("(full_name LIKE ? OR email LIKE ? OR phone LIKE ?)");

    values.push(searchValue, searchValue, searchValue);
  }

  if (status === "active") {
    conditions.push("is_active = TRUE");
  }

  if (status === "inactive") {
    conditions.push("is_active = FALSE");
  }

  return {
    whereClause: conditions.join(" AND "),
    values,
  };
};

export const findAll = async () => {
  let connection;

  try {
    connection = await pool.getConnection();

    const [users] = await connection.query(`
      SELECT
        id,
        full_name,
        email,
        phone,
        role,
        is_active,
        created_at,
        updated_at
      FROM users
      ORDER BY id DESC
    `);

    return users;
  } catch (error) {
    console.error("findAll users error:", error.message);
    throw error;
  } finally {
    if (connection) {
      connection.release();
    }
  }
};

export const findCustomers = async ({ limit, offset, search, status }) => {
  let connection;

  try {
    connection = await pool.getConnection();

    const { whereClause, values } = buildCustomerFilters({
      search,
      status,
    });

    const [customers] = await connection.execute(
      `SELECT
        id,
        full_name,
        email,
        phone,
        role,
        is_active,
        created_at,
        updated_at
      FROM users
      WHERE ${whereClause}
      ORDER BY created_at DESC, id DESC
      LIMIT ? OFFSET ?`,
      [...values, limit, offset],
    );

    return customers;
  } catch (error) {
    console.error("findCustomers error:", error.message);
    throw error;
  } finally {
    if (connection) {
      connection.release();
    }
  }
};

export const countCustomers = async ({ search, status }) => {
  let connection;

  try {
    connection = await pool.getConnection();

    const { whereClause, values } = buildCustomerFilters({
      search,
      status,
    });

    const [rows] = await connection.execute(
      `SELECT COUNT(*) AS total
      FROM users
      WHERE ${whereClause}`,
      values,
    );

    return rows[0].total;
  } catch (error) {
    console.error("countCustomers error:", error.message);
    throw error;
  } finally {
    if (connection) {
      connection.release();
    }
  }
};

export const findByEmail = async (email) => {
  let connection;

  try {
    connection = await pool.getConnection();

    const [users] = await connection.query(
      "SELECT id FROM users WHERE email = ? LIMIT 1",
      [email],
    );

    return users[0] || null;
  } catch (error) {
    console.error("findByEmail error:", error.message);
    throw error;
  } finally {
    if (connection) {
      connection.release();
    }
  }
};

export const create = async ({
  fullName,
  email,
  passwordHash,
  phone,
  role,
}) => {
  let connection;

  try {
    connection = await pool.getConnection();

    const [result] = await connection.query(
      `
        INSERT INTO users (
          full_name,
          email,
          password_hash,
          phone,
          role
        )
        VALUES (?, ?, ?, ?, ?)
      `,
      [fullName, email, passwordHash, phone || null, role],
    );

    return result.insertId;
  } catch (error) {
    console.error("create user error:", error.message);
    throw error;
  } finally {
    if (connection) {
      connection.release();
    }
  }
};

export const findById = async (id) => {
  let connection;

  try {
    connection = await pool.getConnection();

    const [users] = await connection.query(
      `
        SELECT
          id,
          full_name,
          email,
          phone,
          role,
          is_active,
          created_at,
          updated_at
        FROM users
        WHERE id = ?
        LIMIT 1
      `,
      [id],
    );

    return users[0] || null;
  } catch (error) {
    console.error("findById error:", error.message);
    throw error;
  } finally {
    if (connection) {
      connection.release();
    }
  }
};

export const update = async (
  id,
  { fullName, email, phone, role, isActive },
) => {
  let connection;

  try {
    connection = await pool.getConnection();

    const [result] = await connection.query(
      `
        UPDATE users
        SET
          full_name = ?,
          email = ?,
          phone = ?,
          role = ?,
          is_active = ?,
          auth_version = auth_version + 1
        WHERE id = ?
      `,
      [fullName, email, phone, role, isActive, id],
    );

    return result.affectedRows > 0;
  } catch (error) {
    console.error("update user error:", error.message);
    throw error;
  } finally {
    if (connection) {
      connection.release();
    }
  }
};

export const updateActiveStatus = async (id, isActive) => {
  let connection;

  try {
    connection = await pool.getConnection();

    const [result] = await connection.query(
      `UPDATE users
      SET is_active = ?, auth_version = auth_version + 1
      WHERE id = ?`,
      [isActive ? 1 : 0, id],
    );

    return result.affectedRows > 0;
  } catch (error) {
    console.error("update user active status error:", error.message);
    throw error;
  } finally {
    if (connection) {
      connection.release();
    }
  }
};

export const deactivate = async (id) => {
  let connection;

  try {
    connection = await pool.getConnection();

    const [result] = await connection.query(
      "UPDATE users SET is_active = FALSE, auth_version = auth_version + 1 WHERE id = ?",
      [id],
    );

    return result.affectedRows > 0;
  } catch (error) {
    console.error("deactivate user error:", error.message);
    throw error;
  } finally {
    if (connection) {
      connection.release();
    }
  }
};

export const findForLogin = async (email) => {
  let connection;

  try {
    connection = await pool.getConnection();

    const [users] = await connection.query(
      `SELECT
        id,
        full_name,
        email,
        password_hash,
        phone,
        role,
        is_active,
        auth_version
      FROM users
      WHERE email = ?
      LIMIT 1`,
      [email],
    );

    return users[0] || null;
  } catch (error) {
    console.error("findForLogin error:", error.message);
    throw error;
  } finally {
    if (connection) {
      connection.release();
    }
  }
};
export const startStaffSession = async (user) => {
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const [rows] = await connection.execute("SELECT auth_version FROM users WHERE id=? AND email=? AND role=? AND password_hash=? AND is_active=1 FOR UPDATE", [user.id,user.email,user.role,user.password_hash]);
    if (!rows.length) { await connection.rollback(); return null; }
    const version = Number(rows[0].auth_version) + 1;
    await connection.execute("UPDATE users SET auth_version=? WHERE id=?", [version,user.id]);
    await connection.commit();
    return { ...user, auth_version: version };
  } catch (error) { await connection.rollback(); throw error; }
  finally { connection.release(); }
};
