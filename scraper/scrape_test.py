import asyncio
import httpx
from bs4 import BeautifulSoup

async def fetch_price(url: str):
    async with httpx.AsyncClient() as client:
        response = await client.get(url)
        soup = BeautifulSoup(response.text, "html.parser")

        title = soup.find("h1").text.strip()
        price_text = soup.find("p", class_="price_color").text.strip()

        print(f"Product: {title}")
        print(f"Price:   {price_text}")

test_url = "https://books.toscrape.com/catalogue/a-light-in-the-attic_1000/index.html"
asyncio.run(fetch_price(test_url))
