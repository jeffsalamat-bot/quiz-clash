# 🎉 Quiz Clash

A live, Kahoot-style party quiz game for birthdays and celebrations. The host puts the game on a TV or laptop, and guests join from their phones with a 6-digit Game PIN or by scanning a QR code.

Built with Node.js, Express and Socket.IO, plus a plain HTML/CSS/JS frontend. There is no frontend build step, so it deploys to Render's free tier with just `npm install` and `npm start`.

---

## Features

- **Quiz Studio (host)**
  - Create, edit, duplicate and delete quizzes.
  - Multiple Choice questions (2 to 4 answers, pick the correct one) and True / False questions.
  - Per-question time limit (10, 15, 20, 30, 45 or 60 seconds) and points (Standard 1000 or Double 2000).
  - Move questions up or down, and delete questions.
  - Optional **Question Photo** per question: upload a photo (resized to max 960px and compressed in the browser) or paste an image URL, with a live preview and **Remove Photo**. Questions with a photo show a 🖼️ badge. Photos appear on the host screen and, when "Show question text on player phones" is on, on player phones. Photos are included in exported JSON files.
  - Quizzes are saved in the browser (`localStorage`). Use **Export** / **Export All (.json)** and **Import (.json)** to back them up or move them to another device. This matters on Render's free tier, where server storage is not kept between restarts.
  - Two starter quizzes are included: **Birthday Bash Trivia** and **Party Icebreaker**.
- **Backgrounds**
  - Six presets: Confetti Fiesta, Neon Arcade, Sunset Glow, Starry Celebration, Tropical Party and Midnight Disco.
  - Custom options: a two-color gradient, an image URL, or an uploaded image (resized and compressed in the browser).
  - Set a background per quiz, or change it live in the lobby. Every player screen updates automatically.
- **Live multi-device play**
  - Landing page with **Join a Game** (PIN, nickname and emoji avatar) and **Host / Quiz Studio**.
  - Direct join links (`/?pin=123456`) and a QR code in the host lobby. The QR code is generated on your own server, with no external services.
  - Host lobby: big PIN, join URL, QR code, live player list with avatars, kick player, a "Show question text on player phones" toggle, and Start Game.
  - Each question starts with a 3-2-1 "Get Ready" countdown.
  - Host screen: question, countdown timer and bar, live answer count, and colored answer tiles (▲ red, ◆ blue, ● yellow, ■ green; True is blue and False is red).
  - Player phones: big touch-friendly buttons, a lock-in confirmation, then a result screen showing correct or wrong, points earned, streak badge, score and rank.
  - Speed-based scoring: correct answers earn 500 to 1000 points depending on speed, doubled for Double Points questions. A streak of 2 or more correct answers in a row adds a bonus of +100 per extra streak step, up to +500.
  - Answer reveal on the host screen highlights the correct answer and shows an animated bar chart of how many players picked each option.
  - **Leaderboard after every question** shows rank, avatar, nickname, total score, points gained (`+840`) and rank change (`▲ +2`, `▼ -1`, `—`, or `NEW` after question 1).
  - **Final podium** with animated 1st, 2nd and 3rd place, confetti, a victory fanfare, and a full scoreboard with accuracy and best streak. Buttons: **Play Again (Same Lobby)** and **Back to Studio**.
  - If a player refreshes or their phone briefly loses connection, they rejoin automatically with the same score. If the host disconnects, players see a notice, and the host can resume the game by refreshing.
- **Music and sound effects**, all generated in the browser with the Web Audio API (no audio files to download)
  - Music tracks: Lobby Groove, Quiz Frenzy (which speeds up in the last 5 seconds), Chill Celebration, and Off. The music changes automatically with each stage of the game.
  - Sound effects: player join pop, countdown beeps, answer lock-in chime, time's-up gong, correct fanfare, wrong-answer sound, leaderboard whoosh and podium victory fanfare.
  - Track selector, volume slider and mute button in the top bar. Settings are remembered. Browsers only allow sound after a click, so click anywhere once when the page opens.

---

## Run locally

You need Node.js 18 or newer.

```bash
npm install
npm start
```

Then open <http://localhost:3000>.

To test multi-device play on your own network, find your computer's local IP address (for example `192.168.1.20`) and open `http://192.168.1.20:3000` on the other devices. To use a different port, set `PORT`, for example `PORT=8080 npm start`.

Run the automated tests:

```bash
npm test
```

---

## Deploy to Render for free

### 1. Put the code on GitHub

1. Sign in to <https://github.com> and click **New repository**.
2. Name it `quiz-clash`, choose **Public** or **Private**, and leave "Add a README" unchecked. Click **Create repository**.
3. In this project folder, run the commands GitHub shows under "push an existing repository":

   ```bash
   git remote add origin https://github.com/<your-username>/quiz-clash.git
   git branch -M main
   git push -u origin main
   ```

### 2. Create the Render web service

1. Sign up or sign in at <https://render.com>. You can sign in with GitHub.
2. **Option A (Blueprint):** click **New +** → **Blueprint**, pick your `quiz-clash` repository, and Render reads `render.yaml` and creates a free web service. Click **Apply**.

   **Option B (manual):** click **New +** → **Web Service**, connect your `quiz-clash` repository, and fill in:
   - **Language / Runtime:** Node
   - **Build Command:** `npm install`
   - **Start Command:** `npm start`
   - **Instance Type:** **Free**
   - **Health Check Path** (under Advanced): `/health`
3. Click **Create Web Service** (or **Apply**) and wait for the deploy to finish. Render gives you a URL like `https://quiz-clash-xxxx.onrender.com`.

### 3. Party-day tips

- Render's free service **goes to sleep after about 15 minutes of inactivity**. The first visit after that can take up to a minute to load. **Open your Render URL a minute or two before guests arrive** to wake it up. It stays awake while people are connected.
- The host opens the site on the TV or laptop and clicks **Host / Quiz Studio**, then **Host** on a quiz. Guests scan the QR code or go to the URL and enter the PIN.
- Use **Export All** in the Quiz Studio now and then, and keep the `.json` file somewhere safe (email it to yourself or save it to cloud storage). If the browser data is cleared, or you switch devices, use **Import** to restore your quizzes.
- If you update the code and push to GitHub, Render redeploys automatically.

---

## Project structure

```
quiz-clash/
├── server.js              Express + Socket.IO server, /health and /api/qr endpoints
├── src/
│   └── gameManager.js     Rooms, players, scoring, ranks, game flow (no Socket.IO dependency)
├── public/
│   ├── index.html
│   ├── css/styles.css     Styles and background presets
│   └── js/
│       ├── app.js         Client UI and Socket.IO client logic
│       ├── audio.js       Web Audio music synthesizer and sound effects
│       ├── quizzes.js     Quiz storage, starter quizzes, import/export
│       └── backgrounds.js Background presets, applying backgrounds, image compression
├── test/
│   ├── gameManager.test.js  Unit tests
│   └── integration.test.js  Full host + 3 players game over real sockets
├── render.yaml            Render Blueprint (free web service)
└── package.json
```

## How scoring works

- Correct answer: `round(max × (1 − (timeTaken / timeLimit) / 2))`, where `max` is 1000 (Standard) or 2000 (Double Points). An instant answer earns the full amount, and an answer at the buzzer earns half.
- Wrong answer or no answer: 0 points, and the streak resets.
- Streak bonus: from the 2nd correct answer in a row, +100 for each additional correct answer in the streak, up to +500.
- Ranks: players are ordered by score, and ties are broken by who joined first. The rank change is the previous rank minus the new rank.
