import os
from dotenv import load_dotenv
from fastapi import FastAPI
from pydantic import BaseModel
from supabase import create_client, Client

load_dotenv()

url = os.getenv("SUPABASE_URL")
key = os.getenv("SUPABASE_KEY")
supabase: Client = create_client(url, key)

app = FastAPI()

# This is the "order form" template for a new product
class Product(BaseModel):
    name: str
    url: str
    current_price: float
    target_price: float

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