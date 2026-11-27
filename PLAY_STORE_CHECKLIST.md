# My Sundaram — Google Play Store Full Submission Package & Step-by-Step Guide

Everything needed for Google Play Store upload is prepared inside [`play-store-assets/`](./play-store-assets/).

---

## 1. Ready-to-Upload Files (All Verified)

| Item | Ready File Path | Google Play Spec |
| :--- | :--- | :--- |
| **App Bundle (Upload This `.aab`)** | `play-store-assets/app-release.aab` *(also in `android-app/app/build/outputs/bundle/release/app-release.aab`)* | Signed v1.4.0 (`versionCode 8`), Target SDK 36 (Android 16), R8 shrunk, `remote.sundarambroadband.co.in` XOR-hidden |
| **Release Test APK** | `play-store-assets/app-release.apk` | Signed release APK for testing on your Android phone before publishing |
| **App Icon** | `play-store-assets/app-icon-512.png` | `512 × 512` PNG |
| **Feature Graphic** | `play-store-assets/feature-graphic-1024x500.png` | `1024 × 500` 24-bit PNG (no alpha transparency) |
| **Phone Screenshot 1 (Home & Diagnostics)** | `play-store-assets/screenshots/01-home-diagnostics.png` | `1080 × 2400` 24-bit PNG (no alpha) |
| **Phone Screenshot 2 (6-Digit Support Code)** | `play-store-assets/screenshots/02-support-code-entry.png` | `1080 × 2400` 24-bit PNG (no alpha) |
| **Phone Screenshot 3 (User Consent Sheet)** | `play-store-assets/screenshots/03-user-consent.png` | `1080 × 2400` 24-bit PNG (no alpha) |
| **Phone Screenshot 4 (Live Session & Log)** | `play-store-assets/screenshots/04-active-tunnel-log.png` | `1080 × 2400` 24-bit PNG (no alpha) |
| **Upload Keystore Backup (NEVER DELETE!)** | `android-app/keystore/sundaram-upload.jks` + `android-app/keystore.properties` | Copy to Google Drive / USB backup — required for every future update |

---

## 2. Before Clicking "Submit for Review"

1. Confirm `https://remote.sundarambroadband.co.in/privacy` opens with HTTP **200** in an incognito browser tab.
2. Create one **test staff account** (with 2–5 tokens) or sample active session instructions if Google's reviewer asks to test the 6-digit flow (or provide contact `support@sundarambroadband.co.in`).
3. **Important:** Record a short **30-second unlisted YouTube screen recording** on your phone showing:
   - Tapping **"Enter 6-Digit Support Code"** (or tapping Wi-Fi Name -> Location Disclosure -> **"Continue"**)
   - Granting **"Allow"** -> seeing the ongoing notification **"My Sundaram Support"** in the notification shade -> minimizing the app to Home Screen and pulling down notifications to show the ongoing foreground service + **"Stop"** button.
   - *(Play Console asks for an unlisted YouTube video link on the **Foreground Service Permissions** form and often on the **Location Permissions** form.)*

---

## 3. Step-by-Step Google Play Console Walkthrough

### Step 1 — Create App (`All apps → Create app`)
- **App name:** `My Sundaram`
- **Default language:** `English (India)` (or `English (United States)`)
- **App or game:** `App`
- **Free or paid:** `Free`
- Check both declarations (*Developer Program Policies* & *US export laws*) → **Create app**.

---

### Step 2 — Dashboard → "Set up your app" (`Policy and programs → App content`)
Complete each card in order:

1. **Privacy policy**
   - Paste: `https://remote.sundarambroadband.co.in/privacy`

2. **App access**
   - Select: **"All or some functionality is restricted"**
   - Click **Add instructions**:
     - **Name:** `Reviewer Support Code & Diagnostics`
     - **Username / Code note:** Generate or ask via `support@sundarambroadband.co.in` (leave password blank or enter `N/A — 6-digit one-time code` if field required).
     - **Any other instructions:**
       > Home Wi-Fi connection diagnostics (connected Wi-Fi SSID with optional on-device Location prompt, Router Gateway IP, Router Latency, Internet Path) and the Privacy Policy screen work immediately without any login or code.
       >
       > Remote router login starts only after entering a temporary 6-digit support code issued by an authorized ISP technician from the support portal and tapping "Allow for 30 minutes". Reviewers may email support@sundarambroadband.co.in for a live 6-digit test code and mock router session.

