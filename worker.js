const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type"
};

const MEMORY_STATE = {
  users: {},
  transactions: [],
  announcements: []
};

function jsonResponse(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      "Content-Type": "application/json",
      ...CORS_HEADERS
    }
  });
}

async function loadState(env) {
  if (env && env.ETHIO_KV) {
    const raw = await env.ETHIO_KV.get("ethioinvest_shared_state_v1");
    if (raw) {
      try {
        const parsed = JSON.parse(raw);
        return {
          users: parsed.users || {},
          transactions: parsed.transactions || [],
          announcements: parsed.announcements || []
        };
      } catch (_) {}
    }
  }
  return {
    users: MEMORY_STATE.users,
    transactions: MEMORY_STATE.transactions,
    announcements: MEMORY_STATE.announcements
  };
}

async function saveState(env, state) {
  MEMORY_STATE.users = state.users || {};
  MEMORY_STATE.transactions = state.transactions || [];
  MEMORY_STATE.announcements = state.announcements || [];
  if (env && env.ETHIO_KV) {
    await env.ETHIO_KV.put("ethioinvest_shared_state_v1", JSON.stringify({
      users: MEMORY_STATE.users,
      transactions: MEMORY_STATE.transactions,
      announcements: MEMORY_STATE.announcements
    }));
  }
}

