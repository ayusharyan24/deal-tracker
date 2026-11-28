import asyncio
import os
import sys
from contextlib import asynccontextmanager
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import List, Optional

import httpx
from dotenv import load_dotenv
from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel
from supabase import Client, create_client

# Allow backend to import local modules and sibling 'ai' folder
CURRENT_DIR = Path(__file__).resolve().parent
ROOT_DIR = CURRENT_DIR.parent
for p in (str(CURRENT_DIR), str(ROOT_DIR)):
    if p not in sys.path:
        sys.path.insert(0, p)

from ai.advisor import generate_category_advice, sync_ai_sale_intelligence

try:
    from scraper import extract_product_details
except Exception:
    extract_product_details = None

load_dotenv()

SUPABASE_URL = os.getenv("SUPABASE_URL")
SUPABASE_KEY = os.getenv("SUPABASE_KEY")
supabase: Client = create_client(SUPABASE_URL, SUPABASE_KEY)


async def ai_background_loop():
    while True:
        try:
            sync_ai_sale_intelligence(supabase)
        except Exception as e:
            print("AI sync error:", e)
        await asyncio.sleep(1800)


@asynccontextmanager
async def lifespan(app: FastAPI):
    task = asyncio.create_task(ai_background_loop())
    yield
    task.cancel()


app = FastAPI(title="Deal Tracker Live Radar API", lifespan=lifespan)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------

def detect_platform(product_url: str) -> str:
    u = product_url.lower()
    if "amazon" in u or "amzn" in u:
        return "Amazon IN"
    if "flipkart" in u or "fkrt" in u:
        return "Flipkart"
    if "myntra" in u:
        return "Myntra"
    if "croma" in u:
        return "Croma"
    if "reliancedigital" in u:
        return "Reliance Digital"
    if "meesho" in u:
        return "Meesho"
    if "ajio" in u:
        return "Ajio"
    return "Store"


async def send_push_notification(title: str, body: str, extra_tokens: Optional[List[str]] = None):
    """Sends a remote push notification to registered phones via Expo."""
    res = supabase.table("device_tokens").select("token").execute()
    tokens = {row["token"] for row in (res.data or []) if row.get("token")}
    if extra_tokens:
        tokens.update(t for t in extra_tokens if t)

    valid_tokens = [t for t in tokens if t.startswith("ExponentPushToken")]
    if not valid_tokens:
        return

    messages = [
        {"to": t, "sound": "default", "title": title, "body": body}
        for t in valid_tokens
    ]

    async with httpx.AsyncClient(timeout=10.0) as client:
        await client.post(
            "https://exp.host/--/api/v2/push/send",
            json=messages,
            headers={"Accept": "application/json", "Content-Type": "application/json"},
        )


# ---------------------------------------------------------------------------
# Request Models
# ---------------------------------------------------------------------------

class UserLogin(BaseModel):
    name: str
    phone: str


class TokenPayload(BaseModel):
    token: str


class ProductCreate(BaseModel):
    url: str
    category: str = "Electronics"
    subcategory: str = "General"
    name: Optional[str] = None
    current_price: Optional[float] = None
    platform: Optional[str] = None
    user_id: Optional[str] = None


class StorePayload(BaseModel):
    store_name: str
    store_code: str
    store_url: Optional[str] = None
    current_price: Optional[float] = None
    original_mrp: Optional[float] = None
    discount_pct: int = 0
    in_stock: bool = False
    stock_note: str = ""


class SaveTrackedProductRequest(BaseModel):
    user_id: str
    expo_push_token: Optional[str] = None
    title: str
    subtitle: str = ""
    category: str = "Electronics"
    image_url: Optional[str] = None
    source_url: str
    target_price: Optional[float] = None
    lowest_price: Optional[float] = None
    original_mrp: Optional[float] = None
    best_store: str
    stores: List[StorePayload]


class UpdateTrackedProductRequest(BaseModel):
    alert_enabled: Optional[bool] = None
    is_archived: Optional[bool] = None
    target_price: Optional[float] = None


class PriceReportRequest(BaseModel):
    listing_id: str
    product_id: str
    store_name: str
    store_code: str
    new_price: Optional[float] = None
    in_stock: bool = True


