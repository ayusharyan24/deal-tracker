import os, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import asyncio
from contextlib import asynccontextmanager
import os
import sys
from pathlib import Path
from typing import Optional
from dotenv import load_dotenv
from fastapi import FastAPI, HTTPException
from scraper import extract_product_details
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel
from supabase import create_client, Client
import httpx
# Allow backend to import from the sibling 'ai' folder
ROOT_DIR = Path(__file__).resolve().parent.parent
if str(ROOT_DIR) not in sys.path:
    sys.path.append(str(ROOT_DIR))

from backend.ai.advisor import generate_category_advice, sync_ai_sale_intelligence
load_dotenv()

url = os.getenv("SUPABASE_URL")
key = os.getenv("SUPABASE_KEY")
supabase: Client = create_client(url, key)

async def ai_background_loop():
    while True:
        try:
            sync_ai_sale_intelligence(supabase)
        except Exception as e:
            print("AI sync error:", e)
        await asyncio.sleep(1800)  # Re-analyze every 30 minutes

@asynccontextmanager
async def lifespan(app: FastAPI):
    task = asyncio.create_task(ai_background_loop())
    yield
    task.cancel()

app = FastAPI(lifespan=lifespan)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)


def detect_platform(product_url: str) -> str:
    u = product_url.lower()
    if "amazon" in u or "amzn" in u:
        return "Amazon"
    if "flipkart" in u or "fkrt" in u:
        return "Flipkart"
    if "myntra" in u:
        return "Myntra"
    if "meesho" in u:
        return "Meesho"
    if "ajio" in u:
        return "Ajio"
    if "croma" in u:
        return "Croma"
    return "Store"


class ProductCreate(BaseModel):
    url: str
    category: str = "Electronics"
    subcategory: str = "General"
    name: Optional[str] = None
    current_price: Optional[float] = None
    platform: Optional[str] = None
    user_id: Optional[str] = None


class UserLogin(BaseModel):
    name: str
    phone: str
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

    # Auto-fetch name & price from the pasted link if not provided
    if not name or not price:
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
            detail="Store blocked auto-read (CAPTCHA/bot protection). Try another link.",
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
    products = supabase.table("products").select("*").execute().data
    return generate_category_advice(category, seasons, products)
class TokenPayload(BaseModel):
    token: str


@app.post("/register-token")
async def register_token(payload: TokenPayload):
    """Saves the phone's Expo Push Token so the backend can send alerts anytime."""
    supabase.table("device_tokens").upsert(
        {"token": payload.token}, on_conflict="token"
    ).execute()
    return {"status": "registered"}


async def send_push_notification(title: str, body: str):
    """Sends a remote push notification to all registered phones via Expo."""
    res = supabase.table("device_tokens").select("token").execute()
    tokens = [row["token"] for row in (res.data or []) if row.get("token")]
    if not tokens:
        return

    messages = [
        {"to": t, "sound": "default", "title": title, "body": body}
        for t in tokens
    ]

    async with httpx.AsyncClient(timeout=10.0) as client:
        await client.post(
            "https://exp.host/--/api/v2/push/send",
            json=messages,
            headers={"Accept": "application/json", "Content-Type": "application/json"},
        )
async def check_all_prices() -> dict:
    """Scrapes all tracked products, updates changed prices, and logs price_history."""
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
                }).execute()@app.get("/products")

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


async def price_monitor_loop():
    """Runs automatically every 30 minutes in the background."""
    while True:
        await asyncio.sleep(1800)  # 30 minutes
        print("[Auto-Check] Running scheduled price scan...")
        summary = await check_all_prices()
        print(f"[Auto-Check] Done: {summary}")


@app.on_event("startup")
async def start_price_monitor():
    asyncio.create_task(price_monitor_loop())


@app.post("/products/check-prices")
async def trigger_price_check():
    """Manual trigger so the mobile app can run a live price scan on demand."""
    return await check_all_prices()