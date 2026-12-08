import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import spxScanHandler from "./api/spx-scan.js";
import spxTrackHandler from "./api/spx-track.js";
import spxBatchesHandler from "./api/spx-batches.js";
import spxFeedHandler from "./api/spx-feed.js";
import tikiScanHandler from "./api/tiki-scan.js";
import tikiTrackHandler from "./api/tiki-track.js";
import authHandler from "./api/auth.js";

const port = Number(process.env.PORT || 8001);
const publicDir = path.resolve("public");

function send(res, status, body, contentType = "application/json") {
  res.writeHead(status, {
    "Content-Type": contentType,
    "Cache-Control": "no-cache, no-store, must-revalidate",
  });
  res.end(body);
}

// Adaptor minimal: handler Vercel pakai req.query + res.status().json().
function createAdapter(req, res, url, body) {
  const adapter = {
    query: Object.fromEntries(url.searchParams.entries()),
    method: req.method,
    headers: req.headers,
    body,
    status(code) {
      res.statusCode = code;
      return adapter;
    },
    json(payload) {
      send(res, res.statusCode || 200, JSON.stringify(payload));
      return adapter;
    },
    setHeader(key, value) {
      res.setHeader(key, value);
    },
    end() {
      res.end();
    },
  };
  return adapter;
}

async function readJsonBody(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const raw = Buffer.concat(chunks).toString("utf8");
  if (!raw) return undefined;
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
}

async function runHandler(handler, req, res, url) {
  const body = req.method === "POST" ? await readJsonBody(req) : undefined;
  const adapter = createAdapter(req, res, url, body);
  try {
    return await handler(adapter, adapter);
  } catch (error) {
    return send(res, 500, JSON.stringify({ ok: false, error: error.message }));
  }
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");
  if (req.method === "OPTIONS") {
    res.writeHead(204);
    return res.end();
  }
  if (url.pathname === "/api/spx-track") {
    return runHandler(spxTrackHandler, req, res, url);
  }
  if (url.pathname === "/api/spx-scan") {
    return runHandler(spxScanHandler, req, res, url);
  }
  if (url.pathname === "/api/spx-batches") {
    return runHandler(spxBatchesHandler, req, res, url);
  }
  if (url.pathname === "/api/spx-feed") {
    return runHandler(spxFeedHandler, req, res, url);
  }
  if (url.pathname === "/api/tiki-scan") {
    return runHandler(tikiScanHandler, req, res, url);
  }
  if (url.pathname === "/api/tiki-track") {
    return runHandler(tikiTrackHandler, req, res, url);
  }
  if (url.pathname === "/api/auth") {
    return runHandler(authHandler, req, res, url);
  }

  const requested = url.pathname === "/" ? "/index.html" : url.pathname;
  const filePath = path.resolve(publicDir, `.${requested}`);
  if (!filePath.startsWith(publicDir)) return send(res, 403, "Forbidden", "text/plain");
  try {
    const body = await fs.promises.readFile(filePath);
    const ext = path.extname(filePath);
    const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".png": "image/png" };
    send(res, 200, body, types[ext] || "application/octet-stream");
  } catch {
    send(res, 404, "Not found", "text/plain");
  }
});

server.listen(port, "0.0.0.0", () => {
  console.log(`AWB preview listening on http://0.0.0.0:${port}`);
});