# ---------------------------------------------------------------------------
# Health, Auth & Push Token Routes
# ---------------------------------------------------------------------------

@app.get("/")
async def root():
    return {"status": "ok", "service": "Deal Tracker Live Radar API"}


@app.post("/users/login")
async def login_or_register_user(payload: UserLogin):
    """Creates a new user or returns the existing user by phone number."""
    clean_phone = payload.phone.strip()
    clean_name = payload.name.strip()

    existing = supabase.table("users").select("*").eq("phone", clean_phone).execute()
    if existing.data:
        user = existing.data[0]
        if user["name"] != clean_name:
            supabase.table("users").update({"name": clean_name}).eq("id", user["id"]).execute()
            user["name"] = clean_name
        return user

    created = supabase.table("users").insert({
        "name": clean_name,
        "phone": clean_phone,
    }).execute()
    return created.data[0]


@app.post("/register-token")
async def register_token(payload: TokenPayload):
    """Saves the phone's Expo Push Token so the backend can send alerts anytime."""
    supabase.table("device_tokens").upsert(
        {"token": payload.token}, on_conflict="token"
    ).execute()
    return {"status": "registered"}


# ---------------------------------------------------------------------------
# NEW Zero-Limit Multi-Store Radar & Crowdsourced Sync Routes
# ---------------------------------------------------------------------------

@app.post("/api/track-product")
async def save_tracked_product(req: SaveTrackedProductRequest):
    """Saves a product extracted directly on the user's phone (zero cloud scraping, zero 503)."""
    if req.expo_push_token:
        try:
            supabase.table("device_tokens").upsert(
                {"token": req.expo_push_token}, on_conflict="token"
            ).execute()
        except Exception:
            pass

    product_row = {
        "user_id": str(req.user_id),
        "title": (req.title or "Tracked Product")[:120],
        "subtitle": (req.subtitle or "")[:120],
        "category": req.category or "Electronics",
        "image_url": req.image_url,
        "source_url": req.source_url,
        "target_price": req.target_price,
        "lowest_price": req.lowest_price,
        "original_mrp": req.original_mrp,
        "best_store": req.best_store or "Store",
        "badge_tag": "ALL-TIME LOW" if req.lowest_price else "TRACKING",
    }

    try:
        created = supabase.table("tracked_products").insert(product_row).execute()
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Supabase tracked_products error: {str(e)}")

    if not created.data:
        raise HTTPException(status_code=500, detail="Supabase returned empty row for tracked_products.")

    product = created.data[0]
    product_id = product["id"]

    saved_stores = []
    for s in req.stores:
        try:
            listing_res = supabase.table("store_listings").insert({
                "product_id": product_id,
                **s.model_dump(),
            }).execute()
            if listing_res.data:
                saved_stores.append(listing_res.data[0])
        except Exception as e:
            print("store_listings insert warning:", e)

        try:
            supabase.table("tracked_price_history").insert({
                "product_id": product_id,
                "store_name": s.store_name,
                "store_code": s.store_code,
                "old_price": s.original_mrp,
                "new_price": s.current_price,
                "in_stock": s.in_stock,
                "event_note": (
                    f"Tracking started on {s.store_name}"
                    if s.in_stock
                    else f"{s.store_name} initially Out of Stock"
                ),
            }).execute()
        except Exception as e:
            print("tracked_price_history insert warning:", e)

    return {"product": product, "stores": saved_stores}

@app.get("/api/tracked-products")
async def get_tracked_products(
    user_id: Optional[str] = None,
    include_archived: bool = False,
):
    """Returns tracked products with all 5 live store listings and full price history."""
    query = (
        supabase.table("tracked_products")
        .select("*, store_listings(*), tracked_price_history(*)")
        .order("created_at", desc=True)
    )
    if user_id:
        query = query.eq("user_id", user_id)
    if not include_archived:
        query = query.eq("is_archived", False)

    res = query.execute()
    return {"items": res.data or []}


