import fs from "node:fs";
import path from "node:path";

const OUTPUT_PATH = path.resolve("eraspace_promo.json");

const DEFAULT_KEYWORDS = [
  "iphone",
  "samsung",
  "xiaomi",
  "tecno",
  "motorola",
  "oppo",
  "vivo",
  "realme",
  "itel",
  "infinix",
  "macbook",
  "ipad",
  "airpods",
  "galaxy watch"
];

const envKeywords = (process.env.CUSTOM_KEYWORDS || "")
  .split(",")
  .map(s => s.trim())
  .filter(Boolean);

const keywords = envKeywords.length ? envKeywords : DEFAULT_KEYWORDS;

const HEADERS = {
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
  "Accept": "application/json, text/plain, */*",
  "Accept-Language": "id-ID,id;q=0.9,en-US;q=0.8,en;q=0.7",
  "Referer": "https://eraspace.com/"
};

function formatRupiah(val) {
  const num = Number(String(val ?? "").replace(/[^0-9]/g, ""));
  if (!num || Number.isNaN(num)) return "";
  return "Rp " + num.toLocaleString("id-ID");
}

function stripHtml(html = "") {
  return String(html)
    .replace(/<[^>]*>/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, " ")
    .trim();
}

function collectProductCandidates(node, out = []) {
  if (!node || typeof node !== "object") return out;
  if (Array.isArray(node)) {
    for (const item of node) collectProductCandidates(item, out);
    return out;
  }

  const name = node.name || node.title || node.product_name || node.productName || "";
  const price =
    node.price ??
    node.special_price ??
    node.final_price ??
    node.selling_price ??
    node.price_range?.minimum_price?.final_price?.value;

  if (typeof name === "string" && name.trim().length > 2 && price !== undefined && price !== null) {
    out.push(node);
  }

  for (const v of Object.values(node)) {
    if (v && typeof v === "object") collectProductCandidates(v, out);
  }
  return out;
}

function normalizeCandidate(item, keyword) {
  const name = stripHtml(item.name || item.title || item.product_name || item.productName || "");
  if (!name) return null;

  const normalRaw =
    item.regular_price ??
    item.normal_price ??
    item.original_price ??
    item.price_range?.minimum_price?.regular_price?.value ??
    item.price ??
    "";

  const promoRaw =
    item.special_price ??
    item.promo_price ??
    item.discount_price ??
    item.final_price ??
    item.selling_price ??
    item.price_range?.minimum_price?.final_price?.value ??
    normalRaw;

  const normalNum = Number(String(normalRaw).replace(/[^0-9]/g, "")) || 0;
  const promoNum = Number(String(promoRaw).replace(/[^0-9]/g, "")) || normalNum;

  const discountLabel =
    item.discount_label ||
    item.discount_percentage ||
    item.promo_label ||
    item.badge ||
    (normalNum > promoNum && promoNum > 0
      ? `Hemat ${formatRupiah(normalNum - promoNum)}`
      : "Harga Katalog");

  const detailParts = [
    stripHtml(item.short_description || item.description || item.subtitle || item.sku || ""),
    item.installment_info || item.cicilan || ""
  ].filter(Boolean);

  const rawUrl = item.url || item.url_key || item.link || item.slug || "";
  let productUrl = `https://eraspace.com/katalog?q=${encodeURIComponent(name)}`;
  if (typeof rawUrl === "string" && rawUrl.trim()) {
    if (rawUrl.startsWith("http")) {
      productUrl = rawUrl.trim();
    } else {
      const cleanPath = rawUrl.replace(/^\/+/, "");
      productUrl = cleanPath.startsWith("produk/")
        ? `https://eraspace.com/${cleanPath}`
        : `https://eraspace.com/produk/${cleanPath}`;
    }
  }

  return {
    typeKey: keyword,
    name,
    normalPrice: formatRupiah(normalNum || promoNum) || "-",
    promoPrice: formatRupiah(promoNum || normalNum) || "-",
    promoInfo: String(discountLabel).trim() || "-",
    detail: detailParts.join(" • ") || `Produk ${keyword.toUpperCase()} di Eraspace`,
    url: productUrl
  };
}

async function fetchKeyword(keyword) {
  const endpoints = [
    `https://eraspace.com/api/v1/catalog/search?q=${encodeURIComponent(keyword)}&limit=15`,
    `https://eraspace.com/api/catalog/products?search=${encodeURIComponent(keyword)}&page=1`,
    `https://eraspace.com/katalog?q=${encodeURIComponent(keyword)}`
  ];

  for (const url of endpoints) {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 12000);
      const res = await fetch(url, { headers: HEADERS, signal: controller.signal });
      clearTimeout(timer);
      if (!res.ok) continue;

      const text = await res.text();
      if (!text) continue;

      // Coba parse JSON langsung
      try {
        const json = JSON.parse(text);
        const candidates = collectProductCandidates(json);
        if (candidates.length) {
          return candidates.slice(0, 12).map(c => normalizeCandidate(c, keyword)).filter(Boolean);
        }
      } catch {
        // Jika respons berupa HTML, coba ekstrak __NEXT_DATA__
        const nextMatch = text.match(/<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/i);
        if (nextMatch?.[1]) {
          const nextJson = JSON.parse(nextMatch[1]);
          const candidates = collectProductCandidates(nextJson);
          if (candidates.length) {
            return candidates.slice(0, 12).map(c => normalizeCandidate(c, keyword)).filter(Boolean);
          }
        }
      }
    } catch (_) {
      // Lanjut ke endpoint berikutnya
    }
  }
  return [];
}

function readExistingSafe() {
  try {
    if (!fs.existsSync(OUTPUT_PATH)) return null;
    const raw = JSON.parse(fs.readFileSync(OUTPUT_PATH, "utf8"));
    if (Array.isArray(raw)) return raw;
    if (Array.isArray(raw?.items)) return raw.items;
    return null;
  } catch {
    return null;
  }
}

async function main() {
  const results = [];
  const seen = new Set();

  for (const kw of keywords) {
    const items = await fetchKeyword(kw);
    for (const item of items) {
      const dedupKey = `${item.name.toLowerCase()}||${item.promoPrice}`;
      if (seen.has(dedupKey)) continue;
      seen.add(dedupKey);
      results.push(item);
    }
    await new Promise(r => setTimeout(r, 400));
  }

  const existing = readExistingSafe();
  if (!results.length && existing && existing.length) {
    console.log("Tidak ada item baru dari endpoint Eraspace; mempertahankan data eraspace_promo.json yang sudah ada.");
    return;
  }

  const payload = {
    updatedAt: new Date().toLocaleString("id-ID", {
      timeZone: "Asia/Jakarta",
      dateStyle: "medium",
      timeStyle: "short"
    }) + " WIB",
    items: results
  };

  fs.writeFileSync(OUTPUT_PATH, JSON.stringify(payload, null, 2), "utf8");
  console.log(`Berhasil menyimpan ${results.length} item promo ke eraspace_promo.json`);
}

main();
