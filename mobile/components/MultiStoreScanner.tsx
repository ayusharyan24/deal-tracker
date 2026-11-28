import React, { useEffect, useRef, useState } from 'react';
import { View, StyleSheet } from 'react-native';
import { WebView, WebViewMessageEvent } from 'react-native-webview';

export interface StoreSnapshot {
  store_name: string;
  store_code: string;
  store_url: string | null;
  current_price: number | null;
  original_mrp: number | null;
  discount_pct: number;
  in_stock: boolean;
  stock_note: string;
}

export interface FullScanResult {
  title: string;
  image_url: string | null;
  source_url: string;
  lowest_price: number | null;
  original_mrp: number | null;
  best_store: string;
  stores: StoreSnapshot[];
}

interface Props {
  scanUrl: string | null;
  onProgress?: (statusText: string) => void;
  onComplete: (result: FullScanResult) => void;
  onError: (message: string) => void;
}

const MOBILE_UA =
  'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';

const ALL_STORES = [
  { name: 'Flipkart', code: 'FK', searchUrl: (q: string) => `https://www.flipkart.com/search?q=${encodeURIComponent(q)}` },
  { name: 'Amazon IN', code: 'AMZ', searchUrl: (q: string) => `https://www.amazon.in/s?k=${encodeURIComponent(q)}` },
  { name: 'Croma', code: 'CRO', searchUrl: (q: string) => `https://www.croma.com/searchB?q=${encodeURIComponent(q)}%3Arelevance` },
  { name: 'Reliance Digital', code: 'REL', searchUrl: (q: string) => `https://www.reliancedigital.in/search?q=${encodeURIComponent(q)}:relevance` },
  { name: 'Myntra', code: 'MYN', searchUrl: (q: string) => `https://www.myntra.com/${encodeURIComponent(q.toLowerCase().replace(/[^a-z0-9]+/g, '-'))}` },
];

