// Non-Destructive Smart Free-Text Batch Scaler

const UNICODE_FRACTIONS = {
    "\u00BC": 0.25,
    "\u00BD": 0.5,
    "\u00BE": 0.75,
    "\u2150": 1 / 7,
    "\u2151": 1 / 9,
    "\u2152": 0.1,
    "\u2153": 1 / 3,
    "\u2154": 2 / 3,
    "\u2155": 0.2,
    "\u2156": 0.4,
    "\u2157": 0.6,
    "\u2158": 0.8,
    "\u2159": 1 / 6,
    "\u215A": 5 / 6,
    "\u215B": 0.125,
    "\u215C": 0.375,
    "\u215D": 0.625,
    "\u215E": 0.875
};

const VULGAR_LIST = [
    { val: 1 / 8, label: "1/8" },
    { val: 1 / 4, label: "1/4" },
    { val: 1 / 3, label: "1/3" },
    { val: 3 / 8, label: "3/8" },
    { val: 1 / 2, label: "1/2" },
    { val: 5 / 8, label: "5/8" },
    { val: 2 / 3, label: "2/3" },
    { val: 3 / 4, label: "3/4" },
    { val: 7 / 8, label: "7/8" }
];

const METRIC_UNITS = new Set([
    "g", "gram", "grams", "kg", "mg", "ml", "l"
]);

const INVARIANT_UNITS = new Set([
    "g", "kg", "mg", "oz", "fl", "lb", "lbs", "ml", "l", "tsp", "tbsp", "tbs", "pt", "qt", "gal",
    "large", "medium", "small", "whole"
]);

const SINGULAR_TO_PLURAL = {
    gram: "grams",
    cup: "cups",
    pint: "pints",
    quart: "quarts",
    gallon: "gallons",
    shot: "shots",
    pinch: "pinches",
    dash: "dashes",
    drop: "drops",
    can: "cans",
    jar: "jars",
    pkg: "pkgs",
    package: "packages",
    packet: "packets",
    pouch: "pouches",
    bottle: "bottles",
    box: "boxes",
    stick: "sticks",
    clove: "cloves",
    slice: "slices",
    piece: "pieces",
    bar: "bars",
    scoop: "scoops",
    block: "blocks",
    batch: "batches",
    serving: "servings",
    brownie: "brownies",
    cookie: "cookies",
    muffin: "muffins",
    loaf: "loaves",
    egg: "eggs",
    sheet: "sheets",
    square: "squares",
    pod: "pods",
    sprig: "sprigs",
    leaf: "leaves",
    stalk: "stalks",
    bunch: "bunches",
    head: "heads"
};

const PLURAL_TO_SINGULAR = Object.fromEntries(
    Object.entries(SINGULAR_TO_PLURAL).map(([s, p]) => [p, s])
);

const RECOGNIZED_UNITS = new Set([
    "g", "gram", "grams", "kg", "mg", "oz", "fl", "lb", "lbs", "ml", "l",
    "tsp", "tbsp", "tbs", "cup", "cups", "pt", "pint", "pints", "qt", "quart", "quarts",
    "gal", "gallon", "gallons", "shot", "shots", "pinch", "pinches", "dash", "dashes",
    "drop", "drops", "can", "cans", "jar", "jars", "pkg", "pkgs", "package", "packages",
    "packet", "packets", "pouch", "pouches", "bottle", "bottles", "box", "boxes",
    "stick", "sticks", "clove", "cloves", "slice", "slices", "piece", "pieces",
    "bar", "bars", "scoop", "scoops", "block", "blocks", "batch", "batches",
    "serving", "servings", "brownie", "brownies", "cookie", "cookies", "muffin", "muffins",
    "loaf", "loaves", "large", "medium", "small", "egg", "eggs"
]);

const SIZE_ADJECTIVES = new Set(["large", "medium", "small", "whole", "extra-large", "jumbo"]);

const UNICODE_FRAC_CHARS = Object.keys(UNICODE_FRACTIONS).join("");
const NUM_PATTERN_STR = `(?:\\d+(?:,\\d{3})*\\s+\\d+/\\d+|\\d+(?:,\\d{3})*\\s*[${UNICODE_FRAC_CHARS}]|\\d+(?:,\\d{3})*/\\d+|\\d+(?:,\\d{3})*(?:\\.\\d+)?|[${UNICODE_FRAC_CHARS}])`;

export function escapeHtml(str) {
    return String(str == null ? "" : str)
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");
}

