const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type"
};

const STATE = {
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

function buildAdminStatePayload() {
  const deposits = [];
  const withdrawals = [];
  const packages = [];
  const referrals = [];

  for (const tx of STATE.transactions) {
    const u = STATE.users[tx.phone] || { fullName: tx.phone, phone: tx.phone, balance: 0 };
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
    users: STATE.users,
    requests: { deposits, withdrawals, referrals, packages },
    announcements: STATE.announcements
  };
}

export default {
  async fetch(request) {
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    const url = new URL(request.url);
    const path = url.pathname;

    if (path === "/api/health" && request.method === "GET") {
      return jsonResponse({ ok: true, service: "ethioereal-miniapp" });
    }

    if (path === "/api/register" && request.method === "POST") {
      const body = await request.json().catch(() => ({}));
      const fullName = String(body.fullName || "").trim();
      const phone = String(body.phone || "").trim();
      const password = String(body.password || "");
      if (!fullName || !phone || !password) {
        return jsonResponse({ error: "Full name, phone, and password are required." }, 400);
      }
      if (STATE.users[phone]) {
        return jsonResponse({ error: "Phone number already registered." }, 409);
      }
      STATE.users[phone] = {
        phone,
        fullName,
        password,
        balance: 0,
        invested: 0,
        refBonus: 0
      };
      return jsonResponse({ ok: true, user: STATE.users[phone] });
    }

    if (path === "/api/login" && request.method === "POST") {
      const body = await request.json().catch(() => ({}));
      const phone = String(body.phone || "").trim();
      const password = String(body.password || "");
      const u = STATE.users[phone];
      if (!u || u.password !== password) {
        return jsonResponse({ error: "Invalid phone number or password." }, 401);
      }
      return jsonResponse({ ok: true, user: u });
    }

    if (path === "/api/reset-password" && request.method === "POST") {
      const body = await request.json().catch(() => ({}));
      const phone = String(body.phone || "").trim();
      const newPassword = String(body.newPassword || "");
      if (!STATE.users[phone]) {
        return jsonResponse({ error: "User not found." }, 404);
      }
      STATE.users[phone].password = newPassword;
      return jsonResponse({ ok: true });
    }

    const userMatch = path.match(/^\/api\/user\/([^/]+)$/);
    if (userMatch && request.method === "GET") {
      const phone = decodeURIComponent(userMatch[1]);
      const u = STATE.users[phone] || { phone, fullName: phone, balance: 0, invested: 0, refBonus: 0 };
      const history = STATE.transactions.filter(t => t.phone === phone);
      return jsonResponse({
        ok: true,
        user: { ...u, history },
        announcements: STATE.announcements
      });
    }

    if ((path === "/api/deposits" || path === "/api/withdrawals" || path === "/api/packages" || path === "/api/referrals") && request.method === "POST") {
      const body = await request.json().catch(() => ({}));
      const phone = String(body.phone || "").trim();
      if (!phone) return jsonResponse({ error: "Phone is required." }, 400);

      if (!STATE.users[phone]) {
        STATE.users[phone] = {
          phone,
          fullName: String(body.fullName || phone),
          password: "user1234",
          balance: 0,
          invested: 0,
          refBonus: 0
        };
      }

      const id = "TX-" + Date.now() + "-" + Math.floor(Math.random() * 10000);
      const time = new Date().toLocaleString();
      const amount = Number(body.amount || 0);

      if (path === "/api/deposits") {
        STATE.transactions.unshift({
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
        STATE.transactions.unshift({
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
        STATE.transactions.unshift({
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
        STATE.transactions.unshift({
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

      return jsonResponse({ ok: true, id, user: STATE.users[phone] });
    }

    if (path === "/api/admin/state" && request.method === "GET") {
      return jsonResponse(buildAdminStatePayload());
    }

    if (path === "/api/admin/announcements" && request.method === "POST") {
      const body = await request.json().catch(() => ({}));
      const message = String(body.message || "").trim();
      if (!message) return jsonResponse({ error: "Message is required." }, 400);
      const ann = { id: "ANN-" + Date.now(), message, time: new Date().toLocaleString() };
      STATE.announcements.unshift(ann);
      return jsonResponse({ ok: true, id: ann.id });
    }

    const decideMatch = path.match(/^\/api\/admin\/(deposits|withdrawals|packages|referrals)\/([^/]+)\/decide$/);
    if (decideMatch && request.method === "POST") {
      const txId = decodeURIComponent(decideMatch[2]);
      const body = await request.json().catch(() => ({}));
      const action = body.action === "approve" ? "approve" : "reject";
      const nextStatus = action === "approve" ? "approved" : "rejected";

      const tx = STATE.transactions.find(t => String(t.id) === String(txId));
      if (!tx) return jsonResponse({ error: "Transaction not found." }, 404);

      if (tx.status !== "approved" && tx.status !== "rejected") {
        tx.status = nextStatus;
        const u = STATE.users[tx.phone];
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
      }
      return jsonResponse({ ok: true, status: tx.status });
    }

    const delUserMatch = path.match(/^\/api\/admin\/users\/([^/]+)$/);
    if (delUserMatch && request.method === "DELETE") {
      const phone = decodeURIComponent(delUserMatch[1]);
      delete STATE.users[phone];
      STATE.transactions = STATE.transactions.filter(t => t.phone !== phone);
      return jsonResponse({ ok: true });
    }

    const delTxMatch = path.match(/^\/api\/admin\/(deposits|withdrawals|packages|referrals)\/([^/]+)$/);
    if (delTxMatch && request.method === "DELETE") {
      const txId = decodeURIComponent(delTxMatch[2]);
      STATE.transactions = STATE.transactions.filter(t => String(t.id) !== String(txId));
      return jsonResponse({ ok: true });
    }

    return jsonResponse({ error: "Not found" }, 404);
  }
};
