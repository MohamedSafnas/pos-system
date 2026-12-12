const QRCode = require("qrcode");
const { Pool } = require("pg");
const express = require("express");
const cors = require("cors");

const app = express();
require("dotenv").config();

const release = require('./release-config.cjs').releaseConfig();
const localTest = release.local;
const db = new Pool(release.pool);

//const { load, save } = require("../pos-mobile/localStore");

app.use(
  cors({
    origin: release.origins,
  }),
);

const auth = require("./auth.cjs").createAuth(db,{allowCashiers:localTest || process.env.POS_ENABLE_CASHIERS === "true"});
const {cents,validateCheckoutAmounts,validateCheckoutPermissions}=require("./checkout-validation.cjs");
app.use(auth.middleware);
app.use("/login", express.json({limit:"8kb"}));
app.use(["/add-product", "/update-product/:id"], express.json({ limit: "16mb" }));
app.use(express.json({ limit: "4mb" }));

const costCodeMap = {
  1: "F",
  2: "A",
  3: "N",
  4: "C",
  5: "Y",
  6: "P",
  7: "O",
  8: "I",
  9: "M",
  0: "D",
};

function generateCostCode(cost) {
  const roundedCost = Math.round(Number(cost || 0)).toString();

  return roundedCost
    .split("")
    .map((digit) => costCodeMap[digit] || "")
    .join("");
}

/*app.post("/offline-bill", (req, res) => {
  let data = load();

  const bill = {
    id: Date.now(),
    items: req.body.items,
    total: req.body.total,
    synced: false,
    created_at: new Date()
  };

  data.push(bill);
  save(data);

  res.json({
    message: "Saved offline",
    bill
  });
});*/

/*app.post("/sync-bills", (req, res) => {
  let data = load();

  let unsynced = data.filter(b => !b.synced);

  unsynced.forEach(bill => {
    db.query(
      "INSERT INTO bills (total, created_at) VALUES (?, ?)",
      [bill.total, bill.created_at]
    );

    bill.synced = true;
  });

  save(data);

  res.json({
    message: "Synced successfully",
    count: unsynced.length
  });
});*/

// test route
app.get("/", (req, res) => {
  res.send("POS Cloud Running");
});

app.put("/customer/:id", async (req, res) => {
  try {
    const customerId = req.params.id;
    const { name, phone, membershipLevel } = req.body;

    if (!name || !phone) {
      return res.status(400).json({
        error: "Name and phone are required",
      });
    }

    const result = await db.query(
      `
      UPDATE customers
      SET
        name = $1,
        phone = $2,
        membership_level = COALESCE($3, membership_level)
      WHERE id = $4
      RETURNING *
      `,
      [
        name.trim(),
        phone.trim(),
        membershipLevel || null,
        customerId,
      ],
    );

    if (result.rows.length === 0) {
      return res.status(404).json({
        error: "Customer not found",
      });
    }

    res.json({
      message: "Customer updated successfully",
      customer: result.rows[0],
    });
  } catch (err) {
    console.log("UPDATE CUSTOMER ERROR:", err);
    res.status(500).json({
      error: err.message,
    });
  }
});

app.post("/verify-admin-action", auth.approve);

app.get("/bill-qr/:id", async (req, res) => {
  try {
    const billId = req.params.id;

    const qrData = "bill:" + billId;
    const qrImage = await QRCode.toDataURL(qrData);

    res.json({
      billId,
      qrData,
      qr: qrImage,
    });
  } catch (err) {
    res.json({ error: err.message });
  }
});

app.get("/customer/:phone/requests", async (req, res) => {
  try {
    const phone = req.params.phone;

    const result = await db.query(
      `
      SELECT *
      FROM customer_requests
      WHERE regexp_replace(COALESCE(customer_phone, ''), '[^0-9]', '', 'g')
          = regexp_replace($1, '[^0-9]', '', 'g')
      ORDER BY
        CASE
          WHEN status = 'pending' THEN 1
          WHEN status = 'ordered' THEN 2
          WHEN status = 'arrived' THEN 3
          WHEN status = 'completed' THEN 4
          ELSE 5
        END,
        date_wanted ASC NULLS LAST,
        created_at DESC
      `,
      [phone],
    );

    res.json(result.rows);
  } catch (err) {
    res.json({ error: err.message });
  }
});

app.get("/customer-card/:phone", async (req, res) => {
  try {
    const phone = req.params.phone;

    const customerResult = await db.query(
      `
      SELECT *
      FROM customers
      WHERE regexp_replace(COALESCE(phone, ''), '[^0-9]', '', 'g')
          = regexp_replace($1, '[^0-9]', '', 'g')
      `,
      [phone],
    );

    if (customerResult.rows.length === 0) {
      return res.json({ error: "Customer not found" });
    }

    let customer = customerResult.rows[0];

    if (!customer.card_number) {
      const cardNumber = "TC-" + String(customer.id).padStart(6, "0");

      const updateResult = await db.query(
        `
        UPDATE customers
        SET card_number = $1,
            card_issued_at = COALESCE(card_issued_at, CURRENT_TIMESTAMP),
            membership_level = COALESCE(membership_level, 'Premium')
        WHERE id = $2
        RETURNING *
        `,
        [cardNumber, customer.id],
      );

      customer = updateResult.rows[0];
    }

    const qrData = "customer:" + customer.phone;
    const qr = await QRCode.toDataURL(qrData);

    res.json({
      customer,
      qrData,
      qr,
    });
  } catch (err) {
    res.json({ error: err.message });
  }
});

app.post("/customer-requests", async (req, res) => {
  try {
    const {
      customerName,
      customerPhone,
      requestText,
      suggestion,
      dateAsked,
      dateWanted,
      status,
      notes,
    } = req.body;

    if (!customerPhone || !requestText) {
      return res.json({
        error: "Customer phone and request are required",
      });
    }

    const result = await db.query(
      `
      INSERT INTO customer_requests
      (
        customer_name,
        customer_phone,
        request_text,
        suggestion,
        date_asked,
        date_wanted,
        status,
        notes
      )
      VALUES ($1, $2, $3, $4, COALESCE($5::date, CURRENT_DATE), $6, $7, $8)
      RETURNING *
      `,
      [
        customerName || null,
        customerPhone,
        requestText,
        suggestion || null,
        dateAsked || null,
        dateWanted || null,
        status || "pending",
        notes || null,
      ],
    );

    res.json({
      message: "Customer request saved",
      request: result.rows[0],
    });
  } catch (err) {
    res.json({ error: err.message });
  }
});

app.get("/customer-requests", async (req, res) => {
  try {
    const { status, q } = req.query;

    const result = await db.query(
      `
      SELECT *
      FROM customer_requests
      WHERE
        ($1::text IS NULL OR status = $1)
        AND (
          $2::text IS NULL
          OR customer_name ILIKE '%' || $2 || '%'
          OR customer_phone ILIKE '%' || $2 || '%'
          OR request_text ILIKE '%' || $2 || '%'
          OR suggestion ILIKE '%' || $2 || '%'
        )
      ORDER BY
        CASE
          WHEN status = 'pending' THEN 1
          WHEN status = 'ordered' THEN 2
          WHEN status = 'arrived' THEN 3
          WHEN status = 'completed' THEN 4
          ELSE 5
        END,
        date_wanted ASC NULLS LAST,
        created_at DESC
      `,
      [status || null, q || null],
    );

    res.json(result.rows);
  } catch (err) {
    res.json({ error: err.message });
  }
});

app.patch("/customer-requests/:id", async (req, res) => {
  try {
    const id = req.params.id;

    const {
      customerName,
      customerPhone,
      requestText,
      suggestion,
      dateAsked,
      dateWanted,
      status,
      notes,
    } = req.body;

    const result = await db.query(
      `
      UPDATE customer_requests
      SET
        customer_name = COALESCE($1, customer_name),
        customer_phone = COALESCE($2, customer_phone),
        request_text = COALESCE($3, request_text),
        suggestion = COALESCE($4, suggestion),
        date_asked = COALESCE($5::date, date_asked),
        date_wanted = COALESCE($6::date, date_wanted),
        status = COALESCE($7, status),
        notes = COALESCE($8, notes),
        updated_at = CURRENT_TIMESTAMP
      WHERE id = $9
      RETURNING *
      `,
      [
        customerName || null,
        customerPhone || null,
        requestText || null,
        suggestion || null,
        dateAsked || null,
        dateWanted || null,
        status || null,
        notes || null,
        id,
      ],
    );

    if (result.rows.length === 0) {
      return res.json({ error: "Customer request not found" });
    }

    res.json({
      message: "Customer request updated",
      request: result.rows[0],
    });
  } catch (err) {
    res.json({ error: err.message });
  }
});

app.delete("/customer-requests/:id", async (req, res) => {
  try {
    const id = req.params.id;

    await db.query("DELETE FROM customer_requests WHERE id = $1", [id]);

    res.json({ message: "Customer request deleted" });
  } catch (err) {
    res.json({ error: err.message });
  }
});

app.get("/customer/:id/purchases", async (req, res) => {
  try {
    const customerId = req.params.id;

    const result = await db.query(
      `
      SELECT
        id,
        created_at,
        subtotal,
        discount,
        total,
        payment_method,
        points_earned,
        points_redeemed,
        point_discount,
        paid_amount,
        due_amount,
        due_status
      FROM bills
      WHERE customer_id = $1
      ORDER BY created_at DESC
      `,
      [customerId],
    );

    res.json(result.rows);
  } catch (err) {
    res.json({ error: err.message });
  }
});

