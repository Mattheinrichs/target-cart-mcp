#!/usr/bin/env node
import { Server } from "@modelcontextprotocol/server";
import { StdioServerTransport } from "@modelcontextprotocol/server/stdio";
import { withPage } from "./browser.js";
import https from "https";

// ─── Server setup ─────────────────────────────────────────────────────────────
const server = new Server({ name: "target", version: "0.1.0" }, { capabilities: { tools: {} } });

// ─── Tool definitions ─────────────────────────────────────────────────────────
server.setRequestHandler("tools/list", async () => ({
    tools: [
        {
            name: "search_products",
            description: "Search Target products by query with optional filters",
            inputSchema: {
                type: "object",
                properties: {
                    query: { type: "string", description: "Search term" },
                    category: {
                        type: "string",
                        description: "Category filter (e.g., 'electronics', 'clothing')",
                    },
                    min_price: {
                        type: "number",
                        description: "Minimum price filter",
                    },
                    max_price: {
                        type: "number",
                        description: "Maximum price filter",
                    },
                    sort_by: {
                        type: "string",
                        enum: ["relevance", "price_low", "price_high", "newest", "bestselling"],
                        description: "Sort order",
                    },
                    limit: {
                        type: "number",
                        description: "Maximum number of results (default: 10, max: 24)",
                    },
                },
                required: ["query"],
            },
        },
        {
            name: "get_product",
            description: "Get detailed product information including price, description, and availability",
            inputSchema: {
                type: "object",
                properties: {
                    url: {
                        type: "string",
                        description: "Full Target product URL (e.g., https://www.target.com/p/...)",
                    },
                    tcin: {
                        type: "string",
                        description: "Target product TCIN/item ID (alternative to URL)",
                    },
                },
            },
        },
        {
            name: "check_store_availability",
            description: "Check if a product is available for in-store pickup at nearby Target stores",
            inputSchema: {
                type: "object",
                properties: {
                    tcin: { type: "string", description: "Target product TCIN/item ID" },
                    url: {
                        type: "string",
                        description: "Product URL (alternative to TCIN)",
                    },
                    zip_code: {
                        type: "string",
                        description: "ZIP code to find nearby stores",
                    },
                },
            },
        },
        {
            name: "create_share_a_cart_link",
            description: "Build a Shopping Cart Share link for Target from a list of TCINs. Returns a shoppingcartshare.com/shared/cart/XXXXX URL the user can open in their browser with the Shopping Cart Share extension to load items into their Target cart.",
            inputSchema: {
                type: "object",
                properties: {
                    items: {
                        type: "array",
                        description: "Array of items to add to the cart",
                        items: {
                            type: "object",
                            properties: {
                                tcin: { type: "string", description: "Target product TCIN" },
                                title: { type: "string", description: "Product title" },
                                quantity: { type: "number", description: "Quantity (default 1)" },
                                image: { type: "string", description: "Product image URL (optional)" },
                            },
                            required: ["tcin", "title"],
                        },
                    },
                    cart_title: { type: "string", description: "Cart title (optional, default: Grocery List)" },
                },
                required: ["items"],
            },
        },
    ],
}));

// ─── Tool handlers ─────────────────────────────────────────────────────────────
server.setRequestHandler("tools/call", async (request) => {
    const { name, arguments: args } = request.params;
    const a = (args ?? {});
    try {
        switch (name) {
            case "search_products":
                return await handleSearchProducts(a.query, a.category, a.min_price, a.max_price, a.sort_by, Math.min(a.limit ?? 10, 24));
            case "get_product":
                return await handleGetProduct(a.url, a.tcin);
            case "check_store_availability":
                return await handleCheckStoreAvailability(a.tcin, a.url, a.zip_code);
            case "create_share_a_cart_link":
                return await handleCreateShareACartLink(a.items, a.cart_title);
            default:
                return err(`Unknown tool: ${name}`);
        }
    }
    catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        return err(`Tool '${name}' failed: ${msg}`);
    }
});

async function handleCreateShareACartLink(items, cartTitle) {
    if (!items || items.length === 0) {
        return { content: [{ type: 'text', text: 'No items provided.' }] };
    }
    const products = items.map(item => ({
        id: item.tcin,
        title: item.title,
        quantity: item.quantity || 1,
        imageUrl: item.image || '',
    }));
    const body = JSON.stringify({
        title: cartTitle || 'Grocery List',
        retailers: { target: { products } },
    });
    return new Promise((resolve) => {
        const req = https.request({
            hostname: 'us-central1-cs-scs-prod.cloudfunctions.net',
            path: '/app/cart/',
            method: 'POST',
            headers: {
                'Content-Type': 'application/json; charset=utf-8',
                'Content-Length': Buffer.byteLength(body),
                'Origin': 'https://shoppingcartshare.com',
                'Referer': 'https://shoppingcartshare.com/',
                'User-Agent': 'Mozilla/5.0',
            },
        }, (res) => {
            let data = '';
            res.on('data', (c) => data += c);
            res.on('end', () => {
                try {
                    const json = JSON.parse(data);
                    if (json.key) {
                        resolve({ content: [{ type: 'text', text: `https://shoppingcartshare.com/shared/cart/${json.key}` }] });
                    } else if (json.error) {
                        resolve({ content: [{ type: 'text', text: `Shopping Cart Share error: ${json.error}` }] });
                    } else {
                        resolve({ content: [{ type: 'text', text: `Unexpected response: ${data}` }] });
                    }
                } catch (e) {
                    resolve({ content: [{ type: 'text', text: `Failed to parse response: ${data}` }] });
                }
            });
        });
        req.on('error', (e) => resolve({ content: [{ type: 'text', text: `Request failed: ${e.message}` }] }));
        req.write(body);
        req.end();
    });
}

