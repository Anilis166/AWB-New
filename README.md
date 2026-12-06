# AWB Tracker · SPX

Web app SPX Express (Vercel-ready). Semua mode SiCepat sudah dilepas — UI, alur kerja, dan endpoint khusus SPX. Tidak butuh kode akses atau login.

## Jalankan lokal

```bash
npm ci
npm run build
node preview-server.js
```

Buka `http://localhost:8001` (bisa diganti dengan `PORT=8002`). `preview-server.js` melayani `public/` sekaligus `/api/spx-track` dan `/api/spx-scan`, jadi cocok untuk uji tanpa `vercel dev`.

## Cara pakai

Ada dua alur, sama seperti web SiCepat sebelumnya:

1. **Lacak per resi** — isi **NOMOR RESI** (satu per baris) lalu klik **Lacak Resi**.
   Contoh: `SPXID06521264244B`.
2. **Cari berdasarkan tanggal/jam/tujuan** — kosongkan NOMOR RESI, isi **TANGGAL/BULAN** (`YYYY-MM-DD` atau `YYYY-MM`), **JAM** (`HH:mm` atau `HH:mm-HH:mm`), **KOTA/KECAMATAN TUJUAN** (opsional), dan **RENTANG NOMOR SPX** (opsional), lalu klik **🔍 Lacak**. Kalau rentang kosong, aplikasi mencari sendiri batch (prefix) bulan itu dengan mencicipi beberapa blok nomor, lalu memindai blok tersebut sampai **TARGET HASIL ACAK** tercapai. Kalau SPX belum punya resi cetak untuk bulan itu, aplikasi mengatakannya terus terang (bukan diam-diam 0).

3. **Cari acak (cepat dapat contoh)** — isi TANGGAL dan (opsional) JAM/KOTA, atur **TARGET HASIL ACAK** (1-50), lalu klik **🎲 Cari Acak**. Nomor dipilih acak dari rentang/prefix; kalau rentang dan resi kosong, dipilih acak dari semua prefix dikenal. Scan berhenti begitu jumlah hasil tercapai, jadi tidak perlu menunggu seluruh rentang selesai. Cocok untuk "cari contoh resi yang dicetak jam sekian, tampilkan alamat tujuannya".

```
065212:64000-66000
063564
```

Satu baris satu rentang; prefix tanpa rentang berarti `00000-99999`. Tanpa rentang, **🔍 Lacak** mendeteksi batch bulan itu otomatis (lihat bagian *Batch otomatis*), sedangkan **🎲 Cari Acak** memakai resi di **NOMOR RESI** sebagai jangkar dan memindai ±1.000 nomor di sekitarnya, atau acak di semua prefix yang dikenal kalau resi juga kosong. Nomor resi SPX **tidak urut waktu** di dalam satu blok (tanggal cetak acak), jadi posisi serial tidak menentukan tanggal — yang menentukan adalah jumlah nomor yang dipindai. Prefix apa pun yang 6 digit diterima. Timestamp dibandingkan dalam WIB dengan toleransi ±5 menit.

Toggle **HANYA RESI FRESH (BELUM DIJEMPUT)** menyaring hasil: hanya resi yang seluruh checkpoint-nya masih sebatas pembuatan/manifest (`SLSTN Created`, `Manifested`) — belum ada pickup, sortir, atau linehaul. Cocok untuk mencari resi baru yang belum diserahkan ke kurir; kalau dinyalakan untuk tanggal lama, hasilnya biasanya kosong karena paketnya sudah bergerak.

### Batch (prefix) otomatis

Nomor resi SPX = `SPXID` + 6 digit prefix + 5 digit serial + `B`. Prefix adalah blok 100.000 nomor yang isinya resi cetak satu bulan, dan blok baru muncul di keluarga prefix berikutnya:

| Prefix | Isi |
|---|---|
| `06xxxx` (060000-069999) | resi cetak November 2026, ±40% nomornya terisi |
| `05xxxx` | resi cetak November 2025 |
| `07xxxx` ke atas | belum ada resi sama sekali |

