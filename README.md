# Catatan Pengeluaran Keluarga

Bot WhatsApp monolith untuk mencatat pemasukan, pengeluaran, transfer, anggaran, input multimodal lokal, serta dashboard read-only opsional. Akses dibatasi ke keluarga. Tidak ada AI cloud, layanan berbayar, atau endpoint mutasi finansial melalui dashboard.

## Arsitektur dan persyaratan

- Node.js 24 LTS, JavaScript ESM, Baileys `7.0.0-rc14`.
- SQLite melalui `better-sqlite3`, WAL, foreign keys, dan busy timeout.
- Satu container non-root (`node`, UID/GID 1000 pada image resmi Debian).
- HTTP bawaan Node hanya melayani `GET /health`.
- Semua tanggal bisnis memakai `Asia/Jakarta`; uang disimpan sebagai integer Rupiah.

Server memerlukan Docker Engine + Docker Compose v2, akses keluar ke WhatsApp, serta waktu sistem yang sinkron.

## Instalasi

```bash
cp .env.example .env
docker compose up -d --build
docker compose logs -f expense-bot
curl http://127.0.0.1:3000/health
```

Isi minimal `ALLOWED_NUMBERS` dan `FAMILY_NAMES` dengan nomor canonical `628...`. `ADMIN_NUMBERS` harus merupakan bagian dari `ALLOWED_NUMBERS`. Gunakan nomor WhatsApp khusus bila memungkinkan.

### Menautkan WhatsApp

Mode QR:

```env
PAIRING_MODE=qr
PAIRING_PHONE_NUMBER=
```

Jalankan container, lihat QR dengan `docker compose logs -f expense-bot`, lalu di HP buka WhatsApp → Perangkat tertaut → Tautkan perangkat.

Mode pairing code:

```env
PAIRING_MODE=code
PAIRING_PHONE_NUMBER=6281234567890
```

Restart container dan masukkan kode dari log melalui opsi “Tautkan dengan nomor telepon”. Jangan mengaktifkan QR dan code bersamaan. Session disimpan di bind mount `./auth`; jangan menghapus folder ini ketika update.

Jika benar-benar harus logout/pairing ulang:

```bash
docker compose down
npm run auth:reset
docker compose up -d
docker compose logs -f expense-bot
```

Script reset meminta konfirmasi dan hanya membersihkan direktori auth yang dikonfigurasi.

## Pemakaian

### Transaksi dan akun

```text
makan siang 25rb
bensin 50.000 via bca
belanja bulanan 1,5jt via mandiri
pemasukan gaji 5jt
pemasukan bonus 750rb
transfer bca ke gopay 200rb
```

Satuan `k`, `rb`, `ribu`, `jt`, `juta`, awalan `Rp`, pemisah ribuan, serta desimal juta koma/titik didukung. Akun: Cash, BCA, Mandiri, BRI, BNI, GoPay, DANA, OVO, ShopeePay, Kartu Kredit, dan Tidak Ditentukan.

### Tanggal sebelumnya

```text
kemarin makan 35rb
makan 35rb hari ini
bensin 50rb tanggal 3
belanja 250rb 1 Agustus
bayar listrik 400rb tanggal 5 Agustus 2026
```

Tanggal masa depan ditolak. `tanggal 3` yang sudah lewat memakai bulan berjalan; bila tanggal itu masih di masa depan, digunakan bulan sebelumnya. Batas mundur diatur oleh `BACKDATE_LIMIT_DAYS` (default 90).

### Anggaran

```text
atur anggaran makanan 2jt
atur anggaran transportasi 800rb
anggaran
anggaran Agustus 2026
hapus anggaran makanan
hapus anggaran makanan Agustus 2026
```

Bot memberi alert sekali pada threshold 80% dan 100% per kategori/periode. Edit atau hapus transaksi tidak menghapus riwayat alert bulan tersebut.

### Detail, edit, dan hapus

```text
detail 125
edit 125 nominal 35rb
edit 125 kategori transportasi
edit 125 keterangan makan keluarga
edit 125 akun bca
edit 125 tanggal 5 Agustus 2026
konfirmasi edit 125
batal edit 125
hapus terakhir
konfirmasi hapus 125
```

