// /api/auth.js — Vercel Serverless Function
// Proxy autentikasi kode akses ke Google Apps Script (sama seperti AWB-siCepat).
// GET  ?kodeAkses=XXX&deviceId=YYY
// POST { kodeAkses, deviceId }  -> diteruskan ke Apps Script, balasannya JSON apa adanya.
//
// Isi APPS_SCRIPT_URL dengan URL deploy Apps Script yang berakhiran /exec.
// Bisa juga lewat env AWB_AUTH_URL tanpa mengubah file ini.
//
// Yang dipakai: deployment Apps Script milik AWB-siCepat + spreadsheet lisensi
// yang sama. Satu baris kode = satu produk + satu perangkat (device ID disimpan
// di kolom E), jadi kode SiCepat tidak bisa dipakai di web ini dan sebaliknya.
const APPS_SCRIPT_URL = (
  process.env.AWB_AUTH_URL ||
  "https://script.google.com/macros/s/AKfycbxEdAtDpOnyoUbprHyipa1GSErGR50sPImt9Pkjr6c3xQ-Ene7LFCzkgOJqPwMbe-l_6w/exec"
).trim();

export default async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");

  if (req.method === "OPTIONS") return res.status(204).end();

  let kodeAkses;
  let deviceId;
  if (req.method === "POST") {
    const body = typeof req.body === "string" ? safeParse(req.body) : (req.body || {});
    kodeAkses = body.kodeAkses;
    deviceId = body.deviceId || "";
  } else {
    kodeAkses = req.query?.kodeAkses;
    deviceId = req.query?.deviceId || "";
  }

  if (!kodeAkses) {
    return res.status(400).json({ ok: false, message: "Kode akses wajib diisi" });
  }

  // URL dianggap siap kalau mengarah ke Apps Script, atau ke localhost
  // (dipakai preview-server.js saat uji lokal dengan Apps Script tiruan).
  const ready =
    /^https:\/\/script\.google\.com\//.test(APPS_SCRIPT_URL) ||
    /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?\//.test(APPS_SCRIPT_URL);

  if (!ready) {
    return res.status(503).json({
      ok: false,
      message: "Server auth belum dikonfigurasi (URL Apps Script kosong).",
    });
  }

  try {
    const url = `${APPS_SCRIPT_URL}?kodeAkses=${encodeURIComponent(kodeAkses)}&deviceId=${encodeURIComponent(deviceId)}`;
    const resp = await fetch(url, { signal: AbortSignal.timeout(10000), redirect: "follow" });
    const text = await resp.text();

    try {
      return res.status(200).json(JSON.parse(text));
    } catch {
      return res.status(502).json({ ok: false, message: "Server auth error", raw: text.substring(0, 200) });
    }
  } catch (err) {
    return res.status(500).json({ ok: false, message: "Gagal terhubung: " + err.message });
  }
}

function safeParse(text) {
  try {
    return JSON.parse(text);
  } catch {
    return {};
  }
}
