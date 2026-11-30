// server.js
// Thin backend: serves the frontend and proxies AI image requests
// so API keys never touch the browser.

const express = require("express");
const multer = require("multer");
const cors = require("cors");
require("dotenv").config();

const app = express();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 15 * 1024 * 1024 } });

app.use(cors());
app.use(express.json());
app.use(express.static("public"));

app.get("/health", (req, res) => res.json({ ok: true, app: "photo-ai-editor" }));

const ALLOWED_TYPES = ["image/png", "image/jpeg", "image/webp"];

// OpenAI rejects uploads whose part has no image content type, so always
// carry the type the browser sent along with the bytes.
const fileToBlob = (file) => new Blob([file.buffer], { type: file.mimetype });

// ---------------------------------------------------------------
// 1) BACKGROUND / OBJECT REMOVAL  (proxy to remove.bg as an example)
// ---------------------------------------------------------------
app.post("/api/remove-background", upload.single("image"), async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ error: "No image uploaded" });
    if (!process.env.REMOVE_BG_API_KEY) {
      return res.status(500).json({ error: "REMOVE_BG_API_KEY not set in .env" });
    }

    const formData = new FormData();
    formData.append("image_file", fileToBlob(req.file), req.file.originalname);
    formData.append("size", "auto");

    const response = await fetch("https://api.remove.bg/v1.0/removebg", {
      method: "POST",
      headers: { "X-Api-Key": process.env.REMOVE_BG_API_KEY },
      body: formData,
    });

    if (!response.ok) {
      const errText = await response.text();
      return res.status(response.status).json({ error: errText });
    }

    const buffer = Buffer.from(await response.arrayBuffer());
    res.set("Content-Type", "image/png");
    res.send(buffer);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Server error removing background" });
  }
});

// ---------------------------------------------------------------
// Shared helper: call OpenAI's image edit endpoint
// ---------------------------------------------------------------
async function openaiImageEdit(file, prompt, extraFields = {}) {
  const formData = new FormData();
  formData.append("image", fileToBlob(file), file.originalname || "image.png");
  formData.append("prompt", prompt);
  formData.append("model", "gpt-image-1");
  for (const [key, value] of Object.entries(extraFields)) formData.append(key, value);

  const response = await fetch("https://api.openai.com/v1/images/edits", {
    method: "POST",
    headers: { Authorization: `Bearer ${process.env.OPENAI_API_KEY}` },
    body: formData,
  });
  const data = await response.json();
  return { ok: response.ok, status: response.status, data };
}

// ---------------------------------------------------------------
// 2) GENERATIVE EDITS  (prompt-based edit, e.g. OpenAI images API)
//    Swap this out for Stability AI / Replicate if you prefer.
// ---------------------------------------------------------------
app.post("/api/generative-edit", upload.single("image"), async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ error: "No image uploaded" });
    const { prompt } = req.body;
    if (!prompt) return res.status(400).json({ error: "Missing prompt" });
    if (!process.env.OPENAI_API_KEY) {
      return res.status(500).json({ error: "OPENAI_API_KEY not set in .env" });
    }

    const result = await openaiImageEdit(req.file, prompt);
    if (!result.ok) return res.status(result.status).json(result.data);

    // API returns base64 image data
    res.json({ imageBase64: result.data.data[0].b64_json });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Server error generating edit" });
  }
});

// ---------------------------------------------------------------
// 3) AI PRO RETOUCH  (identity-preserving portrait retouch presets)
//    The prompts live here, not in the browser, so you can tune the
//    look in one place.
// ---------------------------------------------------------------
const RETOUCH_BASE =
  "Retouch this photograph the way a professional retoucher would for a studio photo shoot. " +
  "Keep the person exactly the same: identity, face shape, facial features, expression, skin tone, " +
  "hair, body proportions, pose, clothing and background composition must not change. " +
  "Do not lighten, darken or change skin tone. Do not slim, reshape or enlarge any feature. " +
  "Keep natural skin texture with visible pores; skin must never look plastic or airbrushed. " +
  "Keep the same framing and aspect.";

const RETOUCH_PRESETS = {
  natural:
    "Subtle cleanup only: remove temporary blemishes and stray hairs, soften harsh under-eye shadows slightly, " +
    "even out blotchy patches, brighten the eyes a touch, and add gentle flattering studio light and a clean colour grade.",
  polished:
    "Beauty-campaign polish: refined, even skin with texture retained, soft sculpting light (subtle dodge and burn " +
    "on cheekbones, forehead and jawline), brighter and clearer eyes, naturally clean teeth if visible, controlled " +
    "highlights, and a glossy but natural finish.",
  editorial:
    "Editorial photo-shoot look: dramatic soft key light, rich contrast, cinematic colour grade, crisp detail, " +
    "gentle skin cleanup with texture retained, and very subtle fine film grain.",
  lighting:
    "Do not retouch the skin or face. Only improve lighting and colour like a photographer's studio grade: " +
    "balanced exposure, shaped soft light, clean white balance, pleasing contrast.",
};

app.post("/api/ai-retouch", upload.single("image"), async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ error: "No image uploaded" });
    if (!ALLOWED_TYPES.includes(req.file.mimetype)) {
      return res.status(400).json({ error: "Image must be PNG, JPEG or WebP" });
    }
    if (!process.env.OPENAI_API_KEY) {
      return res.status(500).json({ error: "OPENAI_API_KEY not set in .env" });
    }

    const preset = RETOUCH_PRESETS[req.body.preset] ? req.body.preset : "natural";
    const notes = String(req.body.notes || "").replace(/\s+/g, " ").slice(0, 300).trim();
    const prompt = [
      RETOUCH_BASE,
      RETOUCH_PRESETS[preset],
      notes ? `Additional direction from the photographer: ${notes}` : "",
    ].filter(Boolean).join("\n\n");

    // Pick the output shape closest to the photo so nothing gets stretched.
    const ratio = Number(req.body.w) / Number(req.body.h);
    const size = !isFinite(ratio) ? "auto" : ratio > 1.2 ? "1536x1024" : ratio < 0.83 ? "1024x1536" : "1024x1024";

    const result = await openaiImageEdit(req.file, prompt, {
      input_fidelity: "high", // stay close to the real face
      quality: "high",
      size,
    });
    if (!result.ok) return res.status(result.status).json(result.data);

    res.json({ imageBase64: result.data.data[0].b64_json });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Server error retouching image" });
  }
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`Photo AI editor running at http://localhost:${PORT}`));