Edit dan hapus hanya dapat dikonfirmasi pembuat transaksi dalam lima menit. Pending action persisten di SQLite. Semua create/update/soft-delete memiliki audit trail tanpa raw message.

### Rekap dan laporan

```text
rekap hari ini
rekap bulan ini
rekap Agustus 2026
rekap akun bulan ini
rekap akun Agustus 2026
riwayat
riwayat saya
bandingkan bulan ini
bandingkan Agustus 2026
bandingkan Agustus 2026 dengan Juli 2026
```

Laporan otomatis dikirim pada hari terakhir bulan, satu kali per penerima/periode. Kegagalan pengiriman dicoba kembali dengan backoff terbatas dan tidak ditandai sukses sebelum WhatsApp menerima pengiriman.

### Tagihan rutin

```text
tambah tagihan listrik tanggal 5 estimasi 400rb
tambah tagihan internet tanggal 10 350rb via bca
daftar tagihan
detail tagihan 1
nonaktifkan tagihan 1
aktifkan tagihan 1
hapus tagihan 1
bayar tagihan 1
bayar tagihan 1 375rb
konfirmasi bayar tagihan 1
```

Pengingat dikirim sehari sebelum jatuh tempo. Pembayaran membutuhkan preview/konfirmasi dan hanya dapat dibuat sekali per tagihan per bulan.

### Export dan backup

```text
export bulan ini
export Agustus 2026
export semua
status backup
backup sekarang
```

`export semua`, status backup, dan backup manual hanya untuk `ADMIN_NUMBERS`. CSV memakai UTF-8 BOM dan dikirim hanya ke peminta. File sementara langsung dihapus setelah pengiriman atau dibersihkan setelah satu jam. Database mentah tidak pernah dikirim.

Backup otomatis memakai API online backup `better-sqlite3`, lalu membuka hasil dan menjalankan integrity check. Retention hanya menghapus file `expenses-*.db`; backup `pre-migration-*` tidak pernah dihapus otomatis.

## Daftar bantuan bot

`bantuan` menampilkan indeks singkat. Detail tersedia melalui `bantuan transaksi`, `bantuan anggaran`, `bantuan laporan`, `bantuan tagihan`, dan `bantuan admin`. `ping` menampilkan status singkat WhatsApp/database.

## Environment variable

| Variable | Keterangan |
|---|---|
| `ALLOWED_NUMBERS` | Wajib; nomor keluarga, dipisahkan koma |
| `FAMILY_NAMES` | Pemetaan `nomor:Nama` |
| `ADMIN_NUMBERS` | Admin export semua dan backup |
| `DB_PATH`, `AUTH_DIR` | Lokasi SQLite dan session WhatsApp |
| `DEFAULT_ACCOUNT` | Default `Tidak Ditentukan` |
| `BACKDATE_LIMIT_DAYS` | Default 90 |
| `MONTHLY_REPORT_ENABLED` | `true`/`false` |
| `MONTHLY_REPORT_TIME` | Jam Jakarta `HH:mm` |
| `MONTHLY_REPORT_RECIPIENTS` | Wajib jika laporan aktif; harus allowed |
| `BACKUP_ENABLED` | `true`/`false` |
| `BACKUP_TIME` | Jam Jakarta `HH:mm` |
| `BACKUP_RETENTION_DAYS` | Default 30 |
| `BACKUP_DIR` | Default `/app/data/backups` di Docker |
| `PAIRING_MODE`, `PAIRING_PHONE_NUMBER` | `qr` atau `code` |

Lihat [.env.example](./.env.example) untuk konfigurasi lengkap. Fitur opsional dapat dinonaktifkan dan aplikasi tetap berjalan.

## Migration, update, dan rollback