@app.patch("/api/tracked-products/{product_id}")
async def update_tracked_product(product_id: str, payload: UpdateTrackedProductRequest):
    updates = {k: v for k, v in payload.model_dump().items() if v is not None}
    if not updates:
        raise HTTPException(status_code=400, detail="No fields provided to update.")
    updates["updated_at"] = datetime.now(timezone.utc).isoformat()
    res = supabase.table("tracked_products").update(updates).eq("id", product_id).execute()
    return res.data[0] if res.data else {"updated": True}


@app.delete("/api/tracked-products/{product_id}")
async def delete_tracked_product(product_id: str):
    supabase.table("tracked_products").delete().eq("id", product_id).execute()
    return {"deleted": True, "product_id": product_id}


@app.patch("/api/store-listings/{listing_id}/notify")
async def toggle_restock_notify(listing_id: str, notify: bool = True):
    res = (
        supabase.table("store_listings")
        .update({"notify_restock": notify})
        .eq("id", listing_id)
        .execute()
    )
    return res.data[0] if res.data else {"listing_id": listing_id, "notify_restock": notify}


@app.get("/api/sync/next-job")
async def get_next_stale_job():
    """Hands 1 stale store URL (>30m old) to an active user's phone for free distributed checking."""
    cutoff = (datetime.now(timezone.utc) - timedelta(minutes=30)).isoformat()
    res = (
        supabase.table("store_listings")
        .select("id, product_id, store_name, store_code, store_url")
        .not_.is_("store_url", "null")
        .lt("last_checked_at", cutoff)
        .order("last_checked_at", desc=False)
        .limit(1)
        .execute()
    )
    return {"job": res.data[0] if res.data else None}


@app.post("/api/sync/report")
async def report_live_price(req: PriceReportRequest):
    """Receives live price from any user's phone, logs fluctuations, and sends Push Alerts."""
    existing = supabase.table("store_listings").select("*").eq("id", req.listing_id).limit(1).execute()
    if not existing.data:
        return {"updated": False}

    prev = existing.data[0]
    old_price = prev.get("current_price")
    was_in_stock = prev.get("in_stock", False)
    now_iso = datetime.now(timezone.utc).isoformat()

    # Always stamp last_checked_at so other phones don't re-check it for 30 minutes
    supabase.table("store_listings").update({
        "current_price": req.new_price if req.in_stock else None,
        "in_stock": req.in_stock,
        "last_checked_at": now_iso,
    }).eq("id", req.listing_id).execute()

    # Log to tracked_price_history ONLY if price or stock status actually changed
    changed = (req.in_stock != was_in_stock) or (req.in_stock and req.new_price != old_price)
    if not changed:
        return {"updated": True, "fluctuation": False}

    if not req.in_stock:
        note = f"{req.store_name} marked Out of Stock"
    elif not was_in_stock and req.in_stock and req.new_price:
        note = f"Back in Stock on {req.store_name} at ₹{int(req.new_price):,}"
    elif old_price and req.new_price and req.new_price < old_price:
        note = f"{req.store_name} dropped ₹{int(old_price):,} → ₹{int(req.new_price):,}"
    else:
        note = f"{req.store_name} changed ₹{int(old_price or 0):,} → ₹{int(req.new_price or 0):,}"

    supabase.table("tracked_price_history").insert({
        "product_id": req.product_id,
        "store_name": req.store_name,
        "store_code": req.store_code,
        "old_price": old_price,
        "new_price": req.new_price,
        "in_stock": req.in_stock,
        "event_note": note,
    }).execute()

    # Recalculate best store & fire Push Alert on price drop or restock
    if req.in_stock and req.new_price:
        prod_res = supabase.table("tracked_products").select("title, lowest_price, alert_enabled").eq("id", req.product_id).limit(1).execute()
        if prod_res.data:
            p = prod_res.data[0]
            if not p.get("lowest_price") or req.new_price < p["lowest_price"]:
                supabase.table("tracked_products").update({
                    "lowest_price": req.new_price,
                    "best_store": req.store_name,
                    "updated_at": now_iso,
                }).eq("id", req.product_id).execute()

            is_drop = old_price is not None and req.new_price < old_price
            is_restock = not was_in_stock and req.in_stock
            if p.get("alert_enabled", True) and (is_drop or is_restock):
                await send_push_notification(f"🔥 {p['title'][:45]}", note)

    return {"updated": True, "fluctuation": True, "note": note}


