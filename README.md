# PicThroughCode

**Your photo, made of code.** Turn a photo into a living ASCII portrait that blinks, follows your cursor and builds itself out of particles, then download it as a single HTML file or export a 9:16 reel.

**Live:** https://picthroughcode.vercel.app

**Like it?** [☕ Buy me a coffee](https://razamun.gumroad.com/l/support) · pay what you want, it keeps the tool free.

![PicThroughCode preview](assets/og.jpg)

- **Free, no AI, no server.** Everything runs in the browser and the photo never leaves the device.
- **Living portrait.** Particles assemble into a coloured ASCII image. Mark the eyes and chin to make it blink and follow the cursor. Moving the cursor pushes the characters, and clicking sends a light ripple.
- **Get the code.** One self-contained `.html` file with the photo embedded, which runs anywhere.
- **Reel studio.** A VS Code–style intro, a beat drop, then the portrait building itself, with captions in 4 styles and music. It renders a 1080×1920, 30 fps MP4 in the browser.

## How it works

| Part | What it does |
| --- | --- |
| `AsciiPortrait` engine (`<script id="engine">`) | Samples the photo into a character grid (contrast, gamma lift, unsharp mask), renders it once into an offscreen cache, then each frame blits the cache and redraws only the characters that moved and the eye cells. The build animation writes particles straight into a pixel buffer. |
| App | Upload, styling controls, eye marking, and code export. The exported file embeds the engine's own source plus the photo as a data URL. |
| Reel studio | Composes the IDE scene, glitch/flash transition, portrait, captions, bloom, grain and vignette on a 1080×1920 canvas. Export is offline and frame-by-frame: WebCodecs H.264 + AAC, muxed with [mp4-muxer](https://github.com/Vanilagy/mp4-muxer). If WebCodecs is unavailable it falls back to realtime `MediaRecorder`. Sound effects (typing, riser, impact, glitch) are synthesized with Web Audio, and "Code Beat" is a copyright-free track generated in code. |

The whole site is one `index.html` on purpose. The exported portrait reuses the engine's source from the page, so there is no build tooling to install.

## Run locally

Everything runs in the browser, so you only need a static file server. Opening `index.html` directly (`file://`) blocks `fetch()`, which means the default reel song can't load.

```bash
# Node (recommended)
npx serve
# open the URL it prints (usually http://localhost:3000)

# or Python
python -m http.server 8000
# open http://localhost:8000
```

In VS Code, the Live Server extension works too.

## Deploy

Deployed on Vercel with the CLI (`vercel deploy --prod`). `build.js` copies the site into `public/` and points the Vercel Web Analytics script at the project's unique path (only known at build time). `.vercelignore` whitelists what gets uploaded.

The default reel song (`assets/default-song.mp3`) is not in this repository, so add your own file at that path before deploying. Without it, the studio still works with Code Beat, an uploaded song, or no music.
