// app.js
// All basic edits happen client-side on <canvas>.
// "Smart" and "Generative" edits POST the current image to our own
// backend (server.js), which forwards to the AI provider and returns
// the result.

const canvas = document.getElementById("mainCanvas");
const ctx = canvas.getContext("2d");
const emptyState = document.getElementById("emptyState");
const fileInput = document.getElementById("fileInput");
const canvasFrame = document.getElementById("canvasFrame");

const undoBtn = document.getElementById("undoBtn");
const resetBtn = document.getElementById("resetBtn");
const downloadBtn = document.getElementById("downloadBtn");

const brightnessSlider = document.getElementById("brightness");
const contrastSlider = document.getElementById("contrast");
const saturationSlider = document.getElementById("saturation");

const rotateBtn = document.getElementById("rotateBtn");
const flipBtn = document.getElementById("flipBtn");

const removeBgBtn = document.getElementById("removeBgBtn");
const bgStatus = document.getElementById("bgStatus");

const genPrompt = document.getElementById("genPrompt");
const genEditBtn = document.getElementById("genEditBtn");
const genStatus = document.getElementById("genStatus");

// history stack of ImageData snapshots, for Undo
let history = [];
let originalImage = null; // the untouched, just-loaded image (for Reset)

// -------------------- Loading an image --------------------

function loadImageFile(file) {
  const img = new Image();
  img.onload = () => {
    canvas.width = img.width;
    canvas.height = img.height;
    ctx.drawImage(img, 0, 0);
    originalImage = ctx.getImageData(0, 0, canvas.width, canvas.height);
    history = [originalImage];
    showCanvas();
    resetSliders();
    setControlsEnabled(true);
  };
  img.src = URL.createObjectURL(file);
}

fileInput.addEventListener("change", (e) => {
  if (e.target.files[0]) loadImageFile(e.target.files[0]);
});

// drag & drop
canvasFrame.addEventListener("dragover", (e) => e.preventDefault());
canvasFrame.addEventListener("drop", (e) => {
  e.preventDefault();
  const file = e.dataTransfer.files[0];
  if (file && file.type.startsWith("image/")) loadImageFile(file);
});

function showCanvas() {
  canvas.style.display = "block";
  emptyState.style.display = "none";
}

function setControlsEnabled(enabled) {
  [undoBtn, resetBtn, downloadBtn, rotateBtn, flipBtn, removeBgBtn, genEditBtn].forEach(
    (btn) => (btn.disabled = !enabled)
  );
  // retouch.js owns its own buttons
  if (window.retouchSetEnabled) window.retouchSetEnabled(enabled);
}

// -------------------- History (undo) --------------------

function pushHistory() {
  history.push(ctx.getImageData(0, 0, canvas.width, canvas.height));
  // each snapshot is the full photo (~48 MB for a 12 MP image), so keep few
  if (history.length > 10) history.shift();
}

undoBtn.addEventListener("click", () => {
  if (history.length <= 1) return;
  history.pop(); // discard current state
  const prev = history[history.length - 1];
  canvas.width = prev.width;
  canvas.height = prev.height;
  ctx.putImageData(prev, 0, 0);
});

resetBtn.addEventListener("click", () => {
  if (!originalImage) return;
  canvas.width = originalImage.width;
  canvas.height = originalImage.height;
  ctx.putImageData(originalImage, 0, 0);
  history = [originalImage];
  resetSliders();
});

function resetSliders() {
  brightnessSlider.value = 0;
  contrastSlider.value = 0;
  saturationSlider.value = 0;
}

// -------------------- Basic edits: sliders --------------------
// Sliders are applied live via CSS filter for preview, then "baked"
// into the actual pixel data once the user releases the slider —
// that keeps history/undo meaningful.

function applyFilterPreview() {
  const b = 100 + Number(brightnessSlider.value); // % brightness
  const c = 100 + Number(contrastSlider.value);
  const s = 100 + Number(saturationSlider.value);
  canvas.style.filter = `brightness(${b}%) contrast(${c}%) saturate(${s}%)`;
}

[brightnessSlider, contrastSlider, saturationSlider].forEach((slider) => {
  slider.addEventListener("input", applyFilterPreview);
  slider.addEventListener("change", bakeFilterIntoPixels);
});

function bakeFilterIntoPixels() {
  // Draw the canvas onto itself through the current CSS filter,
  // then commit the result as real pixel data and push to history.
  const temp = document.createElement("canvas");
  temp.width = canvas.width;
  temp.height = canvas.height;
  const tctx = temp.getContext("2d");
  tctx.filter = canvas.style.filter;
  tctx.drawImage(canvas, 0, 0);

  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(temp, 0, 0);
  canvas.style.filter = "none";
  resetSliders();
  pushHistory();
}