Karena itu, saat **RENTANG NOMOR** kosong, **🔍 Lacak** memanggil `/api/spx-batches`: server mencicipi 4 nomor acak di beberapa blok (keluarga tahun target, keluarga berikutnya, dan blok terakhir yang dikenal), membaca tanggal cetak dari nomor yang ketemu, lalu aplikasi memindai blok yang bulannya cocok sampai **TARGET HASIL ACAK** tercapai. Hasil deteksi di-cache 10 menit di browser (`awb_spx_batches`), jadi pencarian berikutnya langsung jalan.

Kalau tidak ada blok untuk bulan itu, aplikasi menulis "SPX belum punya resi cetak bulan …" — artinya batch itu memang belum terbit di SPX, bukan filter yang salah. Tidak ada setting yang perlu diubah saat batch baru terbit: begitu SPX punya blok Desember, pencarian tanggal Desember otomatis menemukannya.

### Cache crawler (mode SiCepat)

Selain scan langsung, repo ini punya crawler yang meniru arsitektur AWB-siCepat: `scripts/spx-crawler.mjs` memindai blok SPX terus-menerus di latar (dijalankan cron tiap 5 menit lewat `~/.hermes/scripts/spx-crawler.sh`, lock mencegah tumpang tindih), lalu menyimpan SEMUA checkpoint per tanggal ke Upstash Redis (`spx:day:YYYY-MM-DD`, TTL 14 hari) plus status crawler di `spx:meta`.

Saat TANGGAL/JAM diisi, aplikasi membaca `/api/spx-feed` lebih dulu (walau RENTANG diisi) — jadi hasil muncul ±1 detik tanpa menunggu scan. Aturan cocok di mode cache **sama dengan scan langsung: HANYA waktu cetak resi** (`SLSTN Created` / `Created` / `Manifested`, toleransi ±5 menit). Checkpoint gerakan tidak pernah ditampilkan: kalau untuk jam itu cache hanya berisi paket yang bergerak (bukan dicetak), aplikasi bilang "tidak ada resi yang DICETAK pada …" beserta jumlah paket yang hanya bergerak, lalu berhenti. Kalau RENTANG diisi dan cache punya hasil, scan langsung tetap jalan untuk menambah hasil baru (tanpa menghapus hasil cache).

Catatan operasional: crawler jalan di host Hermes (cron), jadi progresnya hanya maju saat host hidup. Upstash dipakai bersama project SiCepat; URL/token bisa diganti lewat env `UPSTASH_URL` / `UPSTASH_TOKEN` (default ada di `api/spx-feed.js` dan `scripts/spx-crawler.mjs`). Tes manual: `SPX_CRAWL_SERIALS=200 SPX_CRAWL_VERBOSE=1 node scripts/spx-crawler.mjs`, lalu `curl '/api/spx-feed?date=2026-12-05'`.

`scripts/check-spx-batch.mjs` memantau batch bulan berjalan (dipakai cron tiap 30 menit, lewat `~/.hermes/scripts/spx-batch-watch.sh`): cetak pesan hanya kalau batch sudah terbit, simpan penanda di `~/.hermes/state/spx-batch-watch.json` supaya tidak mengulang, dan diam total kalau belum ada atau API sedang menolak. Test manual: `node scripts/check-spx-batch.mjs 2026-11` (mencetak pesan kalau batch bulan itu ada dan belum pernah dilaporkan; diam kalau tidak ada) atau `SPX_FORCE=1 node scripts/check-spx-batch.mjs 2026-11` (paksa cetak).

Selama scan/pencarian berjalan ada tombol **⏸ Pause** (berubah jadi **▶ Lanjut**) dan **⏹ Stop**. Jeda menghentikan pengambilan potongan berikutnya tanpa menghapus hasil yang sudah muncul; Stop juga tidak mengosongkan layar — hasil terakhir tetap ditampilkan supaya bisa dibaca atau diekspor. Tombol **↻ Reset** tetap menghapus semuanya.

