import os
from dotenv import load_dotenv
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel
from supabase import create_client, Client

load_dotenv()

url = os.getenv("SUPABASE_URL")
key = os.getenv("SUPABASE_KEY")
supabase: Client = create_client(url, key)

app = FastAPI()

# Allow the mobile app to connect
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)

class Product(BaseModel):
    name: str
    platform: str = "Store"
    url: str
    original_price: float
    current_price: float

@app.get("/")
async def home():
    return {
        "message": "Deal Tracker backend is alive!",
        "supabase_connected": bool(url and key)
    }

@app.get("/products")
async def get_products():
    response = supabase.table("products").select("*").execute()
    return response.data

@app.post("/products")
async def add_product(product: Product):
    response = supabase.table("products").insert(product.model_dump()).execute()
    return response.data