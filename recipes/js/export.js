// Export Helpers: High-DPI PNG Download, Clipboard Copy, Print Page Sizing, JSON Import/Export
import { sanitizeRecipeGraph } from "./layout-engine.js";
import { createBlankRecipe, generateUid } from "./samples.js";

export function slugifyTitle(title) {
    const clean = String(title || "recipe")
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "");
    return clean || "recipe";
}

export function hexToRgb(hex) {
    const clean = String(hex || "#2e8b3c").replace("#", "").trim();
    const full = clean.length === 3
        ? clean.split("").map((c) => c + c).join("")
        : clean;
    if (!/^[0-9a-fA-F]{6}$/.test(full)) {
        return { r: 46, g: 139, b: 60 };
    }
    return {
        r: parseInt(full.slice(0, 2), 16),
        g: parseInt(full.slice(2, 4), 16),
        b: parseInt(full.slice(4, 6), 16)
    };
}

export function applyAccentCssVars(el, hex) {
    if (!el) return;
    const { r, g, b } = hexToRgb(hex);
    const safeHex = `#${[r, g, b].map((n) => n.toString(16).padStart(2, "0")).join("")}`;
    el.style.setProperty("--card-accent", safeHex);
    el.style.setProperty("--card-accent-bg", `rgba(${r}, ${g}, ${b}, 0.08)`);
    el.style.setProperty("--card-accent-tint", `rgba(${r}, ${g}, ${b}, 0.14)`);
    el.style.setProperty("--card-accent-soft", `rgba(${r}, ${g}, ${b}, 0.25)`);
}

export function applyPrintSizeSetting(sizeKey) {
    const body = document.body;
    body.classList.remove("print-size-letter", "print-size-4x6", "print-size-5x7");

    let pageRule = "@page { size: letter portrait; margin: 0.45in; }";
    if (sizeKey === "card-4x6") {
        body.classList.add("print-size-4x6");
        pageRule = "@page { size: 6in 4in; margin: 0.18in; }";
    } else if (sizeKey === "card-5x7") {
        body.classList.add("print-size-5x7");
        pageRule = "@page { size: 7in 5in; margin: 0.22in; }";
    } else {
        body.classList.add("print-size-letter");
    }

    let styleEl = document.getElementById("print-page-rule");
    if (!styleEl) {
        styleEl = document.createElement("style");
        styleEl.id = "print-page-rule";
        document.head.appendChild(styleEl);
    }
    styleEl.textContent = pageRule;
}

export async function renderCardCanvas(cardEl) {
    if (!cardEl) throw new Error("Recipe card element not found.");
    if (typeof window.html2canvas !== "function") {
        throw new Error("html2canvas library is not loaded.");
    }

    cardEl.classList.add("is-capturing");
    try {
        const canvas = await window.html2canvas(cardEl, {
            scale: 2,
            backgroundColor: "#ffffff",
            useCORS: true,
            logging: false
        });
        return canvas;
    } finally {
        cardEl.classList.remove("is-capturing");
    }
}

export async function downloadCardPng(cardEl, title) {
    const canvas = await renderCardCanvas(cardEl);
    const dataUrl = canvas.toDataURL("image/png");
    const link = document.createElement("a");
    link.href = dataUrl;
    link.download = `${slugifyTitle(title)}.png`;
    document.body.appendChild(link);
    link.click();
    link.remove();
}

export async function copyCardPngToClipboard(cardEl) {
    const canvas = await renderCardCanvas(cardEl);
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
    if (!blob) throw new Error("Failed to encode PNG blob.");

    if (navigator.clipboard && typeof window.ClipboardItem === "function") {
        await navigator.clipboard.write([new window.ClipboardItem({ "image/png": blob })]);
        return true;
    }
    throw new Error("Clipboard image API unavailable in this browser context.");
}

function toSerializableRecipe(recipe) {
    return {
        id: String(recipe.id || generateUid("rec")),
        title: String(recipe.title || "Untitled Recipe"),
        category: String(recipe.category || "Cooking"),
        accentColor: String(recipe.accentColor || "#2e8b3c"),
        yieldText: String(recipe.yieldText || ""),
        headerNotes: String(recipe.headerNotes || ""),
        footerNotes: String(recipe.footerNotes || ""),
        prepSteps: (recipe.prepSteps || []).map((p) => ({ id: String(p.id), text: String(p.text || "") })),
        ingredients: (recipe.ingredients || []).map((i) => ({ id: String(i.id), text: String(i.text || "") })),
        actions: (recipe.actions || []).map((a) => ({
            id: String(a.id),
            text: String(a.text || ""),
            inputs: (a.inputs || []).map((inp) => ({ type: inp.type, id: String(inp.id) }))
        })),
        createdAt: recipe.createdAt || null,
        updatedAt: recipe.updatedAt || null
    };
}

function triggerJsonDownload(filename, payloadObj) {
    const blob = new Blob([JSON.stringify(payloadObj, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function exportSingleRecipeJson(recipe) {
    const clean = toSerializableRecipe(recipe);
    triggerJsonDownload(`${slugifyTitle(clean.title)}.recipe.json`, clean);
}

export function exportLibraryJson(recipes) {
    const dateStr = new Date().toISOString().slice(0, 10);
    const payload = {
        exportedAt: new Date().toISOString(),
        version: 1,
        recipes: (recipes || []).map(toSerializableRecipe)
    };
    triggerJsonDownload(`recipe-library-${dateStr}.json`, payload);
}

export function normalizeImportedRecipe(raw) {
    const base = createBlankRecipe();
    const merged = {
        ...base,
        id: raw && raw.id ? String(raw.id) : generateUid("rec"),
        title: raw && raw.title ? String(raw.title) : "Imported Recipe",
        category: raw && raw.category ? String(raw.category) : "Cooking",
        accentColor: raw && /^#[0-9a-fA-F]{6}$/.test(String(raw.accentColor || ""))
            ? String(raw.accentColor)
            : "#2e8b3c",
        yieldText: raw && raw.yieldText != null ? String(raw.yieldText) : "",
        headerNotes: raw && raw.headerNotes != null ? String(raw.headerNotes) : "",
        footerNotes: raw && raw.footerNotes != null ? String(raw.footerNotes) : "",
        prepSteps: Array.isArray(raw && raw.prepSteps) ? raw.prepSteps : [],
        ingredients: Array.isArray(raw && raw.ingredients) ? raw.ingredients : [],
        actions: Array.isArray(raw && raw.actions) ? raw.actions : [],
        createdAt: raw && raw.createdAt ? raw.createdAt : null,
        updatedAt: raw && raw.updatedAt ? raw.updatedAt : null
    };
    sanitizeRecipeGraph(merged);
    return merged;
}

export function parseImportedJson(jsonText) {
    const parsed = JSON.parse(jsonText);
    let rawList = [];
    if (Array.isArray(parsed)) {
        rawList = parsed;
    } else if (parsed && Array.isArray(parsed.recipes)) {
        rawList = parsed.recipes;
    } else if (parsed && parsed.recipe && typeof parsed.recipe === "object") {
        rawList = [parsed.recipe];
    } else if (parsed && typeof parsed === "object" && (parsed.title || parsed.ingredients)) {
        rawList = [parsed];
    } else {
        throw new Error("Unrecognized recipe JSON format.");
    }

    return {
        recipes: rawList.map(normalizeImportedRecipe)
    };
}