function buildAdminStatePayload(state) {
  const deposits = [];
  const withdrawals = [];
  const packages = [];
  const referrals = [];

  for (const tx of state.transactions || []) {
    const u = (state.users && state.users[tx.phone]) || {
      fullName: tx.phone,
      phone: tx.phone,
      balance: 0
    };
    const base = {
      id: tx.id,
      username: tx.phone,
      fullName: u.fullName || tx.phone,
      amount: Number(tx.amount || 0),
      status: tx.status || "pending",
      time: tx.time || "",
      screenshotName: tx.screenshotName || "",
      screenshotDataUrl: tx.screenshotDataUrl || ""
    };

    if (tx.kind === "deposit") {
      deposits.push({ ...base, method: tx.detail });
    } else if (tx.kind === "withdrawal") {
      withdrawals.push({
        ...base,
        method: tx.detail,
        fee: Number(tx.fee || 0),
        netPay: Number(tx.netPay || 0)
      });
    } else if (tx.kind === "package") {
      packages.push({ ...base, pkgName: tx.detail });
    } else if (tx.kind === "referral") {
      referrals.push(base);
    }
  }

  return {
    users: state.users || {},
    requests: { deposits, withdrawals, referrals, packages },
    announcements: state.announcements || []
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
      return jsonResponse({ ok: true, service: "ethioinvest-api" });
    }

    const state = await loadState(env);

    if (path === "/api/register" && request.method === "POST") {
      const body = await request.json().catch(() => ({}));
      const fullName = String(body.fullName || "").trim();
      const phone = String(body.phone || "").trim();
      const password = String(body.password || "");
      if (!fullName || !phone || !password) {
        return jsonResponse({ error: "Full name, phone, and password are required." }, 400);
      }
      if (state.users[phone]) {
        return jsonResponse({ error: "Phone number already registered." }, 409);
      }
      state.users[phone] = {
        phone,
        fullName,
        password,
        balance: 0,
        invested: 0,
        refBonus: 0
      };
      await saveState(env, state);
      return jsonResponse({ ok: true, user: state.users[phone] });
    }

    if (path === "/api/login" && request.method === "POST") {
      const body = await request.json().catch(() => ({}));
      const phone = String(body.phone || "").trim();
      const password = String(body.password || "");
      const u = state.users[phone];
      if (!u || u.password !== password) {
        return jsonResponse({ error: "Invalid phone number or password." }, 401);
      }
      return jsonResponse({ ok: true, user: u });
    }

    if (path === "/api/reset-password" && request.method === "POST") {
      const body = await request.json().catch(() => ({}));
      const phone = String(body.phone || "").trim();
      const newPassword = String(body.newPassword || "");
      if (!state.users[phone]) {
        return jsonResponse({ error: "User not found." }, 404);
      }
      state.users[phone].password = newPassword;
      await saveState(env, state);
      return jsonResponse({ ok: true });
    }

    const userMatch = path.match(/^\/api\/user\/([^/]+)$/);
    if (userMatch && request.method === "GET") {
      const phone = decodeURIComponent(userMatch[1]);
      const u = state.users[phone] || { phone, fullName: phone, balance: 0, invested: 0, refBonus: 0 };
      const history = state.transactions.filter(t => t.phone === phone);
      return jsonResponse({
        ok: true,
        user: { ...u, history },
        announcements: state.announcements
      });
    }

    if ((path === "/api/deposits" || path === "/api/withdrawals" || path === "/api/packages" || path === "/api/referrals") && request.method === "POST") {
      const body = await request.json().catch(() => ({}));
      const phone = String(body.phone || "").trim();
      if (!phone) return jsonResponse({ error: "Phone is required." }, 400);

      if (!state.users[phone]) {
        state.users[phone] = {
          phone,
          fullName: String(body.fullName || phone),
          password: "user1234",
          balance: 0,
          invested: 0,
          refBonus: 0
        };
      } else if (body.fullName && !state.users[phone].fullName) {
        state.users[phone].fullName = String(body.fullName).trim();
      }

      const id = "TX-" + Date.now() + "-" + Math.floor(Math.random() * 10000);
      const time = new Date().toLocaleString();
      const amount = Number(body.amount || 0);

      if (path === "/api/deposits") {
        state.transactions.unshift({
          id,
          phone,
          kind: "deposit",
          detail: String(body.method || "Deposit"),
          amount,
          fee: 0,
          netPay: amount,
          status: "pending",
          screenshotName: body.screenshotName || "",
          screenshotDataUrl: body.screenshotDataUrl || "",
          time
        });
      } else if (path === "/api/withdrawals") {
        const fee = amount * 0.05;
        state.transactions.unshift({
          id,
          phone,
          kind: "withdrawal",
          detail: String(body.method || "Withdrawal"),
          amount,
          fee,
          netPay: Math.max(0, amount - fee),
          status: "pending",
          time
        });
      } else if (path === "/api/packages") {
        state.transactions.unshift({
          id,
          phone,
          kind: "package",
          detail: String(body.pkgName || "Investment Plan"),
          amount,
          fee: 0,
          netPay: amount,
          status: "pending",
          time
        });
      } else if (path === "/api/referrals") {
        state.transactions.unshift({
          id,
          phone,
          kind: "referral",
          detail: "Referral Bonus",
          amount: amount || 100,
          fee: 0,
          netPay: amount || 100,
          status: "pending",
          time
        });
      }

      await saveState(env, state);
      return jsonResponse({ ok: true, id, user: state.users[phone] });
    }

    if (path === "/api/admin/state" && request.method === "GET") {
      return jsonResponse(buildAdminStatePayload(state));
    }

    if (path === "/api/admin/announcements" && request.method === "POST") {
      const body = await request.json().catch(() => ({}));
      const message = String(body.message || "").trim();
      if (!message) return jsonResponse({ error: "Message is required." }, 400);
      const ann = { id: "ANN-" + Date.now(), message, time: new Date().toLocaleString() };
      state.announcements.unshift(ann);
      await saveState(env, state);
      return jsonResponse({ ok: true, id: ann.id });
    }

    const decideMatch = path.match(/^\/api\/admin\/(deposits|withdrawals|packages|referrals)\/([^/]+)\/decide$/);
    if (decideMatch && request.method === "POST") {
      const txId = decodeURIComponent(decideMatch[2]);
      const body = await request.json().catch(() => ({}));
      const action = body.action === "approve" ? "approve" : "reject";
      const nextStatus = action === "approve" ? "approved" : "rejected";

      const tx = state.transactions.find(t => String(t.id) === String(txId));
      if (!tx) return jsonResponse({ error: "Transaction not found." }, 404);

      if (tx.status !== "approved" && tx.status !== "rejected") {
        tx.status = nextStatus;
        const u = state.users[tx.phone];
        if (u && action === "approve") {
          const amt = Number(tx.amount || 0);
          if (tx.kind === "deposit") {
            u.balance = Number(u.balance || 0) + amt;
          } else if (tx.kind === "referral") {
            u.balance = Number(u.balance || 0) + amt;
            u.refBonus = Number(u.refBonus || 0) + amt;
          } else if (tx.kind === "withdrawal") {
            u.balance = Math.max(0, Number(u.balance || 0) - amt);
          } else if (tx.kind === "package") {
            u.balance = Math.max(0, Number(u.balance || 0) - amt);
            u.invested = Number(u.invested || 0) + amt;
          }
        }
        await saveState(env, state);
      }
      return jsonResponse({ ok: true, status: tx.status });
    }

    const delUserMatch = path.match(/^\/api\/admin\/users\/([^/]+)$/);
    if (delUserMatch && request.method === "DELETE") {
      const phone = decodeURIComponent(delUserMatch[1]);
      delete state.users[phone];
      state.transactions = state.transactions.filter(t => t.phone !== phone);
      await saveState(env, state);
      return jsonResponse({ ok: true });
    }

    const delTxMatch = path.match(/^\/api\/admin\/(deposits|withdrawals|packages|referrals)\/([^/]+)$/);
    if (delTxMatch && request.method === "DELETE") {
      const txId = decodeURIComponent(delTxMatch[2]);
      state.transactions = state.transactions.filter(t => String(t.id) !== String(txId));
      await saveState(env, state);
      return jsonResponse({ ok: true });
    }

    return jsonResponse({ error: "Not found" }, 404);
  }
};