app.get("/sales-chart", async (req, res) => {
  try {
    const mode = req.query.mode || "month";
    const customDate = req.query.date;
    const customStart = req.query.start;
    const customEnd = req.query.end;

    const now = new Date();

    const startOfDay = (date) => {
      const d = new Date(date);
      d.setHours(0, 0, 0, 0);
      return d;
    };

    const addDays = (date, days) => {
      const d = new Date(date);
      d.setDate(d.getDate() + days);
      return d;
    };

    let startDate;
    let endDate;
    let bucket = "day";
    let interval = "1 day";

    if (mode === "day") {
      startDate = startOfDay(now);
      endDate = addDays(startDate, 1);
      bucket = "hour";
      interval = "1 hour";
    } else if (mode === "week") {
      const d = startOfDay(now);
      const day = d.getDay();
      const diffToMonday = day === 0 ? -6 : 1 - day;
      startDate = addDays(d, diffToMonday);
      endDate = addDays(startDate, 7);
      bucket = "day";
      interval = "1 day";
    } else if (mode === "month") {
      startDate = new Date(now.getFullYear(), now.getMonth(), 1);
      endDate = new Date(now.getFullYear(), now.getMonth() + 1, 1);
      bucket = "day";
      interval = "1 day";
    } else if (mode === "year") {
      startDate = new Date(now.getFullYear(), 0, 1);
      endDate = new Date(now.getFullYear() + 1, 0, 1);
      bucket = "month";
      interval = "1 month";
    } else if (mode === "custom_day") {
      startDate = startOfDay(customDate || now);
      endDate = addDays(startDate, 1);
      bucket = "hour";
      interval = "1 hour";
    } else if (mode === "custom_range") {
      startDate = startOfDay(customStart || now);
      endDate = addDays(startOfDay(customEnd || customStart || now), 1);
      bucket = "day";
      interval = "1 day";
    } else {
      startDate = new Date(now.getFullYear(), now.getMonth(), 1);
      endDate = new Date(now.getFullYear(), now.getMonth() + 1, 1);
      bucket = "day";
      interval = "1 day";
    }

    const result = await db.query(
      `
      WITH periods AS (
        SELECT generate_series(
          date_trunc($3, $1::timestamp),
          date_trunc($3, ($2::timestamp - INTERVAL '1 second')),
          $4::interval
        ) AS bucket
      ),

      bill_summary AS (
        SELECT
          date_trunc($3, created_at) AS bucket,
          COUNT(*) AS total_bills,
          COALESCE(SUM(subtotal), 0) AS gross_sales,
          COALESCE(SUM(total), 0) AS bill_sales,
          COALESCE(SUM(discount), 0) AS manual_discounts,
          COALESCE(SUM(point_discount), 0) AS point_discounts
        FROM bills
        WHERE created_at >= $1
          AND created_at < $2
        GROUP BY 1
      ),

      return_summary AS (
        SELECT
          date_trunc($3, COALESCE(r.created_at, b.created_at)) AS bucket,
          COALESCE(SUM(r.price * r.qty), 0) AS returns_amount
        FROM returns r
        LEFT JOIN bills b ON b.id = r.bill_id
        WHERE COALESCE(r.created_at, b.created_at) >= $1
          AND COALESCE(r.created_at, b.created_at) < $2
        GROUP BY 1
      ),

      profit_summary AS (
        SELECT
          date_trunc($3, b.created_at) AS bucket,
          COALESCE(SUM(
            (bi.price - COALESCE(bi.cost, 0)) *
            GREATEST(COALESCE(bi.qty, 1) - COALESCE(bi.returned_qty, 0), 0)
          ), 0) AS item_profit
        FROM bill_items bi
        JOIN bills b ON b.id = bi.bill_id
        WHERE b.created_at >= $1
          AND b.created_at < $2
        GROUP BY 1
      )

      SELECT
        p.bucket,
        CASE
          WHEN $3 = 'hour' THEN TO_CHAR(p.bucket, 'HH24:00')
          WHEN $3 = 'month' THEN TO_CHAR(p.bucket, 'Mon YYYY')
          ELSE TO_CHAR(p.bucket, 'YYYY-MM-DD')
        END AS label,

        COALESCE(bs.total_bills, 0) AS "totalBills",
        COALESCE(bs.gross_sales, 0) AS "grossSales",
        GREATEST(
          COALESCE(bs.bill_sales, 0) - COALESCE(rs.returns_amount, 0),
          0
        ) AS "netSales",
        COALESCE(rs.returns_amount, 0) AS "returnsAmount",
        COALESCE(bs.manual_discounts, 0) AS "manualDiscounts",
        COALESCE(bs.point_discounts, 0) AS "pointDiscounts",
        (
          COALESCE(ps.item_profit, 0)
          - COALESCE(bs.manual_discounts, 0)
          - COALESCE(bs.point_discounts, 0)
        ) AS "profit"
      FROM periods p
      LEFT JOIN bill_summary bs ON bs.bucket = p.bucket
      LEFT JOIN return_summary rs ON rs.bucket = p.bucket
      LEFT JOIN profit_summary ps ON ps.bucket = p.bucket
      ORDER BY p.bucket ASC
      `,
      [startDate, endDate, bucket, interval],
    );

    res.json({
      mode,
      startDate,
      endDate,
      bucket,
      data: result.rows,
    });
  } catch (err) {
    res.json({ error: err.message });
  }
});

app.get("/product-sales", async (req, res) => {
  try {
    const result = await db.query(`
      WITH variant_sales AS (
        SELECT
          bi.product_id,
          bi.variant_id,
          COALESCE(p.name, bi.product_name) AS product_name,
          COALESCE(p.gender, '') AS gender,
          COALESCE(p.category, '') AS category,
          COALESCE(p.subcategory, '') AS subcategory,
          bi.size,
          bi.color, bi.variant_attributes,
          SUM(COALESCE(bi.qty, 1)) AS sold_qty,
          SUM(COALESCE(bi.returned_qty, 0)) AS returned_qty,
          SUM(COALESCE(bi.qty, 1)) - SUM(COALESCE(bi.returned_qty, 0)) AS net_qty,
          SUM(bi.price * COALESCE(bi.qty, 1)) AS gross_revenue,
          SUM(bi.price * COALESCE(bi.returned_qty, 0)) AS returned_amount,
          SUM(
  CASE
    WHEN COALESCE(bi.qty, 1) > 0 THEN
      COALESCE(bi.line_total, bi.price * COALESCE(bi.qty, 1))
      *
      (
        GREATEST(
          COALESCE(bi.qty, 1) - COALESCE(bi.returned_qty, 0),
          0
        )
        / COALESCE(bi.qty, 1)::numeric
      )
    ELSE 0
  END
) AS net_revenue,
          SUM(
  CASE
    WHEN COALESCE(bi.qty, 1) > 0 THEN
      (
        COALESCE(bi.line_total, bi.price * COALESCE(bi.qty, 1))
        *
        (
          GREATEST(
            COALESCE(bi.qty, 1) - COALESCE(bi.returned_qty, 0),
            0
          )
          / COALESCE(bi.qty, 1)::numeric
        )
      )
      -
      (
        COALESCE(bi.cost, 0)
        *
        GREATEST(
          COALESCE(bi.qty, 1) - COALESCE(bi.returned_qty, 0),
          0
        )
      )
    ELSE 0
  END
) AS profit
        FROM bill_items bi
        LEFT JOIN products p ON p.id = bi.product_id
        GROUP BY
          bi.product_id,
          bi.variant_id,
          p.name,
          bi.product_name,
          p.gender,
          p.category,
          p.subcategory,
          bi.size, bi.color, bi.variant_attributes
      )

      SELECT
        product_id,
        product_name,
        gender,
        category,
        subcategory,
        SUM(sold_qty) AS "soldQty",
        SUM(returned_qty) AS "returnedQty",
        SUM(net_qty) AS "netQty",
        SUM(gross_revenue) AS "grossRevenue",
        SUM(returned_amount) AS "returnedAmount",
        SUM(net_revenue) AS "netRevenue",
        SUM(profit) AS "profit",
        STRING_AGG(
          CASE
            WHEN size IS NOT NULL THEN size || CASE WHEN COALESCE(color,'') <> '' THEN ' / ' || color ELSE '' END || CASE WHEN coalesce(variant_attributes,'{}'::jsonb)<>'{}'::jsonb THEN ' / ' || (SELECT string_agg(key||': '||value, ' / ' ORDER BY key) FROM jsonb_each_text(variant_attributes)) ELSE '' END || ': ' || net_qty
            ELSE NULL
          END,
          ', '
          ORDER BY size, color
        ) AS "sizeSummary"
      FROM variant_sales
      GROUP BY
        product_id,
        product_name,
        gender,
        category,
        subcategory
      ORDER BY "netQty" DESC
    `);

    res.json(result.rows);
  } catch (err) {
    res.json({ error: err.message });
  }
});

app.get("/cash-flow", async (req, res) => {
  try {
    const result = await db.query(`
      SELECT
        COALESCE((SELECT SUM(total) FROM bills), 0) AS "netSales",
        COALESCE((SELECT SUM(subtotal) FROM bills), 0) AS "grossSales",
        (
  COALESCE((SELECT SUM(discount) FROM bills), 0)
  +
  COALESCE((SELECT SUM(item_discount) FROM bill_items), 0)
) AS "manualDiscounts",
        COALESCE((SELECT SUM(point_discount) FROM bills), 0) AS "pointDiscounts",
        COALESCE((SELECT SUM(price * qty) FROM returns), 0) AS "returnsAmount",

        COALESCE((
          SELECT SUM(total)
          FROM bills
          WHERE payment_method = 'Cash'
        ), 0) AS "cashSales",

        COALESCE((
          SELECT SUM(total)
          FROM bills
          WHERE payment_method = 'Card'
        ), 0) AS "cardSales",

        COALESCE((
          SELECT SUM(total)
          FROM bills
          WHERE payment_method = 'Transfer'
        ), 0) AS "transferSales",

        COALESCE((
  SELECT SUM(
    CASE
      WHEN COALESCE(qty, 1) > 0 THEN
        (
          COALESCE(line_total, price * COALESCE(qty, 1))
          *
          (
            GREATEST(
              COALESCE(qty, 1) - COALESCE(returned_qty, 0),
              0
            )
            / COALESCE(qty, 1)::numeric
          )
        )
        -
        (
          COALESCE(cost, 0)
          *
          GREATEST(
            COALESCE(qty, 1) - COALESCE(returned_qty, 0),
            0
          )
        )
      ELSE 0
    END
  )
  FROM bill_items
), 0)
-
COALESCE((SELECT SUM(point_discount) FROM bills), 0)
AS "profit"
    `);

    res.json(result.rows[0]);
  } catch (err) {
    res.json({ error: err.message });
  }
});

app.get("/customers", async (req, res) => {
  try {
    const result = await db.query(`
      SELECT
        id,
        name,
        phone,
        points,
        total_spent,
        total_due,
        COALESCE(store_credit, 0) AS store_credit,
        created_at
      FROM customers
      ORDER BY id DESC
    `);

    res.json(result.rows);
  } catch (err) {
    res.json({ error: err.message });
  }
});

app.get("/customer/:phone", async (req, res) => {
  try {
    const phone = req.params.phone;

    const result = await db.query(
      `
      SELECT
        id,
        name,
        phone,
        points,
        total_spent,
        total_due,
        COALESCE(store_credit, 0) AS store_credit,
        created_at
      FROM customers
      WHERE regexp_replace(COALESCE(phone, ''), '[^0-9]', '', 'g')
          = regexp_replace($1, '[^0-9]', '', 'g')
      `,
      [phone],
    );

    if (result.rows.length === 0) {
      return res.json({ error: "Customer not found" });
    }

    res.json(result.rows[0]);
  } catch (err) {
    res.json({ error: err.message });
  }
});

app.get("/category-options", async (req, res) => {
  try {
    const result = await db.query(`
      SELECT
        ARRAY_REMOVE(ARRAY_AGG(DISTINCT gender), NULL) AS genders,
        ARRAY_REMOVE(ARRAY_AGG(DISTINCT category), NULL) AS categories,
        ARRAY_REMOVE(ARRAY_AGG(DISTINCT subcategory), NULL) AS subcategories
      FROM products
    `);

    res.json(result.rows[0]);
  } catch (err) {
    res.json({ error: err.message });
  }
});

