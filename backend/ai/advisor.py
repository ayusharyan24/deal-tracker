from datetime import datetime


def sync_ai_sale_intelligence(supabase) -> dict:
    """
    Built-in AI Agent:
    1. Checks live product discounts per category.
    2. Checks the current month to auto-activate/deactivate seasonal sales.
    3. Updates avg_discount_percent in Supabase using real-time + historical data.
    """
    current_month = datetime.now().strftime("%B")  # e.g., "November"
    products = supabase.table("products").select("*").execute().data
    seasons = supabase.table("sale_seasons").select("*").execute().data

    # Group real-time discount percentages by category
    live_discounts_by_cat: dict[str, list[float]] = {}
    for p in products:
        orig = p.get("original_price") or 0
        curr = p.get("current_price") or 0
        if orig > 0 and curr < orig:
            discount_pct = ((orig - curr) / orig) * 100
            cat = p.get("category") or "Electronics"
            live_discounts_by_cat.setdefault(cat, []).append(discount_pct)

    updated_count = 0

    for season in seasons:
        cat = season.get("category", "")
        typical_month = season.get("typical_month", "")
        old_avg = season.get("avg_discount_percent", 0)

        # Auto-detect if this sale is active based on current month or steep live drops
        month_matches = current_month.lower() in typical_month.lower()
        live_list = live_discounts_by_cat.get(cat, [])
        live_avg = sum(live_list) / len(live_list) if live_list else None

        is_active = month_matches or (live_avg is not None and live_avg >= 20)

        # Blend historical average (70%) with real-time observed discount (30%)
        new_avg = old_avg
        if live_avg is not None:
            new_avg = round((old_avg * 0.7) + (live_avg * 0.3))

        # Only write to Supabase if something actually changed
        if new_avg != old_avg or is_active != season.get("is_active"):
            supabase.table("sale_seasons").update({
                "avg_discount_percent": new_avg,
                "is_active": is_active,
            }).eq("id", season["id"]).execute()
            updated_count += 1

    return {
        "month_checked": current_month,
        "seasons_updated": updated_count,
        "live_categories_analyzed": list(live_discounts_by_cat.keys()),
    }


def generate_category_advice(category: str, seasons: list[dict], products: list[dict]) -> dict:
    """Combines historical sale seasons + real-time product drops for smart buy advice."""
    cat_seasons = [
        s for s in seasons
        if s.get("category", "").lower() == category.lower()
    ]

    # Check real-time average discount for this category right now
    cat_products = [
        p for p in products
        if (p.get("category") or "").lower() == category.lower()
        and (p.get("original_price") or 0) > 0
        and (p.get("current_price") or 0) < (p.get("original_price") or 0)
    ]
    live_discount = 0
    if cat_products:
        live_discount = round(
            sum(
                ((p["original_price"] - p["current_price"]) / p["original_price"]) * 100
                for p in cat_products
            )
            / len(cat_products)
        )

    if not cat_seasons:
        return {
            "category": category,
            "verdict": "Track & Watch",
            "expected_discount": live_discount or 15,
            "live_discount": live_discount,
            "best_sale": "General Seasonal Sales",
            "typical_month": "Festive Months",
            "advice": f"Tracking live prices for {category}. Current average drop is {live_discount}%.",
            "is_sale_live": live_discount >= 20,
        }

    best_sale = max(cat_seasons, key=lambda s: s.get("avg_discount_percent", 0))
    live_sales = [s for s in cat_seasons if s.get("is_active")]
    hist_avg = round(
        sum(s.get("avg_discount_percent", 0) for s in cat_seasons) / len(cat_seasons)
    )

    if live_sales or live_discount >= best_sale["avg_discount_percent"]:
        active_name = live_sales[0]["name"] if live_sales else "Live Flash Drops"
        active_platform = live_sales[0]["platform"] if live_sales else "Multiple Platforms"
        expected = max(live_discount, live_sales[0]["avg_discount_percent"] if live_sales else 0)
        return {
            "category": category,
            "verdict": "BUY NOW (Sale Live!)",
            "expected_discount": expected,
            "live_discount": live_discount,
            "best_sale": f"{active_name} ({active_platform})",
            "typical_month": live_sales[0]["typical_month"] if live_sales else "Now",
            "advice": (
                f"{active_name} is active on {active_platform}! Real-time drops are averaging "
                f"{live_discount}% (historical peak ~{expected}%). Best time to buy."
            ),
            "is_sale_live": True,
        }

    return {
        "category": category,
        "verdict": "WAIT FOR SALE",
        "expected_discount": best_sale["avg_discount_percent"],
        "live_discount": live_discount,
        "best_sale": f"{best_sale['name']} ({best_sale['platform']})",
        "typical_month": best_sale["typical_month"],
        "advice": (
            f"Live drops are only {live_discount}% right now. Past years show ~{hist_avg}% average "
            f"and up to {best_sale['avg_discount_percent']}% during {best_sale['name']} "
            f"({best_sale['typical_month']})."
        ),
        "is_sale_live": False,
    }