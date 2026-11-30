# Darkroom — starter AI photo editor

A JS web app that mixes four tiers of photo editing:

1. **Basic** (crop, rotate, flip, brightness/contrast/saturation) — done entirely
   in the browser with the Canvas API. No API keys, no cost, instant.
2. **Retouch** (skin smoothing, studio finish, brushes, AI pro retouch) — see
   the Retouch section below. Everything except "AI pro retouch" runs in the
   browser and never uploads your photo.
3. **Smart** (background removal) — the browser sends the image to your own
   Node server, which forwards it to [remove.bg](https://www.remove.bg/api).
4. **Generative** (prompt-based edits, e.g. "change the sky to sunset") — same
   pattern, forwarded to OpenAI's image edit API (`gpt-image-1`).

The browser never talks to remove.bg or OpenAI directly — it only talks to
your own server, which holds the API keys. That's the standard pattern for
any app that wraps a paid AI API.

## Project layout

```
photo-ai-editor/
├── server.js          # Express server: serves the frontend + proxies AI calls
├── package.json
├── .env.example        # copy to .env and add your real keys
├── tests/
│   └── engine-test.js   # `npm test` — checks the retouch maths on synthetic images
└── public/
    ├── index.html
    ├── style.css
    ├── app.js           # canvas basics, undo history, remove-bg + generative calls
    └── retouch.js       # retouch engine + its buttons, brush and AI retouch call
```

## Running it

```bash
npm install
cp .env.example .env     # then fill in your API keys
npm start
```

Open http://localhost:3000

Basic editing (crop/rotate/flip/sliders) works immediately with no keys.
The "Smart" and "Generative" buttons will show an error until you add keys
to `.env`:

- `REMOVE_BG_API_KEY` — free tier available at remove.bg
- `OPENAI_API_KEY` — from platform.openai.com; note image editing is a paid
  endpoint, priced per image

## Retouch

**Skin** — *Smooth skin* finds skin by colour, softens pore-scale roughness
(backing off at eyes, brows and hairline), keeps a little fine texture so skin
doesn't turn plastic, and evens out colour blotches without touching
brightness. *Hold to show skin* paints what it will touch in red. If it misses
part of the face, raise **Skin detection**; if it spills onto lips or hair,
lower it. Skin detection is colour-based, so always check the preview,
especially with unusual lighting or heavy make-up.

**Studio finish** — contrast curve, warm highlights, cool shadows, local
contrast and a soft vignette in one slider.

**Brushes** — pick one, then paint on the photo. Size is a % of the photo's
long side; strength controls how much of the effect lands. Going over the same
spot again doesn't stack the effect.

| Brush | Use it for |
|---|---|
| Smooth | softening skin in one area |
| Heal | spots, blemishes, stray hairs (make the brush ~2x the spot's width) |
| Lighten / Darken | sculpting with light: cheekbones, jawline, shadows |
| Teeth | yellow to natural white (only affects yellowish pixels) |
| Eyes | brighten and add punch |
| Sharpen | eyelashes, brows, lips |

**Hold to compare** shows the original while you hold the button (it needs the
original shape, so it won't work after a crop or rotate).

**AI pro retouch** sends the photo (resized to max 2048 px) to OpenAI via
`/api/ai-retouch`. Four presets (Natural, Polished, Editorial, Lighting only)
plus an optional note. The prompts are in `server.js` (`RETOUCH_BASE` and
`RETOUCH_PRESETS`) and tell the model to keep identity, skin tone and texture
unchanged. AI can still drift from the real face, so check with Compare and
use Undo if it isn't right. The result is limited to about 1.5K px on the long
side, so for a full-resolution final, use the in-browser tools on the original.
`gpt-image-1` may require your OpenAI organization to be verified first.

Large photos take a few seconds for the whole-image tools (about 5 s for 12
megapixels on a desktop computer; slower on a phone). Brushes stay instant.

## How the pieces fit together

- `app.js` keeps a small history stack (array of `ImageData` snapshots) so
  Undo/Reset work. Every edit — local or AI — ends by calling `pushHistory()`.
- Slider edits use a CSS `filter` for a live preview, then "bake" the result
  into real pixel data on release (`bakeFilterIntoPixels`), so Undo captures
  a clean before/after rather than every mid-drag frame.
- The two AI endpoints follow the same shape: `canvas → Blob → FormData →
  fetch('/api/...') → new image drawn back onto the canvas`. Adding a third
  AI feature means copying that pattern once on the frontend and adding one
  route on the backend.

## Natural next steps

- **Free crop**: add a draggable selection rectangle on the canvas (mousedown/
  mousemove/mouseup) instead of the fixed-ratio buttons.
- **Swap providers**: the backend routes are provider-specific on purpose —
  swap `remove-background` to a Replicate model, or `generative-edit` to
  Stability AI, without touching the frontend at all.
- **Loading state**: buttons disable and show a status line while working; a
  spinner or progress bar would feel more solid.
- **Eyes, teeth, lips detection**: the brushes are manual. Automatic face
  landmarks (for example MediaPipe Face Landmarker, which runs in the browser)
  would let one click handle eyes and teeth too.
- **Remove objects or people**: the Heal brush only fixes small spots. Larger
  removal needs an inpainting model, with the same `/api/...` pattern.
- **Auth/rate limiting**: if you ever put this somewhere public, add a login
  or rate limit — these AI calls cost money per request.