app.get("/variants", async (req, res) => {
  try {
    const result = await db.query(`
      SELECT
        v.id AS variant_id,
        v.product_id,
        v.size,
        v.color,
        v.color_hex,
        v.attributes,
        ${variantImageColorSQL},
        v.sku,
        COALESCE(v.price, p.price) AS price,
        COALESCE(v.cost, p.cost, 0) AS cost,
        COALESCE(v.cost_code, p.cost_code) AS cost_code,
        v.stock,
        p.name,
        p.category
      FROM product_variants v
      JOIN products p ON p.id = v.product_id
      ORDER BY p.name ASC, v.id ASC
    `);

    res.json(result.rows);
  } catch (err) {
    res.json({ error: err.message });
  }
});

app.get("/variant-qr/:id", async (req, res) => {
  try {
    const id = req.params.id;

    const result = await db.query(
      `
      SELECT
        v.id AS variant_id,
        v.product_id,
        v.size,
        v.color,
        v.color_hex,
        v.attributes,
        ${variantImageColorSQL},
        v.sku,
        COALESCE(v.price, p.price) AS price,
        COALESCE(v.cost_code, p.cost_code) AS cost_code,
        v.stock,
        p.name,
        p.category
      FROM product_variants v
      JOIN products p ON p.id = v.product_id
      WHERE v.id = $1
      `,
      [id],
    );

    if (result.rows.length === 0) {
      return res.json({ error: "Variant not found" });
    }

    const qrData = `variant:${id}`;

    QRCode.toDataURL(qrData, (err, qrImage) => {
      if (err) {
        return res.json({ error: err.message });
      }

      res.json({
        variant: result.rows[0],
        qr: qrImage,
      });
    });
  } catch (err) {
    res.json({ error: err.message });
  }
});

app.post("/add-variant-stock/:id",async(req,res)=>{
 const client=await db.connect();try{const qty=nonnegativeNumber(req.body.qty,undefined,true);if(qty<=0)throw new Error('Quantity must be positive.');await client.query('BEGIN');
 const found=await client.query('SELECT product_id FROM product_variants WHERE id=$1',[req.params.id]);if(!found.rows.length)throw new Error('Variant not found.');
 const parent=await client.query('SELECT stock FROM products WHERE id=$1 FOR UPDATE',[found.rows[0].product_id]);if(!parent.rows.length)throw new Error('Product not found.');
 const used=await client.query('SELECT coalesce(sum(stock),0) AS allocated FROM product_variants WHERE product_id=$1',[found.rows[0].product_id]);if(Number(used.rows[0].allocated)+qty>Number(parent.rows[0].stock))throw new Error('Quantity exceeds unallocated product stock.');
 const updated=await client.query('UPDATE product_variants SET stock=coalesce(stock,0)+$1 WHERE id=$2 RETURNING *',[qty,req.params.id]);if(!updated.rows.length)throw new Error('Variant not found.');await client.query('COMMIT');res.json({message:'Variant stock updated',variant:updated.rows[0]});
 }catch(err){await client.query('ROLLBACK');res.status(400).json({error:err.message});}finally{client.release();}
});

app.put("/update-variant/:id",async(req,res)=>{
 const client=await db.connect();try{
  await client.query('BEGIN');
  const lookup=await client.query('SELECT product_id FROM product_variants WHERE id=$1',[req.params.id]);if(!lookup.rows.length)throw new Error('Variant not found.');
  const parents=await client.query('SELECT * FROM products WHERE id=$1 FOR UPDATE',[lookup.rows[0].product_id]);if(!parents.rows.length)throw new Error('Product not found.');
  const current=await client.query('SELECT * FROM product_variants WHERE id=$1 AND product_id=$2 FOR UPDATE',[req.params.id,parents.rows[0].id]);if(!current.rows.length)throw new Error('Variant not found.');
  const old=current.rows[0];const v=parseVariant({...old,...req.body},parents.rows[0]);
  const used=await client.query('SELECT coalesce(sum(stock),0) AS allocated FROM product_variants WHERE product_id=$1 AND id<>$2',[old.product_id,old.id]);if(Number(used.rows[0].allocated)+v.stock>Number(parents.rows[0].stock))throw new Error('Quantity exceeds unallocated product stock.');
  // Existing IDs and option identity remain immutable. Create a new combination instead of relabeling existing stock.
  if(v.size!==old.size||v.color!==old.color||JSON.stringify(Object.entries(v.attributes).sort())!==JSON.stringify(Object.entries(old.attributes||{}).sort()))throw new Error('Existing option identity cannot be changed. Create a new variant.');
  const updated=await client.query('UPDATE product_variants SET color_hex=$1,price=$2,cost=$3,cost_code=$4,stock=$5 WHERE id=$6 RETURNING *',[v.colorHex,v.price,v.cost,generateCostCode(v.cost),v.stock,old.id]);
  await client.query('COMMIT');res.json({message:'Variant updated',variant:updated.rows[0]});
 }catch(err){await client.query('ROLLBACK');res.status(400).json({error:err.message});}finally{client.release();}
});

app.get("/variant/:id", async (req, res) => {
  try {
    const id = req.params.id;

    const result = await db.query(
      `
      SELECT
        v.id AS variant_id,
        v.product_id,
        v.size,
        v.color,
        v.color_hex,
        v.attributes,
        ${variantImageColorSQL},
        v.sku,
        COALESCE(v.price, p.price) AS price,
        COALESCE(v.cost, p.cost, 0) AS cost,
        COALESCE(v.cost_code, p.cost_code) AS cost_code,
        v.stock,
        p.name,
        p.category
      FROM product_variants v
      JOIN products p ON p.id = v.product_id
      WHERE v.id = $1
      `,
      [id],
    );

    if (result.rows.length === 0) {
      return res.json({ error: "Variant not found" });
    }

    res.json(result.rows[0]);
  } catch (err) {
    res.json({ error: err.message });
  }
});

app.get("/product/:id/variants", async (req, res) => {
  try {
    const productId = req.params.id;

    const result = await db.query(
      `
      SELECT v.*, ${variantImageColorSQL}
      FROM product_variants v
      WHERE v.product_id = $1
      ORDER BY v.id ASC
      `,
      [productId],
    );

    res.json(result.rows);
  } catch (err) {
    res.json({ error: err.message });
  }
});

