// Client-side Unit Price Normalization & Deal Math Engine
// Matches the logic in Python normalizer.py 1:1

const GRAMS_PER_LB = 453.59237;
const GRAMS_PER_OZ = 28.349523125;
const FL_OZ_PER_GAL = 128.0;
const OZ_PER_LB = 16.0;

export function parseNumeric(val) {
    if (val === null || val === undefined || typeof val === 'boolean') return null;
    if (typeof val === 'number') {
        return Number.isFinite(val) && val > 0 ? val : null;
    }

    const s = String(val).replace(/,/g, '').trim();
    if (!s) return null;

    // Detect explicit cent pricing without dollar sign (e.g., "99¢", "79 cents", "89¢/lb")
    if (!s.includes('$')) {
        const mCents = s.match(/(?:^|\s)(\d{1,3})\s*(?:\u00a2|cents?\b)/i);
        if (mCents) {
            const centsVal = parseFloat(mCents[1]) / 100.0;
            return Number.isFinite(centsVal) && centsVal > 0 ? parseFloat(centsVal.toFixed(4)) : null;
        }
    }

    const m = s.match(/\$?\s*(\d+(?:\.\d+)?)/);
    if (!m) return null;
    const parsed = parseFloat(m[1]);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

export function extractMultiBuy(text) {
    if (!text) return null;
    // 2/$5 or 2 / $5.00
    const mSlash = text.match(/\b(\d{1,2})\s*\/\s*\$\s*(\d+(?:\.\d+)?)\b/i);
    if (mSlash) {
        const qty = parseInt(mSlash[1], 10);
        const total = parseFloat(mSlash[2]);
        if (Number.isFinite(qty) && qty > 1 && qty <= 20 && Number.isFinite(total) && total > 0) {
            return { qty, total };
        }
    }

    // 3 for $10
    const mFor = text.match(/\b(\d{1,2})\s+for\s+\$?\s*(\d+(?:\.\d+)?)\b/i);
    if (mFor) {
        const qty = parseInt(mFor[1], 10);
        const total = parseFloat(mFor[2]);
        if (Number.isFinite(qty) && qty > 1 && qty <= 20 && Number.isFinite(total) && total > 0 && total <= 100) {
            return { qty, total };
        }
    }
    return null;
}

export function extractLimit(text) {
    if (!text) return null;
    const m = text.match(/\blimit\s*(?:of\s*)?(\d+)\b/i);
    return m ? parseInt(m[1], 10) : null;
}

export function extractPackageRange(text) {
    if (!text) return null;
    const pattern = /(?<![#a-z0-9./])(\d+(?:\.\d+)?)\s*(?:(?:lbs?|pounds?|fl(?:uid)?\.?\s*oz\.?|oz\.?|ounces?|g|grams?|ct|count|pods?|pacs?|tabs?|tablets?|capsules?|gal(?:lon)?s?)\b|#(?!\d))?\s*(?:-|–|—|\bto\b)\s*(\d+(?:\.\d+)?)\s*(?:-| )?((?:lbs?|pounds?|fl(?:uid)?\.?\s*oz\.?|oz\.?|ounces?|g|grams?|ct|count|pods?|pacs?|tabs?|tablets?|capsules?|gal(?:lon)?s?)\b|#(?!\d))(?!\s*\/)/ig;
    for (const m of text.matchAll(pattern)) {
        const minVal = parseFloat(m[1]);
        const maxVal = parseFloat(m[2]);
        const rawUnit = m[3].toLowerCase();
        if (Number.isFinite(minVal) && Number.isFinite(maxVal) && minVal > 0 && maxVal > minVal) {
            let unit = rawUnit;
            if (rawUnit.includes('#') || /lbs?|pounds?/i.test(rawUnit)) unit = 'lb';
            else if (/fl(?:uid)?\.?\s*oz|oz|ounces?/i.test(rawUnit)) unit = 'oz';
            else if (/g|grams?/i.test(rawUnit)) unit = 'g';
            else if (/ct|count|pods?|pacs?|tabs?|tablets?|capsules?/i.test(rawUnit)) unit = 'ct';
            else if (/gal(?:lon)?s?/i.test(rawUnit)) unit = 'gal';

            const midpoint = (minVal + maxVal) / 2.0;
            const fmt = (n) => Number(n.toFixed(2)).toString();
            const note = `${fmt(minVal)}-${fmt(maxVal)} ${unit} range (avg ${fmt(midpoint)} ${unit})`;
            return {
                minVal,
                maxVal,
                midpoint,
                unit,
                note
            };
        }
    }
    return null;
}

function mapWeightVolumeUnit(rawUnit) {
    const u = rawUnit.toLowerCase();
    if (u.includes('#')) return { unit: 'lb', mult: 1.0 };
    if (/gal(?:lon)?s?/.test(u)) return { unit: 'gal', mult: 1.0 };
    if (/q(?:uar)?ts?/.test(u)) return { unit: 'gal', mult: 0.25 };
    if (/lbs?|pounds?/.test(u)) return { unit: 'lb', mult: 1.0 };
    if (/fl(?:uid)?\.?\s*oz|oz|ounces?/.test(u)) return { unit: 'oz', mult: 1.0 };
    if (/g|grams?/.test(u)) return { unit: 'g', mult: 1.0 };
    return { unit: u, mult: 1.0 };
}

export function extractPackageSizeAndUnit(text, targetUnit = null) {
    if (!text) return { size: null, unit: null };

    const t = text.toLowerCase();
    const tUnit = (targetUnit || '').toLowerCase();

    // 1. Prioritize count (including multi-pack counts like "2 pk 47 ct") when targetUnit is 'ct'
    if (tUnit === 'ct') {
        const mMpCt = t.match(/\b(\d+)\s*(?:(?:-|\s)?(?:pk\.?|packs?)(?:\s*(?:of|\/|,|-|\()\s*|\s+)|\s*[x\u00d7]\s*)(\d+)\s*(?:-|\s)?(?:ct|count|pods?|pacs?|tabs?|tablets?|capsules?|rolls?|sheets?|bags?|wipes?)\b/i);
        if (mMpCt) {
            const packCount = parseInt(mMpCt[1], 10);
            const innerCt = parseInt(mMpCt[2], 10);
            if (packCount >= 1 && packCount <= 200 && innerCt > 0) {
                return { size: packCount * innerCt, unit: 'ct' };
            }
        }
        const mCtDirect = t.match(/(\d+)\s*(?:-| )?(?:ct|count|pods?|pacs?|tabs?|tablets?|capsules?|rolls?|sheets?|bags?|wipes?)\b/i);
        if (mCtDirect) return { size: parseInt(mCtDirect[1], 10), unit: 'ct' };
        const mPkDirect = t.match(/(\d+)\s*(?:-| )?(?:pk\.?|packs?)\b/i);
        if (mPkDirect) return { size: parseInt(mPkDirect[1], 10), unit: 'ct' };
    }

    // 2. Check weight/count ranges first (e.g. 10-16 lbs -> midpoint 13.0 lbs)
    const r = extractPackageRange(text);
    if (r) {
        return { size: r.midpoint, unit: r.unit };
    }

    // 3. Multi-pack weight or fluid volume (e.g., "2 pk 16 oz" -> 32 oz, "6 x 12 fl oz" -> 72 oz, "4 pack 14.5 oz" -> 58 oz)
    const mMpHalfGal = t.match(/\b(\d+)\s*(?:(?:-|\s)?(?:pk\.?|packs?|ct\.?|count)(?:\s*(?:of|\/|,|-|\()\s*|\s+)|\s*[x\u00d7]\s*)(?:half|1\/2)\s*(?:-|\s)?gal(?:lon)?s?\b/i);
    if (mMpHalfGal) {
        const packCount = parseInt(mMpHalfGal[1], 10);
        if (packCount >= 1 && packCount <= 200) {
            return { size: parseFloat((packCount * 0.5).toFixed(4)), unit: 'gal' };
        }
    }

    const mMpWv = t.match(/\b(\d+)\s*(?:(?:-|\s)?(?:pk\.?|packs?|ct\.?|count)(?:\s*(?:of|\/|,|-|\()\s*|\s+)|\s*[x\u00d7]\s*)(\d+(?:\.\d+)?)\s*(?:-|\s)?((?:gal(?:lon)?s?|q(?:uar)?ts?|lbs?|pounds?|g|grams?|fl(?:uid)?\.?\s*oz\.?|oz\.?|ounces?)\b|#(?!\d))/i);
    if (mMpWv) {
        const packCount = parseInt(mMpWv[1], 10);
        const unitSize = parseFloat(mMpWv[2]);
        if (packCount >= 1 && packCount <= 200 && Number.isFinite(unitSize) && unitSize > 0) {
            const { unit, mult } = mapWeightVolumeUnit(mMpWv[3]);
            return { size: parseFloat((packCount * unitSize * mult).toFixed(4)), unit };
        }
    }

    // 4. Gallon / Half Gallon / Quart
    if (t.includes('half gallon') || t.includes('1/2 gallon') || t.includes('1/2 gal') || t.includes('0.5 gal')) {
        return { size: 0.5, unit: 'gal' };
    }
    if (/\b1\s*(?:-| )?gal(?:lon)?\b/i.test(t) || /\bgallon\b/i.test(t)) {
        return { size: 1.0, unit: 'gal' };
    }
    const mGal = t.match(/(\d+(?:\.\d+)?)\s*(?:-| )?gal(?:lon)?s?\b/i);
    if (mGal) return { size: parseFloat(mGal[1]), unit: 'gal' };

    if (/\b1\s*(?:-| )?qt\b|\b1\s*(?:-| )?quart\b|\bquart\b/i.test(t)) {
        return { size: 0.25, unit: 'gal' };
    }
    const mQt = t.match(/(\d+(?:\.\d+)?)\s*(?:-| )?q(?:uar)?ts?\b/i);
    if (mQt) return { size: parseFloat(mQt[1]) * 0.25, unit: 'gal' };

    // 5. Weight in Lb / Lbs / # (avoiding leading #1/#2 grades)
    const mLb = t.match(/(?<![#a-z0-9.])(\d+(?:\.\d+)?)\s*(?:(?:-| )?(?:lbs?|pounds?)\b|#(?!\d))/i);
    if (mLb) return { size: parseFloat(mLb[1]), unit: 'lb' };

    // 6. Weight/Volume in Oz / Ounce (before grams so '48g Whole Grain, 20 oz' -> 20 oz)
    const mOz = t.match(/(\d+(?:\.\d+)?)\s*(?:-| )?(?:fl(?:uid)?\.?\s*)?(?:oz\.?|ounces?)\b/i);
    if (mOz) return { size: parseFloat(mOz[1]), unit: 'oz' };

    // 7. Weight in Grams (ignore nutrition-fact grams like '15g of protein per serving')
    const mG = t.match(/(\d+(?:\.\d+)?)\s*(?:-| )?(?:g|grams?)\b(?!\s+(?:of\s+)?(?:protein|whole\s+grains?|fiber|sugar|fat|trans\s+fat|carbs?|sodium|collagen)\b)(?!\s+per\s+serving)/i);
    if (mG) return { size: parseFloat(mG[1]), unit: 'g' };

    // 8. Count / Pods / Pacs
    const mCt = t.match(/(\d+)\s*(?:-| )?(?:ct|count|pods?|pacs?|tabs?|tablets?|capsules?|rolls?|sheets?|bags?|wipes?)\b/i);
    if (mCt) return { size: parseInt(mCt[1], 10), unit: 'ct' };

    const mPk = t.match(/(\d+)\s*(?:-| )?(?:pk\.?|packs?)\b/i);
    if (mPk) return { size: parseInt(mPk[1], 10), unit: 'ct' };

    return { size: null, unit: null };
}

export function extractBogoInfo(text) {
    if (!text) return { isBogo: false, regPrice: null, is1Cent: false };
    const t = text.toLowerCase();
    const is1Cent = /buy\s*1\s*get\s*1\s*(?:for\s*)?(?:1\s*\u00a2|1\s*cent|0\.01|\.01)/i.test(t);
    const isFree = /buy\s*1\s*get\s*1\s*free|\bbogo\b|\bb1g1\b/i.test(t);

    if (!is1Cent && !isFree) return { isBogo: false, regPrice: null, is1Cent: false };

    // Brookshire's "Save up to $X.XX on 2"
    const mSave = t.match(/save\s+(?:up\s+to\s+)?\$?(\d+(?:\.\d+)?)\s+on\s+2/i);
    if (mSave) {
        const saveAmt = parseFloat(mSave[1]);
        const regPrice = is1Cent ? saveAmt + 0.01 : saveAmt;
        return { isBogo: true, regPrice, is1Cent };
    }

    // Reg. $X.XX
    const mReg = t.match(/reg(?:ular)?\.?\s*\$?(\d+(?:\.\d+)?)/i);
    if (mReg) {
        const regVal = parseFloat(mReg[1]);
        if (Number.isFinite(regVal) && regVal > 0) {
            return { isBogo: true, regPrice: regVal, is1Cent };
        }
    }

    return { isBogo: true, regPrice: null, is1Cent };
}

export function isExplicitPerLbRate(rawItem, allText, extractedSize = null, extractedUnit = null) {
    if (rawItem) {
        const aiMode = String(rawItem.ai_pricing_mode || '').trim().toLowerCase();
        if (aiMode === 'per_lb') return true;
        if (aiMode === 'per_package') return false;
    }

    const postPriceRaw = String(rawItem?.post_price_text || '').trim();
    if (postPriceRaw && /^\/?\s*(?:per\s+)?(?:(?:lbs?|pounds?)\.?(?:\b|\s|$)|#(?:\s|$))/i.test(postPriceRaw)) {
        return true;
    }

    const priceTextRaw = String(rawItem?.price_text || '').trim();
    const priceCandidates = [priceTextRaw];
    if (typeof rawItem?.price === 'string' && rawItem.price.trim()) {
        priceCandidates.push(rawItem.price.trim());
    }

    for (const pt of priceCandidates) {
        if (!pt) continue;
        if (/^\/?\s*(?:per\s+)?(?:(?:lbs?|pounds?)\.?(?:\b|\s|$)|#(?:\s|$))/i.test(pt)) {
            return true;
        }
        if (!/\d/.test(pt) && /\b(?:lbs?|pounds?)\b/i.test(pt)) {
            return true;
        }
        if (/(?:\$\s*\d+(?:\.\d+)?|\b\d+\.\d{2}|\b\d{1,3}\s*(?:\u00a2|cents?))\s*(?:\/\s*)?(?:(?:lbs?|pounds?)\.?(?:\b|\s|$)|#(?!\d))/i.test(pt)) {
            return true;
        }
    }

    return /\/\s*(?:(?:lbs?|pounds?)\.?(?:\b|\s|$)|#(?!\d))|\bper\s+(?:lbs?|pounds?)\b|\b\d+(?:\.\d+)?\s*(?:\u00a2|cents?)\s*(?:\/\s*)?(?:(?:lbs?|pounds?)\.?(?:\b|\s|$)|#(?!\d))/i.test(allText || '');
}

export function normalizeDeal(rawItem, watchlistItem = null) {
    const notes = [];
    const targetUnit = (watchlistItem?.target_unit || 'ea').toLowerCase();
    const defaultPackSize = watchlistItem?.default_package_size || null;
    const baselinePrice = watchlistItem?.baseline_price_per_unit || null;

    const allText = [
        rawItem.name || '',
        rawItem.description || '',
        rawItem.sale_story || '',
        rawItem.price_text || '',
        rawItem.pre_price_text || '',
        rawItem.post_price_text || ''
    ].join(' ').trim();
    const limitText = [allText, rawItem.disclaimer_text || ''].filter(Boolean).join(' ').trim();

    // Limits
    const limit = extractLimit(limitText);
    if (limit) notes.push(`Limit ${limit}`);

    // Digital Coupon
    const isDigitalCoupon = /\bdigital\s+coupon\b|\bwith\s+coupon\b|\be-coupon\b/i.test(allText);
    if (isDigitalCoupon) notes.push("Digital Coupon");

    // Base price
    let basePrice = parseNumeric(rawItem.current_price !== undefined && rawItem.current_price !== null ? rawItem.current_price : rawItem.price);
    const origPrice = parseNumeric(rawItem.original_price);

    if (basePrice === null) {
        const mP = (rawItem.price_text || '').match(/\$(\d+(?:\.\d+)?)/);
        if (mP) basePrice = parseFloat(mP[1]);
    }

    // Multi-buy (including Flipp split pre_price_text='2/' + current_price='7.0')
    let multibuy = extractMultiBuy(allText);
    if (multibuy === null && basePrice !== null && Number.isFinite(basePrice) && basePrice > 0) {
        const preRaw = String(rawItem.pre_price_text || '').trim();
        const mPre = preRaw.match(/^(\d{1,2})\s*\/$/);
        if (mPre) {
            const mbQ = parseInt(mPre[1], 10);
            if (Number.isFinite(mbQ) && mbQ > 1 && mbQ <= 20) {
                multibuy = { qty: mbQ, total: basePrice };
            }
        }
    }
    if (multibuy) {
        const unitFromMb = multibuy.total / multibuy.qty;
        const matchesPreMb = basePrice !== null && Math.abs(multibuy.total - basePrice) < 0.01;
        if (basePrice === null || unitFromMb <= basePrice + 0.005 || matchesPreMb) {
            basePrice = matchesPreMb ? unitFromMb : (basePrice !== null ? Math.min(basePrice, unitFromMb) : unitFromMb);
            const mustBuy = /must\s+buy/i.test(allText) ? ` (Must buy ${multibuy.qty})` : '';
            notes.push(`${multibuy.qty}/$${Number(multibuy.total.toFixed(2))}${mustBuy}`);
        }
    }

    // BOGO (Buy 1 Get 1 Free or Buy 1 Get 1 for 1¢)
    const bogo = extractBogoInfo(allText);
    let isEstimatedBogo = false;

    if (bogo.isBogo) {
        const bogoLabel = bogo.is1Cent ? "BOGO 1\u00a2" : "BOGO Free";
        const extraCent = bogo.is1Cent ? 0.01 : 0.0;

        if (bogo.regPrice && bogo.regPrice > 0) {
            basePrice = parseFloat(((bogo.regPrice + extraCent) / 2.0).toFixed(4));
            notes.push(`${bogoLabel} (Reg. $${bogo.regPrice.toFixed(2)})`);
        } else if (origPrice && origPrice > 0) {
            basePrice = parseFloat(((origPrice + extraCent) / 2.0).toFixed(4));
            notes.push(`${bogoLabel} (Reg. $${origPrice.toFixed(2)})`);
        } else if (basePrice && basePrice > 0) {
            basePrice = parseFloat(((basePrice + extraCent) / 2.0).toFixed(4));
            notes.push(`${bogoLabel} (Half of listed pack price)`);
        } else if (baselinePrice && baselinePrice > 0) {
            basePrice = parseFloat(((baselinePrice + extraCent) / 2.0).toFixed(4));
            isEstimatedBogo = true;
            notes.push(`${bogoLabel} (Est. from baseline - verify reg price)`);
        } else {
            notes.push(bogoLabel);
        }
    }

    // Extracted size & unit
    const fullDesc = `${rawItem.description || ''} ${rawItem.name || ''}`;
    const rangeInfo = extractPackageRange(fullDesc);
    let { size: extractedSize, unit: extractedUnit } = extractPackageSizeAndUnit(fullDesc, targetUnit);
    const hasAiSize = rawItem.ai_extracted_size !== null && rawItem.ai_extracted_size !== undefined && rawItem.ai_extracted_unit;
    if (hasAiSize) {
        const aiSizeNum = Number(rawItem.ai_extracted_size);
        if (Number.isFinite(aiSizeNum) && aiSizeNum > 0) {
            extractedSize = aiSizeNum;
            extractedUnit = String(rawItem.ai_extracted_unit).toLowerCase();
        }
    }
    const isRange = !!rangeInfo && !hasAiSize;
    const rangeNote = isRange ? rangeInfo.note : null;

    const isPerLbAd = isExplicitPerLbRate(rawItem, allText, extractedSize, extractedUnit);
    const hasMultiLbReq = !!(isPerLbAd && extractedUnit === 'lb' && extractedSize !== null && extractedSize > 1.0);

    let registerPackPrice = null;
    if (basePrice !== null && Number.isFinite(basePrice) && basePrice > 0) {
        registerPackPrice = hasMultiLbReq
            ? parseFloat((basePrice * extractedSize).toFixed(2))
            : parseFloat(basePrice.toFixed(2));
    }

    let normalizedUnitPrice = null;
    const finalUnit = targetUnit || extractedUnit || 'ea';
    const fmtSize = (val) => Number(Number(val).toFixed(4)).toString();

    if (basePrice !== null && Number.isFinite(basePrice) && basePrice > 0) {
        if (targetUnit === 'lb') {
            if (isPerLbAd && !hasMultiLbReq) {
                normalizedUnitPrice = basePrice;
            } else if (hasMultiLbReq) {
                normalizedUnitPrice = basePrice;
                if (isRange && rangeNote) {
                    notes.push(`${rangeNote} (~$${registerPackPrice.toFixed(2)}/pack)`);
                } else {
                    notes.push(`Sold in ${fmtSize(extractedSize)} lb pack (~$${registerPackPrice.toFixed(2)}/pack)`);
                }
            } else if (extractedUnit === 'lb' && extractedSize && extractedSize > 0) {
                normalizedUnitPrice = basePrice / extractedSize;
                if (isRange && rangeNote) {
                    notes.push(rangeNote);
                } else {
                    notes.push(`${fmtSize(extractedSize)} lb pack`);
                }
            } else if (extractedUnit === 'oz' && extractedSize && extractedSize > 0) {
                normalizedUnitPrice = (basePrice / extractedSize) * OZ_PER_LB;
                if (isRange && rangeNote) {
                    notes.push(rangeNote);
                } else {
                    notes.push(`${fmtSize(extractedSize)} oz pack`);
                }
            } else if (extractedUnit === 'g' && extractedSize && extractedSize > 0) {
                normalizedUnitPrice = (basePrice / extractedSize) * GRAMS_PER_LB;
                if (isRange && rangeNote) {
                    notes.push(rangeNote);
                } else {
                    notes.push(`${fmtSize(extractedSize)} g pack`);
                }
            } else if (defaultPackSize && defaultPackSize > 0) {
                normalizedUnitPrice = basePrice / defaultPackSize;
                notes.push(`Assumed default pack size (${fmtSize(defaultPackSize)} lb)`);
            } else if (extractedUnit === 'ct' || extractedUnit === 'gal') {
                normalizedUnitPrice = null;
            } else {
                normalizedUnitPrice = basePrice;
            }
        } else if (targetUnit === 'oz') {
            if (isPerLbAd) {
                normalizedUnitPrice = basePrice / OZ_PER_LB;
                if (hasMultiLbReq) {
                    notes.push(`Sold in ${fmtSize(extractedSize)} lb pack (~$${registerPackPrice.toFixed(2)}/pack)`);
                }
            } else if (extractedUnit === 'oz' && extractedSize && extractedSize > 0) {
                normalizedUnitPrice = basePrice / extractedSize;
                if (isRange && rangeNote) {
                    notes.push(rangeNote);
                } else {
                    notes.push(`${fmtSize(extractedSize)} oz`);
                }
            } else if (extractedUnit === 'lb' && extractedSize && extractedSize > 0) {
                normalizedUnitPrice = basePrice / (extractedSize * OZ_PER_LB);
                if (isRange && rangeNote) {
                    notes.push(rangeNote);
                } else {
                    notes.push(`${fmtSize(extractedSize)} lb (${fmtSize(extractedSize * 16)} oz)`);
                }
            } else if (extractedUnit === 'g' && extractedSize && extractedSize > 0) {
                normalizedUnitPrice = (basePrice / extractedSize) * GRAMS_PER_OZ;
                if (isRange && rangeNote) {
                    notes.push(rangeNote);
                } else {
                    notes.push(`${fmtSize(extractedSize)} g`);
                }
            } else if (defaultPackSize && defaultPackSize > 0) {
                normalizedUnitPrice = basePrice / defaultPackSize;
                notes.push(`Assumed default pack size (${fmtSize(defaultPackSize)} oz)`);
            } else if (extractedUnit === 'ct' || extractedUnit === 'gal') {
                normalizedUnitPrice = null;
            } else {
                normalizedUnitPrice = basePrice;
            }
        } else if (targetUnit === 'ct') {
            if (extractedUnit === 'ct' && extractedSize && extractedSize > 0) {
                normalizedUnitPrice = basePrice / extractedSize;
                if (isRange && rangeNote) {
                    notes.push(rangeNote);
                } else {
                    notes.push(`${Math.trunc(extractedSize)} count`);
                }
            } else if (defaultPackSize && defaultPackSize > 0) {
                normalizedUnitPrice = basePrice / defaultPackSize;
                notes.push(`Assumed default pack size (${Math.trunc(defaultPackSize)} ct)`);
            } else {
                normalizedUnitPrice = null;
            }
        } else if (targetUnit === 'gal') {
            const hasPint = /\bpints?\b|\bpt\.?\b/i.test(fullDesc);
            if (['lb', 'g', 'ct'].includes(extractedUnit) || hasPint) {
                normalizedUnitPrice = null;
            } else if (extractedUnit === 'gal' && extractedSize && extractedSize >= 0.25) {
                normalizedUnitPrice = basePrice / extractedSize;
                if (extractedSize !== 1.0) notes.push(`${fmtSize(extractedSize)} gal`);
            } else if (extractedUnit === 'oz' && extractedSize && extractedSize >= 64.0) {
                normalizedUnitPrice = (basePrice / extractedSize) * FL_OZ_PER_GAL;
                notes.push(`${fmtSize(extractedSize)} fl oz`);
            } else if (extractedUnit === 'oz' || extractedUnit === 'gal') {
                normalizedUnitPrice = null;
            } else if (defaultPackSize && defaultPackSize > 0 && !extractedUnit) {
                normalizedUnitPrice = basePrice / defaultPackSize;
            } else {
                normalizedUnitPrice = basePrice;
            }
        } else {
            if (hasMultiLbReq) {
                normalizedUnitPrice = registerPackPrice;
                notes.push(`Sold in ${fmtSize(extractedSize)} lb pack (~$${registerPackPrice.toFixed(2)}/pack)`);
            } else {
                normalizedUnitPrice = basePrice;
                if (isRange && rangeNote) {
                    notes.push(rangeNote);
                } else if (extractedSize && extractedUnit) {
                    notes.push(`${fmtSize(extractedSize)} ${extractedUnit}`);
                }
            }
        }
    }

    if (normalizedUnitPrice !== null) {
        normalizedUnitPrice = Number.isFinite(normalizedUnitPrice) ? parseFloat(normalizedUnitPrice.toFixed(4)) : null;
    }

    return {
        normalized_unit_price: normalizedUnitPrice,
        target_unit: finalUnit,
        effective_price: registerPackPrice,
        register_pack_price: registerPackPrice,
        is_per_lb_ad: isPerLbAd,
        extracted_size: extractedSize,
        extracted_unit: extractedUnit,
        is_bogo: bogo.isBogo,
        is_estimated_bogo: isEstimatedBogo,
        is_digital_coupon: isDigitalCoupon,
        notes: notes,
        notes_str: notes.join(' | ')
    };
}
