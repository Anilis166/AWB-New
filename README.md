# AWB Tracker · TIKI

Web app pelacak resi (Vercel-ready). **TIKI jadi ekspedisi default**; mode SPX masih
tersedia lewat tombol EKSPEDISI di sidebar. Tidak butuh login.

## Kenapa TIKI jauh lebih sederhana dari SPX

Nomor resi TIKI 12 digit dan **berurutan menurut waktu cetak** (`sys_created_on` =
"Shipment Data Entry"). Laju terbitnya stabil ±36.600 nomor/hari dan hampir semua
nomor terpakai. Artinya:

- **Tidak perlu prefix / rentang nomor / batch.** Tidak ada yang perlu diisi selain
  tanggal (dan jam kalau mau).
- **Tidak perlu crawler, cron, atau cache.** Server cukup mencari nomor pertama yang
  jam cetaknya masuk jendela (binary search pada timeline), lalu membaca nomor
  berurutan sampai jam keluar dari jendela.
- Tiap nomor yang dibaca langsung berisi data lengkap: pengirim, penerima, berat,
  produk, provinsi tujuan, dan seluruh riwayat checkpoint.

## Jalankan lokal

```bash
npm ci
npm run build
node preview-server.js
```

Buka `http://localhost:8001` (bisa diganti `PORT=8002`). `preview-server.js` melayani
`public/` plus `/api/tiki-track`, `/api/tiki-scan`, dan endpoint SPX lama.

## Cara pakai

1. **Lacak resi** — isi **NOMOR RESI** (satu per baris, contoh `660021312345`) lalu
   klik **Lacak Resi TIKI**.
2. **Cari berdasarkan tanggal/jam** — kosongkan NOMOR RESI, isi **TANGGAL/BULAN**
   (`YYYY-MM-DD` atau `YYYY-MM`), **JAM** (`HH:mm` atau `HH:mm-HH:mm`, opsional),
   **PROVINSI TUJUAN** (opsional), dan **TARGET HASIL** (1-100), lalu klik **🔍 Lacak**.
   Hasil muncul dalam ±2-4 detik tanpa perlu tahu prefix apa pun.
3. Toggle **HANYA RESI FRESH (BELUM DIJEMPUT)** menyaring resi yang seluruh
   riwayatnya masih data entry (`MDE`), belum ada gerakan.

Catatan hasil:

- **AWAL CETAK RESI** = `sys_created_on` (waktu data entry resi dibuat).
- Pencarian tanggal/jam **hanya mencocokkan jam cetak**, toleransi ±2 menit —
  checkpoint gerakan tidak pernah dianggap waktu cetak.
- **TUJUAN / ALAMAT TUJUAN** berasal dari `destination_city_name` + `consignee_address`.
  TIKI hanya memberi **provinsi**, bukan kecamatan, jadi filter kota bersifat
  provinsi (contoh: `Jawa Barat`, `Riau`).
- Tombol **detail (n)** membuka seluruh riwayat checkpoint (jam, status, lokasi).
- TIKI tidak mengirim nomor pesanan marketplace; `sender_reference` ditampilkan bila ada.

## Kuota TIKI (penting)

API mobile TIKI membatasi **2.000 permintaan per window** (`x-ratelimit-limit`).
Kalau kuota habis, TIKI tetap membalas **HTTP 200 dengan `response: []`** — sama
persis seperti nomor yang belum terpakai. Karena itu:

- Sisa kuota dibaca dari header tiap balasan (`x-ratelimit-remaining`) dan
  ditampilkan di log.
- Pemindaian berhenti sendiri saat sisa kuota tinggal sedikit, dengan pesan jelas.
- "Kosong karena kuota" **tidak pernah** dianggap "nomor tidak ada". Kalau server
  membalas kosong saat kuota 0, API kita membalas error kuota, bukan hasil kosong.

Satu pencarian biasanya memakai ±20-60 permintaan (binary search + hasil), jadi
kuota cukup untuk puluhan pencarian per window. Hindari filter provinsi yang terlalu
spesifik berulang-ulang — setiap percobaan tetap memakai kuota.

## Endpoint

| Endpoint | Sumber | Kegunaan |
|---|---|---|
| `/api/tiki-track?awb=660021312345` | `my.tiki.id/api/android/v4/connote/information` | Detail satu resi (JWT HS256). Nomor tidak ada → HTTP 404. |
| `/api/tiki-scan?date=2026-11-20&time=12:00-15:00&kota=&limit=20&start=&fresh=1` | sama | Cari resi yang DICETAK di jendela itu. Balasan: `rows`, `scanned`, `nextStart`, `quota`, `note`. |
| `/api/spx-track`, `/api/spx-scan`, `/api/spx-batches`, `/api/spx-feed` | SPX | Mode SPX lama (tidak berubah). |

Server-side, `nextStart` dipakai tombol **Lanjut** untuk meneruskan pemindaian
tanpa mengulang nomor yang sama.

## Mode SPX

Pilih **SPX** di tombol EKSPEDISI. Mode ini masih memakai prefix/rentang, deteksi
batch otomatis (`/api/spx-batches`), dan cache crawler (`/api/spx-feed`, cron
`~/.hermes/scripts/spx-crawler.sh`) seperti sebelumnya. Kalau TIKI sudah cukup,
cron SPX bisa dimatikan — tidak dipakai oleh mode TIKI.

## Tes

```bash
node --test tiki-data.test.js
node --test spx-data.test.js
```

## Deploy Vercel

Import repo, build command `npm run build`, output directory `public`. Tidak perlu
variabel lingkungan baru; `TIKI_JWT_SECRET` opsional kalau kunci mobile API berubah.