// New product/variant writes validate the entire batch before any inventory changes.
function nonnegativeNumber(value, fallback, integer=false) {
  const raw = value === '' || value == null ? fallback : value;
  if (raw === '' || raw == null || typeof raw === 'boolean' || !['string','number'].includes(typeof raw)) throw new Error('Invalid quantity or price.');
  const n=Number(raw);
  if(!Number.isFinite(n)||n<0||(integer&&(!Number.isSafeInteger(n)||n>2147483647))) throw new Error('Invalid quantity or price.');
  return n;
}
function parseAttributes(input) {
  if(input==null)return {};
  if(typeof input!=='object'||Array.isArray(input)||Object.keys(input).length>4)throw new Error('A variant supports up to four custom attributes.');
  const entries=[];const used=new Set();
  for(const [rawKey,rawValue] of Object.entries(input)) {
    const key=rawKey.trim().toLowerCase();
    const value=typeof rawValue==='string'?rawValue.trim():'';
    if(!/^[a-z0-9][a-z0-9 _-]{0,39}$/.test(key)||['size','color','__proto__','constructor','prototype'].includes(key)||used.has(key)||!value||value.length>60)throw new Error('Invalid custom attribute.');
    used.add(key);entries.push([key,value]);
  }
  return Object.fromEntries(entries.sort(([a],[b])=>a.localeCompare(b)));
}
function parseVariant(input,parent) {
  if(!input||typeof input!=='object'||Array.isArray(input))throw new Error('Invalid variant.');
  const size=String(input.size??'').trim(),color=String(input.color??'').trim();
  const colorHex=String(input.color_hex??'').trim().toUpperCase()||null;
  if(!size||size.length>100||color.length>100||(colorHex&&!/^#[0-9A-F]{6}$/.test(colorHex)))throw new Error('Invalid size, color or color HEX.');
  const attributes=parseAttributes(input.attributes);
  return {size,color,colorHex,attributes,stock:nonnegativeNumber(input.stock,0,true),price:nonnegativeNumber(input.price,parent.price),cost:nonnegativeNumber(input.cost,parent.cost??0)};
}
function parsePhotos(changes) {
  if(changes==null)return [];
  if(typeof changes!=='object'||Array.isArray(changes)||Object.keys(changes).length>10)throw new Error('Choose at most ten photo changes at a time.');
  const seen=new Set();const result=[];let total=0;
  for(const [rawColor,uri] of Object.entries(changes)){
    let raw=rawColor,slot=1;
    if(rawColor.startsWith('[')){try{const key=JSON.parse(rawColor);if(Array.isArray(key)&&key.length===2&&typeof key[0]==='string'&&Number.isInteger(key[1])){raw=key[0];slot=key[1];}}catch{ /* old color name */ }}
    const color=raw.trim().toLowerCase(), key=JSON.stringify([color,slot]);
    if(color.length>100||slot<1||slot>5||seen.has(key))throw new Error('Invalid or duplicate photo slot.');seen.add(key);
    if(uri===null){result.push({color,slot,bytes:null});continue;}
    if(typeof uri!=='string'||uri.length>1398128)throw new Error('Photo exceeds 1 MiB.');
    const match=/^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/]+={0,2})$/.exec(uri);
    if(!match)throw new Error('Only JPEG, PNG and WebP photos are supported.');
    const bytes=Buffer.from(match[2],'base64');
    const magic=match[1]==='image/jpeg'?bytes[0]===255&&bytes[1]===216&&bytes[2]===255:match[1]==='image/png'?bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])):bytes.subarray(0,4).toString()==='RIFF'&&bytes.subarray(8,12).toString()==='WEBP';
    total+=bytes.length;if(!magic||bytes.length>1048576||total>10*1024*1024)throw new Error('Invalid photo or total photo size exceeds 10 MiB.');
    result.push({color,slot,bytes,mime:match[1]});
  }
  return result;
}
// Server-only credentials. Never expose these through EXPO_PUBLIC variables.
function photoStorageConfig(){
 const url=String(process.env.PHOTO_SUPABASE_URL||'').replace(/\/$/,'');
 const key=process.env.PHOTO_SUPABASE_SECRET_KEY||process.env.PHOTO_SUPABASE_SERVICE_ROLE_KEY;
 const bucket=process.env.PHOTO_SUPABASE_BUCKET||'pos-product-photos';
 if(localTest&&!url&&!key&&process.env.PHOTO_STORAGE_MODE==='database')return null;
 if(localTest)throw new Error("Local security test must use database photo mode with no cloud credentials.");
 if(!/^https:\/\/[a-z0-9-]+\.supabase\.co$/.test(url)||!key||!/^[a-zA-Z0-9_-]{1,63}$/.test(bucket))throw new Error('Configure private staging photo storage on the backend first.');
 return {url,key,bucket};
}
async function photoStorageRequest(config,path,method,body,mime){
 const prefix=method==='GET'?'object/authenticated':'object';
 const response=await fetch(`${config.url}/storage/v1/${prefix}/${config.bucket}/${path.split('/').map(encodeURIComponent).join('/')}`,{method,headers:{apikey:config.key,...(config.key.startsWith("sb_secret_")?{}:{Authorization:`Bearer ${config.key}`}),...(mime?{'Content-Type':mime}:{}),...(method==='POST'?{'x-upsert':'false'}:{})},...(body?{body}:{}),signal:AbortSignal.timeout(20000)});
 if(!response.ok)throw new Error('Private photo storage request failed ('+response.status+').');
 return response;
}
async function savePhotos(client,productId,photos) {
  for(const photo of photos){
    if(photo.bytes===null){await client.query('DELETE FROM product_images WHERE product_id=$1 AND color=$2 AND slot=$3',[productId,photo.color,photo.slot]);continue;}
    if(photo.color){const matches=await client.query('SELECT 1 FROM product_variants WHERE product_id=$1 AND lower(color)=$2 LIMIT 1',[productId,photo.color]);if(!matches.rows.length)throw new Error('Photo color must match a saved variant.');}
    const metadata = await require('sharp')(photo.bytes,{limitInputPixels:2560000}).metadata();
    if (!metadata.width || !metadata.height || metadata.width>1600 || metadata.height>1600 || (metadata.pages||1)>1 || metadata.format!==photo.mime.split('/')[1]) throw new Error('Invalid photo dimensions or format. Maximum 1600 pixels per side.');
    let path=null;
    const config=photoStorageConfig();
    if(config){path=`products/${productId}/${require('node:crypto').randomUUID()}.${photo.mime.split('/')[1]}`;await photoStorageRequest(config,path,'POST',photo.bytes,photo.mime);}
    // Immutable object paths prevent a rolled-back edit from overwriting the prior image.
    // Unreferenced objects are retained for manual, offline reconciliation after backup.
    await client.query(`INSERT INTO product_images(product_id,color,slot,mime_type,image_bytes,storage_path) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(product_id,color,slot) DO UPDATE SET mime_type=EXCLUDED.mime_type,image_bytes=EXCLUDED.image_bytes,storage_path=EXCLUDED.storage_path,updated_at=now()`,[productId,photo.color,photo.slot,photo.mime,path?null:photo.bytes,path]);
  }
}
async function insertVariants(client,parent,inputs){
  if(!Array.isArray(inputs)||!inputs.length||inputs.length>300)throw new Error('Enter 1â€“300 variants.');
  const variants=inputs.map(v=>parseVariant(v,parent));
  const existing=await client.query('SELECT COALESCE(SUM(stock),0) AS allocated FROM product_variants WHERE product_id=$1',[parent.id]);
  if(variants.reduce((sum,v)=>sum+v.stock,0)+Number(existing.rows[0].allocated)>Number(parent.stock))throw new Error('Variant quantities exceed unallocated product stock.');
  const result=[];
  for(const v of variants){
    const row=await client.query(`INSERT INTO product_variants(product_id,size,color,color_hex,attributes,price,cost,cost_code,stock) VALUES($1,$2,$3,$4,$5::jsonb,$6,$7,$8,$9) RETURNING *`,[parent.id,v.size,v.color,v.colorHex,JSON.stringify(v.attributes),v.price,v.cost,generateCostCode(v.cost),v.stock]);
    const saved=row.rows[0];const sku=`${parent.id}-V${saved.id}`;
    await client.query('UPDATE product_variants SET sku=$1 WHERE id=$2',[sku,saved.id]);result.push({...saved,sku});
  }
  return result;
}
// Product-image rows are not included in list/cache payloads.
const variantImageColorSQL=`CASE WHEN v.color<>'' AND EXISTS(SELECT 1 FROM product_images im WHERE im.product_id=v.product_id AND im.color=lower(v.color)) THEN lower(v.color) WHEN EXISTS(SELECT 1 FROM product_images im WHERE im.product_id=v.product_id AND im.color='') THEN '' ELSE NULL END AS image_color`;
const productImageSQL=`CASE WHEN EXISTS(SELECT 1 FROM product_images im WHERE im.product_id=p.id AND im.color='') THEN '' ELSE NULL END AS image_color, ARRAY(SELECT jsonb_build_array(color,slot)::text FROM product_images im WHERE im.product_id=p.id ORDER BY color,slot) AS image_colors`;
app.get('/product-image/:id',async(req,res)=>{
 try{const color=String(req.query.color??'').trim().toLowerCase();const slot=req.query.slot==null?null:Number(req.query.slot);if(!/^\d+$/.test(req.params.id)||color.length>100||(slot!==null&&(!Number.isInteger(slot)||slot<1||slot>5)))return res.sendStatus(400);
 const result=await db.query('SELECT mime_type,image_bytes,storage_path FROM product_images WHERE product_id=$1 AND color=$2 AND ($3::integer IS NULL OR slot=$3) ORDER BY slot LIMIT 1',[req.params.id,color,slot]);if(!result.rows.length)return res.sendStatus(404);
 const row=result.rows[0];let bytes=row.image_bytes;
 if(row.storage_path){const config=photoStorageConfig();if(!config)throw new Error('Cloud storage not configured.');const response=await photoStorageRequest(config,row.storage_path,'GET');bytes=Buffer.from(await response.arrayBuffer());}
 if(!bytes||bytes.length>1048576)throw new Error('Invalid stored photo.');
 res.set('X-Content-Type-Options','nosniff');res.set('Cache-Control','private, no-store');
 if(req.query.thumb==='1'){
   const thumbnail=await require('sharp')(bytes,{limitInputPixels:16000000}).rotate().resize(320,320,{fit:'inside',withoutEnlargement:true}).flatten({background:'#ffffff'}).jpeg({quality:78}).toBuffer();
   return res.type('image/jpeg').send(thumbnail);
 }
 res.type(row.mime_type).send(bytes);
 }catch(err){res.sendStatus(500);}
});

app.post('/add-variants', async (req,res) => {
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    const parent = await client.query('SELECT * FROM products WHERE id=$1 FOR UPDATE',[req.body.product_id]);
    if (!parent.rows.length) throw new Error('Product not found.');
    const variants = await insertVariants(client,parent.rows[0],req.body.variants);
    await client.query('COMMIT');
    res.json({message:'Variants saved',variants});
  } catch(err) { await client.query('ROLLBACK'); res.status(400).json({error:err.code==='23505'?'A variant combination already exists. No variants were saved.':err.message}); }
  finally { client.release(); }
});
app.post('/add-variant', async (req,res) => {
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    const parent = await client.query('SELECT * FROM products WHERE id=$1 FOR UPDATE',[req.body.product_id]);
    if (!parent.rows.length) throw new Error('Product not found.');
    const [variant] = await insertVariants(client,parent.rows[0],[req.body]);
    await client.query('COMMIT');
    res.json({message:'Variant saved',variant});
  } catch(err) { await client.query('ROLLBACK'); res.status(400).json({error:err.code==='23505'?'Variant already exists. Existing stock was not changed.':err.message}); }
  finally { client.release(); }
});

app.get("/product-qr/:id", async (req, res) => {
  try {
    const id = req.params.id;

    const result = await db.query(`SELECT p.*, ${productImageSQL} FROM products p WHERE p.id=$1`, [id]);

    if (result.rows.length === 0) {
      return res.json({ error: "Product not found" });
    }

    const qrData = `product:${id}`;

    QRCode.toDataURL(qrData, (err, qrImage) => {
      if (err) {
        return res.json({ error: err.message });
      }

      res.json({
        product: result.rows[0],
        qr: qrImage,
      });
    });
  } catch (err) {
    res.json({ error: err.message });
  }
});

app.post("/add-stock/:id", async (req, res) => {
  try {
    const id = req.params.id;
    const qty = nonnegativeNumber(req.body.qty,undefined,true);
    if(qty<=0)throw new Error("Quantity must be positive.");

    const result = await db.query(
      `
      UPDATE products
      SET stock = stock + $1
      WHERE id = $2
      RETURNING *
      `,
      [Number(qty), id],
    );

    if (result.rows.length === 0) {
      return res.json({ error: "Product not found" });
    }

    res.json({
      message: "Stock updated",
      product: result.rows[0],
    });
  } catch (err) {
    res.json({ error: err.message });
  }
});

app.put("/update-product/:id",async(req,res)=>{
 const client=await db.connect();
 try{
  const {name,gender,category,subcategory,price,stock,cost,photoChanges}=req.body;
  const photos=parsePhotos(photoChanges);
  const qty=nonnegativeNumber(stock,undefined,true),selling=nonnegativeNumber(price,undefined),purchase=nonnegativeNumber(cost,0);
  if(!String(name||'').trim())throw new Error('Product name required.');
  await client.query('BEGIN');
  const parent=await client.query('SELECT id FROM products WHERE id=$1 FOR UPDATE',[req.params.id]);if(!parent.rows.length)throw new Error('Product not found.');
  const used=await client.query('SELECT coalesce(sum(stock),0) AS allocated FROM product_variants WHERE product_id=$1',[req.params.id]);
  if(qty<Number(used.rows[0].allocated))throw new Error('Total stock cannot be lower than stock allocated to variants. Edit the variant quantities first.');
  const result=await client.query(`UPDATE products SET name=$1,gender=$2,category=$3,subcategory=$4,price=$5,stock=$6,cost=$7,cost_code=$8 WHERE id=$9 RETURNING *`,[String(name).trim(),gender||null,category||null,subcategory||null,selling,qty,purchase,generateCostCode(purchase),req.params.id]);
  await savePhotos(client,req.params.id,photos);
  await client.query('COMMIT');res.json({message:'Product updated',product:result.rows[0]});
 }catch(err){await client.query('ROLLBACK');res.status(400).json({error:err.message});}finally{client.release();}
});