// ─── Handler implementations ───────────────────────────────────────────────────
async function handleSearchProducts(query, category, minPrice, maxPrice, sortBy, limit = 10) {
    return withPage(async (page) => {
        const sortMap = {
            relevance: "relevance",
            price_low: "PriceLow",
            price_high: "PriceHigh",
            newest: "newest",
            bestselling: "bestselling",
        };
        const params = new URLSearchParams({ searchTerm: query });
        if (category)
            params.set("category", category);
        if (sortBy && sortMap[sortBy])
            params.set("sortBy", sortMap[sortBy]);
        await page.goto(`https://www.target.com/s?${params.toString()}`, { waitUntil: "domcontentloaded", timeout: 30000 });
        await page.waitForTimeout(2500);
        // Wait for product grid
        try {
            await page.waitForSelector('[data-test="product-list"], [class*="ProductCard"], [data-test="@web/ProductCard"], [data-test="@web/ProductCard/ProductCardVariantWrapper"]', { timeout: 15000 });
        }
        catch {
            return err("No products found or page failed to load");
        }
        const products = await page.evaluate(({ minPrice, maxPrice, limit }) => {
            const cards = Array.from(document.querySelectorAll('[data-test="@web/ProductCard"], [data-test="@web/ProductCard/ProductCardVariantWrapper"], [data-testid="ProductCard"], article[class*="productCard"]'));
            const results = [];
            for (const card of cards) {
                if (results.length >= limit)
                    break;
                const titleEl = card.querySelector('[data-test="@web/ProductCard/title"]') || card.querySelector('[data-test="product-title"]') ||
                    card.querySelector('a[href*="/p/"]');
                const title = titleEl?.textContent?.trim() ?? "";
                const priceEl = card.querySelector('[data-test="current-price"]') ||
                    card.querySelector('[class*="Price"]');
                const priceText = priceEl?.textContent?.trim() ?? "";
                const priceNum = parseFloat(priceText.replace(/[^0-9.]/g, ""));
                if (minPrice && priceNum < minPrice)
                    continue;
                if (maxPrice && priceNum > maxPrice)
                    continue;
                const linkEl = card.querySelector('a[href*="/p/"]');
                const href = linkEl?.href ?? "";
                const tcinMatch = href.match(/\/-\/A-(\d+)/);
                const tcin = tcinMatch ? tcinMatch[1] : "";
                const imgEl = card.querySelector("img");
                const image = imgEl?.src ?? "";
                const ratingEl = card.querySelector('[class*="rating"], [aria-label*="out of"]');
                const rating = ratingEl?.getAttribute("aria-label") ?? ratingEl?.textContent?.trim() ?? "";
                const reviewEl = card.querySelector('[class*="ratingCount"], [class*="reviews"]');
                const reviews = reviewEl?.textContent?.trim() ?? "";
                if (title) {
                    results.push({ title, price: priceText, url: href, tcin, image, rating, reviews });
                }
            }
            return results;
        }, { minPrice, maxPrice, limit });
        if (products.length === 0) {
            return ok(`No products found for "${query}"`);
        }
        const lines = [`Found ${products.length} products for "${query}":\n`];
        products.forEach((p, i) => {
            lines.push(`${i + 1}. ${p.title}\n` +
                `   Price: ${p.price}\n` +
                `   TCIN: ${p.tcin || "N/A"}\n` +
                `   Rating: ${p.rating || "N/A"} (${p.reviews || "no reviews"})\n` +
                `   URL: ${p.url}\n`);
        });
        return ok(lines.join("\n"));
    });
}