// Script 1: Extracts HD Image, Title, Live Price, MRP & Stock from the pasted product link
const PRIMARY_EXTRACTOR_JS = `
(function() {
  if (window.__DT_PRIMARY__) return;
  window.__DT_PRIMARY__ = true;

  function parsePrice(raw) {
    if (raw == null) return null;
    if (typeof raw === 'number') return raw > 10 ? Math.round(raw) : null;
    const str = String(raw);
    if (/emi|month|\\/mo/i.test(str)) return null;
    const m = str.replace(/,/g, '').match(/(\\d+(?:\\.\\d{1,2})?)/);
    if (!m) return null;
    const v = parseFloat(m[1]);
    return v > 10 && v < 50000000 ? Math.round(v) : null;
  }

  function detectStore(href) {
    const h = href.toLowerCase();
    if (h.includes('amazon.')) return { name: 'Amazon IN', code: 'AMZ' };
    if (h.includes('flipkart.')) return { name: 'Flipkart', code: 'FK' };
    if (h.includes('myntra.')) return { name: 'Myntra', code: 'MYN' };
    if (h.includes('croma.')) return { name: 'Croma', code: 'CRO' };
    if (h.includes('reliancedigital.')) return { name: 'Reliance Digital', code: 'REL' };
    return { name: 'Store', code: 'WEB' };
  }

  function cleanUrl(href) {
    const asin = href.match(/\\/(?:dp|gp\\/product|gp\\/aw\\/d)\\/([A-Z0-9]{10})/i);
    if (href.toLowerCase().includes('amazon.in') && asin) {
      return 'https://www.amazon.in/dp/' + asin[1].toUpperCase();
    }
    try { const u = new URL(href); return u.origin + u.pathname; } catch { return href; }
  }

  function extract() {
    const href = window.location.href;
    const store = detectStore(href);
    let title = null, price = null, mrp = null, image = null, inStock = true;

    // 1. JSON-LD Schema
    for (const s of document.querySelectorAll('script[type="application/ld+json"]')) {
      try {
        const d = JSON.parse(s.textContent || '{}');
        const list = Array.isArray(d) ? d : [d];
        for (const item of list) {
          if (item && (item['@type'] === 'Product' || (Array.isArray(item['@type']) && item['@type'].includes('Product')))) {
            title = title || item.name;
            if (!image && item.image) {
              image = Array.isArray(item.image)
                ? (typeof item.image[0] === 'string' ? item.image[0] : item.image[0]?.url)
                : (typeof item.image === 'string' ? item.image : item.image?.url);
            }
            const off = Array.isArray(item.offers) ? item.offers[0] : item.offers;
            if (off) {
              price = price || parsePrice(off.price || off.lowPrice);
              mrp = mrp || parsePrice(off.highPrice);
              if (/outofstock|soldout/i.test(String(off.availability || ''))) inStock = false;
            }
          }
        }
      } catch {}
    }

    // 2. Live DOM Selectors
    if (!title) {
      const el = document.querySelector('#title, #productTitle, h1.yhB1nd, span.VU-ZEz, h1.pdp-name, h1.pd-title, h1');
      title = el ? el.innerText.trim() : (document.querySelector('meta[property="og:title"]')?.content || document.title);
    }

    if (!price) {
      const sels = [
        '.priceToPay .a-price-whole', '#corePriceDisplay_mobile_feature_div .a-price-whole',
        '.a-price .a-offscreen', '.Nx9bqj', '._30jeq3', '.pdp-price strong',
        '[data-testid="new-price"]', '.pdpPrice', '.pdp__offerPrice',
        'meta[property="product:price:amount"]'
      ];
      for (const s of sels) {
        const el = document.querySelector(s);
        if (el) {
          const v = parsePrice(el.tagName === 'META' ? el.content : el.innerText);
          if (v) { price = v; break; }
        }
      }
    }

    if (!mrp) {
      for (const s of ['.basisPrice .a-offscreen', '.a-text-price .a-offscreen', '.yRaY8j', '._3I9_wc', '.pdp-mrp s', '.old-price']) {
        const el = document.querySelector(s);
        if (el) {
          const v = parsePrice(el.innerText);
          if (v && (!price || v >= price)) { mrp = v; break; }
        }
      }
    }

    // 3. Universal ₹ fallback for any shopping site
    if (!price) {
      const nodes = Array.from(document.querySelectorAll('span, div, p, strong'))
        .filter(e => e.children.length === 0 && /₹\\s?[\\d,]{2,}/.test(e.innerText || '')).slice(0, 30);
      for (const n of nodes) {
        if ((window.getComputedStyle(n).textDecorationLine || '').includes('line-through')) continue;
        const v = parsePrice(n.innerText);
        if (v) { price = v; break; }
      }
    }

    // 4. HD Product Image (4-tier priority)
    if (!image) {
      const imgEl = document.querySelector('#landingImage, #main-image, img[data-old-hires], img.DByuf4, img._396cs4');
      if (imgEl) image = imgEl.getAttribute('data-old-hires') || imgEl.getAttribute('src') || null;
    }
    if (!image) {
      image = document.querySelector('meta[property="og:image"]')?.content ||
              document.querySelector('meta[name="twitter:image"]')?.content || null;
    }
    if (!image) {
      const imgs = Array.from(document.querySelectorAll('img'))
        .filter(i => i.src && i.src.startsWith('http') && i.naturalWidth >= 180 && i.naturalHeight >= 180)
        .sort((a, b) => (b.naturalWidth * b.naturalHeight) - (a.naturalWidth * a.naturalHeight));
      if (imgs[0]) image = imgs[0].src;
    }

    const txt = (document.body?.innerText || '').toLowerCase();
    if (!price && (txt.includes('currently unavailable') || txt.includes('out of stock') || txt.includes('sold out'))) {
      inStock = false;
    }
    if (price && (!mrp || mrp < price)) mrp = Math.round(price * 1.15);

    return {
      ready: Boolean(title && title.length > 4 && (price !== null || !inStock)),
      data: {
        url: cleanUrl(href),
        title: (title || '').replace(/\\s+/g, ' ').slice(0, 120),
        price, mrp, image_url: image,
        in_stock: inStock && price !== null,
        store_name: store.name, store_code: store.code
      }
    };
  }

  let tries = 0;
  const iv = setInterval(() => {
    tries++;
    const r = extract();
    if ((r.ready && (r.data.image_url || tries >= 7)) || tries >= 14) {
      clearInterval(iv);
      window.ReactNativeWebView.postMessage(JSON.stringify({ kind: 'primary', ok: Boolean(r.data.title), data: r.data }));
    }
  }, 450);
})();
true;
`;

