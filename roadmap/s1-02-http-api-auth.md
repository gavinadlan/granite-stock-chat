# S1-02a: HTTP API + Cognito JWT authorizer (scoped)

Versi S1-02 yang disesuaikan. Dasar: `roadmap/sprint-1-backend-data.md` bagian S1-02.

## Keputusan desain (sudah diputuskan, jangan diubah tanpa bertanya)
- **Route publik (tanpa authorizer):** `/v1/health`, `/v1/quote`, `/v1/technicals`, `/v1/history`, `/v1/news` + alias legacy-nya (`/health`, `/stock-price`, `/technical-analysis`, `/market-news`). Dipakai landing page, ticker, dan halaman `/stock/:symbol` untuk pengunjung yang belum login.
- **Route terproteksi (JWT Cognito):** `/v1/projection` dan alias `/ai-prediction` (memakai Replicate/LLM, ada biaya per panggilan). Sebelum mengunci, CLI WAJIB mengecek di frontend apakah ada halaman publik yang memanggilnya tanpa login; jika ada, laporkan dan berhenti, jangan mengunci diam-diam.
- Endpoint masa depan (watchlist, alert, chat) otomatis terproteksi; siapkan helper, jangan bangun fiturnya.
- **Custom domain TIDAK dikerjakan** di task ini (butuh ACM + DNS manual). Dicatat sebagai S1-02b.
- Pindah ke HTTP API mengubah base URL (tanpa prefix stage). Itu disengaja; frontend dikonfigurasi lewat VITE_API_URL.

## PROMPT
```text
Task S1-02a. Baca CLAUDE.md, roadmap/s1-02-http-api-auth.md, lalu roadmap/sprint-1-backend-data.md bagian S1-02. Branch: feat/S1-02-http-api-auth dari main terbaru. Tampilkan rencana singkat dulu, lalu langsung kerjakan.

Lingkup:
1. serverless.yml: ubah semua events dari `http` ke `httpApi` (API Gateway v2). Hapus konfigurasi REST yang tidak terpakai lagi. Pertahankan semua path persis sama (v1 + alias legacy).
2. provider.httpApi: CORS dari ALLOWED_ORIGINS per stage (tanpa `*`; headers hanya yang dibutuhkan: Content-Type, Authorization); authorizer JWT `cognitoJwt` dengan identitySource $request.header.Authorization, issuerUrl https://cognito-idp.${region}.amazonaws.com/<UserPoolId via Ref>, audience [UserPoolClientId via Ref]. Pastikan token ACCESS yang dikirim frontend (apiClient.ts) lolos validasi authorizer; jelaskan di ringkasan klaim mana (aud / client_id) yang dicek.
3. Pasang authorizer hanya pada route terproteksi (lihat keputusan desain). Route publik tetap tanpa authorizer.
4. Throttling default stage (burst 50, rate 20) lewat route settings HTTP API; jika Serverless v3 tidak mendukung langsung, pakai resources.extensions pada AWS::ApiGatewayV2::Stage dan jelaskan. Catat di docs bahwa throttling ini global, bukan per-IP (per-IP butuh WAF, ditunda).
5. Adaptasi handler ke payload format 2.0 (requestContext.http.method, rawPath, header lowercase, tidak ada prefix stage). Periksa src/lib/http.ts: pastikan header CORS tidak digandakan antara API Gateway dan handler (header Access-Control-Allow-Origin ganda membuat browser menolak). Perbarui semua test handler.
6. src/lib/auth.ts: getUserId(event) dari event.requestContext.authorizer.jwt.claims.sub; lempar error 401 jujur bila tidak ada. Test unit.
7. Response error 401/403 dari authorizer tidak boleh membocorkan detail; pastikan frontend menangani 401 pada projection dengan pesan ramah (arahkan login), bukan "Network error".
8. Frontend: .env.example dan docs memakai format URL baru (tanpa /dev). Jangan ubah .env.local.
9. Update docs/API.md (kolom Auth per endpoint), docs/DEPLOYMENT.md (cutover + rollback), roadmap/README.md (S1-02 -> 🟡 "scoped; custom domain = S1-02b"), dan CLAUDE.md bila ada yang berubah.

Aturan: TypeScript strict, tidak ada secret baru, tidak ada dependency baru (sebut alasannya bila terpaksa). Commit terpisah per bagian: feat(api): ... [S1-02].
JANGAN deploy dan JANGAN merge. Jalankan lint, typecheck, test, build di Node 20. Buka PR.
Ringkasan akhir: file diubah, URL baru akan seperti apa, urutan cutover yang aman, rencana rollback, dan langkah manual tersisa.
```

## Cutover (oleh developer + saya, setelah PR siap)
1. Deploy dev (profil admin) dari branch PR. URL REST lama langsung mati; ambil URL HTTP API baru dari output deploy.
2. Update `frontend/.env.local` -> URL baru, build, verifikasi bundle memuat URL baru, sync S3, invalidasi CloudFront. Jeda total target < 10 menit.
3. Uji: publik -> 200; `/v1/projection` tanpa token -> 401; login lalu panggil projection -> 200; CORS dari origin live berfungsi; preflight OPTIONS ok.
4. Rollback bila gagal: checkout main, deploy ulang (REST kembali dengan ID baru), update VITE_API_URL, deploy frontend.
