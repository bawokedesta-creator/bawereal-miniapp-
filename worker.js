import { Client } from "pg";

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

function cleanConnectionString(rawUrl) {
  if (!rawUrl) return rawUrl;
  try {
    const parsed = new URL(rawUrl.trim());
    parsed.searchParams.delete("sslmode");
    return parsed.toString();
  } catch {
    return rawUrl.trim().replace(/[?&]sslmode=[^&]+/gi, "");
  }
}

async function queryDb(env, sql) {
  if (!env.DATABASE_URL) {
    throw new Error("DATABASE_URL is not configured");
  }

  const connStr = cleanConnectionString(env.DATABASE_URL);
  const client = new Client({
    connectionString: connStr,
    connectionTimeoutMillis: 10000,
    query_timeout: 10000,
    ssl: {
      rejectUnauthorized: false,
    },
  });

  await client.connect();
  try {
    const res = await client.query(sql);
    return res.rows[0];
  } finally {
    await client.end().catch(() => {});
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
        const row = await queryDb(env, "SELECT NOW() AS server_time");
        return jsonResponse({
          status: "ok",
          database: "Aiven PostgreSQL Connected",
          server_time: row.server_time,
        });
      }

      return jsonResponse({ error: "Not Found", path }, 404);
    } catch (err) {
      return jsonResponse(
        {
          status: "error",
          message: err?.message || "Internal Server Error",
          code: err?.code || null,
        },
        500
      );
    }
  },
};