// Script 2: Scans a store's search page on the user's phone with strict anti-accessory matching
function buildStoreSearchJS(storeName: string, storeCode: string, sourceTitle: string, refPrice: number | null) {
  const safeTitle = JSON.stringify(sourceTitle);
  const safeStore = JSON.stringify(storeName);
  const safeCode = JSON.stringify(storeCode);
  const safeRef = refPrice ? String(refPrice) : 'null';

  return `
(function() {
  if (window.__DT_SEARCH__) return;
  window.__DT_SEARCH__ = true;

  const SOURCE_TITLE = ${safeTitle}.toLowerCase();
  const STORE_NAME = ${safeStore};
  const STORE_CODE = ${safeCode};
  const REF_PRICE = ${safeRef};

  const ACCESSORY_WORDS = ['case','cover','skin','tempered','glass','guard','protector','cable','charger','adapter','earpad','cushion','pouch','strap','sleeve','sticker','stand','refurbished','renewed'];
  const srcTokens = (SOURCE_TITLE.match(/[a-z0-9]{3,}/g) || []);
  const srcIsAccessory = srcTokens.some(w => ACCESSORY_WORDS.includes(w));

  function parsePrice(txt) {
    if (!txt) return null;
    if (/emi|month|\\/mo/i.test(txt)) return null;
    const m = String(txt).replace(/,/g, '').match(/₹\\s?(\\d{2,7})/);
    if (!m) return null;
    const v = parseInt(m[1], 10);
    return v > 20 && v < 50000000 ? v : null;
  }

  function matchScore(candTitle) {
    const ct = candTitle.toLowerCase();
    const candTokens = (ct.match(/[a-z0-9]{3,}/g) || []);
    if (!srcIsAccessory && candTokens.some(w => ACCESSORY_WORDS.includes(w))) return 0;
    const set = new Set(candTokens);
    let hits = 0;
    for (const t of srcTokens.slice(0, 7)) {
      if (set.has(t)) hits++;
    }
    return hits / Math.max(Math.min(srcTokens.length, 7), 1);
  }

  function scanCards() {
    const cardSelectors = [
      '[data-component-type="s-search-result"]',
      '[data-id]',
      '.product-item',
      '.product-base',
      '.sp__product',
      'li.product-base',
      'a[href*="/p/"], a[href*="/dp/"]'
    ];

    let bestMatch = null;
    for (const sel of cardSelectors) {
      const cards = Array.from(document.querySelectorAll(sel)).slice(0, 12);
      for (const card of cards) {
        const text = (card.innerText || '').trim();
        if (text.length < 15 || !text.includes('₹')) continue;
        if (/out of stock|currently unavailable|sold out/i.test(text)) continue;

        const lines = text.split('\\n').map(l => l.trim()).filter(l => l.length > 5 && !l.startsWith('₹'));
        const candTitle = lines[0] || '';
        const score = matchScore(candTitle);
        if (score < 0.42) continue;

        const prices = (text.match(/₹\\s?[\\d,]{2,9}/g) || []).map(parsePrice).filter(Boolean);
        if (!prices.length) continue;
        const currPrice = Math.min(...prices);
        const maxMrp = Math.max(...prices);

        // Sanity filter: ignore cheap parts (< 40% of reference price) or inflated bundles (> 220%)
        if (REF_PRICE && (currPrice < REF_PRICE * 0.40 || currPrice > REF_PRICE * 2.2)) continue;

        const linkEl = card.tagName === 'A' ? card : card.querySelector('a[href]');
        const href = linkEl ? new URL(linkEl.getAttribute('href'), window.location.origin).href : window.location.href;

        if (!bestMatch || score > bestMatch.score || (score === bestMatch.score && currPrice < bestMatch.price)) {
          bestMatch = {
            score,
            price: currPrice,
            mrp: maxMrp > currPrice ? maxMrp : Math.round(currPrice * 1.15),
            url: href
          };
        }
      }
      if (bestMatch) break;
    }
    return bestMatch;
  }

  let tries = 0;
  const iv = setInterval(() => {
    tries++;
    const found = scanCards();
    if (found || tries >= 10) {
      clearInterval(iv);
      window.ReactNativeWebView.postMessage(JSON.stringify({
        kind: 'search',
        store_name: STORE_NAME,
        store_code: STORE_CODE,
        found: found
      }));
    }
  }, 450);
})();
true;
`;
}