Versi schema dicatat di `schema_migrations`. Migration 001–007 idempotent, berjalan berurutan dalam transaction, tidak menghapus data, dan hanya dicatat setelah sukses. Sebelum database lama dimigrasikan, aplikasi wajib membuat dan memverifikasi `data/backups/pre-migration-YYYYMMDD-HHmmss.db`; startup berhenti bila backup gagal. Transaksi lama otomatis memperoleh `transaction_type=expense` dan akun `Tidak Ditentukan`. Validasi jenis transaksi dilakukan di application layer karena menambahkan CHECK ke tabel SQLite lama memerlukan rebuild tabel yang lebih berisiko.

Prosedur update:

```bash
git pull
docker compose down
cp data/expenses.db data/backups/manual-before-update.db
docker compose up -d --build
docker compose logs -f expense-bot
```

Jangan hapus `auth/`. Untuk rollback aplikasi, hentikan container, checkout image/commit sebelumnya, pulihkan database dari backup pra-update bila versi lama tidak memahami schema tambahan, lalu jalankan kembali. Jangan menyalin hanya file `.db` saat aplikasi aktif; gunakan `backup sekarang` atau hentikan container lebih dulu.

Backup manual data dan session saat container berhenti:

```bash
docker compose down
cp -a data data-backup
cp -a auth auth-backup
docker compose up -d
```

## Permission dan troubleshooting

- `SQLITE_CANTOPEN`: pastikan `data`, `data/backups`, dan `data/exports` dimiliki UID/GID container (image ini memakai 1000:1000). Contoh Linux: `sudo chown -R 1000:1000 data auth`. Jangan gunakan `chmod 777`.
- Error WAL/locked: jangan membuka file aktif melalui filesystem jaringan dan jangan menyalin `.db` saat container berjalan. Pastikan volume mendukung file locking.
- QR tidak muncul: pastikan `PAIRING_MODE=qr`, auth belum registered, lalu lihat log. Untuk session rusak/logout, gunakan `npm run auth:reset` secara sadar.
- Reconnect 408 saat pairing: QR/code kedaluwarsa atau pairing belum selesai; tunggu reconnect backoff dan gunakan QR/code terbaru.
- Scheduler tidak berjalan: cek `TZ=Asia/Jakarta`, format jam, waktu host, koneksi WhatsApp, dan nomor penerima termasuk allowed list.
- Permission auth: berikan ownership 1000:1000; jangan menghapus session untuk memperbaiki permission.
- Health 503 normal selama WhatsApp belum connected; payload health tidak memuat data keuangan.

## Pengembangan dan pengujian

```bash
npm ci
npm test
npm run lint
docker compose build
```

Test memakai database/direktori temporary, mock pengiriman, tanpa QR, internet, database produksi, atau auth produksi.

## Finance Assistant V3

V3 menambahkan saldo akun berbasis ledger, utang/piutang, target tabungan, budget keluarga, pencarian, laporan mingguan, insight deterministik, proyeksi, dan command `status`. Seluruh perhitungan tetap lokal di SQLite tanpa AI API.

### Saldo akun dan ledger

```text
tambah akun Jago bank
tambah akun DANA ewallet
tambah akun Dompet cash
akun
saldo
set saldo bca 3jt
transfer bca ke gopay 300rb
```

Setiap expense mendebit akun, income mengkredit akun, dan transfer membuat debit/kredit secara atomic. `account_ledger` adalah sumber kebenaran; `current_balance` merupakan cache yang dapat diperiksa dengan command admin `rebuild saldo` lalu `konfirmasi rebuild saldo`.

Akun yang berasal dari transaksi V2 dimigrasikan dengan saldo `0 + ledger sejak V3` dan ditandai belum dikalibrasi. Nilai tersebut bukan klaim saldo aktual bank. Jalankan `set saldo <akun> <nominal>` untuk kalibrasi. Jika akun sudah mempunyai transaksi, koreksi dicatat sebagai transaksi `adjustment`, bukan overwrite tanpa histori.

Jika saldo sistem berbeda dengan bank, periksa transaksi yang belum dicatat, gunakan `set saldo`, kemudian (bila perlu) admin menjalankan `rebuild saldo`. `ALLOW_NEGATIVE_BALANCE=false` menolak debit yang membuat akun non-kartu-kredit negatif.