3. **Ads**
   - Select: **"No, my app does not contain ads"**

4. **Content rating (IARC Questionnaire)**
   - **Email:** `support@sundarambroadband.co.in`
   - **Category:** `Utility, Productivity, Communication, or Other`
   - Answer **No** to every question (no violence, sexuality, offensive language, drugs, gambling, public chat, public location sharing, or in-app purchases) → **Save** → **Calculate rating** (`3+` / `Everyone`).

5. **Target audience and content**
   - **Target age group:** Select **only `18 and over`** *(Selecting `18 and over` avoids unnecessary Google Play "Designed for Families" rejection risks.)*
   - **Appeal to children:** `No`

6. **News apps**
   - Select: **`No`**

7. **Government apps**
   - Select: **`No`**

8. **Financial features**
   - Select: **"My app doesn't provide any financial features"**

9. **Health**
   - Select: **"My app does not have any health features"**

10. **Foreground service permissions (`FOREGROUND_SERVICE_DATA_SYNC`)**
    - Under **Data sync**, choose **"User-initiated"** / **"Utility & Device Management"**:
    - **Justification (Copy-Paste):**
      > My Sundaram only starts its `dataSync` foreground service after the customer enters a 6-digit ISP support code and taps "Allow for 30 minutes". It maintains a short-term, time-limited encrypted relay tunnel between the customer's local Wi-Fi router admin page and their ISP support technician while the user checks router LEDs or switches screens. Android displays a persistent notification ("My Sundaram Support") with a live "Stop" button so the user can end the tunnel immediately at any time, and the tunnel auto-expires after 30 minutes.
    - Paste your **30-second unlisted YouTube demo link** showing: start session → notification shade visible → app minimized → notification still active & "Stop" button visible.

11. **Location permissions (`ACCESS_FINE_LOCATION` / `ACCESS_COARSE_LOCATION`)** *(if prompted in App Content)*
    - **Why needed / Is it core functionality?**
      > Android requires `ACCESS_FINE_LOCATION` while using the app strictly to read the connected Wi-Fi router's network name (SSID) via `NetworkCallback(FLAG_INCLUDE_LOCATION_INFO)` and `WifiManager` on the Connection Diagnostics screen and during an active router support session. The app displays a Prominent Disclosure dialog before requesting Location, never collects or stores GPS coordinates, never runs background location tracking, and remains functional even if the user taps "Not Now".

12. **Data safety**
    - **Does your app collect or share any of the required user data types?** → **Yes** *(ephemeral session data during user-initiated support)*
    - **Is all collected user data encrypted in transit?** → **Yes** *(TLS/HTTPS + WSS)*
    - **Do you provide a way for users to request deletion?** → **Yes** → Privacy URL `https://remote.sundarambroadband.co.in/privacy` *(sessions auto-expire in 30 minutes and store no personal files)*
    - **Data types to check:**
      - **Location → Approximate location:**
        - **Collected:** Yes *(Wi-Fi network SSID read locally and passed transiently as session label during active tunnel)*
        - **Shared:** No
        - **Processed ephemerally:** Yes *(only for active support session)*
        - **Required or optional:** Users can choose whether this data is collected (**Optional**)
        - **Purpose:** `App functionality`
      - **App info and performance → Diagnostics:**
        - **Collected:** Yes *(router gateway IP, Wi-Fi signal dBm/band/packet loss, & local latency / byte count during session)*
        - **Shared:** No
        - **Processed ephemerally:** Yes
        - **Required or optional:** Required *(for remote router support diagnostics)*
        - **Purpose:** `App functionality`
      - **Photos and videos → Photos:**
        - **Collected:** Yes *(only if user manually captures or picks a Router/ONU LED photo via system chooser during an active support session — zero `CAMERA` permission requested)*
        - **Shared:** No
        - **Processed ephemerally:** Yes *(stored only in session RAM while active and cleared when session ends)*
        - **Required or optional:** Optional
        - **Purpose:** `App functionality`