// -------------------- Basic edits: rotate / flip --------------------

rotateBtn.addEventListener("click", () => {
  const temp = document.createElement("canvas");
  temp.width = canvas.height;
  temp.height = canvas.width;
  const tctx = temp.getContext("2d");
  tctx.translate(temp.width / 2, temp.height / 2);
  tctx.rotate(Math.PI / 2);
  tctx.drawImage(canvas, -canvas.width / 2, -canvas.height / 2);

  canvas.width = temp.width;
  canvas.height = temp.height;
  ctx.drawImage(temp, 0, 0);
  pushHistory();
});

flipBtn.addEventListener("click", () => {
  ctx.save();
  ctx.translate(canvas.width, 0);
  ctx.scale(-1, 1);
  ctx.drawImage(canvas, 0, 0);
  ctx.restore();
  pushHistory();
});

// -------------------- Basic edits: crop --------------------
// Fixed-ratio crop buttons crop to the largest centered rectangle
// of that ratio. "Free crop" is left as a TODO hook — see note below.

document.querySelectorAll("[data-crop]").forEach((btn) => {
  btn.addEventListener("click", () => {
    const ratio = btn.dataset.crop;
    if (ratio === "free") {
      alert(
        "Free crop needs a draggable selection box on the canvas — " +
          "a good next feature to add once the rest of the app is working."
      );
      return;
    }
    const [rw, rh] = ratio.split(":").map(Number);
    cropToRatio(rw / rh);
  });
});

function cropToRatio(targetRatio) {
  const currentRatio = canvas.width / canvas.height;
  let cropW = canvas.width;
  let cropH = canvas.height;

  if (currentRatio > targetRatio) {
    cropW = canvas.height * targetRatio;
  } else {
    cropH = canvas.width / targetRatio;
  }

  const x = (canvas.width - cropW) / 2;
  const y = (canvas.height - cropH) / 2;

  const cropped = ctx.getImageData(x, y, cropW, cropH);
  canvas.width = cropW;
  canvas.height = cropH;
  ctx.putImageData(cropped, 0, 0);
  pushHistory();
}

// -------------------- Download --------------------

downloadBtn.addEventListener("click", () => {
  const link = document.createElement("a");
  link.download = "edited-photo.png";
  link.href = canvas.toDataURL("image/png");
  link.click();
});

// -------------------- Helper: canvas -> Blob --------------------

function canvasToBlob() {
  return new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
}

// -------------------- Smart edit: remove background --------------------

removeBgBtn.addEventListener("click", async () => {
  setStatus(bgStatus, "Removing background…");
  try {
    const blob = await canvasToBlob();
    const formData = new FormData();
    formData.append("image", blob, "image.png");

    const res = await fetch("/api/remove-background", {
      method: "POST",
      body: formData,
    });

    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error || `Request failed (${res.status})`);
    }

    const resultBlob = await res.blob();
    await drawBlobToCanvas(resultBlob);
    pushHistory();
    setStatus(bgStatus, "Background removed.");
  } catch (err) {
    setStatus(bgStatus, err.message, true);
  }
});

// -------------------- Generative edit --------------------

genEditBtn.addEventListener("click", async () => {
  const prompt = genPrompt.value.trim();
  if (!prompt) {
    setStatus(genStatus, "Type a description first.", true);
    return;
  }
  setStatus(genStatus, "Generating edit… this can take a bit.");
  try {
    const blob = await canvasToBlob();
    const formData = new FormData();
    formData.append("image", blob, "image.png");
    formData.append("prompt", prompt);

    const res = await fetch("/api/generative-edit", {
      method: "POST",
      body: formData,
    });

    const data = await res.json();
    if (!res.ok) throw new Error(data.error?.message || data.error || `Request failed (${res.status})`);

    const imgBlob = base64ToBlob(data.imageBase64, "image/png");
    await drawBlobToCanvas(imgBlob);
    pushHistory();
    setStatus(genStatus, "Edit applied.");
  } catch (err) {
    setStatus(genStatus, err.message, true);
  }
});

// -------------------- Small utilities --------------------

function drawBlobToCanvas(blob) {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      canvas.width = img.width;
      canvas.height = img.height;
      ctx.drawImage(img, 0, 0);
      resolve();
    };
    img.src = URL.createObjectURL(blob);
  });
}

function base64ToBlob(base64, mime) {
  const byteChars = atob(base64);
  const byteNumbers = new Array(byteChars.length);
  for (let i = 0; i < byteChars.length; i++) byteNumbers[i] = byteChars.charCodeAt(i);
  return new Blob([new Uint8Array(byteNumbers)], { type: mime });
}

function setStatus(el, message, isError = false) {
  el.textContent = message;
  el.classList.toggle("error", isError);
}
