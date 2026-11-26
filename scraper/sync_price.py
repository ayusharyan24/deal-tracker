import asyncio
import os
import re
import httpx
from bs4 import BeautifulSoup
from dotenv import load_dotenv
from supabase import create_client, Client

# Load your secret Supabase keys from the backend/.env file
load_dotenv("backend/.env")

url = os.getenv("SUPABASE_URL")
key = os.getenv("SUPABASE_KEY")
supabase: Client = create_client(url, key)

async def scrape_and_save(product_url: str, target_price: float):
    async with httpx.AsyncClient() as client:
        response = await client.get(product_url)
        soup = BeautifulSoup(response.text, "html.parser")

        title = soup.find("h1").text.strip()
        raw_price = soup.find("p", class_="price_color").text.strip()

        # Strip currency symbols (like £) so only the number remains
        clean_price = float(re.sub(r"[^\d.]", "", raw_price))

        # Save the scraped product into your Supabase 'products' table
        data = {
            "name": title,
            "url": product_url,
            "current_price": clean_price,
            "target_price": target_price,
        }
        supabase.table("products").insert(data).execute()

        print(f"Saved to Supabase: {title} at {clean_price}")
        if clean_price <= target_price:
            print("DEAL ALERT! Current price is at or below your target price!")

test_url = "https://books.toscrape.com/catalogue/a-light-in-the-attic_1000/index.html"
asyncio.run(scrape_and_save(test_url, target_price=55.0))