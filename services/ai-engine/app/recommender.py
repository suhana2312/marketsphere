from __future__ import annotations

from collections import Counter
from typing import Any

# Synthetic catalog matching seeded MarketSphere products
CATALOG: list[dict[str, Any]] = [
    {
        "id": "50000000-0000-4000-8000-000000000001",
        "slug": "aero-anc-studio-headphones",
        "title": "Aero ANC Studio Headphones",
        "brand": "ApexAudio",
        "categorySlug": "audio",
        "minPriceCents": 24900,
        "ratingAvg": 4.8,
        "reviewCount": 128,
        "imageUrl": "https://images.unsplash.com/photo-1505740420928-5e560c06d30e?w=800&q=80",
    },
    {
        "id": "50000000-0000-4000-8000-000000000002",
        "slug": "keycraft-75-mechanical-keyboard",
        "title": "KeyCraft 75% Mechanical Keyboard",
        "brand": "ApexGear",
        "categorySlug": "workspace",
        "minPriceCents": 16900,
        "ratingAvg": 4.9,
        "reviewCount": 84,
        "imageUrl": "https://images.unsplash.com/photo-1587829741301-dc798b83add3?w=800&q=80",
    },
    {
        "id": "50000000-0000-4000-8000-000000000003",
        "slug": "pulse-reference-speaker-limited",
        "title": "Pulse Reference Speaker (Last Unit Edition)",
        "brand": "ApexAudio",
        "categorySlug": "audio",
        "minPriceCents": 19900,
        "ratingAvg": 4.9,
        "reviewCount": 19,
        "imageUrl": "https://images.unsplash.com/photo-1545454675-3531b543be5d?w=800&q=80",
    },
    {
        "id": "50000000-0000-4000-8000-000000000004",
        "slug": "solis-architectural-desk-lamp",
        "title": "Solis Architectural Desk Lamp",
        "brand": "NordicHome",
        "categorySlug": "home-living",
        "minPriceCents": 12900,
        "ratingAvg": 4.7,
        "reviewCount": 47,
        "imageUrl": "https://images.unsplash.com/photo-1507473885765-e6ed057f782c?w=800&q=80",
    },
    {
        "id": "50000000-0000-4000-8000-000000000005",
        "slug": "fjord-gooseneck-electric-kettle",
        "title": "Fjord Gooseneck Electric Kettle",
        "brand": "NordicHome",
        "categorySlug": "home-living",
        "minPriceCents": 11500,
        "ratingAvg": 4.8,
        "reviewCount": 91,
        "imageUrl": "https://images.unsplash.com/photo-1514432324607-a09d9b4aefdd?w=800&q=80",
    },
    {
        "id": "50000000-0000-4000-8000-000000000006",
        "slug": "merino-felt-desk-mat-large",
        "title": "Merino Felt Desk Mat (Large)",
        "brand": "NordicHome",
        "categorySlug": "workspace",
        "minPriceCents": 5900,
        "ratingAvg": 4.5,
        "reviewCount": 53,
        "imageUrl": "https://images.unsplash.com/photo-1593642632559-0c6d3fc62b89?w=800&q=80",
    },
    {
        "id": "50000000-0000-4000-8000-000000000007",
        "slug": "stratos-gps-fitness-watch",
        "title": "Stratos GPS Fitness Watch",
        "brand": "ApexFit",
        "categorySlug": "fitness",
        "minPriceCents": 31900,
        "ratingAvg": 4.6,
        "reviewCount": 62,
        "imageUrl": "https://images.unsplash.com/photo-1523275335684-37898b6baf30?w=800&q=80",
    },
    {
        "id": "50000000-0000-4000-8000-000000000008",
        "slug": "atelier-solid-oak-standing-desk",
        "title": "Atelier Solid Oak Standing Desk",
        "brand": "NordicHome",
        "categorySlug": "workspace",
        "minPriceCents": 74900,
        "ratingAvg": 4.9,
        "reviewCount": 34,
        "imageUrl": "https://images.unsplash.com/photo-1518455027359-f3f8164ba6bd?w=800&q=80",
    },
    {
        "id": "50000000-0000-4000-8000-000000000009",
        "slug": "nova-thunderbolt-4-pro-dock",
        "title": "Nova Thunderbolt 4 Pro Dock",
        "brand": "ApexGear",
        "categorySlug": "electronics",
        "minPriceCents": 21900,
        "ratingAvg": 4.7,
        "reviewCount": 41,
        "imageUrl": "https://images.unsplash.com/photo-1591799264318-7e6ef8ddb7ea?w=800&q=80",
    },
    {
        "id": "50000000-0000-4000-8000-000000000010",
        "slug": "vocalis-dynamic-usb-xlr-mic",
        "title": "Vocalis Dynamic USB/XLR Microphone",
        "brand": "ApexAudio",
        "categorySlug": "audio",
        "minPriceCents": 14900,
        "ratingAvg": 4.8,
        "reviewCount": 73,
        "imageUrl": "https://images.unsplash.com/photo-1590602847861-f357a9332bbc?w=800&q=80",
    },
    {
        "id": "50000000-0000-4000-8000-000000000011",
        "slug": "stoneware-espresso-mug-set",
        "title": "Stoneware Espresso Mug Set (4-Pack)",
        "brand": "NordicHome",
        "categorySlug": "home-living",
        "minPriceCents": 4800,
        "ratingAvg": 4.6,
        "reviewCount": 58,
        "imageUrl": "https://images.unsplash.com/photo-1514228742587-6b1558fcca3d?w=800&q=80",
    },
    {
        "id": "50000000-0000-4000-8000-000000000012",
        "slug": "terra-natural-cork-training-mat",
        "title": "Terra Natural Cork Training Mat",
        "brand": "NordicHome",
        "categorySlug": "fitness",
        "minPriceCents": 8900,
        "ratingAvg": 4.7,
        "reviewCount": 39,
        "imageUrl": "https://images.unsplash.com/photo-1601925260368-ae2f83cf8b7f?w=800&q=80",
    },
]

