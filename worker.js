import { connect } from "cloudflare:sockets";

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

function parseDbConfig(rawUrl) {
  const u = new URL(String(rawUrl || "").trim());
  const host = u.hostname;
  const port = Number(u.port || 5432);
  const database = decodeURIComponent(u.pathname.replace(/^\/+/, "") || "defaultdb");
  const user = decodeURIComponent(u.username || "");
  const password = decodeURIComponent(u.password || "");
  return { host, port, database, user, password };
}

function encodePgStartupPacket(user, database) {
  const enc = new TextEncoder();
  const params = [
    "user", user,
    "database", database,
    "client_encoding", "UTF8",
  ];
  const parts = [];
  for (let i = 0; i < params.length; i += 2) {
    parts.push(enc.encode(params[i]), new Uint8Array([0]), enc.encode(params[i + 1]), new Uint8Array([0]));
  }
  parts.push(new Uint8Array([0]));

  const bodyLen = parts.reduce((acc, p) => acc + p.length, 0);
  const totalLen = 4 + 4 + bodyLen;
  const buf = new Uint8Array(totalLen);
  const view = new DataView(buf.buffer);
  view.setInt32(0, totalLen, false);
  view.setInt32(4, 196608, false); // Protocol v3.0 (3 << 16)

  let offset = 8;
  for (const p of parts) {
    buf.set(p, offset);
    offset += p.length;
  }
  return buf;
}

function encodePgSslRequest() {
  const buf = new Uint8Array(8);
  const view = new DataView(buf.buffer);
  view.setInt32(0, 8, false);
  view.setInt32(4, 80877103, false); // SSLRequest code
  return buf;
}

function encodePgQuery(sqlText) {
  const enc = new TextEncoder();
  const sqlBytes = enc.encode(sqlText);
  const totalLen = 1 + 4 + sqlBytes.length + 1;
  const buf = new Uint8Array(totalLen);
  buf[0] = 81; // 'Q' Simple Query
  const view = new DataView(buf.buffer);
  view.setInt32(1, totalLen - 1, false);
  buf.set(sqlBytes, 5);
  buf[totalLen - 1] = 0;
  return buf;
}

function encodePgTerminate() {
  return new Uint8Array([88, 0, 0, 0, 4]); // 'X'
}

async function readChunkWithTimeout(reader, ms = 6000) {
  return await Promise.race([
    reader.read(),
    new Promise((_, reject) => setTimeout(() => reject(new Error("DB read timeout")), ms)),
  ]);
}

async function testTcpAndTlsToAiven(dbUrl) {
  const cfg = parseDbConfig(dbUrl);
  let socket = connect({ hostname: cfg.host, port: cfg.port }, { secureTransport: "on", allowHalfOpen: false });

  // Aiven PostgreSQL may expect direct TLS or SSLRequest; try direct TLS first, fallback to SSLRequest upgrade
  try {
    const writer = socket.writable.getWriter();
    const reader = socket.readable.getReader();

    await writer.write(encodePgStartupPacket(cfg.user, cfg.database));
    const first = await readChunkWithTimeout(reader, 5000);
    await writer.write(encodePgTerminate()).catch(() => {});
    writer.releaseLock();
    reader.releaseLock();
    await socket.close().catch(() => {});

    return {
      mode: "direct-tls",
      host: cfg.host,
      port: cfg.port,
      bytesReceived: first.value ? first.value.length : 0,
    };
  } catch (_) {
    await socket.close().catch(() => {});
    const plainSocket = connect({ hostname: cfg.host, port: cfg.port }, { secureTransport: "off", allowHalfOpen: false });
    const pWriter = plainSocket.writable.getWriter();
    const pReader = plainSocket.readable.getReader();
    await pWriter.write(encodePgSslRequest());
    const sslResp = await readChunkWithTimeout(pReader, 5000);
    pWriter.releaseLock();
    pReader.releaseLock();

    const accepted = sslResp.value && sslResp.value.length > 0 && String.fromCharCode(sslResp.value[0]) === "S";
    if (!accepted) {
      await plainSocket.close().catch(() => {});
      throw new Error("Aiven did not accept SSLRequest");
    }

    const tlsSocket = plainSocket.startTls();
    const tWriter = tlsSocket.writable.getWriter();
    const tReader = tlsSocket.readable.getReader();
    await tWriter.write(encodePgStartupPacket(cfg.user, cfg.database));
    const authResp = await readChunkWithTimeout(tReader, 5000);
    await tWriter.write(encodePgTerminate()).catch(() => {});
    tWriter.releaseLock();
    tReader.releaseLock();
    await tlsSocket.close().catch(() => {});

    return {
      mode: "starttls",
      host: cfg.host,
      port: cfg.port,
      bytesReceived: authResp.value ? authResp.value.length : 0,
    };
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
          endpoints: ["/api/health", "/api/register", "/api/login"],
        });
      }

      if (path === "/api/health" && request.method === "GET") {
        if (!env.DATABASE_URL) {
          throw new Error("DATABASE_URL secret is missing");
        }
        const info = await testTcpAndTlsToAiven(env.DATABASE_URL);
        return jsonResponse({
          status: "ok",
          database: "Aiven PostgreSQL Socket Reachable",
          ...info,
        });
      }

      if (path === "/api/register" && request.method === "POST") {
        const body = await request.json().catch(() => ({}));
        const fullName = String(body.fullName || "").trim();
        const phone = String(body.phone || "").trim();
        if (!fullName || !phone) {
          return jsonResponse({ error: "Full name and phone are required" }, 400);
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
          name: err?.name || null,
        },
        500
      );
    }
  },
};
