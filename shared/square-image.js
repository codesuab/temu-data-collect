/**
 * Square No-Crop Image Processor
 * Fetches and converts rectangular product images concurrently into exact square
 * dimensions using contain-fit scaling (100% of original image preserved, zero cropping).
 */

async function fetchWithTimeout(url, timeoutMs = 8000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { credentials: 'omit', signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function fetchImageBlobWithFallback(candidate) {
  const urls = [];
  for (const url of [candidate.fastUrl, candidate.cleanUrl, candidate.rawUrl]) {
    if (url && !urls.includes(url)) urls.push(url);
  }

  let lastError = null;
  for (const url of urls) {
    try {
      const response = await fetchWithTimeout(url, 8000);
      if (!response.ok) {
        lastError = new Error(`HTTP ${response.status} for ${url}`);
        continue;
      }
      const blob = await response.blob();
      if (!blob || blob.size < 512) {
        lastError = new Error(`Image too small (${blob?.size || 0} bytes)`);
        continue;
      }
      return { blob, fetchedUrl: url };
    } catch (err) {
      lastError = err;
    }
  }
  throw lastError || new Error('Failed to fetch image');
}

function arrayBufferToBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

function renderSquareContainCanvas(bitmap, size, background) {
  const canvas = new OffscreenCanvas(size, size);
  const ctx = canvas.getContext('2d');

  if (background === 'blur') {
    const coverScale = Math.max(size / bitmap.width, size / bitmap.height);
    const coverW = Math.round(bitmap.width * coverScale);
    const coverH = Math.round(bitmap.height * coverScale);
    const coverX = Math.round((size - coverW) / 2);
    const coverY = Math.round((size - coverH) / 2);

    ctx.save();
    ctx.filter = 'blur(28px) brightness(0.96)';
    ctx.drawImage(bitmap, coverX - 24, coverY - 24, coverW + 48, coverH + 48);
    ctx.restore();

    ctx.fillStyle = 'rgba(255, 255, 255, 0.25)';
    ctx.fillRect(0, 0, size, size);
  } else if (background !== 'transparent') {
    ctx.fillStyle = background || '#ffffff';
    ctx.fillRect(0, 0, size, size);
  } else {
    ctx.clearRect(0, 0, size, size);
  }

  // Contain fit: preserves the entire image with NO cropping
  const scale = Math.min(size / bitmap.width, size / bitmap.height);
  const drawW = Math.round(bitmap.width * scale);
  const drawH = Math.round(bitmap.height * scale);
  const offsetX = Math.round((size - drawW) / 2);
  const offsetY = Math.round((size - drawH) / 2);

  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(bitmap, offsetX, offsetY, drawW, drawH);

  return canvas;
}

async function processOneSquareImage(candidate, index, config) {
  const {
    squareSize,
    background,
    outputMime,
    quality,
    imageMode,
    safeSlug
  } = config;

  try {
    const { blob, fetchedUrl } = await fetchImageBlobWithFallback(candidate);
    const bitmap = await createImageBitmap(blob);
    const origWidth = bitmap.width;
    const origHeight = bitmap.height;

    const canvas = renderSquareContainCanvas(bitmap, squareSize, background);
    let outBlob = await canvas.convertToBlob({
      type: outputMime,
      quality: outputMime === 'image/jpeg' ? quality : undefined
    });
    let finalSize = squareSize;
    let finalMime = outputMime;

    if (imageMode === 'cell_image_dataurl' && outBlob.size > 34000) {
      for (const trySize of [320, 220, 160]) {
        const compactCanvas = renderSquareContainCanvas(
          bitmap,
          trySize,
          background === 'transparent' ? '#ffffff' : background
        );
        const compactBlob = await compactCanvas.convertToBlob({
          type: 'image/jpeg',
          quality: 0.72
        });
        outBlob = compactBlob;
        finalSize = trySize;
        finalMime = 'image/jpeg';
        if (compactBlob.size <= 34000) break;
      }
    }

    bitmap.close();

    const buffer = await outBlob.arrayBuffer();
    const base64 = arrayBufferToBase64(buffer);
    const finalExt = finalMime === 'image/png' ? 'png' : 'jpg';

    return {
      index,
      ok: true,
      originalUrl: fetchedUrl,
      rawUrl: candidate.rawUrl || fetchedUrl,
      origWidth,
      origHeight,
      width: finalSize,
      height: finalSize,
      mimeType: finalMime,
      byteSize: outBlob.size,
      fileName: `${safeSlug}-sq-${index}.${finalExt}`,
      base64,
      dataUrl: `data:${finalMime};base64,${base64}`
    };
  } catch (err) {
    return {
      index,
      ok: false,
      originalUrl: candidate.rawUrl || candidate.cleanUrl,
      error: err?.message || String(err)
    };
  }
}

export async function processSquareImages(candidates, options = {}) {
  const {
    maxCount = 4,
    squareSize = 800,
    background = '#ffffff',
    format = 'image/jpeg',
    quality = 0.88,
    imageMode = 'drive_formula',
    slugPrefix = 'temu-product'
  } = options;

  const outputMime = background === 'transparent' ? 'image/png' : format;
  const safeSlug = String(slugPrefix || 'temu-product')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 40) || 'temu-product';

  const selected = candidates.slice(0, maxCount);
  const config = {
    squareSize,
    background,
    outputMime,
    quality,
    imageMode,
    safeSlug
  };

  // Process all selected images concurrently for fast turnaround
  return Promise.all(
    selected.map((candidate, idx) => processOneSquareImage(candidate, idx + 1, config))
  );
}