export function parseNumericToken(token) {
    const clean = String(token || "").replace(/,/g, "").trim();
    if (!clean) return NaN;

    if (clean.length === 1 && UNICODE_FRACTIONS[clean] !== undefined) {
        return UNICODE_FRACTIONS[clean];
    }

    const mixedUnicode = clean.match(new RegExp(`^(\\d+)\\s*([${UNICODE_FRAC_CHARS}])$`));
    if (mixedUnicode) {
        return Number(mixedUnicode[1]) + UNICODE_FRACTIONS[mixedUnicode[2]];
    }

    const mixedAscii = clean.match(/^(\d+)\s+(\d+)\/(\d+)$/);
    if (mixedAscii) {
        const denom = Number(mixedAscii[3]);
        return denom ? Number(mixedAscii[1]) + Number(mixedAscii[2]) / denom : NaN;
    }

    const simpleFrac = clean.match(/^(\d+)\/(\d+)$/);
    if (simpleFrac) {
        const denom = Number(simpleFrac[2]);
        return denom ? Number(simpleFrac[1]) / denom : NaN;
    }

    const num = Number(clean);
    return Number.isFinite(num) ? num : NaN;
}

function formatMetricNumber(val) {
    if (val >= 100) return String(Math.round(val));
    if (val >= 10) return String(Number(val.toFixed(1)));
    return String(Number(val.toFixed(2)));
}

function formatCulinaryNumber(val) {
    if (val <= 0) return "0";
    const whole = Math.floor(val + 1e-9);
    const frac = val - whole;

    if (frac < 0.02) {
        return String(whole || 0);
    }
    if (1 - frac < 0.02) {
        return String(whole + 1);
    }

    let best = null;
    let bestDiff = Infinity;
    for (const cand of VULGAR_LIST) {
        const diff = Math.abs(frac - cand.val);
        if (diff < bestDiff) {
            bestDiff = diff;
            best = cand;
        }
    }

    if (best && bestDiff <= 0.025) {
        return whole > 0 ? `${whole} ${best.label}` : best.label;
    }

    if (val >= 100) return String(Math.round(val));
    if (val >= 10) return String(Number(val.toFixed(1)));
    return String(Number(val.toFixed(2)));
}

export function formatScaledValue(val, unitStr) {
    const unitLower = String(unitStr || "").toLowerCase();
    if (METRIC_UNITS.has(unitLower)) {
        return formatMetricNumber(val);
    }
    return formatCulinaryNumber(val);
}

function toggleNounForm(word, scaledValue) {
    if (!word) return word;
    const lower = word.toLowerCase();
    if (INVARIANT_UNITS.has(lower)) return word;

    const wantPlural = scaledValue > 1 + 1e-6;
    let targetLower = null;

    if (wantPlural && SINGULAR_TO_PLURAL[lower]) {
        targetLower = SINGULAR_TO_PLURAL[lower];
    } else if (!wantPlural && PLURAL_TO_SINGULAR[lower]) {
        targetLower = PLURAL_TO_SINGULAR[lower];
    }

    if (!targetLower) return word;

    // Preserve capitalization if capitalized
    if (word[0] === word[0].toUpperCase() && word[0] !== word[0].toLowerCase()) {
        return targetLower[0].toUpperCase() + targetLower.slice(1);
    }
    return targetLower;
}