app.post("/return-bill-item", async (req, res) => {
  const client = await db.connect();

  try {
    const {
      billId,
      billItemId,
      qty,
      reason,
      itemCondition,
      returnType,
      restock,
      override,
      overrideReason,
      adjustDueFirst,
    } = req.body;

    const returnQty = Number(qty || 0);

    if (!billId || !billItemId || !Number.isSafeInteger(returnQty) || returnQty <= 0) {
      return res.json({
        error: "Bill item and valid return quantity required",
      });
    }

    await client.query("BEGIN");
    if (override) {
      const approval = await client.query("SELECT approval_reason FROM public.pos_sessions WHERE token_hash=$1 AND approved_bill_id=$2 AND approval_expires_at>now()",[req.sessionHash,billId]);
      if(req.user.role!=="admin"||!approval.rows.length)throw new Error("Administrator approval required for this bill");
      req.approvedReturnReason=approval.rows[0].approval_reason;
    }

    const itemResult = await client.query(
      `
  SELECT
    bi.*,
    b.customer_id,
    b.customer_phone,
    b.discount AS bill_discount,
    b.point_discount,
    b.due_amount AS bill_due_amount,
    b.total AS bill_total,
    b.return_deadline,
    b.created_at AS bill_date
  FROM bill_items bi
  JOIN bills b ON b.id = bi.bill_id
  WHERE bi.id = $1
    AND bi.bill_id = $2
  FOR UPDATE OF bi, b
  `,
      [billItemId, billId],
    );

    if (itemResult.rows.length === 0) {
      throw new Error("Bill item not found");
    }

    const item = itemResult.rows[0];

    const soldQty = Number(item.qty || 1);
    const alreadyReturned = Number(item.returned_qty || 0);
    const availableQty = soldQty - alreadyReturned;

    if (returnQty > availableQty) {
      throw new Error("Return quantity exceeds available quantity");
    }

    if (!override && item.return_deadline) {
      const today = new Date();
      const deadline = new Date(item.return_deadline);

      if (today > deadline) {
        throw new Error("Return period expired. Admin override required");
      }
    }

    const billLineTotalResult = await client.query(
      `
  SELECT
    COALESCE(
      SUM(
        CASE
          WHEN COALESCE(line_total, 0) > 0 THEN line_total
          ELSE GREATEST(
  price * COALESCE(qty, 1) - COALESCE(item_discount, 0),
  0
)
        END
      ),
      0
    ) AS bill_line_total
  FROM bill_items
  WHERE bill_id = $1
  `,
      [billId],
    );

    const billLineTotal = Number(
      billLineTotalResult.rows[0]?.bill_line_total || 0,
    );

    const price = Number(item.price || 0);
    const cost = Number(item.cost || 0);
    const itemDiscount = Number(item.item_discount || 0);

    const savedLineTotal = Number(item.line_total || 0);

    /*const itemLineTotal =
      savedLineTotal > 0
        ? savedLineTotal
        : Math.max(price - itemDiscount, 0) * soldQty;*/

        const itemLineTotal =
  savedLineTotal > 0
    ? savedLineTotal
    : Math.max(
        price * soldQty - itemDiscount,
        0
      );



    const billFinalTotal = Number(item.bill_total || 0);

    const itemFinalLineTotal =
      billLineTotal > 0 && billFinalTotal > 0
        ? (itemLineTotal / billLineTotal) * billFinalTotal
        : itemLineTotal;

    const returnUnitValue = soldQty > 0 ? itemFinalLineTotal / soldQty : 0;

    let returnAmount = returnUnitValue * returnQty;
    returnAmount = Number(returnAmount.toFixed(2));

    const selectedReturnType = returnType || "cash_refund";
    const selectedCondition = itemCondition || "good";
    const shouldRestock = restock === false ? false : true;

    if (selectedReturnType === "no_refund") {
      returnAmount = 0;
    }

    let remainingReturnValue = returnAmount;
    let dueAdjustedAmount = 0;
    let cashRefundAmount = 0;
    let storeCreditAmount = 0;
    let exchangeBalanceAmount = 0;

    let customerId = item.customer_id || null;
    const customerPhone = item.customer_phone || "";
    let customerFound = false;

    if (customerId) {
      const customerLock = await client.query(
        `
    SELECT id, total_due, points, phone
    FROM customers
    WHERE id = $1
    FOR UPDATE
    `,
        [customerId],
      );

      if (customerLock.rows.length > 0) {
        customerFound = true;
      }
    }

    if (!customerFound && customerPhone) {
      const customerByPhone = await client.query(
        `
    SELECT id, total_due, points, phone
    FROM customers
    WHERE regexp_replace(COALESCE(phone, ''), '[^0-9]', '', 'g')
        = regexp_replace($1, '[^0-9]', '', 'g')
    FOR UPDATE
    `,
        [customerPhone],
      );

      if (customerByPhone.rows.length > 0) {
        customerId = customerByPhone.rows[0].id;
        customerFound = true;
      }
    }

    let dueBillsRows = [];

    if (adjustDueFirst !== false && remainingReturnValue > 0) {
      const dueBills = await client.query(
        `
    SELECT id, due_amount
    FROM bills
    WHERE due_amount > 0
      AND (
        id = $2
        OR ($1::bigint IS NOT NULL AND customer_id = $1)
        OR (
          $3 <> ''
          AND regexp_replace(COALESCE(customer_phone, ''), '[^0-9]', '', 'g')
              = regexp_replace($3, '[^0-9]', '', 'g')
        )
      )
    ORDER BY
      CASE WHEN id = $2 THEN 0 ELSE 1 END,
      created_at ASC
    FOR UPDATE
    `,
        [customerId || null, billId, customerPhone || ""],
      );

      dueBillsRows = dueBills.rows;

      for (const dueBill of dueBillsRows) {
        if (remainingReturnValue <= 0) break;

        const billDue = Number(dueBill.due_amount || 0);
        const applied = Math.min(remainingReturnValue, billDue);
        const newDue = billDue - applied;
        const newStatus = newDue <= 0 ? "paid" : "partial";

        await client.query(
          `
      UPDATE bills
      SET due_amount = $1,
          due_status = $2
      WHERE id = $3
      `,
          [newDue, newStatus, dueBill.id],
        );

        dueAdjustedAmount += applied;
        remainingReturnValue -= applied;
      }
    }

    console.log("RETURN DUE DEBUG:", {
      billId,
      customerId,
      customerPhone,
      adjustDueFirst,
      returnAmount,
      dueBillsFound: dueBillsRows.length,
      dueAdjustedAmount,
      remainingReturnValue,
    });

    if (selectedReturnType === "cash_refund") {
      cashRefundAmount = remainingReturnValue;
    } else if (selectedReturnType === "store_credit") {
      storeCreditAmount = remainingReturnValue;

      if (customerId && storeCreditAmount > 0) {
        await client.query(
          `
          UPDATE customers
          SET store_credit = COALESCE(store_credit, 0) + $1
          WHERE id = $2
          `,
          [storeCreditAmount, customerId],
        );
      }
    } else if (selectedReturnType === "exchange") {
      exchangeBalanceAmount = remainingReturnValue;

      if (customerId && exchangeBalanceAmount > 0) {
        await client.query(
          `
      UPDATE customers
      SET store_credit = COALESCE(store_credit, 0) + $1
      WHERE id = $2
      `,
          [exchangeBalanceAmount, customerId],
        );
      }
    } else if (selectedReturnType === "due_adjustment") {
      if (adjustDueFirst === false) {
        throw new Error("Due adjustment option requires due reduction enabled");
      }

      if (remainingReturnValue > 0) {
        throw new Error(
          "Customer due is lower than return value. Choose cash refund, store credit, or exchange",
        );
      }
    }

    const pointsToRemove =
      customerId || customerPhone
        ? Math.floor(Number(returnAmount || 0) / 100)
        : 0;

    let updatedCustomer = null;

    if (customerId || customerPhone) {
      const updatedCustomerResult = await client.query(
        `
    UPDATE customers c
    SET
      total_due = COALESCE((
        SELECT SUM(COALESCE(b.due_amount, 0))
        FROM bills b
        WHERE b.due_amount > 0
          AND (
            b.customer_id = c.id
            OR regexp_replace(COALESCE(b.customer_phone, ''), '[^0-9]', '', 'g')
               = regexp_replace(COALESCE(c.phone, ''), '[^0-9]', '', 'g')
          )
      ), 0),
      total_spent = GREATEST(COALESCE(total_spent, 0) - $1, 0),
      points = GREATEST(COALESCE(points, 0) - $2, 0)
    WHERE
  ($3::bigint IS NOT NULL AND c.id = $3)
  OR (
    $4 <> ''
    AND regexp_replace(COALESCE(c.phone, ''), '[^0-9]', '', 'g')
        = regexp_replace($4, '[^0-9]', '', 'g')
  )
    RETURNING id, name, phone, total_due, points, total_spent
    `,
        [returnAmount, pointsToRemove, customerId || null, customerPhone || ""],
      );

      updatedCustomer = updatedCustomerResult.rows[0] || null;
    }

    await client.query(
      `
      UPDATE bill_items
      SET returned_qty = COALESCE(returned_qty, 0) + $1
      WHERE id = $2
      `,
      [returnQty, billItemId],
    );

    await client.query(
      `
  UPDATE bills
  SET
    returned_amount = COALESCE(returned_amount, 0) + $1,
    net_total = GREATEST(total - (COALESCE(returned_amount, 0) + $1), 0),
    due_status = CASE
      WHEN COALESCE(due_amount, 0) <= 0 THEN 'paid'
      WHEN COALESCE(paid_amount, 0) > 0 THEN 'partial'
      ELSE 'due'
    END
  WHERE id = $2
  `,
      [returnAmount, billId],
    );

    if (shouldRestock && selectedCondition === "good") {
      if(!item.product_id)throw new Error('Historical product ID missing; cannot safely restock.');
      const parentLock=await client.query('SELECT id FROM products WHERE id=$1 FOR UPDATE',[item.product_id]);
      if(!parentLock.rows.length)throw new Error('Historical product missing; cannot safely restock.');
      if (item.variant_id) {
        const restored = await client.query(
          `UPDATE product_variants SET stock = stock + $1 WHERE id = $2 AND product_id=$3 RETURNING id`,
          [returnQty, item.variant_id,item.product_id],
        );
        if(!restored.rows.length)throw new Error('Historical variant missing; cannot safely restock.');
      }

      if (item.product_id) {
        await client.query(
          `
          UPDATE products
          SET stock = stock + $1
          WHERE id = $2
          `,
          [returnQty, item.product_id],
        );
      }
    }

    const returnRecord = await client.query(
      `
      INSERT INTO returns
      (
        bill_id,
        bill_item_id,
        product_id,
        variant_id,
        product_name,
        size,
        qty,
        price,
        cost,
        item_discount,
        return_amount,
        due_adjusted_amount,
        cash_refund_amount,
        store_credit_amount,
        exchange_balance_amount,
        return_type,
        reason,
        item_condition,
        restocked,
        admin_override,
        override_reason, color, variant_attributes
      )
      VALUES
      ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10,
       $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, (SELECT color FROM bill_items WHERE id=$2), (SELECT variant_attributes FROM bill_items WHERE id=$2))
      RETURNING *
      `,
      [
        billId,
        billItemId,
        item.product_id || null,
        item.variant_id || null,
        item.product_name,
        item.size || null,
        returnQty,
        price,
        cost,
        itemDiscount,
        returnAmount,
        dueAdjustedAmount,
        cashRefundAmount,
        storeCreditAmount,
        exchangeBalanceAmount,
        selectedReturnType,
        reason || null,
        selectedCondition,
        shouldRestock && selectedCondition === "good",
        override ? true : false,
        req.approvedReturnReason || null,
      ],
    );

    await auth.audit(client,req.user,"return_completed",{billItemId,qty:returnQty,override:!!override},billId,null,req.approvedReturnReason||null);
    await client.query("COMMIT");

    res.json({
      message: "Return processed successfully",
      return: returnRecord.rows[0],
      returnAmount,
      dueAdjustedAmount,
      cashRefundAmount,
      storeCreditAmount,
      exchangeBalanceAmount,
      pointsRemoved: pointsToRemove,
      restocked: shouldRestock && selectedCondition === "good",
      customerId,
      customerPhone,
      adjustDueFirst,
      updatedCustomer,
    });
  } catch (err) {
    await client.query("ROLLBACK");
    res.json({ error: err.message });
  } finally {
    client.release();
  }
});

