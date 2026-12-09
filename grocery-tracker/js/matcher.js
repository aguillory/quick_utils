// Client-side Two-Tier Watchlist Filtering & Brand Locking Engine
// Matches Python matcher.py 1:1
import { normalizeDeal, extractPackageSizeAndUnit, isExplicitPerLbRate } from './normalizer.js';

const IRREGULAR_PLURALS = {
    loaf: 'loaves',
    loaves: 'loaf',
    half: 'halves',
    halves: 'half',
    calf: 'calves',
    calves: 'calf',
    leaf: 'leaves',
    leaves: 'leaf',
    knife: 'knives',
    knives: 'knife',
    life: 'lives',
    lives: 'life',
    shelf: 'shelves',
    shelves: 'shelf',
    wolf: 'wolves',
    wolves: 'wolf',
    foot: 'feet',
    feet: 'foot',
    tooth: 'teeth',
    teeth: 'tooth',
    goose: 'geese',
    geese: 'goose',
    mouse: 'mice',
    mice: 'mouse',
    child: 'children',
    children: 'child'
};

const NEGATION_CLAUSE_RE = /\b(?:excludes?|excluding|not\s+valid\s+on|except(?:\s+for)?)\s+[^.;,)\n]+/gi;

function escapeRegex(s) {
    return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function getLocalTodayStr(dateObj = new Date()) {
    const d = dateObj instanceof Date && !isNaN(dateObj) ? dateObj : new Date();
    const year = d.getFullYear();
    const month = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
}

export function cleanText(text) {
    if (!text) return '';
    return String(text).toLowerCase()
        .replace(/[\u2019`]/g, "'")
        .replace(/[\u201c\u201d]/g, '"')
        .trim();
}

export function getCanonicalStoreName(merchant) {
    const m = String(merchant || '').trim();
    const low = m.toLowerCase();
    if (!low) return 'Other Store';
    if (low.includes('super 1')) return 'Super 1 Foods';
    if (low.includes('brookshire')) return "Brookshire's";
    if (low.includes("mac's") || low.includes('macs fresh')) return "Mac's Fresh Market";
    if (low.includes('spring market')) return 'Spring Market';
    if (low.includes('big star') || low.includes('harvest foods')) return 'Big Star / Harvest Foods';
    if (low.includes('walmart')) return 'Walmart';
    if (low.includes("sam's") || low.includes('sams club')) return "Sam's Club";
    if (low.includes('dollar general')) return 'Dollar General';
    if (low.includes('target')) return 'Target';
    return m;
}

export function buildAiCacheKey(rawItem) {
    const cStore = getCanonicalStoreName(rawItem?.merchant || rawItem?.store).toLowerCase();
    const normName = cleanText(rawItem?.name)
        .replace(/[^a-z0-9/%#']+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();

    const descClean = cleanText(rawItem?.description)
        .replace(/\$\s*\d+(?:\.\d+)?/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 80);

    const unitRaw = cleanText(`${rawItem?.post_price_text || ''} ${rawItem?.price_text || ''}`);
    const unitTokens = [];
    for (const m of unitRaw.matchAll(/\b(?:lbs?|pounds?|per|ea)\b|#/g)) {
        if (!unitTokens.includes(m[0])) unitTokens.push(m[0]);
    }
    const unitCue = unitTokens.join(' ');
    const packCue = [descClean, unitCue].filter(Boolean).join(' ').trim();
    return `${cStore}|${normName}|${packCue}`;
}

export function aiCacheDocId(fingerprint) {
    const fp = String(fingerprint || '');
    const slug = fp.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 32) || 'item';
    let h1 = 0x811c9dc5;
    let h2 = 0x050c5d1f;
    const bytes = new TextEncoder().encode(fp);
    for (const b of bytes) {
        h1 = Math.imul(h1 ^ b, 0x01000193) >>> 0;
        h2 = Math.imul(h2 ^ ((b + 31) & 0xff), 0x01000193) >>> 0;
    }
    const hex1 = h1.toString(16).padStart(8, '0');
    const hex2 = h2.toString(16).padStart(8, '0');
    return `${slug}_${hex1}${hex2}`;
}

export function stripNegationClauses(text) {
    if (!text) return '';
    return String(text).replace(NEGATION_CLAUSE_RE, ' ');
}

function expandWordForms(w) {
    const forms = new Set([w]);
    if (w.length < 3 || !/^[a-z]+$/.test(w)) {
        return [w];
    }

    if (IRREGULAR_PLURALS[w]) {
        forms.add(IRREGULAR_PLURALS[w]);
    }

    // -ves <-> -f / -fe
    if (w.endsWith('ves') && w.length > 4) {
        forms.add(w.slice(0, -3) + 'f');
        forms.add(w.slice(0, -3) + 'fe');
    }
    if (w.endsWith('f') && w.length >= 4 && !w.endsWith('ff')) {
        forms.add(w.slice(0, -1) + 'ves');
    }
    if (w.endsWith('fe') && w.length >= 4) {
        forms.add(w.slice(0, -2) + 'ves');
    }

    // -ies <-> -y
    if (w.endsWith('ies') && w.length > 4) {
        forms.add(w.slice(0, -3) + 'y');
        forms.add(w.slice(0, -1));
    }
    if (w.endsWith('y') && w.length >= 3 && !'aeiou'.includes(w[w.length - 2])) {
        forms.add(w.slice(0, -1) + 'ies');
        forms.add(w + 's');
    }

    // -oes <-> -o
    if (w.endsWith('oes') && w.length > 4) {
        forms.add(w.slice(0, -2));
        forms.add(w.slice(0, -1));
    }
    if (w.endsWith('o') && w.length >= 3) {
        forms.add(w + 'es');
        forms.add(w + 's');
    }

    // -ches / -shes / -xes / -zes / -sses
    if (w.length > 4 && (w.endsWith('ches') || w.endsWith('shes') || w.endsWith('xes') || w.endsWith('zes') || w.endsWith('sses'))) {
        forms.add(w.slice(0, -2));
        forms.add(w.slice(0, -1));
    }
    if (w.endsWith('ch') || w.endsWith('sh') || w.endsWith('x') || w.endsWith('z') || w.endsWith('ss')) {
        forms.add(w + 'es');
    }

    // Standard -s (do not strip trailing s from ss, us, is)
    if (w.endsWith('s') && !w.endsWith('ss') && !w.endsWith('us') && !w.endsWith('is') && w.length >= 4) {
        forms.add(w.slice(0, -1));
    }
    if (!w.endsWith('s')) {
        forms.add(w + 's');
    }
    if (w.endsWith('us') || w.endsWith('is')) {
        forms.add(w + 'es');
    }

    return Array.from(forms).sort();
}

function tokenToRegex(tok) {
    if (/^[a-z]+$/.test(tok)) {
        const forms = expandWordForms(tok);
        if (forms.length === 1) return escapeRegex(forms[0]);
        return `(?:${forms.map(escapeRegex).join('|')})`;
    }

    if (tok.includes('-') && tok.split('-').every(part => part && /^[a-z]+$/.test(part))) {
        const parts = tok.split('-');
        const rendered = parts.map((p, idx) => {
            if (idx === parts.length - 1) {
                const forms = expandWordForms(p);
                return forms.length === 1 ? escapeRegex(forms[0]) : `(?:${forms.map(escapeRegex).join('|')})`;
            }
            return escapeRegex(p);
        });
        return rendered.join('(?:-|\\s+)');
    }

    if (tok.endsWith("'s") && tok.length > 2) {
        const stem = escapeRegex(tok.slice(0, -2));
        return `${stem}(?:'s|\\u2019s|s)`;
    }

    return escapeRegex(tok).replace(/'/g, "['\\u2019]?");
}

function compileKeywordPattern(keyword) {
    const kw = cleanText(keyword).trim();
    if (!kw) return null;
    const tokens = kw.split(/\s+/);
    const body = tokens.map(tokenToRegex).join('(?:\\s+|-)');
    return new RegExp(`(?<![a-z0-9])(?:${body})(?![a-z0-9])`, 'i');
}

export function matchesKeyword(text, keyword) {
    if (!text) return false;
    const pattern = compileKeywordPattern(keyword);
    if (!pattern) return false;
    return pattern.test(text);
}

export function formatValidWindow(validFrom, validTo) {
    if (!validFrom && !validTo) return { windowStr: null, isUpcoming: false, isExpired: false };
    const todayStr = getLocalTodayStr();
    const fromStr = validFrom ? String(validFrom).slice(0, 10) : null;
    const toStr = validTo ? String(validTo).slice(0, 10) : null;

    if (fromStr && fromStr > todayStr) {
        const parts = fromStr.split('-');
        const mmDd = parts.length === 3 ? `${parts[1]}/${parts[2]}` : fromStr;
        return { windowStr: `Starts ${mmDd}`, isUpcoming: true, isExpired: false };
    }

    if (toStr && toStr < todayStr) {
        const tParts = toStr.split('-');
        const mmDd = tParts.length === 3 ? `${tParts[1]}/${tParts[2]}` : toStr;
        return { windowStr: `Expired ${mmDd}`, isUpcoming: false, isExpired: true };
    }

    if (fromStr && toStr) {
        const fParts = fromStr.split('-');
        const tParts = toStr.split('-');
        const windowStr = (fParts.length === 3 && tParts.length === 3)
            ? `${fParts[1]}/${fParts[2]}\u2013${tParts[1]}/${tParts[2]}`
            : `${fromStr}\u2013${toStr}`;
        return { windowStr, isUpcoming: false, isExpired: false };
    } else if (toStr) {
        const tParts = toStr.split('-');
        const windowStr = tParts.length === 3 ? `Thru ${tParts[1]}/${tParts[2]}` : `Thru ${toStr}`;
        return { windowStr, isUpcoming: false, isExpired: false };
    } else if (fromStr) {
        const fParts = fromStr.split('-');
        const windowStr = fParts.length === 3 ? `From ${fParts[1]}/${fParts[2]}` : `From ${fromStr}`;
        return { windowStr, isUpcoming: false, isExpired: false };
    }
    return { windowStr: null, isUpcoming: false, isExpired: false };
}

function isValidComboAd(nonNegatedText, matchedPositives, excludeKeywords, matchedExcludes) {
    if (!matchedPositives.length || !/\bor\b/i.test(nonNegatedText)) {
        return false;
    }

    const clauses = nonNegatedText.split(/[.;!\n]+/).map(c => c.trim()).filter(Boolean);
    for (const clause of clauses) {
        const clauseExcludes = matchedExcludes.filter(ex => matchesKeyword(clause, ex));
        if (clauseExcludes.length === 0) continue;

        if (!/\bor\b/i.test(clause)) return false;

        const orParts = clause.split(/\s+\bor\b\s+/i).map(p => p.trim()).filter(Boolean);
        if (orParts.length < 2) return false;

        const segments = [
            ...orParts[0].split(',').map(s => s.trim()).filter(Boolean),
            ...orParts.slice(1)
        ];
        const cleanSegments = segments.filter(
            seg => !excludeKeywords.some(ex => matchesKeyword(seg, ex))
        );
        if (cleanSegments.length === 0) return false;

        // Case A: At least one clean segment directly matches an explicit positive keyword
        if (cleanSegments.some(seg => matchedPositives.some(pos => matchesKeyword(seg, pos)))) {
            return true;
        }

        // Case B: Leading prefix contains positive term before final comma-segment before 'or'
        const firstPart = orParts[0];
        const firstCommaSegs = firstPart.split(',').map(s => s.trim()).filter(Boolean);
        const trailingBeforeOr = firstCommaSegs.length > 0 ? firstCommaSegs[firstCommaSegs.length - 1] : firstPart;

        const hasCleanAfterOr = orParts.slice(1).some(
            p => !excludeKeywords.some(ex => matchesKeyword(p, ex))
        );
        const hasExcludeInEarlierCommas = firstCommaSegs.slice(0, -1).some(
            s => excludeKeywords.some(ex => matchesKeyword(s, ex))
        );

        if (hasCleanAfterOr && !hasExcludeInEarlierCommas) {
            const posPositions = [];
            for (const pos of matchedPositives) {
                const pat = compileKeywordPattern(pos);
                if (pat) {
                    const m = firstPart.match(pat);
                    if (m && m.index !== undefined) posPositions.push(m.index);
                }
            }
            const exPositions = [];
            for (const ex of excludeKeywords) {
                const pat = compileKeywordPattern(ex);
                if (pat) {
                    const m = firstPart.match(pat);
                    if (m && m.index !== undefined) exPositions.push(m.index);
                }
            }

            if (posPositions.length > 0 && exPositions.length > 0 && Math.min(...posPositions) < Math.min(...exPositions)) {
                if (excludeKeywords.some(ex => matchesKeyword(trailingBeforeOr, ex))) {
                    return true;
                }
            }
        }

        return false;
    }

    return true;
}

export function matchWatchlistItem(rawItem, watchlistItem) {
    const name = cleanText(rawItem.name);
    const desc = cleanText(rawItem.description);
    const brand = cleanText(rawItem.brand);
    const fullText = [name, desc, brand].filter(Boolean).join('\n');
    const nonNegatedText = stripNegationClauses(fullText);

    // 1. Brand Locking (Strict Mode)
    const brandMode = (watchlistItem.brand_mode || 'any').toLowerCase();
    const requiredBrands = watchlistItem.required_brands || [];

    if (brandMode === 'strict') {
        if (!requiredBrands || requiredBrands.length === 0) return { matched: false, isComboAd: false };
        const brandMatched = requiredBrands.some(b => matchesKeyword(nonNegatedText, b));
        if (!brandMatched) return { matched: false, isComboAd: false };
    }

    // 2. Positive Keywords: must_have_keywords (AND) + include_keywords (OR)
    const mustHaveKeywords = (watchlistItem.must_have_keywords || []).filter(k => cleanText(k).trim());
    const includeKeywords = (watchlistItem.include_keywords || []).filter(k => cleanText(k).trim());
    const matchedPositives = [];

    if (mustHaveKeywords.length > 0) {
        for (const mk of mustHaveKeywords) {
            if (!matchesKeyword(nonNegatedText, mk)) {
                return { matched: false, isComboAd: false };
            }
            matchedPositives.push(mk);
        }
    }

    if (includeKeywords.length > 0) {
        const incHits = includeKeywords.filter(inc => matchesKeyword(nonNegatedText, inc));
        if (incHits.length === 0) {
            return { matched: false, isComboAd: false };
        }
        matchedPositives.push(...incHits);
    }

    if (mustHaveKeywords.length === 0 && includeKeywords.length === 0) {
        const canonical = cleanText(watchlistItem.canonical_name);
        const words = canonical.split(/[\s()/]+/).filter(w => w.length > 2 && !['and', 'the', 'for', 'with'].includes(w));
        if (words.length > 0 && !words.every(w => matchesKeyword(nonNegatedText, w))) {
            return { matched: false, isComboAd: false };
        }
    }

    // 3. Exclude Keywords + Combo-Ad ('X or Y') Handling
    const excludeKeywords = (watchlistItem.exclude_keywords || []).filter(k => cleanText(k).trim());
    const matchedExcludes = excludeKeywords.filter(ex => matchesKeyword(nonNegatedText, ex));
    let isComboAd = false;

    if (matchedExcludes.length > 0) {
        if (isValidComboAd(nonNegatedText, matchedPositives, excludeKeywords, matchedExcludes)) {
            isComboAd = true;
        } else {
            return { matched: false, isComboAd: false };
        }
    }

    // 4. Unit-Family Compatibility Guardrails (NO min/max bulk size caps)
    const targetUnit = (watchlistItem.target_unit || '').toLowerCase();
    const defaultPackSize = watchlistItem.default_package_size;
    const hasDefault = !!(defaultPackSize && defaultPackSize > 0);

    if (targetUnit === 'lb' || targetUnit === 'oz' || targetUnit === 'g') {
        const { size: extractedSize, unit: extractedUnit } = extractPackageSizeAndUnit(nonNegatedText, targetUnit);
        const hasPerLb = isExplicitPerLbRate(rawItem, nonNegatedText, extractedSize, extractedUnit);

        if ((extractedUnit === 'ct' || extractedUnit === 'gal') && !hasPerLb && !hasDefault) {
            return { matched: false, isComboAd: false };
        }
    } else if (targetUnit === 'gal') {
        const { size: extractedSize, unit: extractedUnit } = extractPackageSizeAndUnit(nonNegatedText, 'gal');

        if (extractedUnit === 'lb' || extractedUnit === 'g') return { matched: false, isComboAd: false };
        if (extractedUnit === 'ct' && !hasDefault) return { matched: false, isComboAd: false };
        if (/\bpints?\b|\bpt\.?\b/i.test(nonNegatedText)) return { matched: false, isComboAd: false };
        if (/(?<![#a-z0-9.])\d+(?:\.\d+)?\s*(?:(?:-| )?(?:lbs?|pounds?|g|grams?)\b|#(?!\d))/i.test(nonNegatedText)) return { matched: false, isComboAd: false };
        if (extractedUnit === 'oz' && extractedSize !== null && extractedSize < 64.0) return { matched: false, isComboAd: false };
        if (extractedUnit === 'gal' && extractedSize !== null && extractedSize < 0.25) return { matched: false, isComboAd: false };
    } else if (targetUnit === 'ct') {
        const { unit: extractedUnit } = extractPackageSizeAndUnit(nonNegatedText, 'ct');
        if (extractedUnit === 'ct') {
            // Valid
        } else if (hasDefault) {
            if (['lb', 'oz', 'g', 'gal'].includes(extractedUnit) &&
                !/\b(?:ct|count|pods?|actionpacs?|pacs?|tabs?|tablets?|capsules?|pk|packs?|rolls?|sheets?|bags?|wipes?)\b/i.test(nonNegatedText)) {
                return { matched: false, isComboAd: false };
            }
        } else {
            return { matched: false, isComboAd: false };
        }
    }

    return { matched: true, isComboAd };
}

export function itemMatchesWatchlist(rawItem, watchlistItem) {
    return matchWatchlistItem(rawItem, watchlistItem).matched;
}

export function evaluateRawItem(rawItem, watchlist) {
    const matchedDeals = [];
    const excludedIds = new Set((rawItem.excluded_watchlist_ids || []).map(x => String(x)));

    for (const wItem of watchlist) {
        if (excludedIds.has(String(wItem.id || ''))) continue;
        const { matched, isComboAd } = matchWatchlistItem(rawItem, wItem);
        if (matched) {
            const math = normalizeDeal(rawItem, wItem);
            const baseline = wItem.baseline_price_per_unit || null;
            const unitPrice = math.normalized_unit_price;

            let beatsBaseline = false;
            let savingsAmount = 0.0;
            let savingsPct = 0.0;

            if (baseline && baseline > 0 && unitPrice !== null && Number.isFinite(unitPrice) && unitPrice < baseline) {
                beatsBaseline = true;
                savingsAmount = parseFloat((baseline - unitPrice).toFixed(4));
                savingsPct = parseFloat((((baseline - unitPrice) / baseline) * 100).toFixed(1));
            }

            const { windowStr, isUpcoming, isExpired } = formatValidWindow(rawItem.valid_from, rawItem.valid_to);
            const notesList = [...(math.notes || [])];
            if (isComboAd) {
                notesList.push('Combo Ad \u2014 verify variant');
            }
            if (isUpcoming && windowStr) {
                notesList.push(windowStr);
            }

            matchedDeals.push({
                watchlist_id: wItem.id,
                canonical_name: wItem.canonical_name,
                category: wItem.category,
                is_priority: !!wItem.is_priority,
                brand_mode: wItem.brand_mode,
                required_brands: wItem.required_brands || [],
                store: rawItem.merchant || rawItem.store || 'Store',
                store_id: rawItem.merchant_id || rawItem.store_id || '',
                flyer_id: rawItem.flyer_id || '',
                item_id: rawItem.raw_id || rawItem.id,
                raw_name: rawItem.name,
                raw_description: rawItem.description,
                raw_price: rawItem.current_price !== undefined ? rawItem.current_price : rawItem.price,
                price_text: rawItem.price_text || null,
                pre_price_text: rawItem.pre_price_text || null,
                post_price_text: rawItem.post_price_text || null,
                disclaimer_text: rawItem.disclaimer_text || null,
                sale_story: rawItem.sale_story,
                image_url: rawItem.image_url,
                store_ad_url: rawItem.store_ad_url || null,
                flipp_url: rawItem.flipp_url || null,
                ad_url: rawItem.ad_url || rawItem.store_ad_url || rawItem.flipp_url || null,
                flyer_page_index: rawItem.flyer_page_index ?? null,
                flyer_page_url: rawItem.flyer_page_url || null,
                valid_from: rawItem.valid_from,
                valid_to: rawItem.valid_to,
                date_window_str: windowStr,
                is_upcoming: isUpcoming,
                is_expired: isExpired,
                target_unit: math.target_unit,
                normalized_unit_price: unitPrice,
                effective_price: math.effective_price,
                register_pack_price: math.register_pack_price,
                is_per_lb_ad: math.is_per_lb_ad,
                extracted_size: math.extracted_size,
                extracted_unit: math.extracted_unit,
                baseline_price_per_unit: baseline,
                baseline_source: wItem.baseline_source || 'Walmart',
                beats_baseline: beatsBaseline,
                savings_amount: savingsAmount,
                savings_pct: savingsPct,
                is_bogo: math.is_bogo,
                is_estimated_bogo: math.is_estimated_bogo,
                is_digital_coupon: math.is_digital_coupon,
                is_combo_ad: isComboAd,
                notes: notesList,
                notes_str: notesList.join(' | ')
            });
        }
    }

    return matchedDeals;
}

export function computeWatchlistStatsFromDeals(deals, currentItem = {}) {
    const validDeals = (deals || []).filter(d =>
        d &&
        d.normalized_unit_price !== null &&
        Number.isFinite(d.normalized_unit_price) &&
        d.normalized_unit_price > 0 &&
        !d.is_upcoming
    );

    let histLowPrice = currentItem.historical_low_price !== undefined ? currentItem.historical_low_price : null;
    let histLowStore = currentItem.historical_low_store || null;
    let histLowDate = currentItem.historical_low_date || null;

    if (validDeals.length > 0) {
        const sorted = [...validDeals].sort((a, b) => a.normalized_unit_price - b.normalized_unit_price);
        const bestDeal = sorted[0];

        if (histLowPrice === null || bestDeal.normalized_unit_price < histLowPrice) {
            histLowPrice = bestDeal.normalized_unit_price;
            histLowStore = bestDeal.store || 'Unknown Store';
            histLowDate = bestDeal.valid_from ? String(bestDeal.valid_from).slice(0, 10) : getLocalTodayStr();
        }
    }

    const prices = validDeals.map(d => d.normalized_unit_price);
    let rollingAvg = currentItem.rolling_avg_price !== undefined ? currentItem.rolling_avg_price : null;
    if (prices.length > 0) {
        const sum = prices.reduce((acc, p) => acc + p, 0);
        rollingAvg = parseFloat((sum / prices.length).toFixed(4));
    }

    return {
        historical_low_price: histLowPrice,
        historical_low_store: histLowStore,
        historical_low_date: histLowDate,
        rolling_avg_price: rollingAvg
    };
}

export function computeWatchlistStatsFromHistory(activeDeals, historyDocs, todayStr = getLocalTodayStr()) {
    const seenKeys = new Set();
    const candidates = [];

    for (const d of (activeDeals || [])) {
        if (!d || d.is_upcoming || d.is_expired) continue;
        if (d.normalized_unit_price === null || d.normalized_unit_price === undefined) continue;
        const priceVal = Number(d.normalized_unit_price);
        if (!Number.isFinite(priceVal) || priceVal <= 0) continue;

        const dVf = d.valid_from ? String(d.valid_from).slice(0, 10) : null;
        if (dVf && dVf > todayStr) continue;

        const dateVal = (dVf && dVf <= todayStr) ? dVf : todayStr;
        const storeVal = d.store || 'Store';
        const key = `${storeVal.toLowerCase()}|${dateVal}|${priceVal.toFixed(2)}`;
        if (!seenKeys.has(key)) {
            seenKeys.add(key);
            candidates.push({ price: priceVal, store: storeVal, date: dateVal });
        }
    }

    for (const h of (historyDocs || [])) {
        if (!h) continue;
        if (h.normalized_unit_price === null || h.normalized_unit_price === undefined) continue;
        const priceVal = Number(h.normalized_unit_price);
        if (!Number.isFinite(priceVal) || priceVal <= 0) continue;

        const hDate = h.date ? String(h.date).slice(0, 10) : null;
        const hVf = h.valid_from ? String(h.valid_from).slice(0, 10) : null;
        if ((hDate && hDate > todayStr) || (hVf && hVf > todayStr)) continue;

        const dateVal = hDate || hVf || todayStr;
        const storeVal = h.store || 'Store';
        const key = `${storeVal.toLowerCase()}|${dateVal}|${priceVal.toFixed(2)}`;
        if (!seenKeys.has(key)) {
            seenKeys.add(key);
            candidates.push({ price: priceVal, store: storeVal, date: dateVal });
        }
    }

    if (candidates.length === 0) {
        return {
            historical_low_price: null,
            historical_low_store: null,
            historical_low_date: null,
            rolling_avg_price: null
        };
    }

    candidates.sort((a, b) => (a.price !== b.price ? a.price - b.price : a.date.localeCompare(b.date)));
    const best = candidates[0];
    const sum = candidates.reduce((acc, c) => acc + c.price, 0);

    return {
        historical_low_price: parseFloat(best.price.toFixed(4)),
        historical_low_store: best.store,
        historical_low_date: best.date,
        rolling_avg_price: parseFloat((sum / candidates.length).toFixed(4))
    };
}
