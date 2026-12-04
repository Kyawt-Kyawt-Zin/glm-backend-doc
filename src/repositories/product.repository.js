import pool from "../helper/db_helper.js";

export const findAll = async () => {
  let connection;

  try {
    connection = await pool.getConnection();

    const [products] = await connection.query(`
      SELECT
        products.id,
        products.category_id,
        categories.name AS category_name,
        products.name,
        products.slug,
        products.description,
        products.target_gender,
        products.is_active,
        products.created_at,
        products.updated_at,
        (
        SELECT 
          product_images.image_path
          FROM product_images
          WHERE product_images.product_id = products.id
          AND product_images.is_primary = 1
          ORDER BY product_images.id ASC
          LIMIT 1
        ) AS primary_image_path,

        (
          SELECT product_images.media_driver
          FROM product_images
          WHERE product_images.product_id = products.id
            AND product_images.is_primary = 1
          ORDER BY product_images.id ASC
          LIMIT 1
        ) AS primary_image_driver,

        (
          SELECT product_images.storage_key
          FROM product_images
          WHERE product_images.product_id = products.id
            AND product_images.is_primary = 1
          ORDER BY product_images.id ASC
          LIMIT 1
        ) AS primary_image_storage_key
      FROM products
      INNER JOIN categories
        ON products.category_id = categories.id
      ORDER BY products.name ASC
    `);

    return products;
  } catch (error) {
    console.error("findAll products error:", error.message);
    throw error;
  } finally {
    if (connection) {
      connection.release();
    }
  }
};

export const findBySlug = async (slug) => {
  const [rows] = await pool.execute(
    "SELECT id FROM products WHERE slug = ? LIMIT 1",
    [slug],
  );

  return rows[0];
};

export const createProduct = async ({
  categoryId,
  name,
  slug,
  description,
  targetGender,
}) => {
  const [result] = await pool.execute(
    `INSERT INTO products (
      category_id,
      name,
      slug,
      description,
      target_gender
    )
    VALUES (?, ?, ?, ?, ?)`,
    [categoryId, name, slug, description || null, targetGender],
  );

  return result.insertId;
};

export const findById = async (id) => {
  const [rows] = await pool.execute(
    `SELECT
      products.id,
      products.category_id,
      categories.name AS category_name,
      products.name,
      products.slug,
      products.description,
      products.target_gender,
      products.is_active,
      products.created_at,
      products.updated_at,
      products.updated_at,
        (
        SELECT 
          product_images.image_path
          FROM product_images
          WHERE product_images.product_id = products.id
          AND product_images.is_primary = 1
          ORDER BY product_images.id ASC
          LIMIT 1
        ) AS primary_image_path,

        (
          SELECT product_images.media_driver
          FROM product_images
          WHERE product_images.product_id = products.id
            AND product_images.is_primary = 1
          ORDER BY product_images.id ASC
          LIMIT 1
        ) AS primary_image_driver,

        (
          SELECT product_images.storage_key
          FROM product_images
          WHERE product_images.product_id = products.id
            AND product_images.is_primary = 1
          ORDER BY product_images.id ASC
          LIMIT 1
        ) AS primary_image_storage_key
      FROM products
    INNER JOIN categories
      ON products.category_id = categories.id
    WHERE products.id = ?
    LIMIT 1`,
    [id],
  );

  return rows[0];
};

export const updateProduct = async (
  id,
  { categoryId, name, slug, description, targetGender, isActive },
) => {
  const [result] = await pool.execute(
    `UPDATE products
    SET
      category_id = ?,
      name = ?,
      slug = ?,
      description = ?,
      target_gender = ?,
      is_active = ?
    WHERE id = ?`,
    [categoryId, name, slug, description, targetGender, isActive, id],
  );

  return result.affectedRows;
};

export const deactivateProduct = async (id) => {
  const [result] = await pool.execute(
    "UPDATE products SET is_active = FALSE WHERE id = ?",
    [id],
  );

  return result.affectedRows;
};

export const setActiveStatus = async (id, isActive) => {
  const [result] = await pool.execute(
    "UPDATE products SET is_active = ? WHERE id = ?",
    [isActive, id],
  );

  return result.affectedRows;
};

export const findPopularProducts = async () => {
  const [products] = await pool.execute(`
    SELECT
      p.id,
      p.category_id,
      c.name AS category_name,
      p.name,
      p.slug,
      p.description,
      p.target_gender,
      p.is_active,
      p.created_at,
      p.updated_at,

      (
        SELECT MIN(pv.price)
        FROM product_variants AS pv
        WHERE pv.product_id = p.id
          AND pv.is_active = TRUE
          AND (pv.fulfillment_type = 'preorder' OR
               (pv.fulfillment_type = 'in_stock' AND pv.stock_quantity > 0))
      ) AS starting_price,

      (
        SELECT pi.image_path
        FROM product_images AS pi
        WHERE pi.product_id = p.id
          AND pi.is_primary = 1
        ORDER BY pi.id ASC
        LIMIT 1
      ) AS primary_image_path,

      (
        SELECT pi.media_driver
        FROM product_images AS pi
        WHERE pi.product_id = p.id
          AND pi.is_primary = 1
        ORDER BY pi.id ASC
        LIMIT 1
      ) AS primary_image_driver,

      (
        SELECT pi.storage_key
        FROM product_images AS pi
        WHERE pi.product_id = p.id
          AND pi.is_primary = 1
        ORDER BY pi.id ASC
        LIMIT 1
      ) AS primary_image_storage_key,

      COALESCE(sales.total_sold, 0) AS total_sold

    FROM products AS p

    INNER JOIN categories AS c
      ON p.category_id = c.id

    LEFT JOIN (
      SELECT
        oi.product_id,
        SUM(oi.quantity) AS total_sold
      FROM order_items AS oi
      INNER JOIN orders AS o
        ON oi.order_id = o.id
      WHERE o.status IN ('delivered', 'picked_up')
        AND o.payment_status = 'paid'
      GROUP BY oi.product_id
    ) AS sales
      ON p.id = sales.product_id

    WHERE p.is_active = TRUE
      AND c.is_active = TRUE
      AND c.deleted_at IS NULL

    ORDER BY total_sold DESC,
             p.created_at DESC,
             p.id DESC

    LIMIT 5
  `);

  return products;
};