app.get("/products", async (req, res) => {
  try {
    const result = await db.query(`
      SELECT
        p.*,
        ${productImageSQL},
        COALESCE(SUM(v.stock), 0) AS variant_stock,
        COUNT(v.id) AS variant_count,
        p.stock AS display_stock,
        p.stock - COALESCE(SUM(v.stock), 0) AS unallocated_stock,
        STRING_AGG(
          CASE 
            WHEN v.id IS NOT NULL THEN v.size || CASE WHEN v.color <> '' THEN ' / ' || v.color ELSE '' END || CASE WHEN v.attributes<>'{}'::jsonb THEN ' / ' || (SELECT string_agg(key||': '||value, ' / ' ORDER BY key) FROM jsonb_each_text(v.attributes)) ELSE '' END || ': ' || v.stock
            ELSE NULL
          END,
          ', '
          ORDER BY v.id
        ) AS size_summary
      FROM products p
      LEFT JOIN product_variants v ON v.product_id = p.id
      GROUP BY p.id
      ORDER BY p.id DESC
    `);

    res.json(result.rows);
  } catch (err) {
    res.json({ error: err.message });
  }
});

app.delete("/delete-product/:id", async (req,res)=>{
 const client=await db.connect();try{await client.query('BEGIN');
 const parent=await client.query('SELECT id FROM products WHERE id=$1 FOR UPDATE',[req.params.id]);if(!parent.rows.length)throw new Error('Product not found');
 const used=await client.query('SELECT id FROM bill_items WHERE product_id=$1 LIMIT 1',[req.params.id]);if(used.rows.length)throw new Error('Cannot delete this product because it has sales history');
 const result=await client.query('DELETE FROM products WHERE id=$1 RETURNING *',[req.params.id]);await client.query('COMMIT');res.json({message:'Product deleted',product:result.rows[0]});
 }catch(err){await client.query('ROLLBACK');res.status(400).json({error:err.message});}finally{client.release();}
});

app.get("/product/:id", async (req, res) => {
  try {
    const id = req.params.id;

    const result = await db.query("SELECT * FROM products WHERE id = $1", [id]);

    if (result.rows.length === 0) {
      return res.json({ error: "Product not found" });
    }

    res.json(result.rows[0]);
  } catch (err) {
    res.json({ error: err.message });
  }
});

app.get("/bill/:id", async (req, res) => {
  try {
    const id = req.params.id;

    const billResult = await db.query("SELECT * FROM bills WHERE id = $1", [
      id,
    ]);

    if (billResult.rows.length === 0) {
      return res.json({ error: "Bill not found" });
    }

    const itemsResult = await db.query(
      "SELECT * FROM bill_items WHERE bill_id = $1 ORDER BY id ASC",
      [id],
    );

    res.json({
      bill: billResult.rows[0],
      items: itemsResult.rows,
    });
  } catch (err) {
    res.json({ error: err.message });
  }
});

app.get("/bills", async (req, res) => {
  try {
    const result = await db.query("SELECT * FROM bills ORDER BY id DESC");

    res.json(result.rows);
  } catch (err) {
    res.json({ error: err.message });
  }
});

app.post("/login", auth.login);
app.post("/logout", auth.logout);
app.put("/change-admin-account", auth.change);