### Utang dan piutang

```text
utang ke Budi 500rb
utang ke Budi 500rb jatuh tempo 30 Agustus 2026
daftar utang
bayar utang 1 200rb via bca
konfirmasi bayar utang 1

piutang Andi 300rb makan kemarin
daftar piutang
terima piutang 2 100rb via bca
konfirmasi terima piutang 2
detail utang 1
hapus piutang 2
```

Pembayaran utang menjadi expense kategori Cicilan & Utang; penerimaan piutang menjadi income. Pembayaran berlebih ditolak. Penghapusan memakai konfirmasi dan soft delete.

### Target tabungan

```text
buat target Dana Darurat 10jt
buat target Liburan 5jt deadline Desember 2026
target
tambah target 1 500rb
tambah target 1 500rb dari bca
hubungkan target 1 ke akun Jago
```

Kontribusi dari akun memakai `goal_transfer`, bukan expense. Jika target terhubung ke akun tabungan, perpindahan saldo dicatat sebagai transfer internal dan tidak dihitung ganda. Progress tampilan maksimal 100%, nominal aktual tetap disimpan.

### Budget keluarga dan batas aman

```text
atur budget bulanan 5jt
atur budget keluarga 5jt
budget
budget hari ini
aman berapa hari ini
```

Budget aman dihitung dengan pembulatan ke bawah: `maksimum(0, sisa budget) / hari tersisa termasuk hari ini`. Budget kategori V2 tetap tersedia melalui command `anggaran`.

### Pencarian transaksi

```text
cari bensin
cari makanan Agustus 2026
cari transaksi >500rb
cari transaksi 50rb-200rb
cari via bca
cari kategori transportasi
cari oleh Ayah
cari berikutnya
```

Pencarian memakai filter whitelist dan parameter binding, maksimal 10 baris per halaman. Sesi pagination tersimpan selama lima menit. Input tidak pernah digunakan sebagai SQL mentah.

### Laporan, insight, proyeksi, dan status

```text
rekap minggu ini
rekap minggu lalu
insight
proyeksi
status
```

Minggu didefinisikan Senin 00.00 sampai Senin berikutnya 00.00 WIB. Laporan terjadwal dikirim sekali per periode/penerima. Insight bersifat netral dan deterministik. Proyeksi memakai `pengeluaran berjalan × jumlah hari bulan / hari berjalan` dan baru tampil setelah `PROJECTION_MIN_DAYS`.

`status` merangkum cashflow, budget, batas aman, proyeksi, maksimal empat akun, maksimal dua target, utang, dan piutang. Gunakan command detail untuk daftar lengkap.

### Environment V3

```env
ALLOW_NEGATIVE_BALANCE=true
ACCOUNT_BALANCE_WARNING_ENABLED=true

WEEKLY_REPORT_ENABLED=true
WEEKLY_REPORT_DAY=0
WEEKLY_REPORT_TIME=20:00
WEEKLY_REPORT_RECIPIENTS=6281234567890

PROJECTION_MIN_DAYS=5
```

`WEEKLY_REPORT_DAY` memakai 0=Minggu hingga 6=Sabtu. Daftar penerima boleh kosong dan harus merupakan subset `ALLOWED_NUMBERS` bila diisi. Semua jam menggunakan `Asia/Jakarta`.

### Migration V3

Migration 008–014 membuat `financial_accounts`, `account_ledger`, audit finansial, utang/piutang, target, budget keluarga, index laporan mingguan, dan index pencarian. Migration bersifat additive, idempotent, transactional, dan tidak mengubah auth.

Sebelum migration V3, startup membuat serta memverifikasi:

```text
data/backups/pre-v3-migration-YYYYMMDD-HHmmss.db
```

Jika backup atau integrity check gagal, migration dihentikan.

## Cara Upgrade dari V2 ke V3

```bash
git pull
docker compose down
cp data/expenses.db \
  data/backups/manual-before-v3.db
docker compose up -d --build
docker compose logs -f expense-bot
```

Jangan menghapus:

```text
auth/
data/
```

