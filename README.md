# សូរស័ព្ទ · SoraSound Music Player & YouTube → MP3

កម្មវិធីចាក់ចម្រៀងបែប Mobile-First PWA ដែលគាំទ្រការចាក់ចម្រៀង **ទោះបិទអេក្រង់ទូរស័ព្ទក៏នៅតែលឺ** និងមានមុខងារ **បំប្លែងវីដេអូ YouTube ទៅជា MP3**។

## មុខងារសំខាន់ៗ (Features)
- **Background & Lock-Screen Audio Playback**: ប្រើប្រាស់ HTML5 `<audio>` ពិតប្រាកដ រួមជាមួយ `Media Session API` (Play, Pause, Next, Previous, Seek, Album Art លើអេក្រង់ Lock Screen) និងគាំទ្រការលេងបន្តដោយស្វ័យប្រវត្តិ។
- **YouTube → MP3 Converter**: បិទភ្ជាប់តំណរភ្ជាប់ YouTube (`watch`, `shorts`, `youtu.be`, `music.youtube.com`) ឬស្វែងរកបទចម្រៀងលើ YouTube ដោយផ្ទាល់ ដើម្បីបំប្លែងជា MP3 (128 / 192 / 320 kbps) ដោយប្រើ `yt-dlp` និង `FFmpeg` ជាមួយរូបភាព Cover Art និង ID3 tags។
- **Offline Listening (IndexedDB)**: រក្សាទុកបទចម្រៀងក្នុង Browser / PWA សម្រាប់ស្ដាប់ដោយគ្មានអ៊ីនធឺណិត (និងគាំទ្រការទាញយកឯកសារ `.mp3` ដោយផ្ទាល់)។
- **Bilingual UI (ខ្មែរ / English)** + **Sleep Timer** + **Playlists & Favorites** + **Local MP3 Upload** + **QR Code សម្រាប់ភ្ជាប់ទូរស័ព្ទ**។

## របៀបបើកដំណើរការ (How to Run)
1. ដំឡើង Dependencies និងទាញយកបទចម្រៀងស្រាប់ៗពី `seed-playlist.json` (បើបើកលើម៉ាស៊ីនថ្មី)៖
   ```powershell
   npm install
   npm run seed
   ```
2. ចុចពីរដងលើ `start.bat` ឬបើក Terminal ក្នុងថតគម្រោងហើយវាយ៖
   ```powershell
   npm start
   ```
3. បើក Browser ទៅកាន់ `http://localhost:3000` (ឬស្កេន QR Code នៅក្នុងផ្ទាំង **ទូរស័ព្ទ / Phone** ដើម្បីបើកនៅលើទូរស័ព្ទតាម Wi-Fi ដូចគ្នា)។
4. នៅលើទូរស័ព្ទ ចុច **Add to Home Screen / Install App** ដើម្បីដំឡើងជា PWA ពេញលេញ។

## គន្លឹះសម្រាប់ Android / iPhone ពេលបិទអេក្រង់
- **Android (Honor / Xiaomi / Oppo / Samsung)**: ប្រសិនបើទូរស័ព្ទកាត់ផ្តាច់សំឡេងពេលចាក់បាន ៥–១០ នាទី សូមចូល `Settings → Battery → App launch / Battery optimization` សម្រាប់ Chrome/PWA ហើយជ្រើសរើស **Unrestricted / Don't optimize**។
- **iPhone (Safari)**: បើកតាម Safari ហើយជ្រើស `Share → Add to Home Screen`។

## តេស្តកម្មវិធី (Run Tests)
```powershell
npm test
```

## ភ្ជាប់ Supabase Cloud (Database + Storage) & Vercel
1. ចម្លង `.env.example` ទៅ `.env` រួចបំពេញ `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_SECRET_KEY` (និង `APP_PASSCODE` ជាជម្រើស)។
2. ដាក់ SQL schema ក្នុង `supabase/migrations/20261204110000_init_music_library.sql` ទៅ Supabase។
3. Upload បទចម្រៀងដែលមានស្រាប់ពី `storage/` ឡើង Supabase Cloud៖
   ```powershell
   npm run migrate:supabase
   ```
4. នៅលើ **Vercel**:
   - Import repo `listen-music` (អក្សរតូចទាំងអស់)
   - បន្ថែម Environment Variables (`SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_SECRET_KEY`, `SUPABASE_BUCKET=music`, និង `APP_PASSCODE`)
   - Deploy! Device ទាំងអស់អាចស្ដាប់ចម្រៀងពី Supabase Cloud ២៤ ម៉ោងទោះបិទកុំព្យូទ័រក៏ដោយ (ចំណែកការ Convert YouTube → MP3 ថ្មីៗត្រូវរត់នៅលើកុំព្យូទ័រ `npm start` ឬ Docker)។

## ពង្រីកទំហំផ្ទុក Cloud (Multi-Supabase + M4A/AAC ឬ R2/B2)
- **បង្ហាប់បទចាស់ៗជា M4A/AAC (64 kbps, សំឡេងច្បាស់ ទំហំតូចជាង ~33–65%)**៖
  ```powershell
  npm.cmd run compress:library
  ```
- **បន្ថែម Supabase Project ទី ២ (បាន 2 GB Free ដោយអត់ត្រូវការកាតធនាគារ)**៖
  បង្កើត Public Bucket ឈ្មោះ `music` លើ Supabase Project ទី ២ រួចបន្ថែមក្នុង `.env` (និង Vercel / Render)៖
  ```env
  SUPABASE_STORAGE_2_URL=https://xxxx.supabase.co
  SUPABASE_STORAGE_2_SECRET_KEY=sb_secret_...
  SUPABASE_STORAGE_2_BUCKET=music
  ```
- **ឬភ្ជាប់ Backblaze B2 / Cloudflare R2 (10 GB Free)**៖
  បំពេញ `OBJECT_STORAGE_*` ក្នុង `.env` រួចរត់៖
  ```powershell
  npm.cmd run storage:test
  npm.cmd run migrate:storage -- --dry-run
  npm.cmd run migrate:storage -- --delete-supabase
  ```