app.post("/add-product", async (req, res) => {
  const client = await db.connect();
  try {
    const {name,gender,category,subcategory,price,stock,cost,variants,photoChanges}=req.body;
    const photos=parsePhotos(photoChanges);
    if (!String(name||'').trim() || !Number.isSafeInteger(Number(stock)) || Number(stock)<0 || Number(stock)>2147483647 || price==null || price==='' || !Number.isFinite(Number(price)) || Number(price)<0 || !Number.isFinite(Number(cost||0)) || Number(cost||0)<0) throw new Error('Invalid product details.');
    await client.query('BEGIN');
    const costCode=generateCostCode(cost);
    const result=await client.query(`INSERT INTO products (name,gender,category,subcategory,price,stock,cost,cost_code) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,[String(name).trim(),gender||null,category||null,subcategory||null,Number(price),Number(stock),Number(cost||0),costCode]);
    const product=result.rows[0];
    const savedVariants=variants===undefined?[]:await insertVariants(client,product,variants);
    await savePhotos(client,product.id,photos);
    const qr=await QRCode.toDataURL(`product:${product.id}`);
    await client.query('COMMIT');
    res.json({message:'Product saved',product,productId:product.id,costCode,qr,variants:savedVariants});
  } catch(err) { await client.query('ROLLBACK'); res.status(400).json({error:err.code==='23505'?'Duplicate variant combination. Product was not saved.':err.message}); }
  finally {client.release();}
});

app.post("/reduce-stock/:id", (req,res)=>res.status(410).json({error:"Legacy operation retired. Update POS and use checkout or bill-item returns."}));

app.get("/sales-summary", async (req, res) => {
  try {
    const result = await db.query(`
      SELECT
        (SELECT COUNT(*) FROM bills) AS "totalBills",

        (
          COALESCE((SELECT SUM(total) FROM bills), 0)
          -
          COALESCE((SELECT SUM(price * qty) FROM returns), 0)
        ) AS "totalRevenue",

        COALESCE((SELECT SUM(price * qty) FROM returns), 0) AS "totalReturns",

        (
          COALESCE((
            SELECT SUM(
              (price - COALESCE(cost, 0)) *
              GREATEST(COALESCE(qty, 1) - COALESCE(returned_qty, 0), 0)
            )
            FROM bill_items
          ), 0)
          -
          COALESCE((SELECT SUM(discount) FROM bills), 0)
        ) AS "totalProfit"
    `);

    res.json(result.rows[0]);
  } catch (err) {
    res.json({ error: err.message });
  }
});

app.post("/save-bill", (req,res)=>res.status(410).json({error:"Legacy operation retired. Update POS and use checkout or bill-item returns."}));

app.post("/return-item", (req,res)=>res.status(410).json({error:"Legacy operation retired. Update POS and use checkout or bill-item returns."}));

app.get("/today-sales", async (req, res) => {
  try {
    const result = await db.query(`
      SELECT 
        COUNT(*) AS "billsToday",
        COALESCE(SUM(total), 0) AS "revenueToday"
      FROM bills
      WHERE DATE(created_at) = CURRENT_DATE
    `);

    res.json(result.rows[0]);
  } catch (err) {
    res.json({ error: err.message });
  }
});

app.get("/sales-today", async (req, res) => {
  try {
    const result = await db.query(`
      SELECT 
        COALESCE((
          SELECT SUM(total)
          FROM bills
          WHERE DATE(created_at) = CURRENT_DATE
        ), 0)
        -
        COALESCE((
          SELECT SUM(price * qty)
          FROM returns
          WHERE DATE(created_at) = CURRENT_DATE
        ), 0) AS "totalSales",

        (
          SELECT COUNT(*)
          FROM bills
          WHERE DATE(created_at) = CURRENT_DATE
        ) AS "billCount",

        COALESCE((
          SELECT SUM(price * qty)
          FROM returns
          WHERE DATE(created_at) = CURRENT_DATE
        ), 0) AS "returnedAmount"
    `);

    res.json(result.rows[0]);
  } catch (err) {
    res.json({ error: err.message });
  }
});

app.get("/sales-month", async (req, res) => {
  try {
    const result = await db.query(`
      SELECT 
        COALESCE((
          SELECT SUM(total)
          FROM bills
          WHERE EXTRACT(MONTH FROM created_at) = EXTRACT(MONTH FROM CURRENT_DATE)
            AND EXTRACT(YEAR FROM created_at) = EXTRACT(YEAR FROM CURRENT_DATE)
        ), 0)
        -
        COALESCE((
          SELECT SUM(price * qty)
          FROM returns
          WHERE EXTRACT(MONTH FROM created_at) = EXTRACT(MONTH FROM CURRENT_DATE)
            AND EXTRACT(YEAR FROM created_at) = EXTRACT(YEAR FROM CURRENT_DATE)
        ), 0) AS "totalSales",

        (
          SELECT COUNT(*)
          FROM bills
          WHERE EXTRACT(MONTH FROM created_at) = EXTRACT(MONTH FROM CURRENT_DATE)
            AND EXTRACT(YEAR FROM created_at) = EXTRACT(YEAR FROM CURRENT_DATE)
        ) AS "billCount",

        COALESCE((
          SELECT SUM(price * qty)
          FROM returns
          WHERE EXTRACT(MONTH FROM created_at) = EXTRACT(MONTH FROM CURRENT_DATE)
            AND EXTRACT(YEAR FROM created_at) = EXTRACT(YEAR FROM CURRENT_DATE)
        ), 0) AS "returnedAmount"
    `);

    res.json(result.rows[0]);
  } catch (err) {
    res.json({ error: err.message });
  }
});

app.get("/top-products", async (req, res) => {
  try {
    const result = await db.query(`
      SELECT 
        bi.product_name,
        SUM(bi.qty) - COALESCE(SUM(bi.returned_qty), 0) AS "totalSold"
      FROM bill_items bi
      GROUP BY bi.product_name
      ORDER BY "totalSold" DESC
      LIMIT 5
    `);

    res.json(result.rows);
  } catch (err) {
    res.json({ error: err.message });
  }
});

app.get("/sales-chart", async (req, res) => {
  try {
    const result = await db.query(`
      WITH sales AS (
        SELECT DATE(created_at) AS date, SUM(total) AS sales_total
        FROM bills
        GROUP BY DATE(created_at)
      ),
      refunds AS (
        SELECT DATE(created_at) AS date, SUM(price * qty) AS return_total
        FROM returns
        GROUP BY DATE(created_at)
      )
      SELECT
        COALESCE(s.date, r.date) AS date,
        COALESCE(s.sales_total, 0) - COALESCE(r.return_total, 0) AS total
      FROM sales s
      FULL OUTER JOIN refunds r ON s.date = r.date
      ORDER BY date ASC
    `);

    res.json(result.rows);
  } catch (err) {
    res.json({ error: err.message });
  }
});

app.get("/low-stock", async (req, res) => {
  try {
    const result = await db.query("SELECT * FROM products WHERE stock <= 5");

    res.json(result.rows);
  } catch (err) {
    res.json({ error: err.message });
  }
});

app.post("/checkout", async (req, res) => {
  const client = await db.connect();

  try {
    const {
      items,
      subtotal,
      discount,
      total,
      customerName,
      customerPhone,
      paymentMethod,
      offlineRef,
      pointsToRedeem,
      paidAmount,
      oldDuePayment,
      storeCreditUsed,
    } = req.body;

    if(!Array.isArray(items)||!items.length)throw new Error('Checkout requires items.');
    await client.query("BEGIN");

    if (offlineRef) {
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1::text,0))',[String(offlineRef)]);
      const existingBill = await client.query(
        `
    SELECT 
      b.id,
      b.points_earned,
      c.points AS customer_total_points
    FROM bills b
    LEFT JOIN customers c ON c.id = b.customer_id
    WHERE b.offline_ref = $1
    `,
        [offlineRef],
      );

      if (existingBill.rows.length > 0) {
        await client.query("COMMIT");

        return res.json({
          message: "Bill already synced",
          billId: existingBill.rows[0].id,
          pointsEarned: existingBill.rows[0].points_earned || 0,
          customerTotalPoints: existingBill.rows[0].customer_total_points || 0,
          alreadySynced: true,
        });
      }
    }

    validateCheckoutPermissions(req.user.role,validateCheckoutAmounts(req.body));
    const billTotal = Number(total || 0);

    const appliedStoreCredit = Math.min(
      Math.max(Number(storeCreditUsed || 0), 0),
      billTotal,
    );

    if (appliedStoreCredit > 0 && !customerPhone) {
      throw new Error("Customer phone is required to use store credit");
    }

    const payableAfterStoreCredit = Math.max(billTotal - appliedStoreCredit, 0);

    const billPaidAmount =
      paidAmount === undefined || paidAmount === null || paidAmount === ""
        ? payableAfterStoreCredit
        : Math.min(
            Math.max(Number(paidAmount || 0), 0),
            payableAfterStoreCredit,
          );

    const billDueAmount = Math.max(payableAfterStoreCredit - billPaidAmount, 0);

    const dueStatus =
      billDueAmount > 0 ? (billPaidAmount > 0 ? "partial" : "due") : "paid";

    if (billDueAmount > 0 && !customerPhone) {
      throw new Error("Customer phone is required for due bills");
    }

    let customerId = null;
    let redeemPoints = Number(pointsToRedeem || 0);
    let pointsEarned = Math.floor(Number(billPaidAmount || 0) / 100);
    let customerTotalPoints = 0;

    if (redeemPoints > 0 && !customerPhone) {
      throw new Error("Customer phone is required to redeem points");
    }

    if (customerPhone) {
      const existingCustomer = await client.query(
        "SELECT * FROM customers WHERE phone = $1 FOR UPDATE",
        [customerPhone],
      );

      if(Number(oldDuePayment||0)>Number(existingCustomer.rows[0]?.total_due||0))throw new Error("Old due payment exceeds outstanding balance");
      if (appliedStoreCredit > 0) {
        if (existingCustomer.rows.length === 0) {
          throw new Error("Customer not found. Cannot use store credit");
        }

        const availableStoreCredit = Number(
          existingCustomer.rows[0].store_credit || 0,
        );

        if (appliedStoreCredit > availableStoreCredit) {
          throw new Error(
            "Customer has only Rs " + availableStoreCredit + " store credit",
          );
        }
      }

      if (redeemPoints > 0) {
        if (existingCustomer.rows.length === 0) {
          throw new Error("Customer not found. Cannot redeem points");
        }

        const availablePoints = Number(existingCustomer.rows[0].points || 0);

        if (redeemPoints > availablePoints) {
          throw new Error("Customer has only " + availablePoints + " points");
        }

        if (redeemPoints > Number(subtotal || 0)) {
          throw new Error("Redeem points cannot exceed bill amount");
        }

        const updatedCustomer = await client.query(
          `
  UPDATE customers
  SET name = COALESCE($1, name),
      points = points - $2 + $3,
      total_spent = total_spent + $4,
      total_due = total_due + $5
  WHERE phone = $6
  RETURNING *
  `,
          [
            customerName || null,
            redeemPoints,
            pointsEarned,
            billTotal,
            billDueAmount,
            customerPhone,
          ],
        );

        customerId = updatedCustomer.rows[0].id;
        customerTotalPoints = updatedCustomer.rows[0].points;
      } else {
        const customerResult = await client.query(
          `
  INSERT INTO customers (name, phone, points, total_spent, total_due)
  VALUES ($1, $2, $3, $4, $5)
  ON CONFLICT (phone)
  DO UPDATE SET
    name = COALESCE(EXCLUDED.name, customers.name),
    points = customers.points + EXCLUDED.points,
    total_spent = customers.total_spent + EXCLUDED.total_spent,
    total_due = customers.total_due + EXCLUDED.total_due
  RETURNING *
  `,
          [
            customerName || "Walk-in",
            customerPhone,
            pointsEarned,
            billTotal,
            billDueAmount,
          ],
        );

        customerId = customerResult.rows[0].id;
        customerTotalPoints = customerResult.rows[0].points;
      }
    }

    if (appliedStoreCredit > 0 && customerId) {
      await client.query(
        `
    UPDATE customers
    SET store_credit = GREATEST(COALESCE(store_credit, 0) - $1, 0)
    WHERE id = $2
    `,
        [appliedStoreCredit, customerId],
      );
    }

    const itemCostMap = Object.create(null);

    for (const item of items) {
      const qty = Number(item.qty ?? 1);
      if (!Number.isSafeInteger(qty) || qty <= 0) throw new Error("Invalid checkout quantity.");

      if (item.variant_id) {
        const parentLock = await client.query('SELECT id FROM products WHERE id=$1 FOR UPDATE',[item.product_id || item.id]);
        if(!parentLock.rows.length)throw new Error('Product not found.');
        const stockResult = await client.query(
          `
    SELECT 
      v.stock,
      COALESCE(v.cost,p.cost,0) AS cost,
      COALESCE(v.price,p.price) AS catalog_price,
      v.size,v.color,v.attributes,p.name AS catalog_name,
      v.product_id,
      p.stock AS product_stock
    FROM product_variants v
    JOIN products p ON p.id = v.product_id
    WHERE v.id = $1
    FOR UPDATE
    `,
          [item.variant_id],
        );

        if (stockResult.rows.length === 0) {
          throw new Error(item.name + " size " + item.size + " not found");
        }

        const variantStock = Number(stockResult.rows[0].stock);
        const productStock = Number(stockResult.rows[0].product_stock);
        const productId = stockResult.rows[0].product_id;
        if (String(item.product_id || item.id) !== String(productId)) throw new Error("Variant does not belong to this product.");

        const catalog=stockResult.rows[0];
        if(cents(item.price,"unit price")!==cents(catalog.catalog_price,"catalog price"))throw new Error("Product price changed. Review this bill before retrying.");
        const attrs=Object.entries(catalog.attributes||{}).map(([k,v])=>`${k}: ${v}`).join(" / ");
        item.name=`${catalog.catalog_name} (${[catalog.size||"ONE SIZE",catalog.color,attrs].filter(Boolean).join(" / ")})`;
        item.size=catalog.size;
        if (variantStock < qty) {
          throw new Error(
            item.name +
              " size " +
              item.size +
              " only has " +
              variantStock +
              " left",
          );
        }

        if (productStock < qty) {
          throw new Error(
            item.name + " only has " + productStock + " total stock left",
          );
        }

        await client.query(
          "UPDATE product_variants SET stock = stock - $1 WHERE id = $2",
          [qty, item.variant_id],
        );

        await client.query(
          "UPDATE products SET stock = stock - $1 WHERE id = $2",
          [qty, productId],
        );

        itemCostMap[`v:${item.variant_id}`] = Number(stockResult.rows[0].cost || 0);
      } else {
        const stockResult = await client.query(
          "SELECT stock, cost, price AS catalog_price, name AS catalog_name FROM products WHERE id = $1 FOR UPDATE",
          [item.id],
        );

        if (stockResult.rows.length === 0) {
          throw new Error(item.name + " not found");
        }

        if(item.product_id!=null&&String(item.product_id)!==String(item.id))throw new Error("Product identity mismatch");
        if(cents(item.price,"unit price")!==cents(stockResult.rows[0].catalog_price,"catalog price"))throw new Error("Product price changed. Review this bill before retrying.");
        item.name=stockResult.rows[0].catalog_name;item.size=null;
        const stock = Number(stockResult.rows[0].stock);
        const allocated = await client.query('SELECT COALESCE(SUM(stock),0) AS allocated FROM product_variants WHERE product_id=$1',[item.id]);
        if(stock-Number(allocated.rows[0].allocated)<qty)throw new Error('Select the exact variant; insufficient unallocated stock.');

        if (stock < qty) {
          throw new Error(item.name + " only has " + stock + " left");
        }

        await client.query(
          "UPDATE products SET stock = stock - $1 WHERE id = $2",
          [qty, item.id],
        );

        itemCostMap[`p:${item.id}`] = Number(stockResult.rows[0].cost || 0);
      }
    }

    const oldDuePayAmount = Number(oldDuePayment || 0);

    const billResult = await client.query(
      `
  INSERT INTO bills
(
  subtotal,
  discount,
  total,
  customer_name,
  customer_phone,
  payment_method,
  offline_ref,
  customer_id,
  points_earned,
  points_redeemed,
  point_discount,
  paid_amount,
  due_amount,
  due_status,
  store_credit_used,
  old_due_payment,
  return_deadline
)
VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, CURRENT_DATE + INTERVAL '7 days')
RETURNING id
  `,
      [
        subtotal,
        discount,
        total,
        customerName || null,
        customerPhone || null,
        paymentMethod || "Cash",
        offlineRef || null,
        customerId,
        pointsEarned,
        redeemPoints,
        redeemPoints,
        billPaidAmount,
        billDueAmount,
        dueStatus,
        appliedStoreCredit,
        oldDuePayAmount,
      ],
    );

    const billId = billResult.rows[0].id;

    if (oldDuePayAmount > 0) {
      if (!customerId) {
        throw new Error("Customer required to pay old due");
      }

      let remainingOldDuePayment = oldDuePayAmount;

      const dueBills = await client.query(
        `
    SELECT id, due_amount
    FROM bills
    WHERE customer_id = $1
      AND due_amount > 0 AND id <> $2
    ORDER BY created_at ASC
    FOR UPDATE
    `,
        [customerId, billId],
      );

      for (const dueBill of dueBills.rows) {
        if (remainingOldDuePayment <= 0) break;

        const billDue = Number(dueBill.due_amount || 0);
        const applied = Math.min(remainingOldDuePayment, billDue);
        const newDue = billDue - applied;
        const newStatus = newDue <= 0 ? "paid" : "partial";

        await client.query(
          `
      UPDATE bills
      SET paid_amount = COALESCE(paid_amount, 0) + $1,
          due_amount = $2,
          due_status = $3
      WHERE id = $4
      `,
          [applied, newDue, newStatus, dueBill.id],
        );

        await client.query(
          `
      INSERT INTO due_payments
      (customer_id, bill_id, amount, payment_method, note)
      VALUES ($1, $2, $3, $4, $5)
      `,
          [
            customerId,
            dueBill.id,
            applied,
            paymentMethod || "Cash",
            "Paid during new bill checkout",
          ],
        );

        remainingOldDuePayment -= applied;
      }

      if(remainingOldDuePayment>0.005)throw new Error("Old due amount changed. Review payment.");
      const duePointsEarned = Math.floor(oldDuePayAmount / 100);

      await client.query(
        `
    UPDATE customers c
    SET
      total_due = COALESCE((
        SELECT SUM(COALESCE(b.due_amount, 0))
        FROM bills b
        WHERE b.customer_id = c.id
          AND b.due_amount > 0
      ), 0),
      points = points + $1
    WHERE id = $2
    `,
        [duePointsEarned, customerId],
      );

      pointsEarned += duePointsEarned;
    }

    for (const item of items) {
      const costKey = item.variant_id ? `v:${item.variant_id}` : `p:${item.id}`;

      const itemQty = Number(item.qty || 1);
      const itemPrice = Number(item.price || 0);

      const itemDiscount = Number(item.itemDiscount || item.item_discount || 0);

      const safeItemDiscount = itemDiscount;
      const lineSubtotal = itemPrice * itemQty;
      const lineTotal = lineSubtotal - safeItemDiscount;

      await client.query(
        `
    INSERT INTO bill_items
    (
      bill_id,
      product_id,
      variant_id,
      size,
      product_name,
      price,
      qty,
      cost,
      item_discount,
      line_subtotal,
      line_total, color, variant_attributes
    )
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, (SELECT color FROM product_variants WHERE id=$3), (SELECT attributes FROM product_variants WHERE id=$3))
    `,
        [
          billId,
          item.product_id || item.id,
          item.variant_id || null,
          item.size || null,
          item.name,
          itemPrice,
          itemQty,
          itemCostMap[costKey] || 0,
          safeItemDiscount,
          lineSubtotal,
          lineTotal,
        ],
      );
    }

    await auth.audit(client,req.user,"checkout_completed",{},billId);
    await client.query("COMMIT");

    res.json({
      message: "Checkout completed",
      billId,
      pointsEarned,
      pointsRedeemed: redeemPoints,
      pointDiscount: redeemPoints,
      customerTotalPoints,
      paidAmount: billPaidAmount,
      dueAmount: billDueAmount,
      dueStatus,
      oldDuePayment: Number(oldDuePayment || 0),
      storeCreditUsed: appliedStoreCredit,
      oldDuePayment: oldDuePayAmount,
    });
  } catch (err) {
    await client.query("ROLLBACK");
    res.json({ error: err.message });
  } finally {
    client.release();
  }
});

app.get("/product-insights", async (req, res) => {
  try {
    const categorySales = await db.query(`
      SELECT
        COALESCE(p.gender, '-') AS gender,
        COALESCE(p.category, '-') AS category,
        COALESCE(p.subcategory, '-') AS subcategory,
        SUM(bi.qty) AS sold_qty,
        SUM(COALESCE(bi.returned_qty, 0)) AS returned_qty,
        SUM(bi.qty) - SUM(COALESCE(bi.returned_qty, 0)) AS net_qty,
        SUM(
          bi.price *
          GREATEST(COALESCE(bi.qty, 1) - COALESCE(bi.returned_qty, 0), 0)
        ) AS net_revenue,
        SUM(
          (bi.price - COALESCE(bi.cost, 0)) *
          GREATEST(COALESCE(bi.qty, 1) - COALESCE(bi.returned_qty, 0), 0)
        ) AS profit
      FROM bill_items bi
      LEFT JOIN products p ON p.id = bi.product_id
      GROUP BY p.gender, p.category, p.subcategory
      ORDER BY net_qty DESC
    `);

    const trending = await db.query(`
      SELECT
        p.id AS product_id,
        p.name,
        p.gender,
        p.category,
        p.subcategory,
        p.stock,
        SUM(bi.qty) - SUM(COALESCE(bi.returned_qty, 0)) AS net_qty,
        SUM(
          bi.price *
          GREATEST(COALESCE(bi.qty, 1) - COALESCE(bi.returned_qty, 0), 0)
        ) AS net_revenue,
        SUM(
          (bi.price - COALESCE(bi.cost, 0)) *
          GREATEST(COALESCE(bi.qty, 1) - COALESCE(bi.returned_qty, 0), 0)
        ) AS profit
      FROM bill_items bi
      JOIN bills b ON b.id = bi.bill_id
      LEFT JOIN products p ON p.id = bi.product_id
      WHERE b.created_at >= NOW() - INTERVAL '30 days'
      GROUP BY p.id, p.name, p.gender, p.category, p.subcategory, p.stock
      HAVING SUM(bi.qty) - SUM(COALESCE(bi.returned_qty, 0)) > 0
      ORDER BY net_qty DESC, net_revenue DESC
      LIMIT 10
    `);

    const slowSelling = await db.query(`
      SELECT
        p.id AS product_id,
        p.name,
        p.gender,
        p.category,
        p.subcategory,
        p.stock,
        COALESCE(SUM(bi.qty) - SUM(COALESCE(bi.returned_qty, 0)), 0) AS net_qty,
        MAX(b.created_at) AS last_sold_at
      FROM products p
      LEFT JOIN bill_items bi ON bi.product_id = p.id
      LEFT JOIN bills b ON b.id = bi.bill_id
      WHERE p.stock > 0
      GROUP BY p.id, p.name, p.gender, p.category, p.subcategory, p.stock
      HAVING COALESCE(SUM(bi.qty) - SUM(COALESCE(bi.returned_qty, 0)), 0) <= 2
      ORDER BY net_qty ASC, p.stock DESC
      LIMIT 15
    `);

    const oldStock = await db.query(`
      SELECT
        p.id AS product_id,
        p.name,
        p.gender,
        p.category,
        p.subcategory,
        p.stock,
        p.created_at,
        EXTRACT(DAY FROM NOW() - p.created_at) AS stock_age_days,
        COALESCE(SUM(bi.qty) - SUM(COALESCE(bi.returned_qty, 0)), 0) AS net_qty
      FROM products p
      LEFT JOIN bill_items bi ON bi.product_id = p.id
      WHERE p.stock > 0
      GROUP BY p.id, p.name, p.gender, p.category, p.subcategory, p.stock, p.created_at
      HAVING EXTRACT(DAY FROM NOW() - p.created_at) >= 60
      ORDER BY stock_age_days DESC, p.stock DESC
      LIMIT 15
    `);

    res.json({
      categorySales: categorySales.rows,
      trending: trending.rows,
      slowSelling: slowSelling.rows,
      oldStock: oldStock.rows,
    });
  } catch (err) {
    res.json({ error: err.message });
  }
});

app.post("/pay-due", async (req, res) => {
  const client = await db.connect();

  try {
    const { customerId, amount, paymentMethod, note } = req.body;

    const payAmount = cents(amount,"due payment")/100;

    if (!customerId || payAmount <= 0) {
      return res.json({ error: "Customer and valid amount required" });
    }

    await client.query("BEGIN");

    const customerResult = await client.query(
      "SELECT * FROM customers WHERE id = $1 FOR UPDATE",
      [customerId],
    );

    if (customerResult.rows.length === 0) {
      throw new Error("Customer not found");
    }

    const customer = customerResult.rows[0];
    const totalDue = Number(customer.total_due || 0);

    if (payAmount > totalDue) {
      throw new Error("Payment cannot exceed customer due amount");
    }

    // Save the due before this payment
    const previousDue = totalDue;

    let remainingPayment = payAmount;

    const dueBills = await client.query(
      `
      SELECT id, due_amount
      FROM bills
      WHERE customer_id = $1
        AND due_amount > 0
      ORDER BY created_at ASC
      FOR UPDATE
      `,
      [customerId],
    );

    const paymentAllocations = [];

    for (const bill of dueBills.rows) {
      if (remainingPayment <= 0) break;

      const billDue = Number(bill.due_amount || 0);
      const applied = Math.min(remainingPayment, billDue);
      const newDue = billDue - applied;
      const newStatus = newDue <= 0 ? "paid" : "partial";

      await client.query(
        `
        UPDATE bills
        SET paid_amount = paid_amount + $1,
            due_amount = $2,
            due_status = $3
        WHERE id = $4
        `,
        [applied, newDue, newStatus, bill.id],
      );

      const paymentResult = await client.query(
        `
        INSERT INTO due_payments
        (customer_id, bill_id, amount, payment_method, note)
        VALUES ($1, $2, $3, $4, $5)
        RETURNING id, created_at
        `,
        [
          customerId,
          bill.id,
          applied,
          paymentMethod || "Cash",
          note || null,
        ],
      );

      paymentAllocations.push({
        paymentId: paymentResult.rows[0].id,
        billId: bill.id,
        amount: applied,
        createdAt: paymentResult.rows[0].created_at,
      });

      remainingPayment -= applied;
    }

    if(remainingPayment>0.005)throw new Error("Outstanding bills do not match customer due. Review payment.");
    const pointsEarned = Math.floor(payAmount / 100);

    const updatedCustomer = await client.query(
      `
      UPDATE customers
      SET total_due = total_due - $1,
          points = points + $2
      WHERE id = $3
      RETURNING *
      `,
      [payAmount, pointsEarned, customerId],
    );

    const updatedDue = Number(
      updatedCustomer.rows[0].total_due || 0
    );

    await auth.audit(client,req.user,"due_payment_completed",{customerId,amount:payAmount});
    await client.query("COMMIT");

    res.json({
      message: "Due payment saved",

      customer: updatedCustomer.rows[0],

      paidAmount: payAmount,

      previousDue,

      remainingDue: updatedDue,

      pointsEarned,

      paymentMethod: paymentMethod || "Cash",

      note: note || "",

      receipt: {
        receiptNumber:
          paymentAllocations.length > 0
            ? `DP-${paymentAllocations[0].paymentId}`
            : `DP-${Date.now()}`,

        customerName: customer.name,

        customerPhone: customer.phone,

        previousDue,

        paidAmount: payAmount,

        remainingDue: updatedDue,

        paymentMethod: paymentMethod || "Cash",

        note: note || "",

        createdAt:
          paymentAllocations.length > 0
            ? paymentAllocations[0].createdAt
            : new Date(),

        allocations: paymentAllocations,
      },
    });
  } catch (err) {
    await client.query("ROLLBACK");
    res.json({ error: err.message });
  } finally {
    client.release();
  }
});

const PORT = process.env.PORT || 5000;

async function startServer(){
 const client=await db.connect();
 try{
  await client.query('SELECT token_hash, approved_bill_id FROM public.pos_sessions LIMIT 0');
  await client.query('SELECT color, attributes FROM public.product_variants LIMIT 0');
  await client.query('SELECT slot, storage_path FROM public.product_images LIMIT 0');
  await client.query('SELECT actor_user_id FROM public.audit_logs LIMIT 0');
  if(!localTest){
   const result=await client.query('SELECT version FROM public.pos_release_migrations WHERE version=$1',['advanced-security-v1']);
   if(result.rows.length!==1)throw Error('Release migration marker missing');
   photoStorageConfig();
  }
 }finally{client.release();}
 app.listen(PORT, localTest ? '127.0.0.1' : '0.0.0.0',()=>console.log('Database connected; POS server running on port '+PORT));
}
startServer().catch(()=>{console.error('POS startup blocked: database, TLS or release schema check failed');process.exitCode=1;db.end().catch(()=>{});});