export const MultiStoreScanner: React.FC<Props> = ({
  scanUrl,
  onProgress,
  onComplete,
  onError,
}) => {
  const [phase, setPhase] = useState<'idle' | 'primary' | 'stores'>('idle');
  const [currentUrl, setCurrentUrl] = useState<string | null>(null);
  const [currentJS, setCurrentJS] = useState<string>('');
  const primaryRef = useRef<any>(null);
  const queueRef = useRef<typeof ALL_STORES>([]);
  const resultsRef = useRef<StoreSnapshot[]>([]);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearTimer = () => {
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  };

  useEffect(() => {
    clearTimer();
    if (!scanUrl) {
      setPhase('idle');
      setCurrentUrl(null);
      return;
    }

    const normalized = scanUrl.trim().startsWith('http') ? scanUrl.trim() : `https://${scanUrl.trim()}`;
    primaryRef.current = null;
    resultsRef.current = [];
    onProgress?.('Extracting product details & HD image...');
    setPhase('primary');
    setCurrentJS(PRIMARY_EXTRACTOR_JS);
    setCurrentUrl(normalized);

    timerRef.current = setTimeout(() => {
      onError('Store took too long to respond. Please check your connection and try again.');
      setPhase('idle');
      setCurrentUrl(null);
    }, 12000);

    return clearTimer;
  }, [scanUrl]);

  const startNextStore = () => {
    clearTimer();
    const next = queueRef.current.shift();
    if (!next) {
      // All 5 stores finished -> sort lowest in-stock price first, Out of Stock last
      const sorted = [...resultsRef.current].sort((a, b) => {
        if (a.in_stock !== b.in_stock) return a.in_stock ? -1 : 1;
        return (a.current_price ?? 1e12) - (b.current_price ?? 1e12);
      });
      const best = sorted.find((s) => s.in_stock && s.current_price);
      const p = primaryRef.current;

      setPhase('idle');
      setCurrentUrl(null);
      onComplete({
        title: p.title,
        image_url: p.image_url,
        source_url: p.url,
        lowest_price: best?.current_price ?? p.price,
        original_mrp: best?.original_mrp ?? p.mrp,
        best_store: best?.store_name ?? p.store_name,
        stores: sorted,
      });
      return;
    }

    const doneCount = 5 - queueRef.current.length;
    onProgress?.(`Checking live price on ${next.name} (${doneCount}/5)...`);

    const shortQuery = primaryRef.current.title.split(' ').slice(0, 6).join(' ');
    setPhase('stores');
    setCurrentJS(buildStoreSearchJS(next.name, next.code, primaryRef.current.title, primaryRef.current.price));
    setCurrentUrl(next.searchUrl(shortQuery));

    // Per-store 6s safety cap -> if store doesn't match, mark Out of Stock and move on
    timerRef.current = setTimeout(() => {
      resultsRef.current.push({
        store_name: next.name,
        store_code: next.code,
        store_url: null,
        current_price: null,
        original_mrp: primaryRef.current?.mrp ?? null,
        discount_pct: 0,
        in_stock: false,
        stock_note: 'Out of Stock',
      });
      startNextStore();
    }, 6000);
  };

  const handleMessage = (event: WebViewMessageEvent) => {
    clearTimer();
    try {
      const msg = JSON.parse(event.nativeEvent.data);

      if (msg.kind === 'primary') {
        if (!msg.ok || !msg.data?.title) {
          setPhase('idle');
          setCurrentUrl(null);
          onError('Could not detect a product on this page. Make sure you pasted a direct product link.');
          return;
        }
        const d = msg.data;
        primaryRef.current = d;

        const mrp = d.mrp || d.price;
        const disc = d.price && mrp && mrp > d.price ? Math.round(((mrp - d.price) / mrp) * 100) : 0;

        resultsRef.current = [
          {
            store_name: d.store_name,
            store_code: d.store_code,
            store_url: d.url,
            current_price: d.price,
            original_mrp: mrp,
            discount_pct: disc,
            in_stock: d.in_stock,
            stock_note: d.in_stock ? 'Verified link' : 'Out of Stock',
          },
        ];

        // Queue the remaining 4 Indian stores
        queueRef.current = ALL_STORES.filter((s) => s.name !== d.store_name);
        startNextStore();
      } else if (msg.kind === 'search') {
        const f = msg.found;
        if (f && f.price) {
          const disc = f.mrp > f.price ? Math.round(((f.mrp - f.price) / f.mrp) * 100) : 0;
          resultsRef.current.push({
            store_name: msg.store_name,
            store_code: msg.store_code,
            store_url: f.url,
            current_price: f.price,
            original_mrp: f.mrp,
            discount_pct: disc,
            in_stock: true,
            stock_note: 'Live match',
          });
        } else {
          resultsRef.current.push({
            store_name: msg.store_name,
            store_code: msg.store_code,
            store_url: null,
            current_price: null,
            original_mrp: primaryRef.current?.mrp ?? null,
            discount_pct: 0,
            in_stock: false,
            stock_note: 'Out of Stock',
          });
        }
        startNextStore();
      }
    } catch {
      if (phase === 'stores') startNextStore();
      else onError('Failed to parse product details.');
    }
  };

  if (!currentUrl || phase === 'idle') return null;

  return (
    <View style={styles.hidden} pointerEvents="none">
      <WebView
        key={`${phase}-${currentUrl}`}
        source={{ uri: currentUrl }}
        userAgent={MOBILE_UA}
        javaScriptEnabled
        domStorageEnabled
        sharedCookiesEnabled
        injectedJavaScript={currentJS}
        onMessage={handleMessage}
        onShouldStartLoadWithRequest={(req) =>
          req.url.startsWith('http://') || req.url.startsWith('https://')
        }
        onError={() => {
          if (phase === 'stores') startNextStore();
          else {
            clearTimer();
            setPhase('idle');
            setCurrentUrl(null);
            onError('Could not load product link. Check your internet connection.');
          }
        }}
      />
    </View>
  );
};

const styles = StyleSheet.create({
  hidden: {
    position: 'absolute',
    width: 1,
    height: 1,
    opacity: 0.01,
    left: -999,
    top: -999,
  },
});