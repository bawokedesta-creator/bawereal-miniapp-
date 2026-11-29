import postgres from "postgres";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization",
};

let sqlClient = null;
let cachedDbUrl = null;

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

function getSql(rawUrl) {
  const dbUrl = normalizeDbUrl(rawUrl);
  if (!sqlClient || cachedDbUrl !== dbUrl) {
    cachedDbUrl = dbUrl;
    sqlClient = postgres(dbUrl, {
      ssl: { rejectUnauthorized: false },
      max: 1,
      prepare: false,
      fetch_types: false,
      connect_timeout: 5,
      idle_timeout: 10,
      max_lifetime: 60,
    });
  }
  return sqlClient;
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

        const sql = getSql(env.DATABASE_URL);
        const rows = await sql`SELECT NOW() AS server_time`;

        return jsonResponse({
          status: "ok",
          database: "Aiven PostgreSQL Connected",
          server_time: rows[0].server_time,
        });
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
