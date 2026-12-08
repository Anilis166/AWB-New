// Health probe sederhana. TIDAK di-route: diberi awalan "_" karena Vercel
// hanya mengizinkan 12 serverless function per deployment (plan Hobby) dan
// route /api/test tidak dipakai klien mana pun. Butuh /api/test hidup lagi?
// Tambah rewrite di vercel.json, jangan tambah file fungsi baru.
export default function handler(req, res) {
  res.setHeader("Content-Type", "application/json");
  res.end(JSON.stringify({ ok: true, time: Date.now() }));
}