export function computeBatchGramStats(ingredients) {
    const list = Array.isArray(ingredients) ? ingredients : [];
    const perRowGrams = [];
    let baseTotalGrams = 0;
    let allHaveGrams = list.length > 0;

    for (const ing of list) {
        const raw = String(ing && ing.text ? ing.text : "");
        // Strip {locked} sections so locked codes/weights aren't counted as scalable grams
        const unlocked = raw.replace(/\{[^}]*\}/g, " ");

        // Pattern 1: per-container like "2 (100 g) bars" or "2 cans (400g each)"
        let grams = null;
        const perParenMatch = unlocked.match(
            new RegExp(`^\\s*(${NUM_PATTERN_STR})\\s*\\(([^)]*)\\)`, "i")
        );
        if (perParenMatch) {
            const countVal = parseNumericToken(perParenMatch[1]);
            const inner = perParenMatch[2];
            const innerGramsMatch = inner.match(/(\d+(?:,\d{3})*(?:\.\d+)?)\s*(kg|mg|grams?|g)\b/i);
            const hasEach = /\beach\b/i.test(inner);
            if (innerGramsMatch && Number.isFinite(countVal) && (hasEach || !/^\s*\d/.test(unlocked.slice(perParenMatch[0].length)))) {
                // Check if outer was unitless count -> e.g. "2 (100 g) bars"
                const gRaw = Number(innerGramsMatch[1].replace(/,/g, ""));
                const unit = innerGramsMatch[2].toLowerCase();
                const mult = unit === "kg" ? 1000 : unit === "mg" ? 0.001 : 1;
                grams = countVal * gRaw * mult;
            }
        }

        if (grams === null) {
            // Check "2 cans (400g each)"
            const eachMatch = unlocked.match(
                new RegExp(`(${NUM_PATTERN_STR})\\s+[A-Za-z]+\\s*\\([^)]*?(\\d+(?:,\\d{3})*(?:\\.\\d+)?)\\s*(kg|mg|grams?|g)\\s+each[^)]*\\)`, "i")
            );
            if (eachMatch) {
                const countVal = parseNumericToken(eachMatch[1]);
                const gRaw = Number(eachMatch[2].replace(/,/g, ""));
                const unit = eachMatch[3].toLowerCase();
                const mult = unit === "kg" ? 1000 : unit === "mg" ? 0.001 : 1;
                if (Number.isFinite(countVal)) grams = countVal * gRaw * mult;
            }
        }

        if (grams === null) {
            // Direct gram/kg/mg mention (ignore alphanumeric codes like T-50 or B5)
            const masked = unlocked
                .replace(/\b[A-Za-z]+-\d+(?:\.\d+)?\b/g, " ")
                .replace(/\b[A-Za-z]+\d+[A-Za-z0-9]*\b/g, " ");
            const directMatch = masked.match(
                new RegExp(`(${NUM_PATTERN_STR})\\s*(kg|mg|grams?|g)(?=\\b|\\s|\\)|,|;|$)`, "i")
            );
            if (directMatch) {
                const val = parseNumericToken(directMatch[1]);
                const unit = directMatch[2].toLowerCase();
                const mult = unit === "kg" ? 1000 : unit === "mg" ? 0.001 : 1;
                if (Number.isFinite(val)) grams = val * mult;
            }
        }

        if (grams !== null && Number.isFinite(grams) && grams > 0) {
            perRowGrams.push(grams);
            baseTotalGrams += grams;
        } else {
            perRowGrams.push(null);
            allHaveGrams = false;
        }
    }

    return {
        allHaveGrams,
        baseTotalGrams: Number(baseTotalGrams.toFixed(2)),
        perRowGrams
    };
}

