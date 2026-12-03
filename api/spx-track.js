// /api/spx-track.js — Vercel Serverless Function
// Detail tracking SPX (tanpa signature): endpoint publik halaman /m/tracking-detail.
//   GET https://spx.co.id/shipment/order/open/order/get_order_info?spx_tn=<AWB>&language_code=id
// Endpoint ini mengembalikan riwayat checkpoint berbahasa Indonesia beserta
// current_location/next_location (nama hub + full_address), jadi alamat tujuan
// dan detail status bisa ditampilkan — bukan cuma status ringkas.
//
// GET /api/spx-track?awb=SPXID06521264244B
//   → { ok: true, result: { awb, latest_status, latest_note, destination, records } }

import { deriveSpxDestination, formatSpxAddress, humanizeSpxStatus } from "../public/spx-data.js";

const SPX_BASE = "https://spx.co.id";
const ORDER_INFO_URL = `${SPX_BASE}/shipment/order/open/order/get_order_info`;

function corsHeaders() {
  return {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
  };
}

function epochToIso(value) {
  if (value === undefined || value === null || value === "") return "";
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return String(value);
  return new Date(numeric * 1000).toISOString();
}

function mapRecords(records) {
  const translate = (text) => {
    const raw = String(text || "");
    if (/^SLSTN has been created/i.test(raw)) {
      return "Nomor resi pengiriman telah dibuat, menunggu paket diserahkan ke jasa kirim.";
    }
    return raw;
  };
  return [...records]
    .sort((a, b) => Number(b.actual_time || 0) - Number(a.actual_time || 0))
    .map((record) => ({
      actual_time: epochToIso(record.actual_time ?? record.timestamp),
      status: humanizeSpxStatus(record.tracking_name || record.status),
      status_raw: String(record.tracking_name || record.status || ""),
      description: translate(record.description || record.message || ""),
      milestone: String(record.milestone_name || ""),
      location_name: String(record.current_location?.location_name || ""),
      location_address: formatSpxAddress(record.current_location?.full_address || ""),
      next_name: String(record.next_location?.location_name || ""),
      next_address: formatSpxAddress(record.next_location?.full_address || ""),
    }));
}

export default async function handler(req, res) {
  if (req.method === "OPTIONS") {
    Object.entries(corsHeaders()).forEach(([key, value]) => res.setHeader(key, value));
    return res.status(204).end();
  }
  Object.entries(corsHeaders()).forEach(([key, value]) => res.setHeader(key, value));

  const awb = String(req.query?.awb || "").trim().toUpperCase();
  if (!awb) return res.status(400).json({ ok: false, error: "Missing AWB" });

  const url = `${ORDER_INFO_URL}?spx_tn=${encodeURIComponent(awb)}&language_code=id`;

  try {
    const response = await fetch(url, {
      headers: {
        accept: "application/json, text/plain, */*",
        "accept-language": "id-ID,id;q=0.9",
        referer: `${SPX_BASE}/m/tracking-detail/${encodeURIComponent(awb)}`,
        "user-agent":
          "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36",
      },
      signal: AbortSignal.timeout(15000),
    });

    let payload = null;
    try {
      payload = await response.json();
    } catch {
      return res.status(502).json({ ok: false, error: "SPX API invalid response" });
    }

    if (!response.ok) {
      return res.status(502).json({ ok: false, error: `SPX API HTTP ${response.status}` });
    }

    const info = payload?.data?.sls_tracking_info || {};
    const rawRecords = Array.isArray(info.records) ? info.records : [];

    // retcode 0 = ditemukan, 2 = nomor tidak dikenal.
    if (payload?.retcode !== 0 || rawRecords.length === 0) {
      return res.status(404).json({ ok: false, error: "Nomor resi SPX tidak ditemukan" });
    }

    const records = mapRecords(rawRecords);
    const destination = deriveSpxDestination(rawRecords);
    const latest = records[0];

    return res.status(200).json({
      ok: true,
      result: {
        resi: awb,
        waybill_id: awb,
        sls_tn: String(info.sls_tn || ""),
        latest_status: latest.status,
        latest_status_raw: latest.status_raw,
        latest_checkpoint_date: latest.actual_time,
        latest_note: latest.description,
        destination,
        location: destination.area,
        records,
      },
    });
  } catch (error) {
    return res.status(502).json({ ok: false, error: "SPX API unavailable" });
  }
}