Untuk rollback, hentikan container, checkout versi V2, lalu pulihkan `manual-before-v3.db` sebagai `data/expenses.db`. Schema V3 bersifat additive, tetapi pemulihan backup tetap jalur rollback paling aman. Pastikan direktori bind mount dimiliki UID/GID `1000:1000`; jangan gunakan `chmod 777`.

## V5 Multimodal

V5 membaca foto struk, screenshot transaksi, voice note, notifikasi bank/e-wallet yang disalin, serta statement teks. Seluruh hasil masuk ke inbox dan **tidak pernah langsung menjadi transaksi**. Periksa preview kemudian gunakan `simpan`, `tetap simpan`, atau `batal`.

```text
[kirim foto struk]
simpan

[voice: "makan tiga puluh lima ribu pakai BCA"]
akun BCA
simpan

Transaksi Debit Rp75.000 berhasil di merchant STARBUCKS 18/08/2026 10:45
simpan
```

Command review:

```text
inbox
detail inbox 15
simpan inbox 15
hapus inbox 15
pilih 1
ubah nominal 185rb
kategori makanan
akun bca
pecah struk
konfirmasi pecah struk
tetap simpan
batal
```

Pemecahan item adalah best-effort dan hanya diizinkan bila jumlah item cocok dengan total dalam `RECEIPT_ITEM_TOLERANCE`. Default tetap satu struk menjadi satu transaksi.

### OCR lokal

Provider default menggunakan Tesseract melalui interface `extractText(imagePath)`. Tesseract dipilih karena stabil di Debian, berjalan di CPU tanpa GPU, dan menyediakan paket Bahasa Indonesia. Docker memasang `tesseract-ocr`, `tesseract-ocr-ind`, dan `ffmpeg`.

```env
OCR_ENABLED=true
OCR_PROVIDER=local
```

OCR dipengaruhi fokus, pencahayaan, orientasi, font, dan layout. Total ambigu harus dipilih pengguna; pembacaan item tidak dijamin lengkap.

### Voice note dan STT

STT memakai interface `transcribe(audioPath)` dengan provider lokal whisper.cpp. ffmpeg mengubah OGG/Opus ke WAV 16 kHz mono menggunakan argument array tetap tanpa shell string dari input pengguna.

Model tidak diunduh otomatis. Letakkan model compatible whisper.cpp di:

```text
models/whisper-model.bin
```

```env
STT_ENABLED=true
STT_PROVIDER=local
STT_MODEL_PATH=/app/models/whisper-model.bin
```

Compose memasang `./models:/app/models:ro`. Image membangun `whisper-cli` CPU dari whisper.cpp `v1.9.2`; pengguna hanya perlu menyediakan model. Bila model tidak ada, bot tetap startup dan transaksi teks/OCR tetap normal. STT dapat keliru pada audio bising, dialek, ucapan cepat, atau nama asing; selalu periksa preview.

### Privasi, media, dan duplicate detection

Default `MEDIA_STORAGE_ENABLED=false`: receipt/audio hanya berada di `/app/data/media-temp` selama processing, diberi UUID acak, lalu dibersihkan melalui `finally`. SHA-256 dipakai untuk duplicate detection. Nama kiriman pengguna tidak pernah menjadi path.

Jika archive diaktifkan, file berada di `/app/data/media` dan database hanya menyimpan relative path. Pengelola server bertanggung jawab melindungi media dan backup tersebut.

```env
MEDIA_STORAGE_ENABLED=false
MEDIA_TEMP_DIR=/app/data/media-temp
MEDIA_ARCHIVE_DIR=/app/data/media
MEDIA_RETENTION_HOURS=24
MAX_IMAGE_SIZE_MB=10
MAX_AUDIO_SIZE_MB=20
MEDIA_PROCESSING_CONCURRENCY=1
MEDIA_PROCESSING_MAX_QUEUE=20
INBOX_RETENTION_DAYS=30
DUPLICATE_WINDOW_MINUTES=1440
RECEIPT_ITEM_TOLERANCE=1000
```

