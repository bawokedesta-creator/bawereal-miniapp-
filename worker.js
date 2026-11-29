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

async function withDb(env, fn) {
  if (!env.DATABASE_URL) {
    throw new Error("DATABASE_URL is not configured");
  }

  const client = new Client({
    connectionString: env.DATABASE_URL,
    ssl: {
      rejectUnauthorized: false,
    },
  });

  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end().catch(() => {});
  }
}

export default {
  async fetch(request, env, ctx) {
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: corsHeaders });
    }

    const url = new URL(request.url);
    const path = url.pathname;

    try {
      if (path === "/" && request.method === "GET") {
        return jsonResponse({
          service: "ethioinvest-api",
          status: "running",
          endpoints: ["/api/health"],
        });
      }

      if (path === "/api/health" && request.method === "GET") {
        const result = await withDb(env, async (client) => {
          const res = await client.query("SELECT NOW() AS server_time");
          return res.rows[0];
        });

        return jsonResponse({
          status: "ok",
          database: "Aiven PostgreSQL Connected",
          server_time: result.server_time,
        });
      }

      return jsonResponse({ error: "Not Found", path }, 404);
    } catch (err) {
      return jsonResponse(
        {
          status: "error",
          message: err.message || "Internal Server Error",
        },
        500
      );
    }
  },
};
