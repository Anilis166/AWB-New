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
2. **Cari berdasarkan tanggal/jam/tujuan** — kosongkan NOMOR RESI, isi **TANGGAL/BULAN** (`YYYY-MM-DD` atau `YYYY-MM`), **JAM** (`HH:mm` atau `HH:mm-HH:mm`), **KOTA/KECAMATAN TUJUAN** (opsional), dan **RENTANG NOMOR SPX** (wajib), lalu klik **🔍 Lacak**. Kalau rentang kosong, pencarian berhenti dan meminta rentang diisi — scan acak seluruh prefix berarti ±500.000 nomor (±12 jam), jadi tidak dijalankan diam-diam.

3. **Cari acak (cepat dapat contoh)** — isi TANGGAL dan (opsional) JAM/KOTA, atur **TARGET HASIL ACAK** (1-50), lalu klik **🎲 Cari Acak**. Nomor dipilih acak dari rentang/prefix; kalau rentang dan resi kosong, dipilih acak dari semua prefix dikenal. Scan berhenti begitu jumlah hasil tercapai, jadi tidak perlu menunggu seluruh rentang selesai. Cocok untuk "cari contoh resi yang dicetak jam sekian, tampilkan alamat tujuannya".

```
065212:64000-66000
063564
```

Satu baris satu rentang; prefix tanpa rentang berarti `00000-99999`. Tombol **🔍 Lacak** butuh rentang (kalau kosong, aplikasi hanya memberi peringatan), sedangkan **🎲 Cari Acak** memakai resi di **NOMOR RESI** sebagai jangkar dan memindai ±1.000 nomor di sekitarnya, atau acak di semua prefix dikenal kalau resi juga kosong. Nomor resi SPX **tidak urut waktu** (satu blok bisa berisi tanggal cetak acak dan banyak nomor kosong), jadi posisi rentang tidak menentukan tanggal — yang menentukan adalah jumlah nomor yang dipindai. Prefix apa pun yang 6 digit diterima, jadi prefix baru tidak perlu didaftarkan dulu. Timestamp dibandingkan dalam WIB dengan toleransi ±5 menit.

Toggle **HANYA RESI FRESH (BELUM DIJEMPUT)** menyaring hasil: hanya resi yang seluruh checkpoint-nya masih sebatas pembuatan/manifest (`SLSTN Created`, `Manifested`) — belum ada pickup, sortir, atau linehaul. Cocok untuk mencari resi baru yang belum diserahkan ke kurir; kalau dinyalakan untuk tanggal lama, hasilnya biasanya kosong karena paketnya sudah bergerak.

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

Scan memakai endpoint ringan untuk menyaring tanggal/jam, lalu hanya kandidat yang cocok diambil detailnya lewat `/api/spx-track` — supaya pemindaian ribuan nomor tetap cepat dan hemat bandwidth.

## Deploy Vercel

Import repo ini sebagai project baru: build command `npm run build`, output directory `public`. Endpoint SPX publik tidak butuh API key. Variabel di `.env.example` hanya diperlukan untuk fitur lama (music/R2); fitur SPX tidak memakainya.

## Tes

```bash
node --test spx-data.test.js
```
