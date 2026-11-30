import { Pool } from "pg";

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type"
};

let pool;

function getPool(env) {
  if (!env || !env.DATABASE_URL) {
    throw new Error("DATABASE_URL is not configured in Cloudflare Worker environment variables.");
  }
  if (!pool) {
    pool = new Pool({
      connectionString: env.DATABASE_URL,
      ssl: { rejectUnauthorized: false },
      max: 5
    });
  }
  return pool;
}

function jsonResponse(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      "Content-Type": "application/json",
      ...CORS_HEADERS
    }
  });
}

async function ensureSchema(db) {
  await db.query(`
    CREATE TABLE IF NOT EXISTS users (
      phone TEXT PRIMARY KEY,
      full_name TEXT NOT NULL,
      password TEXT NOT NULL,
      balance NUMERIC(14, 2) NOT NULL DEFAULT 0,
      invested NUMERIC(14, 2) NOT NULL DEFAULT 0,
      ref_bonus NUMERIC(14, 2) NOT NULL DEFAULT 0,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS transactions (
      id TEXT PRIMARY KEY,
      phone TEXT NOT NULL REFERENCES users(phone) ON DELETE CASCADE,
      kind TEXT NOT NULL,
      detail TEXT NOT NULL,
      amount NUMERIC(14, 2) NOT NULL DEFAULT 0,
      fee NUMERIC(14, 2) NOT NULL DEFAULT 0,
      net_pay NUMERIC(14, 2) NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'pending',
      screenshot_name TEXT,
      screenshot_data_url TEXT,
      created_label TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS announcements (
      id TEXT PRIMARY KEY,
      message TEXT NOT NULL,
      created_label TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);
}

async function buildAdminState(db) {
  const usersRes = await db.query(
    `SELECT phone, full_name, balance, invested, ref_bonus, created_at FROM users ORDER BY created_at DESC`
  );
  const txRes = await db.query(`
    SELECT t.id, t.phone, u.full_name, t.kind, t.detail, t.amount, t.fee, t.net_pay,
           t.status, t.screenshot_name, t.screenshot_data_url, t.created_label
    FROM transactions t
    LEFT JOIN users u ON u.phone = t.phone
    ORDER BY t.created_at DESC
  `);
  const annRes = await db.query(
    `SELECT id, message, created_label AS time FROM announcements ORDER BY created_at DESC LIMIT 50`
  );

  const usersMap = {};
  for (const row of usersRes.rows) {
    usersMap[row.phone] = {
      phone: row.phone,
      fullName: row.full_name,
      balance: Number(row.balance || 0),
      invested: Number(row.invested || 0),
      refBonus: Number(row.ref_bonus || 0)
    };
  }

  const deposits = [];
  const withdrawals = [];
  const packages = [];
  const referrals = [];

  for (const row of txRes.rows) {
    const base = {
      id: row.id,
      username: row.phone,
      fullName: row.full_name || row.phone,
      amount: Number(row.amount || 0),
      status: String(row.status || "pending").toLowerCase(),
      time: row.created_label || "",
      screenshotName: row.screenshot_name || "",
      screenshotDataUrl: row.screenshot_data_url || ""
    };

    if (row.kind === "deposit") {
      deposits.push({ ...base, method: row.detail });
    } else if (row.kind === "withdrawal") {
      withdrawals.push({
        ...base,
        method: row.detail,
        fee: Number(row.fee || 0),
        netPay: Number(row.net_pay || 0)
      });
    } else if (row.kind === "package") {
      packages.push({ ...base, pkgName: row.detail });
    } else if (row.kind === "referral") {
      referrals.push(base);
    }
  }

  return {
    users: usersMap,
    requests: { deposits, withdrawals, referrals, packages },
    announcements: annRes.rows
  };
}

export default {
  async fetch(request, env) {
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    const url = new URL(request.url);
    const path = url.pathname;

    if (path === "/api/health" && request.method === "GET") {
      return jsonResponse({ ok: true, service: "ethioereal-miniapp" });
    }

    try {
      const db = getPool(env);
      await ensureSchema(db);

      if (path === "/api/register" && request.method === "POST") {
        const body = await request.json();
        const fullName = String(body.fullName || "").trim();
        const phone = String(body.phone || "").trim();
        const password = String(body.password || "");
        if (!fullName || !phone || !password) {
          return jsonResponse({ error: "Full name, phone, and password are required." }, 400);
        }
        const exists = await db.query(`SELECT phone FROM users WHERE phone = $1`, [phone]);
        if (exists.rows.length > 0) {
          return jsonResponse({ error: "Phone number already registered." }, 409);
        }
        await db.query(
          `INSERT INTO users (phone, full_name, password, balance, invested, ref_bonus) VALUES ($1, $2, $3, 0, 0, 0)`,
          [phone, fullName, password]
        );
        return jsonResponse({ ok: true, user: { phone, fullName, balance: 0, invested: 0, refBonus: 0 } });
      }

      if (path === "/api/login" && request.method === "POST") {
        const body = await request.json();
        const phone = String(body.phone || "").trim();
        const password = String(body.password || "");
        const res = await db.query(
          `SELECT phone, full_name, password, balance, invested, ref_bonus FROM users WHERE phone = $1`,
          [phone]
        );
        const u = res.rows[0];
        if (!u || u.password !== password) {
          return jsonResponse({ error: "Invalid phone number or password." }, 401);
        }
        return jsonResponse({
          ok: true,
          user: {
            phone: u.phone,
            fullName: u.full_name,
            balance: Number(u.balance || 0),
            invested: Number(u.invested || 0),
            refBonus: Number(u.ref_bonus || 0)
          }
        });
      }

      if (path === "/api/reset-password" && request.method === "POST") {
        const body = await request.json();
        const phone = String(body.phone || "").trim();
        const newPassword = String(body.newPassword || "");
        if (!phone || newPassword.length < 4) {
          return jsonResponse({ error: "Valid phone and password are required." }, 400);
        }
        const updated = await db.query(
          `UPDATE users SET password = $1 WHERE phone = $2 RETURNING phone`,
          [newPassword, phone]
        );
        if (updated.rows.length === 0) {
          return jsonResponse({ error: "User not found." }, 404);
        }
        return jsonResponse({ ok: true });
      }

      const userMatch = path.match(/^\/api\/user\/([^/]+)$/);
      if (userMatch && request.method === "GET") {
        const phone = decodeURIComponent(userMatch[1]);
        const uRes = await db.query(
          `SELECT phone, full_name, balance, invested, ref_bonus FROM users WHERE phone = $1`,
          [phone]
        );
        const txRes = await db.query(
          `SELECT id, kind, detail, amount, status, created_label AS time
           FROM transactions WHERE phone = $1 ORDER BY created_at DESC LIMIT 100`,
          [phone]
        );
        const annRes = await db.query(
          `SELECT id, message, created_label AS time FROM announcements ORDER BY created_at DESC LIMIT 50`
        );
        const u = uRes.rows[0] || { phone, full_name: phone, balance: 0, invested: 0, ref_bonus: 0 };
        return jsonResponse({
          ok: true,
          user: {
            phone: u.phone,
            fullName: u.full_name,
            balance: Number(u.balance || 0),
            invested: Number(u.invested || 0),
            refBonus: Number(u.ref_bonus || 0),
            history: txRes.rows
          },
          announcements: annRes.rows
        });
      }

      if ((path === "/api/deposits" || path === "/api/withdrawals" || path === "/api/packages" || path === "/api/referrals") && request.method === "POST") {
        const body = await request.json();
        const phone = String(body.phone || "").trim();
        if (!phone) return jsonResponse({ error: "Phone is required." }, 400);

        await db.query(
          `INSERT INTO users (phone, full_name, password, balance, invested, ref_bonus)
           VALUES ($1, $2, 'user1234', 0, 0, 0)
           ON CONFLICT (phone) DO NOTHING`,
          [phone, String(body.fullName || phone)]
        );

        const id = "TX-" + Date.now() + "-" + Math.floor(Math.random() * 10000);
        const nowLabel = new Date().toLocaleString();

        if (path === "/api/deposits") {
          const amount = Number(body.amount || 0);
          const method = String(body.method || "Deposit");
          await db.query(
            `INSERT INTO transactions (id, phone, kind, detail, amount, status, screenshot_name, screenshot_data_url, created_label)
             VALUES ($1, $2, 'deposit', $3, $4, 'pending', $5, $6, $7)`,
            [id, phone, method, amount, body.screenshotName || "", body.screenshotDataUrl || "", nowLabel]
          );
        } else if (path === "/api/withdrawals") {
          const amount = Number(body.amount || 0);
          const method = String(body.method || "Withdrawal");
          const fee = amount * 0.05;
          const netPay = Math.max(0, amount - fee);
          await db.query(
            `INSERT INTO transactions (id, phone, kind, detail, amount, fee, net_pay, status, created_label)
             VALUES ($1, $2, 'withdrawal', $3, $4, $5, $6, 'pending', $7)`,
            [id, phone, method, amount, fee, netPay, nowLabel]
          );
        } else if (path === "/api/packages") {
          const amount = Number(body.amount || 0);
          const pkgName = String(body.pkgName || "Investment Plan");
          await db.query(
            `INSERT INTO transactions (id, phone, kind, detail, amount, status, created_label)
             VALUES ($1, $2, 'package', $3, $4, 'pending', $5)`,
            [id, phone, pkgName, amount, nowLabel]
          );
        } else if (path === "/api/referrals") {
          const amount = Number(body.amount || 100);
          await db.query(
            `INSERT INTO transactions (id, phone, kind, detail, amount, status, created_label)
             VALUES ($1, $2, 'referral', 'Referral Bonus', $3, 'pending', $4)`,
            [id, phone, amount, nowLabel]
          );
        }

        const uRes = await db.query(`SELECT phone, full_name, balance, invested, ref_bonus FROM users WHERE phone = $1`, [phone]);
        const u = uRes.rows[0];
        return jsonResponse({
          ok: true,
          id,
          user: {
            phone: u.phone,
            fullName: u.full_name,
            balance: Number(u.balance || 0),
            invested: Number(u.invested || 0),
            refBonus: Number(u.ref_bonus || 0)
          }
        });
      }

      if (path === "/api/admin/state" && request.method === "GET") {
        const state = await buildAdminState(db);
        return jsonResponse(state);
      }

      if (path === "/api/admin/announcements" && request.method === "POST") {
        const body = await request.json();
        const message = String(body.message || "").trim();
        if (!message) return jsonResponse({ error: "Message is required." }, 400);
        const id = "ANN-" + Date.now();
        await db.query(
          `INSERT INTO announcements (id, message, created_label) VALUES ($1, $2, $3)`,
          [id, message, new Date().toLocaleString()]
        );
        return jsonResponse({ ok: true, id });
      }

      const decideMatch = path.match(/^\/api\/admin\/(deposits|withdrawals|packages|referrals)\/([^/]+)\/decide$/);
      if (decideMatch && request.method === "POST") {
        const txId = decodeURIComponent(decideMatch[2]);
        const body = await request.json();
        const action = body.action === "approve" ? "approve" : "reject";
        const nextStatus = action === "approve" ? "approved" : "rejected";

        const txRes = await db.query(`SELECT * FROM transactions WHERE id = $1`, [txId]);
        const tx = txRes.rows[0];
        if (!tx) return jsonResponse({ error: "Transaction not found." }, 404);

        if (tx.status !== "approved" && tx.status !== "rejected") {
          await db.query(`UPDATE transactions SET status = $1 WHERE id = $2`, [nextStatus, txId]);
          if (action === "approve") {
            const amt = Number(tx.amount || 0);
            if (tx.kind === "deposit") {
              await db.query(`UPDATE users SET balance = balance + $1 WHERE phone = $2`, [amt, tx.phone]);
            } else if (tx.kind === "referral") {
              await db.query(`UPDATE users SET balance = balance + $1, ref_bonus = ref_bonus + $1 WHERE phone = $2`, [amt, tx.phone]);
            } else if (tx.kind === "withdrawal") {
              await db.query(`UPDATE users SET balance = GREATEST(0, balance - $1) WHERE phone = $2`, [amt, tx.phone]);
            } else if (tx.kind === "package") {
              await db.query(`UPDATE users SET balance = GREATEST(0, balance - $1), invested = invested + $1 WHERE phone = $2`, [amt, tx.phone]);
            }
          }
        }
        return jsonResponse({ ok: true, status: nextStatus });
      }

      const delUserMatch = path.match(/^\/api\/admin\/users\/([^/]+)$/);
      if (delUserMatch && request.method === "DELETE") {
        const phone = decodeURIComponent(delUserMatch[1]);
        await db.query(`DELETE FROM users WHERE phone = $1`, [phone]);
        return jsonResponse({ ok: true });
      }

      const delTxMatch = path.match(/^\/api\/admin\/(deposits|withdrawals|packages|referrals)\/([^/]+)$/);
      if (delTxMatch && request.method === "DELETE") {
        const txId = decodeURIComponent(delTxMatch[2]);
        await db.query(`DELETE FROM transactions WHERE id = $1`, [txId]);
        return jsonResponse({ ok: true });
      }

      return jsonResponse({ error: "Not found" }, 404);
    } catch (err) {
      return jsonResponse({ error: err.message || "Internal server error" }, 500);
    }
  }
};
