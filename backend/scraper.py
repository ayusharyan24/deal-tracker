import json
import re
import httpx
from bs4 import BeautifulSoup

HEADERS = {
    "User-Agent": (
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
        "AppleWebKit/537.36 (KHTML, like Gecko) "
        "Chrome/128.0.0.0 Safari/537.36"
    ),
    "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,*/*;q=0.8",
    "Accept-Language": "en-IN,en-US;q=0.9,en;q=0.8",
    "Cache-Control": "no-cache",
    "Upgrade-Insecure-Requests": "1",
}


def _clean_url(raw_text: str) -> str:
    """Extracts the actual URL even if the user pasted a full mobile share message."""
    match = re.search(r"https?://\S+", raw_text)
    return match.group(0).strip() if match else raw_text.strip()


def _parse_price(raw) -> float | None:
    if raw is None:
        return None
    cleaned = re.sub(r"[^\d.]", "", str(raw))
    try:
        val = float(cleaned)
        return val if val > 0 else None
    except ValueError:
        return None


def _extract_from_json_ld(soup: BeautifulSoup) -> tuple[str | None, float | None]:
    name, price = None, None
    for script in soup.find_all("script", type="application/ld+json"):
        try:
            data = json.loads(script.string or "")
        except Exception:
            continue

        items = data if isinstance(data, list) else [data]
        for item in items:
            if not isinstance(item, dict):
                continue
            if item.get("@type") == "Product":
                name = name or item.get("name")
                offers = item.get("offers")
                if isinstance(offers, list) and offers:
                    offers = offers[0]
                if isinstance(offers, dict):
                    price = price or _parse_price(offers.get("price") or offers.get("lowPrice"))
    return name, price


def _extract_price_from_raw_html(html: str) -> float | None:
    """Scans embedded JSON blobs and rupee symbols used by Flipkart, Amazon, Myntra, Meesho."""
    patterns = [
        r'"finalPrice"\s*:\s*"?(\d+(?:\.\d+)?)"?',
        r'"sellingPrice"\s*:\s*"?(\d+(?:\.\d+)?)"?',
        r'"priceAmount"\s*:\s*"?(\d+(?:\.\d+)?)"?',
        r'"price"\s*:\s*"?(\d+(?:\.\d+)?)"?',
        r'₹\s?([\d,]+(?:\.\d{1,2})?)',
    ]
    for pat in patterns:
        match = re.search(pat, html)
        if match:
            val = _parse_price(match.group(1))
            if val and val >= 50:  # ignore tiny shipping/rating numbers
                return val
    return None


async def extract_product_details(url: str) -> dict:
    clean_url = _clean_url(url)

    async with httpx.AsyncClient(headers=HEADERS, follow_redirects=True, timeout=15.0) as client:
        res = await client.get(clean_url)
        res.raise_for_status()

    html = res.text
    soup = BeautifulSoup(html, "html.parser")

    # Layer 1: Structured JSON-LD
    name, price = _extract_from_json_ld(soup)

    # Layer 2: Meta tags
    if not name:
        og_title = soup.find("meta", property="og:title")
        if og_title and og_title.get("content"):
            name = og_title["content"].strip()
    if not name and soup.title and soup.title.string:
        name = soup.title.string.strip()

    if not price:
        for prop in ["product:price:amount", "og:price:amount"]:
            meta_price = soup.find("meta", property=prop)
            if meta_price and meta_price.get("content"):
                price = _parse_price(meta_price["content"])
                if price:
                    break

    # Layer 3: CSS selectors
    if not price:
        selectors = [
            ".a-price-whole",
            ".Nx9bqj",
            "._30jeq3",
            ".pdp-price strong",
            "[class*='price']",
        ]
        for sel in selectors:
            el = soup.select_one(sel)
            if el:
                price = _parse_price(el.get_text())
                if price:
                    break

    # Layer 4: Embedded JSON / ₹ regex fallback
    if not price:
        price = _extract_price_from_raw_html(html)

    if name and len(name) > 80:
        name = name[:77].rstrip() + "..."

    return {"name": name, "price": price}