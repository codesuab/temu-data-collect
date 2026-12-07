(() => {
  if (globalThis.__temuCollectorInstalled) return;
  globalThis.__temuCollectorInstalled = true;

  const CURRENCY_RE = /(?:CA\$|US\$|AU\$|NZ\$|HK\$|SG\$|MX\$|R\$|C\$|[$£€¥₹])\s*\d[\d,]*(?:[.,]\d{1,2})?/i;
  const SOLD_RE = /\b(\d+(?:[.,]\d+)?\s*[kKmM]?\+?\s*sold)\b/i;

  function cleanText(text) {
    return String(text || '').replace(/\s+/g, ' ').trim();
  }

  function optimizeTemuImageUrl(url, targetWidth = 1000) {
    if (!url) return '';
    try {
      const parsed = new URL(url, location.href);
      if (/kwcdn\.com$/i.test(parsed.hostname) || parsed.hostname.endsWith('.kwcdn.com')) {
        // Use proportional no-crop resizing (imageView2/2) for fast download instead of multi-MB raw originals
        return `${parsed.origin}${parsed.pathname}?imageView2/2/w/${targetWidth}/q/88/format/webp`;
      }
      return parsed.href;
    } catch {
      return url;
    }
  }

  function stripImageQuery(url) {
    if (!url) return '';
    try {
      const parsed = new URL(url, location.href);
      if (/kwcdn\.com$/i.test(parsed.hostname) || parsed.hostname.endsWith('.kwcdn.com')) {
        return `${parsed.origin}${parsed.pathname}`;
      }
      return parsed.href;
    } catch {
      return url;
    }
  }

  function isValidProductImageUrl(url) {
    if (!url || url.startsWith('data:') || url.startsWith('blob:')) return false;
    const lower = url.toLowerCase();
    if (
      lower.includes('avatar') ||
      lower.includes('badge') ||
      lower.includes('icon') ||
      lower.includes('logo') ||
      lower.includes('sprite') ||
      lower.includes('flag') ||
      lower.endsWith('.svg')
    ) {
      return false;
    }
    return /^https?:\/\//i.test(url);
  }

  function parseJsonLd() {
    const scripts = document.querySelectorAll('script[type="application/ld+json"]');
    const result = { title: '', price: '', images: [] };
    for (const script of scripts) {
      try {
        const parsed = JSON.parse(script.textContent || '');
        const items = Array.isArray(parsed) ? parsed : [parsed];
        for (const item of items) {
          if (!item || typeof item !== 'object') continue;
          const type = String(item['@type'] || '').toLowerCase();
          if (type.includes('product')) {
            if (!result.title && item.name) result.title = cleanText(item.name);
            if (item.image) {
              const imgs = Array.isArray(item.image) ? item.image : [item.image];
              for (const img of imgs) {
                const src = typeof img === 'string' ? img : img?.url;
                if (isValidProductImageUrl(src)) result.images.push(src);
              }
            }
            const offers = Array.isArray(item.offers) ? item.offers[0] : item.offers;
            if (offers && !result.price && offers.price !== undefined) {
              const currency = offers.priceCurrency ? `${offers.priceCurrency} ` : '$';
              result.price = `${currency}${offers.price}`.trim();
            }
          }
        }
      } catch {
        // Ignore malformed JSON-LD
      }
    }
    return result;
  }

  function findPrimaryH1() {
    const h1s = document.querySelectorAll('h1');
    let bestEl = null;
    let bestLen = 0;
    for (const el of h1s) {
      const text = cleanText(el.textContent);
      if (text.length < 4 || /security verification/i.test(text)) continue;
      const rect = el.getBoundingClientRect();
      if (rect.width > 80 && rect.height > 12 && rect.top < 1200 && text.length > bestLen) {
        bestEl = el;
        bestLen = text.length;
      }
    }
    return bestEl;
  }

  function findProductInfoScope(h1El) {
    if (!h1El) return document.body;
    let cur = h1El.parentElement;
    for (let i = 0; i < 6 && cur && cur !== document.body; i++) {
      const textLen = (cur.textContent || '').length;
      if (textLen > 200 && textLen < 6000) {
        return cur;
      }
      cur = cur.parentElement;
    }
    return h1El.parentElement?.parentElement || document.body;
  }

  function extractTitleFromDom(h1El, jsonLdTitle) {
    if (h1El) {
      return cleanText(h1El.textContent);
    }
    if (jsonLdTitle) return jsonLdTitle;

    const ogTitle = document.querySelector('meta[property="og:title"]')?.getAttribute('content');
    if (ogTitle) {
      return cleanText(ogTitle.replace(/\s*[-|]\s*Temu.*$/i, ''));
    }

    return cleanText(document.title.replace(/\s*[-|]\s*Temu.*$/i, ''));
  }

  function extractSoldFromDom(scopeRoot, h1Top) {
    // Search scoped product info container first (avoids scanning entire page)
    const roots = scopeRoot && scopeRoot !== document.body ? [scopeRoot, document.body] : [document.body];

    for (const root of roots) {
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      const matches = [];
      let node;
      let steps = 0;

      while ((node = walker.nextNode()) && steps < 1500) {
        steps++;
        const raw = node.nodeValue;
        if (!raw || raw.length > 80 || !/sold/i.test(raw)) continue;

        const text = cleanText(raw);
        const match = text.match(SOLD_RE);
        if (!match) continue;

        const parent = node.parentElement;
        if (!parent) continue;
        const rect = parent.getBoundingClientRect();
        if (rect.width === 0 || rect.height === 0 || rect.top > 1200 || rect.top < -200) continue;

        matches.push({
          value: cleanText(match[1]),
          distance: Math.abs(rect.top - h1Top),
          len: text.length
        });

        // Early exit if found directly inside scoped product block
        if (root !== document.body && matches.length >= 3) break;
      }

      if (matches.length > 0) {
        matches.sort((a, b) => (a.distance - b.distance) || (a.len - b.len));
        return matches[0].value;
      }
    }
    return '';
  }

  function isStrikethrough(el) {
    let cur = el;
    for (let i = 0; i < 4 && cur; i++) {
      if (cur.tagName === 'DEL' || cur.tagName === 'S') return true;
      const style = getComputedStyle(cur);
      if ((style.textDecorationLine || style.textDecoration || '').includes('line-through')) {
        return true;
      }
      cur = cur.parentElement;
    }
    return false;
  }

  function normalizePriceText(raw) {
    return cleanText(raw)
      .replace(/(\d)\s*\.\s*(\d)/g, '$1.$2')
      .replace(/([$£€¥₹])\s+(\d)/g, '$1$2');
  }

  function extractPriceFromDom(scopeRoot, h1Top, jsonLdPrice) {
    const metaAmount = document.querySelector('meta[property="product:price:amount"]')?.getAttribute('content');
    const metaCurrency = document.querySelector('meta[property="product:price:currency"]')?.getAttribute('content') || '$';

    // Query targeted elements inside product info scope first (avoids 2500-element layout thrashing)
    const root = scopeRoot || document.body;
    const selector = '[aria-label*="$"], [aria-label*="£"], [aria-label*="€"], [data-type*="price" i], [class*="price" i], span, div';
    const els = root.querySelectorAll(selector);
    const rawHits = [];

    const maxScan = root === document.body ? 600 : 350;
    const limit = Math.min(els.length, maxScan);

    for (let i = 0; i < limit; i++) {
      const el = els[i];
      if (el.children.length > 5) continue;

      const aria = el.getAttribute('aria-label');
      const textSource = aria && CURRENCY_RE.test(aria) ? aria : el.textContent;
      if (!textSource || textSource.length > 40) continue;

      const normalized = normalizePriceText(textSource);
      if (!normalized || normalized.length > 30) continue;
      if (/(?:save|off|coupon|min\.|shipping|delivery|per\s)/i.test(normalized)) continue;

      const match = normalized.match(CURRENCY_RE);
      if (!match) continue;

      rawHits.push({ el, value: cleanText(match[0]) });
      if (rawHits.length >= 25) break;
    }

    const candidates = [];
    for (const hit of rawHits) {
      const rect = hit.el.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0 || rect.top < 0 || rect.top > 1100) continue;
      if (isStrikethrough(hit.el)) continue;

      const fontSize = parseFloat(getComputedStyle(hit.el).fontSize) || 14;
      const distance = Math.abs(rect.top - h1Top);
      const score = fontSize * 12 - distance * 0.25 - (hit.el.children.length * 2);
      candidates.push({ value: hit.value, score });
    }

    if (candidates.length > 0) {
      candidates.sort((a, b) => b.score - a.score);
      return candidates[0].value;
    }

    if (metaAmount) {
      return `${metaCurrency} ${metaAmount}`.trim();
    }
    return jsonLdPrice || '';
  }

  function extractImagesFromDom(jsonLdImages) {
    const seen = new Set();
    const results = [];

    const addCandidate = (rawUrl, source) => {
      if (!isValidProductImageUrl(rawUrl)) return;
      const cleanUrl = stripImageQuery(rawUrl);
      const fastUrl = optimizeTemuImageUrl(rawUrl, 1000);
      const dedupeKey = cleanUrl.split('?')[0];
      if (!dedupeKey || seen.has(dedupeKey)) return;
      seen.add(dedupeKey);
      results.push({ fastUrl, cleanUrl, rawUrl, source });
    };

    try {
      const topGalleryUrl = new URLSearchParams(location.search).get('top_gallery_url');
      if (topGalleryUrl) addCandidate(topGalleryUrl, 'url_param');
    } catch {
      // ignore
    }

    const imgs = document.querySelectorAll('img[src*="kwcdn.com"], img[data-src*="kwcdn.com"], img[src*="temu.com"]');
    const scoredImgs = [];
    const maxImgs = Math.min(imgs.length, 80);

    for (let i = 0; i < maxImgs; i++) {
      const img = imgs[i];
      const src = img.currentSrc || img.getAttribute('src') || img.getAttribute('data-src') || '';
      if (!isValidProductImageUrl(src)) continue;

      const rect = img.getBoundingClientRect();
      if (rect.top < -100 || rect.top > 1100) continue;
      if (rect.width > 0 && rect.width < 28) continue;

      const isProductPath = /\/product\//i.test(src);
      const area = (rect.width || 60) * (rect.height || 60);
      scoredImgs.push({
        src,
        priority: (isProductPath ? 1000000 : 0) + area - Math.max(0, rect.top) * 10
      });
    }

    scoredImgs.sort((a, b) => b.priority - a.priority);
    for (const item of scoredImgs) {
      addCandidate(item.src, 'dom');
    }

    for (const src of jsonLdImages) {
      addCandidate(src, 'json_ld');
    }
    const ogImg = document.querySelector('meta[property="og:image"]')?.getAttribute('content');
    if (ogImg) addCandidate(ogImg, 'og_image');

    return results;
  }

  function detectVerificationBlock() {
    const bodyText = cleanText(document.body?.innerText || '').slice(0, 1200);
    return (
      /security verification/i.test(bodyText) &&
      /slide to complete the puzzle|complete the verification/i.test(bodyText)
    );
  }

  function extractDomProduct() {
    if (detectVerificationBlock()) {
      return {
        blocked: true,
        error: 'Temu Security Verification is active on this tab. Complete it in the browser first, then click again.'
      };
    }

    const jsonLd = parseJsonLd();
    const h1El = findPrimaryH1();
    const h1Top = h1El ? h1El.getBoundingClientRect().top : 350;
    const scopeRoot = findProductInfoScope(h1El);

    const title = extractTitleFromDom(h1El, jsonLd.title);
    const sold = extractSoldFromDom(scopeRoot, h1Top);
    const price = extractPriceFromDom(scopeRoot, h1Top, jsonLd.price);
    const images = extractImagesFromDom(jsonLd.images);

    return {
      blocked: false,
      title,
      sold,
      price,
      images,
      productUrl: location.href
    };
  }

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message?.type === 'EXTRACT_TEMU_DOM') {
      try {
        const data = extractDomProduct();
        sendResponse({ ok: true, data });
      } catch (err) {
        sendResponse({ ok: false, error: err?.message || String(err) });
      }
      return true;
    }
  });
})();
