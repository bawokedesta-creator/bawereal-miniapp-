import postgres from "postgres";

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

function normalizeDbUrl(raw) {
  if (!raw) return raw;
  const trimmed = raw.trim();
  try {
    const u = new URL(trimmed);
    u.searchParams.delete("sslmode");
    return u.toString();
  } catch {
    return trimmed;
  }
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
          endpoints: ["/api/health"],
        });
      }

      if (path === "/api/health" && request.method === "GET") {
        if (!env.DATABASE_URL) {
          throw new Error("DATABASE_URL secret is missing");
        }

        const dbUrl = normalizeDbUrl(env.DATABASE_URL);
        const sql = postgres(dbUrl, {
          ssl: { rejectUnauthorized: false },
          max: 1,
          idle_timeout: 5,
          connect_timeout: 10,
        });

        try {
          const rows = await sql`SELECT NOW() AS server_time`;
          return jsonResponse({
            status: "ok",
            database: "Aiven PostgreSQL Connected",
            server_time: rows[0].server_time,
          });
        } finally {
          await sql.end({ timeout: 2 }).catch(() => {});
        }
      }

      return jsonResponse({ error: "Not Found", path }, 404);
    } catch (err) {
      return jsonResponse(
        {
          status: "error",
          message: err?.message || "Internal Server Error",
          code: err?.code || null,
          name: err?.name || null,
          cause: err?.cause?.message || err?.cause || null,
        },
        500
      );
    }
  },
};

