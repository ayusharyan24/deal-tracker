import asyncio
from contextlib import asynccontextmanager
import os
import sys
from pathlib import Path
from typing import Optional
from dotenv import load_dotenv
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel
from supabase import create_client, Client

# Allow backend to import from the sibling 'ai' folder
ROOT_DIR = Path(__file__).resolve().parent.parent
if str(ROOT_DIR) not in sys.path:
    sys.path.append(str(ROOT_DIR))

from ai.advisor import generate_category_advice, sync_ai_sale_intelligence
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
    name: str
    url: str
    current_price: float
    category: str = "Electronics"
    subcategory: str = "General"
    platform: Optional[str] = None


@app.get("/")
async def home():
    return {
        "message": "Deal Tracker Smart Backend is alive!",
        "supabase_connected": bool(url and key),
    }


@app.get("/products")
async def get_products(
    category: Optional[str] = None,
    subcategory: Optional[str] = None,
    discounted_only: bool = False,
):
    query = supabase.table("products").select("*").order("id", desc=True)
    if category and category != "All":
        query = query.eq("category", category)
    if subcategory and subcategory != "All":
        query = query.eq("subcategory", subcategory)

    products = query.execute().data

    if discounted_only:
        products = [
            p for p in products
            if p.get("current_price", 0) < p.get("original_price", 0)
        ]

    return products


@app.post("/products")
async def add_product(product: ProductCreate):
    detected_platform = product.platform or detect_platform(product.url)

    # Lock original_price to the first-seen price when embedded into the app
    payload = {
        "name": product.name,
        "url": product.url,
        "platform": detected_platform,
        "category": product.category,
        "subcategory": product.subcategory,
        "original_price": product.current_price,
        "current_price": product.current_price,
        "last_notified_price": product.current_price,
        "is_tracked": True,
    }

    res = supabase.table("products").insert(payload).execute()
    saved = res.data[0]

    # Record initial price in price_history for future AI tracking
    supabase.table("price_history").insert({
        "product_id": saved["id"],
        "price": product.current_price,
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