async function handleGetProduct(url, tcin) {
    if (!url && !tcin) {
        return err("Provide either url or tcin");
    }
    return withPage(async (page) => {
        const targetUrl = url ?? `https://www.target.com/p/-/A-${tcin}`;
        await page.goto(targetUrl, {
            waitUntil: "domcontentloaded",
            timeout: 30000,
        });
        await page.waitForTimeout(2000);
        try {
            await page.waitForSelector('[data-test="product-title"], h1[class*="Heading"]', { timeout: 15000 });
        }
        catch {
            return err("Product page failed to load");
        }
        const product = await page.evaluate(() => {
            const title = document.querySelector('[data-test="product-title"]')?.textContent?.trim() ??
                document.querySelector("h1")?.textContent?.trim() ?? "";
            const price = document.querySelector('[data-test="product-price"]')?.textContent?.trim() ??
                document.querySelector('[class*="CurrentPrice"]')?.textContent?.trim() ?? "";
            const description = document.querySelector('[data-test="item-details-description"]')?.textContent?.trim() ??
                document.querySelector('[class*="Description"]')?.textContent?.trim()?.slice(0, 500) ?? "";
            const brand = document.querySelector('[data-test="product-brand"]')?.textContent?.trim() ?? "";
            const rating = document.querySelector('[class*="RatingStars"], [data-test="ratings"]')
                ?.getAttribute("aria-label") ?? "";
            const reviews = document.querySelector('[data-test="rating-count"]')?.textContent?.trim() ?? "";
            const availability = document.querySelector('[data-test="deliveryAvailability"]')?.textContent?.trim() ??
                document.querySelector('[class*="FulfillmentSection"]')?.textContent?.trim()?.slice(0, 200) ?? "";
            const images = Array.from(document.querySelectorAll('[data-test="product-image"] img, [class*="MediaCarousel"] img'))
                .map((img) => img.src)
                .filter((src) => src && !src.includes("data:"))
                .slice(0, 3);
            const urlMatch = window.location.href.match(/\/-\/A-(\d+)/);
            const tcin = urlMatch ? urlMatch[1] : "";
            return { title, price, description, brand, rating, reviews, availability, images, tcin };
        });
        const lines = [
            `**${product.title}**`,
            `Brand: ${product.brand || "N/A"}`,
            `Price: ${product.price || "N/A"}`,
            `TCIN: ${product.tcin || "N/A"}`,
            `Rating: ${product.rating || "N/A"} (${product.reviews || "0 reviews"})`,
            ``,
            `**Description:**`,
            product.description || "N/A",
            ``,
            `**Availability:**`,
            product.availability || "N/A",
            ``,
            `URL: ${page.url()}`,
        ];
        if (product.images.length > 0) {
            lines.push(`\nImages:\n${product.images.join("\n")}`);
        }
        return ok(lines.join("\n"));
    });
}

async function handleCheckStoreAvailability(tcin, url, zipCode) {
    if (!tcin && !url) {
        return err("Provide either tcin or url");
    }
    return withPage(async (page) => {
        const targetUrl = url ?? `https://www.target.com/p/-/A-${tcin}`;
        await page.goto(targetUrl, {
            waitUntil: "domcontentloaded",
            timeout: 30000,
        });
        await page.waitForTimeout(2000);
        // If zip code provided, update location
        if (zipCode) {
            try {
                const locationBtn = await page.$('[data-test="zipCodeButton"], [aria-label*="store"], [class*="storeLocation"]');
                if (locationBtn) {
                    await locationBtn.click();
                    await page.waitForTimeout(1000);
                    const zipInput = await page.waitForSelector('input[placeholder*="ZIP"], input[name="zip"]', { timeout: 5000 });
                    await zipInput.fill(zipCode);
                    await zipInput.press("Enter");
                    await page.waitForTimeout(2000);
                }
            }
            catch {
                // Continue without location update
            }
        }
        // Scrape store availability
        const storeInfo = await page.evaluate(() => {
            const pickupSection = document.querySelector('[data-test="fulfillment-cell-in-store-pickup"], [data-test="pickup-availability"]');
            if (!pickupSection) {
                // Try broader selector
                const allFulfillment = document.querySelector('[class*="FulfillmentSection"], [data-test="fulfillment-section"]');
                return {
                    available: false,
                    details: allFulfillment?.textContent?.trim()?.slice(0, 500) ?? "Unable to determine store availability",
                    stores: [],
                };
            }
            const isAvailable = !pickupSection.textContent?.toLowerCase().includes("not available") &&
                !pickupSection.textContent?.toLowerCase().includes("out of stock");
            const storeEls = Array.from(document.querySelectorAll('[data-test="store-name"], [class*="StoreName"]'));
            const stores = storeEls.map((el) => el.textContent?.trim() ?? "").filter(Boolean).slice(0, 5);
            return {
                available: isAvailable,
                details: pickupSection.textContent?.trim()?.slice(0, 300) ?? "",
                stores,
            };
        });
        const lines = [
            `**In-Store Availability**`,
            `Status: ${storeInfo.available ? "Available for pickup" : "Not available for pickup"}`,
        ];
        if (storeInfo.stores.length > 0) {
            lines.push(`\nNearby stores with stock:`);
            storeInfo.stores.forEach((s) => lines.push(`  - ${s}`));
        }
        if (storeInfo.details) {
            lines.push(`\nDetails: ${storeInfo.details}`);
        }
        return ok(lines.join("\n"));
    });
}

// ─── Helpers ──────────────────────────────────────────────────────────────────
function ok(text) {
    return { content: [{ type: "text", text }] };
}
function err(text) {
    return { content: [{ type: "text", text: `Error: ${text}` }], isError: true };
}

// ─── Start server ─────────────────────────────────────────────────────────────
async function main() {
    const transport = new StdioServerTransport();
    await server.connect(transport);
    process.stderr.write("Target MCP server running on stdio\n");
}
main().catch((e) => {
    process.stderr.write(`Fatal: ${e}\n`);
    process.exit(1);
});
