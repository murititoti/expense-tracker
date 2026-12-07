<p align="center">
  <img src="docs/icon.png" width="96" alt="App icon">
</p>

<h1 align="center">Expense Tracker</h1>

<p align="center">
  A mobile app for Android and iOS that <b>reads your receipts and bank statements</b> and sorts your spending into categories.
  <br>
  It runs entirely on your phone: no account, no server and no API keys.
</p>

<p align="center">
  <a href="../../actions/workflows/ci.yml"><img src="../../actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <img src="https://img.shields.io/badge/platform-Android%20%7C%20iOS-4f6bff" alt="Platforms">
  <img src="https://img.shields.io/badge/dependencies-0%20at%20runtime-success" alt="No runtime dependencies">
  <img src="https://img.shields.io/badge/license-MIT-blue" alt="MIT license">
</p>

<p align="center">
  <img src="docs/screenshots.png" alt="Screenshots: home screen, budgets and charts, review of imported expenses">
</p>

## What it does

| | |
|---|---|
| 📷 **Scan a receipt** | Take a photo. The app reads the store, total and date, then picks a category (Kaufland → Food, OMV → Transport, …). |
| 📱 **Scan a banking app screenshot** | Reads a whole list of transactions at once and skips income and balances. |
| 🏦 **Import a bank statement** | Detects the columns of a CSV export from Revolut, ING, BT, BCR, Raiffeisen and other banks. |
| ✅ **Review before saving** | Nothing is saved without your confirmation. Possible duplicates and fields it couldn't read are highlighted. |
| 🧠 **Learns from your corrections** | Change "Mystery Shop" to *Shopping* once, and it's categorized correctly next time. |
| 🎯 **Monthly budgets** | Progress bars per category, with warnings at 80% and when you go over. |
| 📊 **Charts and statistics** | Donut chart by category, 6-month trend, daily average and change from last month. |
| 💾 **Your data stays yours** | Saved on the phone and kept when you close the app. Export a backup, restore it on another phone, or wipe everything with **Start over**. |
| 🌙 **Polished UI** | Automatic dark mode, undo after delete, Android back button support, safe-area support for notched phones. |

<p align="center">
  <img src="docs/screenshots-dark.png" alt="Dark mode screenshots: charts, transaction list, budget editor">
</p>

## How it works

```
 photo / screenshot ──► image preprocessing ──► OCR (Tesseract, WebAssembly) ──┐
                         (rotate, upscale,       Romanian + English            │
                          grayscale, contrast)                                 ▼
 bank CSV ─────────────► delimiter + header detection ───────────────► parsers.js
                                                                         • total / date / merchant
                                                                         • amounts in any format: 1.234,56 · 1,234.56 · -RON 5
                                                                         • dates: 05.12.2026 · 5 decembrie · Ieri
                                                                         • income, duplicate and failed-payment detection
                                                                         • merchant clean-up: "Plata POS KAUFLAND 1042" → "Kaufland"
                                                                         • categorization: rules + learned corrections
                                                                                  │
                                                                                  ▼
                                                                         review screen ──► saved on the device
```

**Privacy by design.** Photos and statements never leave the phone. The OCR engine and language models are bundled inside the app (`npm install` copies them into `www/vendor`), so scanning works offline too. The app has no backend, no analytics and no API keys.

## Tech stack

- **Plain JavaScript, HTML and CSS.** No framework and no bundler. The whole app is about 2,000 lines that are easy to read.
- **[Capacitor](https://capacitorjs.com)** turns the app into native Android and iOS projects (`android/`, `ios/`).
- **[Tesseract.js](https://github.com/naptha/tesseract.js)** does on-device OCR with WebAssembly, using the Romanian and English LSTM models.
- **Charts drawn in SVG by hand,** without a chart library.
- **Node's built-in test runner** (`node --test`): 44 unit tests and no test dependencies.
- **GitHub Actions** runs the tests, builds the Android APK and compiles the iOS app on every push.

## Getting started

```bash
git clone https://github.com/<your-username>/expense-tracker.git
cd expense-tracker
npm install        # also bundles the offline OCR engine
npm test           # 44 unit tests
npm run serve      # try it in a browser → http://localhost:3000/?demo
```

### Android

- **Easiest:** download `expense-tracker.apk` from the latest [CI run](../../actions/workflows/ci.yml) (under *Artifacts*) or from [Releases](../../releases), then install it on your phone. You'll need to allow installs from unknown sources.
- **From source:** run `npm run android` to open the project in Android Studio, then press ▶.

### iOS (needs a Mac with Xcode)

```bash
npm run ios        # syncs the web code and opens Xcode
```

In Xcode, select the **App** target, go to **Signing & Capabilities** and choose your Apple ID as the team. Then plug in your iPhone and press ▶.
A free Apple ID is enough to install the app on your own phone (the app expires after 7 days). A paid developer account is only needed for the App Store.

## Project structure

```
expense-tracker/
├── www/                        # the app (shared by Android, iOS and the browser)
│   ├── index.html
│   ├── css/style.css           # responsive layout, dark mode, safe areas
│   └── js/
│       ├── lib.js              # money, dates, budgets, CSV backup (pure logic)
│       ├── parsers.js          # receipt / bank screenshot / bank CSV parsing + categorization (pure logic)
│       ├── scanner.js          # OCR pipeline and review screen
│       ├── charts.js           # SVG donut and bar charts
│       └── app.js              # state, rendering, events
├── android/                    # native Android project (Capacitor)
├── ios/                        # native iOS project (Capacitor, Swift Package Manager)
├── tests/                      # unit tests for lib.js and parsers.js
├── scripts/copy-ocr.js         # bundles the OCR engine + language data for offline use
└── .github/workflows/ci.yml    # tests → Android APK → iOS build
```

## Engineering notes

- **Pure logic is kept separate from the UI.** `lib.js` and `parsers.js` don't touch the DOM. They run in the app and in Node, so the tricky parts (parsing, money, dates) are unit-tested.
- **Money is integer cents, parsed from the digits.** No float multiplication happens anywhere. `"1.005"` becomes `101` cents, not `100`; a unit test caught that bug.
- **Locale-aware parsing.** Romanian and English number and date formats are supported, as are sign-before-currency (`-RON 45.20`) and common OCR mistakes (`leri` → `Ieri`).
- **OCR accuracy:** images are rotated using EXIF data, upscaled, converted to grayscale and contrast-boosted before recognition.
- **XSS-safe rendering:** user and OCR text is only ever set through `textContent`, and a strict Content-Security-Policy blocks inline and remote scripts.
- **CSV formula-injection safe:** descriptions starting with `=`, `+`, `-` or `@` are defused on export, so a backup can't run formulas in Excel.
- **Durable storage on phones:** data is mirrored to native storage (Capacitor Preferences), so iOS can't silently evict it like plain web storage.
- **Defensive loading:** corrupted storage, impossible dates (`2026-02-30`) and malformed CSV rows are skipped instead of crashing the app.

## Roadmap

- [ ] Split a receipt into individual items
- [ ] Recurring expenses (rent, subscriptions)
- [ ] Encrypted backup to iCloud / Google Drive
- [ ] Home screen widget with this month's spending

## License

[MIT](LICENSE)