# ---------------------------------------------------------------------------
# Existing AI Advisory & Legacy Product Routes (Preserved for Compatibility)
# ---------------------------------------------------------------------------

@app.get("/seasons")
async def get_sale_seasons():
    res = supabase.table("sale_seasons").select("*").order("is_active", desc=True).execute()
    return res.data


@app.post("/ai/sync")
async def trigger_ai_sync():
    return sync_ai_sale_intelligence(supabase)


@app.get("/advisory/{category}")
async def get_advisory(category: str):
    seasons = supabase.table("sale_seasons").select("*").execute().data
    products = supabase.table("tracked_products").select("*").execute().data
    return generate_category_advice(category, seasons, products)


@app.get("/products")
async def get_products(
    user_id: Optional[str] = None,
    category: Optional[str] = None,
    subcategory: Optional[str] = None,
    discounted_only: bool = False,
):
    query = supabase.table("products").select("*").order("id", desc=True)

    if user_id:
        query = query.eq("user_id", user_id)
    if category:
        query = query.eq("category", category)
    if subcategory:
        query = query.eq("subcategory", subcategory)

    data = query.execute().data

    if discounted_only:
        data = [
            p for p in data
            if (p.get("current_price") or 0) < (p.get("original_price") or 0)
        ]

    return data


@app.post("/products")
async def add_product(product: ProductCreate):
    detected_platform = product.platform or detect_platform(product.url)
    name = product.name
    price = product.current_price

    if (not name or not price) and extract_product_details:
        try:
            scraped = await extract_product_details(product.url)
            name = name or scraped.get("name")
            price = price or scraped.get("price")
        except Exception as e:
            raise HTTPException(
                status_code=422,
                detail=f"Could not read product page automatically: {str(e)}",
            )

    if not name or not price:
        raise HTTPException(
            status_code=422,
            detail="Please use the updated Deal Tracker app to extract live prices directly on-device.",
        )

    payload = {
        "name": name,
        "url": product.url,
        "platform": detected_platform,
        "category": product.category,
        "subcategory": product.subcategory,
        "original_price": price,
        "current_price": price,
        "last_notified_price": price,
        "is_tracked": True,
    }

    res = supabase.table("products").insert(payload).execute()
    saved = res.data[0]

    supabase.table("price_history").insert({
        "product_id": saved["id"],
        "price": price,
    }).execute()

    return saved


@app.post("/products/{product_id}/ack-notification")
async def ack_notification(product_id: int, price: float):
    """Marks the latest price as notified so the phone never spams duplicate alerts."""
    supabase.table("products").update(
        {"last_notified_price": price}
    ).eq("id", product_id).execute()
    return {"status": "acknowledged", "product_id": product_id, "price": price}


async def check_all_prices() -> dict:
    """Legacy check route kept safe so it never crashes if scraper is unavailable."""
    if not extract_product_details:
        return {"checked": 0, "updated": 0, "drops": 0}

    res = supabase.table("products").select("*").eq("is_tracked", True).execute()
    products = res.data or []

    checked = 0
    updated = 0
    drops = 0

    for item in products:
        checked += 1
        try:
            scraped = await extract_product_details(item["url"])
            new_price = scraped.get("price")
            old_price = item.get("current_price")

            if new_price and new_price != old_price:
                supabase.table("products").update({
                    "current_price": new_price
                }).eq("id", item["id"]).execute()

                supabase.table("price_history").insert({
                    "product_id": item["id"],
                    "price": new_price,
                }).execute()

                updated += 1
                if old_price and new_price < old_price:
                    drops += 1
                    await send_push_notification(
                        "🔥 Price Drop Alert!",
                        f"{item.get('name', 'Tracked item')} dropped from ₹{old_price} to ₹{new_price}!",
                    )
        except Exception as e:
            print(f"[Auto-Check] Skipped '{item.get('name')}': {e}")

        await asyncio.sleep(2)

    return {"checked": checked, "updated": updated, "drops": drops}


@app.post("/products/check-prices")
async def trigger_price_check():
    """Manual trigger so the mobile app can run a live price scan on demand."""
    return await check_all_prices()