Queue OCR/STT bersifat bounded; transaksi teks tidak ikut antrean. Duplicate exact memakai message ID, hash, dan reference. Possible duplicate memakai nominal, merchant/deskripsi, akun, pengirim, serta jendela waktu, dan memerlukan `tetap simpan`.

`detail <id>` menampilkan provenance seperti receipt, screenshot, voice, notifikasi, atau import tanpa membocorkan path internal.

### Statement dan rekonsiliasi

```text
18/08 ALFAMART -187500
18/08 TRANSFER MASUK +500000
17/08 SPBU -50000
```

Setelah preview gunakan `konfirmasi import`. Semua baris disimpan secara atomik dan diperiksa terhadap duplicate. Gunakan `rekonsiliasi` untuk akun belum dikalibrasi, saldo negatif, mismatch ledger, atau sumber import yang perlu ditinjau. Aplikasi tidak mengakses atau login ke internet banking.

### Dashboard read-only

Dashboard nonaktif secara default. Aktifkan dengan password kuat:

```env
DASHBOARD_ENABLED=true
DASHBOARD_BIND=127.0.0.1
DASHBOARD_PORT=3001
DASHBOARD_USERNAME=admin
DASHBOARD_PASSWORD=ganti-dengan-password-panjang
DASHBOARD_PAGE_SIZE=50
```

Buka `http://127.0.0.1:3001/`. HTTP Basic Auth memakai constant-time comparison dan rate limit kegagalan per IP. Server hanya menerima GET/HEAD; tidak ada create, edit, delete, transfer, set saldo, atau eksekusi command.

Saat dijalankan langsung dengan Node, default `DASHBOARD_BIND=127.0.0.1`. Docker Compose mengubah listener **internal container** menjadi `0.0.0.0` agar port forwarding bekerja, tetapi port host tetap dipublikasikan hanya ke `127.0.0.1`; dashboard tidak terekspos ke jaringan luar.

Halaman: overview, transactions, accounts, budgets, goals, debts, subscriptions, dan reports. Overview memiliki tujuh chart Chart.js yang dibundle lokal, heatmap, serta drilldown category/merchant. Filter memakai query parameterized dan pagination 50 baris.

Untuk akses remote, pertahankan bind localhost dan gunakan Nginx/Traefik dengan HTTPS. Jangan mengekspos port dashboard langsung ke internet.

### Migration dan upgrade V5

Migration `015_multimodal_sources_and_inbox` menambahkan `quality_level`, `merchant`, `transaction_sources`, `transaction_inbox`, dan `transaction_attachments`. Migration additive, idempotent, transactional, tidak menghapus data, serta tidak menyentuh auth. Sebelum migration, aplikasi membuat dan memverifikasi `pre-v5-migration-YYYYMMDD-HHmmss.db`; kegagalan backup menghentikan startup.

```bash
git pull
docker compose down
mkdir -p data/backups models data/media data/media-temp
cp data/expenses.db data/backups/manual-before-v5.db
docker compose up -d --build
docker compose logs -f expense-bot
```

**JANGAN hapus `auth/` atau `data/`.** Untuk rollback, hentikan container, checkout release sebelumnya, dan bila perlu pulihkan `manual-before-v5.db`; simpan dahulu database V5 untuk audit.

### Troubleshooting V5

- OCR gagal: periksa format JPEG/PNG/WebP, batas ukuran, Tesseract, dan language pack `ind`.
- STT tidak aktif: pasang model di `models/whisper-model.bin` serta pastikan `whisper-cli` tersedia.
- Permission volume: gunakan ownership UID/GID `1000:1000`; jangan `chmod 777`.
- Dashboard 401: periksa username/password dan restart setelah mengubah `.env`.
- Dashboard remote tidak terbuka: ini default aman; gunakan reverse proxy HTTPS.
- Saldo mismatch: jalankan `rekonsiliasi`, `set saldo`, atau `rebuild saldo` sebagai admin.

Test integrasi lokal bersifat opsional dan skip aman bila engine/model tidak ada:

```bash
npm run test:integration:ocr
npm run test:integration:stt
```
