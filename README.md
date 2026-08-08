# Catatan Pengeluaran Keluarga

Bot WhatsApp monolith untuk mencatat pemasukan, pengeluaran, transfer antar akun, anggaran, tagihan rutin, rekap, export CSV, dan backup SQLite keluarga. Akses dibatasi ke nomor yang dikonfigurasi. Tidak ada dashboard, API transaksi, AI API, atau layanan berbayar.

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