Catatan hasil:

- **AWAL CETAK RESI** = checkpoint paling awal (`SLSTN Created` / `Created` / `Manifested`), yaitu saat nomor resi dibuat/dicetak.
- Pencarian tanggal/jam **hanya mencocokkan jam cetak resi**, bukan checkpoint gerakan atau jam update terakhir. Mengisi `2026-12-04` berarti hanya resi yang **dicetak** pada tanggal itu yang muncul — resi yang dicetak `2026-11-03` lalu bergerak pada `2026-12-04` tidak ikut. Karena nomor resi tidak urut waktu, posisi rentang bukan penentu: hasil bergantung pada berapa nomor yang dipindai. Rasio hasilnya ±1,4% per 3 jam pada tanggal tertentu, jadi ±800 nomor memberi ±3 hasil dan ±5.000 nomor memberi ±20 hasil.
- Kalau ada resi tanpa jejak cetak, **AWAL CETAK RESI** memakai checkpoint paling awal yang tersedia (hanya untuk tampilan). Resi seperti itu tidak pernah dianggap cocok oleh pencarian tanggal/jam — supaya hasil tidak pernah memakai jam gerakan.
- **TUJUAN** = nama hub terakhir/terdekat (mis. `Cijaku Hub`), **ALAMAT TUJUAN** = kecamatan/kabupaten/provinsi hub tersebut.
- **STATUS TERKINI** dan **UPDATE TERAKHIR** adalah data terakhir paket (informasi tambahan, bukan dasar pencocokan).
- Tombol **detail (n)** membuka seluruh riwayat checkpoint beserta hub + alamat tiap checkpoint.
- SPX tidak mengirim nama/alamat penerima maupun pengirim, jadi kolom itu tidak ditampilkan. Nomor pesanan Shopee (`sls_tn`) ikut ditampilkan bila ada.

## Endpoint

| Endpoint | Sumber SPX | Kegunaan |
|---|---|---|
| `/api/spx-track?awb=...` | `spx.co.id/shipment/order/open/order/get_order_info?spx_tn=...` | Detail satu resi: status Indonesia, riwayat checkpoint, hub + alamat tujuan, nomor pesanan. `retcode 2` → HTTP 404. |
| `/api/spx-scan?prefix=&from=&to=&date=&time=` | `spx.co.id/api/v2/fleet_order/tracking/search` (signature SHA-256) | Scan rentang serial untuk mencocokkan tanggal/jam. Maks 800 nomor per panggilan; klien memecah rentang dan melanjutkan dari `nextFrom`. Concurrency 8 (dari 4) ±2x lebih cepat dengan throttle hampir nol. |
| `/api/spx-batches?month=2026-11&anchor=069999` | `get_order_info` (beberapa nomor contoh per blok) | Deteksi batch/prefix untuk satu bulan: `{ prefixes, newest, samples, complete }`. ±15 blok dicicipi per panggilan (±5 detik). |
| `/api/spx-feed?date=2026-12-05&time=12:00-15:00&kota=` | Upstash Redis (`spx:day:*` hasil crawler) | Baca cache crawler: HANYA waktu cetak, toleransi ±5 menit; `gerakanCocok` = jumlah paket yang hanya bergerak di window itu (untuk penjelasan, bukan hasil). Instan (±1 detik). |

Scan memakai endpoint ringan untuk menyaring tanggal/jam, lalu hanya kandidat yang cocok diambil detailnya lewat `/api/spx-track` — supaya pemindaian ribuan nomor tetap cepat dan hemat bandwidth.

## Deploy Vercel

Import repo ini sebagai project baru: build command `npm run build`, output directory `public`. Endpoint SPX publik tidak butuh API key. Variabel di `.env.example` hanya diperlukan untuk fitur lama (music/R2); fitur SPX tidak memakainya.

## Tes

```bash
node --test spx-data.test.js
```