---

### Step 3 — Store Settings & Main Store Listing (`Grow → Store presence → Store settings / Main store listing`)
- **App category:** `Tools` (Application)
- **Tags:** `Wi-Fi Tools`, `Network Utilities`
- **Store listing contact details:**
  - **Email address:** `support@sundarambroadband.co.in`
  - **Website:** `https://remote.sundarambroadband.co.in`
  - **Phone:** `+91 99329 78787`
- **App name:** `My Sundaram`
- **Short description (75 / 80 chars max):**
  ```text
  Wi-Fi router diagnostics & remote ISP support for Sundaram Broadband users.
  ```
- **Full description:**
  ```text
  My Sundaram is the official Wi-Fi diagnostics, self-care, speed test, and remote router support app for Sundaram Broadband and partner ISP customers.

  Key Features:
  • Instant Connection Diagnostics & Auto Fix Check: Check connected Wi-Fi name (SSID), signal dBm quality & 2.4/5 GHz band, local router gateway IP, latency, packet loss %, and Internet path status.
  • Customer Tools & Self-Care: Built-in official Speed Test, Bill Pay / Self-Care portal, Fiber Plans, TV & OTT, 24/7 phone/WhatsApp support with diagnostics, and 1-tap referral.
  • Consent-Based Remote Router Help: Let your verified ISP engineer diagnose Wi-Fi name, password, PPPoE, or channel settings using a one-time 6-digit code (or 1-tap WhatsApp support link) — even if router WAN internet is down.
  • Optional ONU / Router LED Photo Sharing: Snap or pick a router LED photo cleanly inside an active session without camera permissions so engineers can check red LOS / PON status remotely.
  • Multi-Language Support: Switch instantly between English, বাংলা (Bengali), and हिन्दी (Hindi).
  • Live Transparency: Watch every technician action in real time, automatic session timer expiry, and an instant "Stop & Disconnect" button.
  ```
- Upload Graphics from `play-store-assets/`:
  - **App icon:** `play-store-assets/app-icon-512.png`
  - **Feature graphic:** `play-store-assets/feature-graphic-1024x500.png`
  - **Phone screenshots (drag all 4):**
    1. `play-store-assets/screenshots/01-home-diagnostics.png`
    2. `play-store-assets/screenshots/02-support-code-entry.png`
    3. `play-store-assets/screenshots/03-user-consent.png`
    4. `play-store-assets/screenshots/04-active-tunnel-log.png`

---

### Step 4 — Upload `.aab` & Release (`Testing → Closed testing` or `Production`)
- **If you have a Personal Google Play Console account:**
  1. Go to **Testing → Closed testing → Manage track → Create new release**.
  2. Upload `play-store-assets/app-release.aab`.
  3. Set **Countries / regions** (e.g., `India`, or `All countries`).
  4. Add **12+ Gmail testers** in the **Testers** tab, share the opt-in web link, have all 12+ opt in and keep the app installed for **14 continuous days**.
  5. After 14 days, click **Apply for Production**.
- **If you have a verified Organization (Company / D-U-N-S) Play Console account:**
  - You can go straight to **Release → Production → Create new release**, upload `play-store-assets/app-release.aab`, set countries (`India`), and click **Next → Send changes for review**.

---

## 4. Keystore Backup Reminder (CRITICAL)
Google Play binds your upload key forever to `com.sundarambroadband.remote`:
- Back up [`android-app/keystore/sundaram-upload.jks`](./android-app/keystore/sundaram-upload.jks) and [`android-app/keystore.properties`](./android-app/keystore.properties) to safe cloud storage / USB drive.
- If you ever lose this `.jks` file, you cannot publish app updates without Play App Signing key reset support.