export function scaleIngredientOrYieldHtml(rawText, multiplier, options = {}) {
    const text = String(rawText == null ? "" : rawText);
    const isYield = Boolean(options.isYield);
    const mult = Number(multiplier);

    // Step A: Protect {curly brace} locked spans
    const lockedSegments = [];
    let working = text.replace(/\{([^}]*)\}/g, (_, inner) => {
        const token = `__LOCKED_${lockedSegments.length}__`;
        lockedSegments.push(escapeHtml(inner));
        return token;
    });

    const restoreAll = (str, protectedSegments) => {
        let out = str;
        protectedSegments.forEach((html, idx) => {
            out = out.replace(`__PROT_${idx}__`, html);
        });
        lockedSegments.forEach((html, idx) => {
            out = out.replace(`__LOCKED_${idx}__`, html);
        });
        return out;
    };

    if (!Number.isFinite(mult) || Math.abs(mult - 1) < 1e-6) {
        return restoreAll(escapeHtml(working), []);
    }

    // Step B: Protect non-scalable spans (per-container parens, each/per parens, %, temps, dims, codes, ratios)
    const protectedSegments = [];
    const protect = (rawSpan) => {
        const token = `__PROT_${protectedSegments.length}__`;
        protectedSegments.push(escapeHtml(rawSpan));
        return token;
    };

    // 1. Parentheticals containing "each" or "per" -> e.g., "(400mL each)"
    working = working.replace(/\([^)]*\b(?:each|per)\b[^)]*\)/gi, (m) => protect(m));

    // 2. Per-container pattern at start: "<count> (<size + unit>) <container>" e.g. "1 (14 oz) can"
    const perContainerRe = new RegExp(
        `^(\\s*)(${NUM_PATTERN_STR})(\\s*)(\\([^)]+\\))(\\s*)([A-Za-z]+)?`,
        "i"
    );
    let containerCountToken = null;
    const pcMatch = working.match(perContainerRe);
    if (pcMatch) {
        const countStr = pcMatch[2];
        const parenStr = pcMatch[4];
        const afterWord = pcMatch[6] || "";
        const countVal = parseNumericToken(countStr);
        if (Number.isFinite(countVal) && afterWord) {
            const scaledCount = countVal * mult;
            const formattedCount = formatScaledValue(scaledCount, afterWord);
            const toggledContainer = toggleNounForm(afterWord, scaledCount);
            const scaledHtml = `<span class="scaled-num">${escapeHtml(formattedCount)}</span>`;
            const replacement = `${pcMatch[1]}__SCALED_START__${pcMatch[3]}${protect(parenStr)}${pcMatch[5]}${escapeHtml(toggledContainer)}`;
            containerCountToken = scaledHtml;
            working = replacement + working.slice(pcMatch[0].length);
        }
    }

    // 3. Alphanumeric codes (T-50, WS-23, CoQ10, EO-40/42, B5)
    working = working.replace(/\b[A-Za-z]+-\d+(?:\.\d+)?(?:\/\d+)?\b/g, (m) => protect(m));
    working = working.replace(/\b[A-Za-z]+\d+[A-Za-z0-9]*\b/g, (m) => protect(m));

    // 4. Dimensions (8x8, 9x13, 8 x 8)
    working = working.replace(/\b\d+(?:\.\d+)?\s*[x\u00D7]\s*\d+(?:\.\d+)?\b/gi, (m) => protect(m));

    // 5. Temperatures (350°F, 175°C, 90°)
    working = working.replace(/\d+(?:\.\d+)?\s*\u00B0\s*[FCfc]?/g, (m) => protect(m));

    // 6. Percentages (20%, 5.5 %)
    working = working.replace(new RegExp(`${NUM_PATTERN_STR}\\s*%`, "g"), (m) => protect(m));

    // 7. Ratios (1:2)
    working = working.replace(/\b\d+:\d+\b/g, (m) => protect(m));

    // Step C: Scan remaining text for scalable numbers (at start of string or followed by recognized unit)
    const tokenRe = new RegExp(
        `(${NUM_PATTERN_STR})(\\s*)([A-Za-z]+)?(?:(\\s+)([A-Za-z]+))?`,
        "g"
    );

    let out = "";
    let lastIdx = 0;
    let match;

    while ((match = tokenRe.exec(working)) !== null) {
        const matchStart = match.index;
        const fullMatch = match[0];
        const numStr = match[1];
        const ws1 = match[2] || "";
        const word1 = match[3] || "";
        const ws2 = match[4] || "";
        const word2 = match[5] || "";

        // Skip numbers glued to letters/underscores on the left (e.g., inside __PROT_0__ or foo2)
        if (matchStart > 0 && /[A-Za-z0-9_.]/.test(working[matchStart - 1])) {
            continue;
        }
        // Skip if immediately followed by decimal/slash/colon
        const afterEndIdx = matchStart + numStr.length;
        if (afterEndIdx < working.length && /[/:]/.test(working[afterEndIdx])) {
            continue;
        }

        const isAtStart = working.slice(0, matchStart).trim() === "";
        const w1Lower = word1.toLowerCase();
        const w2Lower = word2.toLowerCase();

        // Check "fl oz" compound unit
        const isFlOz = w1Lower === "fl" && w2Lower === "oz";
        const isRecognizedUnit = isFlOz || RECOGNIZED_UNITS.has(w1Lower);

        if (!isAtStart && !isRecognizedUnit && !isYield) {
            continue;
        }
        // In yieldText, scale numbers at start or with recognized units; also scale inside parens like "(1000 g batch)"
        if (isYield && !isAtStart && !isRecognizedUnit) {
            continue;
        }

        const baseVal = parseNumericToken(numStr);
        if (!Number.isFinite(baseVal)) continue;

        const scaledVal = baseVal * mult;
        const formatted = formatScaledValue(scaledVal, isFlOz ? "oz" : w1Lower);

        out += escapeHtml(working.slice(lastIdx, matchStart));
        out += `<span class="scaled-num">${escapeHtml(formatted)}</span>`;
        out += escapeHtml(ws1);

        if (word1) {
            if (SIZE_ADJECTIVES.has(w1Lower) && word2) {
                // e.g. "2 large eggs" -> "1 large egg"
                out += escapeHtml(word1);
                out += escapeHtml(ws2);
                out += escapeHtml(toggleNounForm(word2, scaledVal));
                lastIdx = matchStart + fullMatch.length;
            } else {
                const toggled = isFlOz ? word1 : toggleNounForm(word1, scaledVal);
                out += escapeHtml(toggled);
                lastIdx = matchStart + numStr.length + ws1.length + word1.length;
                tokenRe.lastIndex = lastIdx;
            }
        } else {
            lastIdx = matchStart + numStr.length;
            tokenRe.lastIndex = lastIdx;
        }
    }

    out += escapeHtml(working.slice(lastIdx));

    if (containerCountToken !== null) {
        out = out.replace("__SCALED_START__", containerCountToken);
    }

    return restoreAll(out, protectedSegments);
}