# Synthetic browsing/purchase history for Assessment 06
SYNTHETIC_INTERACTIONS: dict[str, list[tuple[str, int]]] = {
    "10000000-0000-4000-8000-000000000001": [
        ("audio", 5),
        ("workspace", 3),
    ],
    "10000000-0000-4000-8000-000000000002": [
        ("home-living", 5),
        ("workspace", 2),
    ],
}


def recommend_products(
    user_id: str = "guest",
    category: str | None = None,
    limit: int = 4,
) -> dict[str, Any]:
    """
    Deterministic recommendation & discovery engine with explainable cold-start fallback.
    """
    candidates = [p for p in CATALOG if not category or p["categorySlug"] == category]
    history = SYNTHETIC_INTERACTIONS.get(user_id)

    if not history:
        ranked = sorted(
            candidates,
            key=lambda p: (p["ratingAvg"] * 0.7 + min(p["reviewCount"], 150) / 150 * 0.3),
            reverse=True,
        )[:limit]
        return {
            "strategy": "cold_start_popularity_fallback",
            "user_id": user_id,
            "explainableReason": (
                f"No browsing/purchase history found for '{user_id}'. "
                "Showing highest-rated popular items"
                + (f" in '{category}'." if category else " across MarketSphere.")
            ),
            "items": [
                {**p, "score": round(p["ratingAvg"] / 5.0, 3), "reason": "Top-rated & frequently reviewed"}
                for p in ranked
            ],
        }

    weights = Counter()
    for cat, w in history:
        weights[cat] += w
    top_cat = weights.most_common(1)[0][0]

    scored = []
    for p in candidates:
        affinity = weights.get(p["categorySlug"], 0)
        score = round(min(1.0, affinity * 0.12 + (p["ratingAvg"] / 5.0) * 0.4), 3)
        reason = (
            f"Matches your interest in {p['categorySlug']}"
            if affinity > 0
            else "Popular cross-category discovery pick"
        )
        scored.append({**p, "score": score, "reason": reason})

    scored.sort(key=lambda x: (x["score"], x["reviewCount"]), reverse=True)
    return {
        "strategy": "category_affinity_hybrid",
        "user_id": user_id,
        "explainableReason": f"Personalized using browsing/purchase affinity (top category: {top_cat}).",
        "items": scored[:limit],
    }
