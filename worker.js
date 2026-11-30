const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization",
};

function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data, null, 2), {
    status,
    headers: {
      "Content-Type": "application/json",
      ...corsHeaders,
    },
  });
}

export default {
  async fetch(request, env) {
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: corsHeaders });
    }

    const url = new URL(request.url);
    const path = url.pathname;

    try {
      if (path === "/" && request.method === "GET") {
        return jsonResponse({
          service: "ethioereal-miniapp",
          status: "running",
          endpoints: ["/api/health", "/api/register", "/api/login"],
        });
      }

      if (path === "/api/health" && request.method === "GET") {
        const hasDbUrl = Boolean(env.DATABASE_URL && String(env.DATABASE_URL).trim());
        return jsonResponse({
          status: "ok",
          worker: "ethioereal-miniapp",
          database_secret_configured: hasDbUrl,
          time: new Date().toISOString(),
        });
      }

      if (path === "/api/register" && request.method === "POST") {
        const body = await request.json().catch(() => ({}));
        const fullName = String(body.fullName || "").trim();
        const phone = String(body.phone || "").trim();
        const password = String(body.password || "");
        if (!fullName || !phone || !password) {
          return jsonResponse({ error: "Full name, phone, and password are required" }, 400);
        }
        return jsonResponse({
          status: "ok",
          user: { phone, fullName, balance: 0, history: [] },
        });
      }

      if (path === "/api/login" && request.method === "POST") {
        const body = await request.json().catch(() => ({}));
        const phone = String(body.phone || "").trim();
        const password = String(body.password || "");
        if (!phone || !password) {
          return jsonResponse({ error: "Phone and password are required" }, 400);
        }
        return jsonResponse({
          status: "ok",
          user: { phone, fullName: phone, balance: 0, history: [] },
        });
      }

      return jsonResponse({ error: "Not Found", path }, 404);
    } catch (err) {
      return jsonResponse(
        {
          status: "error",
          message: err?.message || "Internal Server Error",
        },
        500
      );
    }
  },
};
