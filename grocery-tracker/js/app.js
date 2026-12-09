// Monroe Grocery Tracker Frontend Application (Phase 2)
import {
    db,
    ensureAuthReady,
    GROCERY_COLLECTIONS,
    GROCERY_DEFAULTS,
    doc,
    collection,
    onSnapshot,
    setDoc,
    updateDoc,
    deleteDoc,
    writeBatch,
    getDocs,
    query,
    where
} from './firebase-config.js';

import {
    normalizeDeal,
    extractBogoInfo,
    extractMultiBuy,
    parseNumeric
} from './normalizer.js';

import {
    matchWatchlistItem,
    evaluateRawItem,
    formatValidWindow,
    getLocalTodayStr,
    computeWatchlistStatsFromHistory,
    getCanonicalStoreName,
    buildAiCacheKey,
    aiCacheDocId
} from './matcher.js';

const BROWSE_VIEW_STORAGE_KEY = 'grocery_browse_view_mode';

const PRIMARY_STORE_ORDER = [
    'Super 1 Foods',
    "Brookshire's",
    "Mac's Fresh Market",
    'Spring Market',
    'Big Star / Harvest Foods',
    'Walmart',
    "Sam's Club"
];

const SECONDARY_STORE_NAMES = new Set(['Dollar General', 'Target']);

const DEPARTMENTS_ORDER = [
    'Meat & Seafood',
    'Produce',
    'Dairy & Refrigerated',
    'Frozen',
    'Pantry & Cereal',
    'Snacks & Drinks',
    'Household & Pet',
    'Other Grocery'
];

// Client-side fallback department regexes (mirroring Python scan_worker.py 1:1)
const DEPT_HOUSEHOLD_PET_RE = /\b(?:dog\s+food|cat\s+food|pet\s+food|cat\s+litter|litter|kibble|puppy|kitten|dog\s+treats?|cat\s+treats?|paper\s+towels?|toilet\s+paper|bath\s+tissue|facial\s+tissue|napkins?|paper\s+plates?|solo\s+cups?|trash\s+bags?|garbage\s+bags?|storage\s+bags?|ziploc|foil|plastic\s+wrap|parchment|laundry|detergent|fabric\s+softener|dryer\s+sheets?|bleach|dish\s+soap|dishwasher|actionpacs?|cascade|dawn|tide|gain|persil|all\s+free|bounty|charmin|angel\s+soft|scott|kleenex|clorox|lysol|shampoo|conditioner|body\s+wash|deodorant|toothpaste|toothbrush|mouthwash|soap|lotion|razor|diapers?|baby\s+wipes?|pull-ups|tampons?|pads|ibuprofen|acetaminophen|allergy|vitamins?|sunscreen|hand\s+sanitizer|disinfectant|cleaner|wipes)\b/i;
const DEPT_FROZEN_RE = /\b(?:frozen|ice\s+cream|gelato|sorbet|sherbet|popsicle|fudge\s+bars?|novelties|digiorno|red\s+baron|tombstone|totino|stouffer|marie\s+callender|lean\s+cuisine|healthy\s+choice|banquet|hungry-man|eggo|waffles?|pancakes?|hash\s*browns?|tater\s+tots?|crispy\s+crowns?|potato\s+puffs?|potato\s+wedges|seasoned\s+fries|waffle\s+fries|curly\s+fries|steak\s+fries|crinkle\s+(?:cut\s+)?fries|french\s+fries|stuffed\s+potatoes?|twice\s+baked|pot\s+pies?|hot\s+pockets?|pizza\s+rolls?|bagel\s+bites?|corn\s+dogs?|fish\s+sticks?|chicken\s+nuggets?|chicken\s+tenders?|chicken\s+strips?|breaded\s+shrimp|breakfast\s+sandwich(?:es)?|texas\s+toast|garlic\s+bread|garlic\s+knots?|garlic\s+toast|steamfresh|ore-ida|pictsweet|birds\s+eye|new\s+york\s+bakery|cole'?s|sister\s+schubert'?s?|innovasian|tai\s+pei|frozen\s+pizza|frozen\s+dinners?|frozen\s+meals?|cool\s+whip|blue\s+bell|breyers|ben\s*&\s*jerry|haagen-dazs|talenti|crav'?n(?:\s+flavor)?\s+.*?\b(?:potatoes?|fries|crowns?|wedges|tots?|pizza|nuggets?|strips?|tenders?|waffles?|pancakes?|garlic|toast|bread|meals?|dinners?|skillets?|bites?|breakfast\s+sandwich(?:es)?))\b/i;
const DEPT_MEAT_SEAFOOD_RE = /\b(?:beef|steak|ribeye|sirloin|brisket|chuck\s+roast|ground\s+beef|ground\s+chuck|ground\s+round|chicken|fryer|wings|thighs|drumsticks|breasts?|tenderloins?|rotisserie|pork|boston\s+butt|pork\s+butt|pork\s+loin|pork\s+chops?|ribs|spare\s+ribs|baby\s+back|bacon|sausage|boudin|andouille|tasso|ham|turkey|lamb|veal|hot\s+dogs?|franks|bologna|deli\s+meat|lunchmeat|pepperoni|salami|salmon|tilapia|catfish|cod|flounder|trout|tuna\s+steak|crab|shrimp|crawfish|lobster|oysters?|scallops?|seafood|fish\s+fillets?)\b/i;
const DEPT_MEAT_EXCLUSION_RE = /\b(?:soup|broth|stock|ramen|noodles?|bouillon|flavor(?:ed)?)\b/i;
const DEPT_PRODUCE_RE = /\b(?:apples?|bananas?|oranges?|mandarins?|clementines?|tangerines?|grapefruit|lemons?|limes?|strawberries|blueberries|blackberries|raspberries|grapes?|watermelon|cantaloupe|honeydew|melon|pineapple|mangoes?|mango|peaches?|pears?|plums?|avocados?|tomatoes?|roma\s+tomatoes?|potatoes?|russet|sweet\s+potatoes?|yams?|onions?|garlic|lettuce|romaine|spinach|kale|salad\s+blend|broccoli|cauliflower|carrots?|celery|cucumbers?|bell\s+peppers?|jalapenos?|squash|zucchini|mushrooms?|asparagus|green\s+beans?|corn\s+on\s+the\s+cob|cabbage|cilantro|fresh\s+herbs?|produce)\b/i;
const DEPT_PRODUCE_EXCLUSION_RE = /\b(?:juice|chips?|pie|canned|sauce|salsa|jam|jelly|preserves|candy|soda|bread|toast|knots?|rolls?|buns?|bagels?|fries|tots?|crowns?|wedges|hash\s*browns?|mashed|scalloped|au\s+gratin|flakes|instant|crispy|crunchy|seasoned|breaded|battered|stuffed|crav'?n|pizza|pasta|ravioli|pierog(?:i|ies)|soup|chowder|butter|spread|dip|hummus|seasoning|salt|powder|waffles?|pancakes?|muffins?|turnover|strudel|cake|cookies?|crackers?|crisps?|skins?)\b/i;
const DEPT_DAIRY_RE = /\b(?:milk|whole\s+milk|vitamin\s+d\s+milk|buttermilk|lactaid|fairlife|cheese|cheddar|mozzarella|colby\s+jack|monterey\s+jack|swiss|provolone|cream\s+cheese|cottage\s+cheese|ricotta|butter|margarine|country\s+crock|kerrygold|land\s+o\s*lakes|yogurt|greek\s+yogurt|chobani|yoplait|oikos|sour\s+cream|heavy\s+cream|half\s*&\s*half|half\s+and\s+half|creamer|coffee\s+mate|eggs|biscuits|crescent\s+rolls|cinnamon\s+rolls|orange\s+juice|refrigerated)\b/i;
const DEPT_DAIRY_EXCLUSION_RE = /\b(?:peanut\s+butter|almond\s+butter|apple\s+butter|milk\s+chocolate|mac\s*(?:&|and)\s*cheese|evaporated|condensed|powdered|dry\s+milk)\b/i;
const DEPT_SNACKS_DRINKS_RE = /\b(?:soda|cola|coca-cola|coke|pepsi|dr\s+pepper|sprite|mountain\s+dew|root\s+beer|7up|fanta|water|sparkling\s+water|la\s+croix|topo\s+chico|bottled\s+water|gatorade|powerade|bodyarmor|energy\s+drink|monster|red\s+bull|celsius|coffee|k-cups?|espresso|tea|sweet\s+tea|lemonade|juice|beer|wine|seltzer|chips|doritos|lay'?s|ruffles|cheetos|tostitos|pringles|fritos|crackers?|cheez-it|goldfish|ritz|triscuit|cookies?|oreo|chips\s+ahoy|pretzels?|popcorn|nuts|almonds|cashews|peanuts|candy|chocolate|m&m|snickers|reese|skittles|gummies|fruit\s+snacks?|granola\s+bars?|trail\s+mix)\b/i;
const DEPT_PANTRY_CEREAL_RE = /\b(?:cereal|cheerios|frosted\s+flakes|mini-wheats|mini\s+wheats|shredded\s+wheat|honey\s+bunches|raisin\s+bran|corn\s+flakes|oatmeal|oats|grits|pancake\s+mix|syrup|flour|sugar|brown\s+sugar|cornmeal|baking|yeast|vanilla\s+extract|pasta|spaghetti|macaroni|penne|ramen|rice|beans|canned|soup|broth|chili|tomato\s+sauce|pasta\s+sauce|marinara|ketchup|mustard|mayonnaise|mayo|salad\s+dressing|ranch|bbq\s+sauce|hot\s+sauce|soy\s+sauce|vinegar|olive\s+oil|vegetable\s+oil|cooking\s+oil|peanut\s+butter|jelly|jam|honey|bread|buns|rolls|tortillas|bagels|crackers|spice|seasoning|salt|pepper|coffee\s+filters|mac\s*(?:&|and)\s*cheese)\b/i;

const TOKEN_STOPWORDS = new Set([
    'a', 'an', 'and', 'as', 'at', 'bag', 'bottle', 'box', 'buy', 'can', 'carton',
    'choice', 'club', 'coupon', 'ct', 'deal', 'digital', 'ea', 'each', 'family',
    'fl', 'for', 'free', 'fresh', 'from', 'gal', 'get', 'grade', 'in', 'jar',
    'lb', 'lbs', 'limit', 'mix', 'new', 'now', 'of', 'on', 'or', 'original',
    'oz', 'pack', 'packs', 'per', 'pk', 'pound', 'pounds', 'price', 'promo',
    'save', 'select', 'selected', 'size', 'special', 'the', 'to', 'tub', 'usda',
    'value', 'varieties', 'variety', 'with'
]);

function getSavedBrowseViewMode() {
    try {
        const saved = localStorage.getItem(BROWSE_VIEW_STORAGE_KEY);
        return saved === 'list' ? 'list' : 'grid';
    } catch (_) {
        return 'grid';
    }
}

function saveBrowseViewMode(mode) {
    try {
        localStorage.setItem(BROWSE_VIEW_STORAGE_KEY, mode);
    } catch (_) {}
}

// Application State
const state = {
    currentTab: 'pricebook',
    watchlist: [],
    currentAds: [],
    rawFeed: [],
    weeklyPicks: [],
    aiCache: new Map(),
    picksDrawerOpen: false,
    picksPermissionError: false,
    bigstarFlyer: null,
    bigstarViewMode: 'deals',
    bigstarPageIndex: 0,
    bigstarZoom: 'fit',
    detailModalRawId: null,
    syncState: {
        status: 'idle',
        last_ad_scan: null,
        last_baseline_refresh: null,
        trigger_request: 'none',
        bigstar_pages: []
    },
    expandedRows: new Set(),
    collapsedBrowseDepts: new Set(),
    editingBaselineId: null,
    unsubscribes: [],
    filters: {
        beatsBaselineOnly: false,
        priorityOnly: false,
        category: 'all',
        store: 'all',
        searchQuery: ''
    },
    rawFeedFilters: {
        store: 'all',
        showSecondaryInAll: false,
        department: 'all',
        searchQuery: '',
        sortBy: 'store_dept',
        viewMode: getSavedBrowseViewMode(),
        chips: {
            tracked: false,
            bogo: false,
            multibuy: false,
            coupon: false,
            activeNow: false,
            upcoming: false
        },
        page: 1,
        pageSize: 48
    }
};

// UI Elements Cache
const elements = {};
let modalPreviewTimer = null;

// Initialize application
document.addEventListener('DOMContentLoaded', async () => {
    cacheDOMElements();
    setupTabNavigation();
    setupFilterListeners();
    setupBrowseControls();
    setupModalListeners();
    setupBigStarViewerControls();
    setupSyncActionButtons();
    updateBrowseViewToggleUI();
    updatePicksBadge();

    try {
        await ensureAuthReady();
    } catch (err) {
        console.warn('Auth initialization note:', err);
    }
    initFirestoreListeners();
});

function cacheDOMElements() {
    elements.tabs = document.querySelectorAll('.tab-btn');
    elements.tabContents = document.querySelectorAll('.tab-content');

    // Status Bar & Header Elements
    elements.statusPill = document.getElementById('status-pill');
    elements.statusText = document.getElementById('status-text');
    elements.lastScanTime = document.getElementById('last-scan-time');
    elements.statDealsBeating = document.getElementById('stat-deals-beating');
    elements.statPriorityDeals = document.getElementById('stat-priority-deals');
    elements.statTotalTracked = document.getElementById('stat-total-tracked');
    elements.btnOpenPicks = document.getElementById('btn-open-picks');
    elements.picksCountBadge = document.getElementById('picks-count-badge');

    // Controls
    elements.btnRematchNow = document.getElementById('btn-rematch-now');
    elements.btnExportCsv = document.getElementById('btn-export-csv');

    // Tab 1 Filter controls
    elements.filterBeats = document.getElementById('filter-beats');
    elements.filterPriority = document.getElementById('filter-priority');
    elements.filterCategory = document.getElementById('filter-category');
    elements.filterStore = document.getElementById('filter-store');
    elements.filterSearch = document.getElementById('filter-search');

    // Tables & Containers
    elements.priceBookBody = document.getElementById('pricebook-tbody');
    elements.watchlistBody = document.getElementById('watchlist-tbody');

    // Tab 2 Browse Circulars Elements
    elements.browseStoreRibbon = document.getElementById('browse-store-ribbon');
    elements.bigstarModeBar = document.getElementById('bigstar-mode-bar');
    elements.btnBigstarModeDeals = document.getElementById('btn-bigstar-mode-deals');
    elements.btnBigstarModeFlyer = document.getElementById('btn-bigstar-mode-flyer');
    elements.browseBigstarViewer = document.getElementById('browse-bigstar-viewer');
    elements.manageLastAdScan = document.getElementById('manage-last-ad-scan');
    elements.manageLastBaselineRefresh = document.getElementById('manage-last-baseline-refresh');
    elements.bigstarStoreTitle = document.getElementById('bigstar-store-title');
    elements.bigstarPageCounter = document.getElementById('bigstar-page-counter');
    elements.bigstarViewport = document.getElementById('bigstar-viewport');
    elements.bigstarMainImg = document.getElementById('bigstar-main-img');
    elements.bigstarThumbs = document.getElementById('bigstar-thumbs');
    elements.bigstarSourceLink = document.getElementById('bigstar-source-link');
    elements.btnBigstarPrev = document.getElementById('btn-bigstar-prev');
    elements.btnBigstarNext = document.getElementById('btn-bigstar-next');
    elements.browseItemsSection = document.getElementById('browse-items-section');
    elements.browseDeptBar = document.getElementById('browse-dept-bar');
    elements.browseSort = document.getElementById('browse-sort');
    elements.btnViewGrid = document.getElementById('btn-view-grid');
    elements.btnViewList = document.getElementById('btn-view-list');
    elements.browseQuickChips = document.getElementById('browse-quick-chips');
    elements.rawFeedContainer = document.getElementById('raw-feed-container');
    elements.rawFeedSearch = document.getElementById('raw-feed-search');
    elements.rawFeedCount = document.getElementById('raw-feed-count');
    elements.rawFeedPagination = document.getElementById('raw-feed-pagination');
    elements.btnLoadMoreRaw = document.getElementById('btn-load-more-raw');

    // Modals & Drawer
    elements.trackModal = document.getElementById('track-item-modal');
    elements.trackForm = document.getElementById('track-item-form');
    elements.modalTitle = document.getElementById('modal-title');
    elements.modalPreviewCount = document.getElementById('modal-preview-count');
    elements.modalPreviewList = document.getElementById('modal-preview-list');
    elements.detailModal = document.getElementById('circular-detail-modal');
    elements.detailModalBadges = document.getElementById('detail-modal-badges');
    elements.detailModalBody = document.getElementById('detail-modal-body');
    elements.detailModalActions = document.getElementById('detail-modal-actions');
    elements.picksDrawerBackdrop = document.getElementById('picks-drawer-backdrop');
    elements.picksDrawer = document.getElementById('picks-drawer');
    elements.picksDrawerSummary = document.getElementById('picks-drawer-summary');
    elements.picksDrawerBody = document.getElementById('picks-drawer-body');
}

// ----------------------------------------------------
// Shared Utilities & Formatting Helpers
// ----------------------------------------------------
function escapeHtml(val) {
    if (val === null || val === undefined) return '';
    return String(val)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function slugifyStore(store) {
    return (store || 'store').toLowerCase().replace(/[^a-z0-9]/g, '_').replace(/^_+|_+$/g, '');
}

function getDealTiming(ad) {
    const hasDates = !!(ad && (ad.valid_from || ad.valid_to));
    const dyn = formatValidWindow(ad?.valid_from, ad?.valid_to);
    const isUpcoming = hasDates ? dyn.isUpcoming : !!ad?.is_upcoming;
    const isExpired = hasDates ? dyn.isExpired : !!ad?.is_expired;
    const windowStr = hasDates ? dyn.windowStr : (ad?.date_window_str || null);
    return { windowStr, isUpcoming, isExpired };
}

async function commitInChunks(firestoreDb, operations, chunkSize = 400) {
    for (let i = 0; i < operations.length; i += chunkSize) {
        const chunk = operations.slice(i, i + chunkSize);
        const batch = writeBatch(firestoreDb);
        for (const op of chunk) {
            if (op.type === 'set') {
                batch.set(op.ref, op.data, op.options || {});
            } else if (op.type === 'update') {
                batch.update(op.ref, op.data);
            } else if (op.type === 'delete') {
                batch.delete(op.ref);
            }
        }
        await batch.commit();
    }
}

function escapeCsvField(val) {
    if (val === null || val === undefined) return '';
    const str = String(val);
    if (/[",\r\n]/.test(str)) {
        return `"${str.replace(/"/g, '""')}"`;
    }
    return str;
}

function isSecondaryStore(merchant) {
    return SECONDARY_STORE_NAMES.has(getCanonicalStoreName(merchant));
}

function getStoreSortRank(canonicalStore) {
    const idx = PRIMARY_STORE_ORDER.indexOf(canonicalStore);
    if (idx !== -1) return idx;
    if (canonicalStore === 'Dollar General') return 100;
    if (canonicalStore === 'Target') return 101;
    return 50;
}

function getMacsLocationBadge(raw) {
    if (!raw) return null;
    const locs = Array.isArray(raw.locations) ? raw.locations : [];
    if (locs.length >= 2) return 'Monroe & W. Monroe';
    if (locs.length === 1) {
        return locs[0].toLowerCase().includes('west') ? 'W. Monroe' : 'Monroe';
    }
    const merch = String(raw.merchant || '').toLowerCase();
    if (merch.includes('west monroe')) return 'W. Monroe';
    if (merch.includes('(monroe)')) return 'Monroe';
    if (merch.includes("mac's") || merch.includes('macs fresh')) return 'Monroe & W. Monroe';
    return null;
}

function normalizeDeptText(raw) {
    const joined = [raw?.name || '', raw?.description || '', raw?.brand || ''].join(' ');
    return joined.replace(/[\u2018\u2019`]/g, "'").replace(/\s+/g, ' ').trim();
}

function resolveRawWithAiCache(raw) {
    if (!raw) return raw;
    const fp = buildAiCacheKey(raw);
    const cached = state.aiCache.get(fp);
    if (!cached) return raw;

    const merged = { ...raw };
    if (cached.department && DEPARTMENTS_ORDER.includes(cached.department)) {
        merged.ai_cached_department = cached.department;
        merged.department_source = cached.source === 'user_override' ? 'user_override' : 'ai_cache';
    }
    if (cached.pricing_mode === 'per_lb' || cached.pricing_mode === 'per_package') {
        merged.ai_pricing_mode = cached.pricing_mode;
    }
    if (cached.extracted_size && cached.extracted_unit) {
        merged.ai_extracted_size = cached.extracted_size;
        merged.ai_extracted_unit = cached.extracted_unit;
    }
    if (Array.isArray(cached.excluded_watchlist_ids) && cached.excluded_watchlist_ids.length > 0) {
        const excl = new Set((raw.excluded_watchlist_ids || []).map(String));
        for (const w of cached.excluded_watchlist_ids) {
            if (w) excl.add(String(w));
        }
        merged.excluded_watchlist_ids = Array.from(excl);
    }
    return merged;
}

function mapUpstreamDepartment(rawCategories, text) {
    if (!rawCategories) return null;
    const cats = Array.isArray(rawCategories) ? rawCategories : [rawCategories];
    for (const rawC of cats) {
        const c = String(rawC || '').trim().toLowerCase();
        if (!c || ['grocery', 'groceries', 'food', 'food items', 'fresh & frozen vegetables', 'other'].includes(c)) {
            continue;
        }
        if (c.includes('frozen') || c.includes('ice cream')) return 'Frozen';
        if (c.includes('pet') || c.includes('household') || c.includes('cleaning') || c.includes('paper') || c.includes('health') || c.includes('beauty')) {
            return 'Household & Pet';
        }
        if (c.includes('meat') || c.includes('seafood') || c.includes('poultry') || c.includes('deli meat')) {
            if (!DEPT_MEAT_EXCLUSION_RE.test(text)) return 'Meat & Seafood';
        }
        if (c.includes('dairy') || c.includes('refrigerated') || c.includes('cheese') || c.includes('eggs')) {
            if (!DEPT_DAIRY_EXCLUSION_RE.test(text)) return 'Dairy & Refrigerated';
        }
        if (c.includes('produce') || c.includes('fresh fruit') || c.includes('fresh vegetable')) {
            if (!DEPT_PRODUCE_EXCLUSION_RE.test(text) && !DEPT_FROZEN_RE.test(text)) return 'Produce';
        }
        if (c.includes('snack') || c.includes('beverage') || c.includes('drink') || c.includes('candy') || c.includes('soda')) {
            return 'Snacks & Drinks';
        }
        if (c.includes('pantry') || c.includes('cereal') || c.includes('condiment') || c.includes('pasta') || c.includes('baking')) {
            if (!DEPT_FROZEN_RE.test(text)) return 'Pantry & Cereal';
        }
    }
    return null;
}

function getItemDepartment(raw) {
    const resolved = resolveRawWithAiCache(raw);
    const cachedDept = resolved?.ai_cached_department;
    if (cachedDept && DEPARTMENTS_ORDER.includes(cachedDept)) {
        return cachedDept;
    }
    const existing = resolved?.department;
    const text = normalizeDeptText(resolved);

    // If stored department is valid and NOT a false Produce tag caused by older rules, trust it
    if (existing && DEPARTMENTS_ORDER.includes(existing) && existing !== 'Other Grocery') {
        if (existing === 'Produce' && (DEPT_FROZEN_RE.test(text) || DEPT_PRODUCE_EXCLUSION_RE.test(text))) {
            // Fall through to re-classify stale Produce items (e.g. Crav'n Flavor Potatoes / Garlic Bread)
        } else {
            return existing;
        }
    }

    const upstreamDept = mapUpstreamDepartment(resolved?.raw_categories, text);
    if (upstreamDept) return upstreamDept;

    if (DEPT_HOUSEHOLD_PET_RE.test(text)) return 'Household & Pet';
    if (DEPT_FROZEN_RE.test(text)) {
        if (
            /\bfresh\b/i.test(text)
            && !/\bfrozen\b|\bbreaded\b|\bbattered\b|\bcrispy\b|\bnuggets?\b/i.test(text)
            && DEPT_MEAT_SEAFOOD_RE.test(text)
            && !DEPT_MEAT_EXCLUSION_RE.test(text)
        ) {
            return 'Meat & Seafood';
        }
        return 'Frozen';
    }
    if (DEPT_MEAT_SEAFOOD_RE.test(text) && !DEPT_MEAT_EXCLUSION_RE.test(text)) return 'Meat & Seafood';
    if (DEPT_PRODUCE_RE.test(text) && !DEPT_PRODUCE_EXCLUSION_RE.test(text)) return 'Produce';
    if (DEPT_DAIRY_RE.test(text) && !DEPT_DAIRY_EXCLUSION_RE.test(text)) return 'Dairy & Refrigerated';
    if (DEPT_SNACKS_DRINKS_RE.test(text)) return 'Snacks & Drinks';
    if (DEPT_PANTRY_CEREAL_RE.test(text)) return 'Pantry & Cereal';
    return 'Other Grocery';
}

function resolveAdLinks(obj) {
    if (!obj) return { storeAdUrl: null, flippUrl: null, adUrl: null, flyerPageIndex: null };
    let storeAdUrl = obj.store_ad_url || null;
    let flippUrl = obj.flipp_url || null;
    const canonStore = getCanonicalStoreName(obj.merchant || obj.store);
    const itemId = String(obj.raw_id || obj.item_id || obj.id || '');
    const numericIdMatch = itemId.match(/(\d{6,})$/);

    if (!flippUrl && (obj.source === 'Flipp' || (numericIdMatch && ['Super 1 Foods', "Brookshire's", 'Walmart', "Sam's Club", 'Dollar General', 'Target'].includes(canonStore)))) {
        if (numericIdMatch) {
            flippUrl = `https://flipp.com/en-us/monroe-la/item/${numericIdMatch[1]}`;
        } else if (obj.flyer_id && /^\d+$/.test(String(obj.flyer_id))) {
            flippUrl = `https://flipp.com/en-us/monroe-la/weekly_ad/${obj.flyer_id}`;
        }
    }
    if (!storeAdUrl && canonStore === "Mac's Fresh Market") {
        storeAdUrl = 'https://www.macsfreshmarket.com/weekly-ad';
    } else if (!storeAdUrl && canonStore === 'Spring Market') {
        storeAdUrl = 'https://springmarket.com/weekly-ad';
    } else if (!storeAdUrl && canonStore === 'Big Star / Harvest Foods') {
        storeAdUrl = 'https://www.bigstarla.com/WeeklyAd/Store/3152/';
    }

    const adUrl = obj.ad_url || storeAdUrl || flippUrl || null;
    const flyerPageIndex = (obj.flyer_page_index !== null && obj.flyer_page_index !== undefined && Number.isFinite(Number(obj.flyer_page_index)))
        ? Number(obj.flyer_page_index)
        : null;
    return { storeAdUrl, flippUrl, adUrl, flyerPageIndex };
}

function getRawSizeAndUnitReadout(raw) {
    const resolved = resolveRawWithAiCache(raw);
    const estUnit = inferQuickUnit(resolved);
    const norm = normalizeDeal(resolved, { target_unit: estUnit, default_package_size: null });

    const extSize = norm.extracted_size !== null && norm.extracted_size !== undefined
        ? Number(norm.extracted_size)
        : (raw?.extracted_size !== null && raw?.extracted_size !== undefined ? Number(raw.extracted_size) : null);
    const extUnit = norm.extracted_unit || raw?.extracted_unit || null;
    const isPerLbAd = !!norm.is_per_lb_ad;
    const hasPackSize = extSize !== null && Number.isFinite(extSize) && extSize > 0 && extUnit && !(extSize === 1 && extUnit === 'ea');

    let sizePillText = '';
    if (hasPackSize) {
        const sizeNumStr = Number(extSize.toFixed(2)).toString();
        sizePillText = (isPerLbAd && extUnit === 'lb' && extSize > 1)
            ? `${sizeNumStr} lb pack`
            : `${sizeNumStr} ${extUnit}`;
    }

    let unitPriceText = '';
    let packCheckoutText = '';
    if (norm.normalized_unit_price !== null && Number.isFinite(norm.normalized_unit_price)) {
        if (isPerLbAd && extUnit === 'lb' && extSize > 1 && norm.register_pack_price) {
            packCheckoutText = `~$${Number(norm.register_pack_price).toFixed(2)}/pack`;
        } else if (hasPackSize && norm.target_unit && norm.target_unit !== 'ea') {
            unitPriceText = `$${Number(norm.normalized_unit_price).toFixed(2)}/${norm.target_unit}`;
        }
    }

    return {
        norm,
        isPerLbAd,
        sizePillText,
        unitPriceText,
        packCheckoutText
    };
}

function getRawDealMeta(raw) {
    const allText = [
        raw?.name || '',
        raw?.description || '',
        raw?.sale_story || '',
        raw?.price_text || '',
        raw?.pre_price_text || '',
        raw?.post_price_text || ''
    ].join(' ').trim();

    const bogoInfo = extractBogoInfo(allText);
    const isBogo = raw?.is_bogo !== undefined ? !!raw.is_bogo : bogoInfo.isBogo;
    const mb = extractMultiBuy(allText);
    const isMultibuy = raw?.is_multibuy !== undefined ? !!raw.is_multibuy : (mb !== null);
    const isDigitalCoupon = raw?.is_digital_coupon !== undefined
        ? !!raw.is_digital_coupon
        : /\bdigital\s+coupon\b|\bwith\s+coupon\b|\be-coupon\b/i.test(allText);

    const rawPriceCandidate = raw?.current_price !== undefined && raw?.current_price !== null ? raw.current_price : raw?.price;
    let numericPrice = parseNumeric(rawPriceCandidate);
    if (numericPrice === null && mb) {
        numericPrice = parseFloat((mb.total / mb.qty).toFixed(2));
    }
    if (numericPrice === null && raw?.price_text) {
        numericPrice = parseNumeric(raw.price_text);
    }

    const origPrice = parseNumeric(raw?.original_price);
    let discountPct = raw?.discount_pct !== undefined && raw?.discount_pct !== null ? Number(raw.discount_pct) : null;
    if (discountPct === null && origPrice && numericPrice && origPrice > numericPrice) {
        discountPct = parseFloat((((origPrice - numericPrice) / origPrice) * 100).toFixed(1));
    }

    const timing = formatValidWindow(raw?.valid_from, raw?.valid_to);
    return {
        isBogo,
        isMultibuy,
        isDigitalCoupon,
        multibuy: mb,
        numericPrice,
        origPrice,
        discountPct,
        windowStr: timing.windowStr,
        isUpcoming: timing.isUpcoming,
        isExpired: timing.isExpired
    };
}

function isComboDeal(deal) {
    if (!deal) return false;
    if (deal.is_combo_ad) return true;
    if (deal.notes_str && String(deal.notes_str).toLowerCase().includes('combo ad')) return true;
    if (Array.isArray(deal.notes) && deal.notes.some(n => String(n).toLowerCase().includes('combo ad'))) return true;
    return false;
}

function formatVerificationModeLabel(mode) {
    if (mode === 'auto_url') return 'Auto URL';
    if (mode === 'auto_search') return 'Auto Search';
    if (mode === 'manual') return 'Manual';
    return 'Unverified';
}

function renderBaselineVerifiedBadge(item) {
    const source = item?.baseline_source || 'Walmart';
    const rawTs = item?.baseline_verified_at || item?.baseline_updated_at || null;
    const rawMode = item?.baseline_verification_mode || (item?.baseline_verified_at ? 'auto_search' : (item?.baseline_updated_at ? 'manual' : 'unverified'));
    const modeLabel = formatVerificationModeLabel(rawMode);

    let ageDays = null;
    let exactStr = 'Never verified';
    if (rawTs) {
        const parsed = new Date(rawTs);
        if (!isNaN(parsed.getTime())) {
            const diffMs = Math.max(0, Date.now() - parsed.getTime());
            ageDays = Math.floor(diffMs / 86400000);
            exactStr = `${parsed.toLocaleDateString()} ${parsed.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
        }
    }

    const tooltip = `${source} | ${modeLabel} | ${exactStr}`;
    const isFresh = ageDays !== null && ageDays <= 30;

    if (isFresh) {
        let suffix = `${ageDays}d ago`;
        if (ageDays === 0) {
            suffix = (rawMode === 'auto_url' || rawMode === 'auto_search') ? 'Auto' : 'Today';
        }
        return `<span class="badge badge-verified mt-1" title="${escapeHtml(tooltip)}"><i class="fas fa-check-circle"></i> ${escapeHtml(source)} &bull; ${escapeHtml(suffix)}</span>`;
    }

    const staleLabel = ageDays !== null ? `Verify (${ageDays}d)` : 'Verify';
    return `<span class="badge badge-stale mt-1" title="${escapeHtml(tooltip)}"><i class="fas fa-exclamation-triangle"></i> ${escapeHtml(source)} &bull; ${escapeHtml(staleLabel)}</span>`;
}

// ----------------------------------------------------
// Firestore Real-Time Subscriptions
// ----------------------------------------------------
function initFirestoreListeners() {
    state.unsubscribes.forEach(unsub => {
        try { unsub(); } catch (_) {}
    });
    state.unsubscribes = [];

    // 1. Sync State Listener
    const unsubSync = onSnapshot(doc(db, GROCERY_COLLECTIONS.sync_state, GROCERY_DEFAULTS.sync_state_doc_id), (docSnap) => {
        if (docSnap.exists()) {
            state.syncState = { ...state.syncState, ...docSnap.data() };
            updateSyncUI();
            if (state.currentTab === 'rawfeed') renderRawFeed();
        }
    }, (err) => console.warn('Sync state listener note:', err));
    state.unsubscribes.push(unsubSync);

    // 2. Big Star Flyer Document Listener
    const unsubBigStar = onSnapshot(doc(db, GROCERY_COLLECTIONS.sync_state, 'bigstar_flyer'), (docSnap) => {
        state.bigstarFlyer = docSnap.exists() ? docSnap.data() : null;
        if (state.currentTab === 'rawfeed') renderRawFeed();
    }, (err) => console.warn('Big Star flyer listener note:', err));
    state.unsubscribes.push(unsubBigStar);

    // 3. Watchlist Listener
    const unsubWatchlist = onSnapshot(collection(db, GROCERY_COLLECTIONS.watchlist), (snapshot) => {
        state.watchlist = snapshot.docs.map(d => ({ id: d.id, ...d.data() }));
        updateCategoryOptions();
        renderAll();
        if (state.currentTab === 'rawfeed') renderRawFeed();
    }, (err) => console.error('Watchlist listener error:', err));
    state.unsubscribes.push(unsubWatchlist);

    // 4. Current Ads Listener
    const unsubAds = onSnapshot(collection(db, GROCERY_COLLECTIONS.ads_current), (snapshot) => {
        state.currentAds = snapshot.docs.map(d => ({ id: d.id, ...d.data() }));
        updateStoreOptions();
        renderAll();
        if (state.currentTab === 'rawfeed') renderRawFeed();
    }, (err) => console.error('Current ads listener error:', err));
    state.unsubscribes.push(unsubAds);

    // 5. Weekly Raw Feed Listener
    const unsubRaw = onSnapshot(collection(db, GROCERY_COLLECTIONS.raw_feed), (snapshot) => {
        state.rawFeed = snapshot.docs.map(d => ({ id: d.id, ...d.data() }));
        renderRawFeed();
    }, (err) => console.error('Raw feed listener error:', err));
    state.unsubscribes.push(unsubRaw);

    // 6. Weekly Picks Listener
    const unsubPicks = onSnapshot(collection(db, GROCERY_COLLECTIONS.weekly_picks), (snapshot) => {
        state.picksPermissionError = false;
        state.weeklyPicks = snapshot.docs.map(d => ({ id: d.id, ...d.data() }));
        updatePicksBadge();
        renderPicksDrawer();
        renderPriceBook();
        if (state.currentTab === 'rawfeed') renderRawFeed();
        if (state.detailModalRawId) renderCircularDetailModal(state.detailModalRawId);
    }, (err) => {
        console.warn('Weekly picks listener note:', err.message || err);
        if (err && err.code === 'permission-denied') {
            state.picksPermissionError = true;
            renderPicksDrawer();
        }
    });
    // 7. Learned AI & User Override Cache Listener
    const unsubAiCache = onSnapshot(collection(db, GROCERY_COLLECTIONS.ai_cache), (snapshot) => {
        const nextMap = new Map();
        for (const d of snapshot.docs) {
            const data = { id: d.id, ...d.data() };
            if (data.fingerprint) {
                nextMap.set(data.fingerprint, data);
            }
        }
        state.aiCache = nextMap;
        renderPriceBook();
        if (state.currentTab === 'rawfeed') renderRawFeed();
        if (state.detailModalRawId) renderCircularDetailModal(state.detailModalRawId);
    }, (err) => console.warn('AI cache listener note:', err.message || err));
    state.unsubscribes.push(unsubAiCache);
}

// ----------------------------------------------------
// UI Renderers (Summary, Tab 1, Tab 3)
// ----------------------------------------------------
function renderAll() {
    renderPriceBook();
    renderWatchlistTable();
    updateSummaryStats();
}

function updateSyncUI() {
    const isScanning = state.syncState.status === 'scanning' || state.syncState.trigger_request === 'processing';

    if (elements.statusText) {
        elements.statusText.textContent = isScanning ? 'Scanning Active...' : 'Idle / Up to Date';
    }
    if (elements.statusPill) {
        elements.statusPill.className = isScanning
            ? 'badge bg-amber-100 text-amber-800 border border-amber-300 status-pulsing'
            : 'badge bg-emerald-100 text-emerald-800 border border-emerald-300';
    }

    if (elements.lastScanTime && state.syncState.last_ad_scan) {
        const d = new Date(state.syncState.last_ad_scan);
        elements.lastScanTime.textContent = d.toLocaleDateString() + ' ' + d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    }
    if (elements.manageLastAdScan) {
        if (state.syncState.last_ad_scan) {
            const d = new Date(state.syncState.last_ad_scan);
            elements.manageLastAdScan.textContent = d.toLocaleDateString() + ' ' + d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
        } else {
            elements.manageLastAdScan.textContent = 'Never';
        }
    }
    if (elements.manageLastBaselineRefresh) {
        if (state.syncState.last_baseline_refresh) {
            const d = new Date(state.syncState.last_baseline_refresh);
            elements.manageLastBaselineRefresh.textContent = d.toLocaleDateString() + ' ' + d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
        } else {
            elements.manageLastBaselineRefresh.textContent = 'Not yet run';
        }
    }
}

function updateSummaryStats() {
    let dealsBeating = 0;
    let priorityDeals = 0;

    const adsByItem = {};
    for (const ad of state.currentAds) {
        const timing = getDealTiming(ad);
        if (timing.isExpired) continue;
        if (!adsByItem[ad.watchlist_id]) adsByItem[ad.watchlist_id] = [];
        adsByItem[ad.watchlist_id].push(ad);
    }

    for (const item of state.watchlist) {
        const itemAds = adsByItem[item.id] || [];
        const beating = itemAds.some(a => {
            const timing = getDealTiming(a);
            return !timing.isExpired && !timing.isUpcoming && a.beats_baseline;
        });
        if (beating) {
            dealsBeating++;
            if (item.is_priority) priorityDeals++;
        }
    }

    if (elements.statDealsBeating) elements.statDealsBeating.textContent = dealsBeating;
    if (elements.statPriorityDeals) elements.statPriorityDeals.textContent = priorityDeals;
    if (elements.statTotalTracked) elements.statTotalTracked.textContent = state.watchlist.length;
}

// ----------------------------------------------------
// Tab 1: Price Book (Main Spreadsheet View)
// ----------------------------------------------------
function isDealPicked(sourceType, sourceId) {
    const pickId = buildPickId(sourceType, sourceId);
    return state.weeklyPicks.some(p => p.id === pickId);
}

function renderPriceBook() {
    if (!elements.priceBookBody) return;

    const adsByItem = {};
    for (const ad of state.currentAds) {
        const timing = getDealTiming(ad);
        if (timing.isExpired) continue;
        if (!adsByItem[ad.watchlist_id]) adsByItem[ad.watchlist_id] = [];
        adsByItem[ad.watchlist_id].push(ad);
    }

    const filteredItems = state.watchlist.filter(item => {
        if (state.filters.priorityOnly && !item.is_priority) return false;
        if (state.filters.category !== 'all' && item.category !== state.filters.category) return false;

        const itemAds = adsByItem[item.id] || [];
        const hasBeatingDeal = itemAds.some(a => {
            const timing = getDealTiming(a);
            return !timing.isExpired && !timing.isUpcoming && a.beats_baseline;
        });
        if (state.filters.beatsBaselineOnly && !hasBeatingDeal) return false;

        if (state.filters.store !== 'all') {
            const hasStoreDeal = itemAds.some(a => (a.store || '').toLowerCase().includes(state.filters.store.toLowerCase()));
            if (!hasStoreDeal) return false;
        }

        if (state.filters.searchQuery) {
            const q = state.filters.searchQuery.toLowerCase();
            const matchName = (item.canonical_name || '').toLowerCase().includes(q);
            const matchBrand = (item.required_brands || []).some(b => b.toLowerCase().includes(q));
            if (!matchName && !matchBrand) return false;
        }

        return true;
    });

    if (filteredItems.length === 0) {
        elements.priceBookBody.innerHTML = `
            <tr>
                <td colspan="6" class="p-8 text-center text-slate-400">
                    <i class="fas fa-search text-3xl mb-2 text-slate-300"></i>
                    <p>No grocery items match the selected filters.</p>
                </td>
            </tr>`;
        return;
    }

    let html = '';
    const todayStr = getLocalTodayStr();

    for (const item of filteredItems) {
        const itemAds = adsByItem[item.id] || [];

        const activeDeals = itemAds.filter(a => {
            const timing = getDealTiming(a);
            return !timing.isExpired && !timing.isUpcoming;
        });
        activeDeals.sort((a, b) => (a.normalized_unit_price || 999) - (b.normalized_unit_price || 999));

        const upcomingDeals = itemAds.filter(a => {
            const timing = getDealTiming(a);
            return !timing.isExpired && timing.isUpcoming;
        });
        upcomingDeals.sort((a, b) => (a.normalized_unit_price || 999) - (b.normalized_unit_price || 999));

        const bestDeal = activeDeals[0] || upcomingDeals[0] || null;
        const bestTiming = bestDeal ? getDealTiming(bestDeal) : null;

        const isExpanded = state.expandedRows.has(item.id);
        const unit = item.target_unit || 'ea';
        const isStrict = item.brand_mode === 'strict';

        // Baseline HTML + Verified Badge
        const isEditingThisBaseline = state.editingBaselineId === item.id;
        const baselineVal = item.baseline_price_per_unit != null ? `$${Number(item.baseline_price_per_unit).toFixed(2)}` : '--';
        const verifiedBadgeHtml = renderBaselineVerifiedBadge(item);

        let baselineHtml = '';
        if (isEditingThisBaseline) {
            const baselineInputVal = item.baseline_price_per_unit ?? '';
            baselineHtml = `
                <div class="flex items-center gap-1" onclick="event.stopPropagation()">
                    <input type="number" step="0.01" id="input-baseline-${escapeHtml(item.id)}" value="${escapeHtml(baselineInputVal)}" class="w-20 px-1.5 py-1 text-sm border rounded-lg" />
                    <button type="button" onclick="saveInlineBaseline('${escapeHtml(item.id)}')" class="text-emerald-600 hover:text-emerald-700 p-1.5"><i class="fas fa-check"></i></button>
                    <button type="button" onclick="cancelInlineBaseline()" class="text-slate-400 hover:text-slate-600 p-1.5"><i class="fas fa-times"></i></button>
                </div>`;
        } else {
            baselineHtml = `
                <div>
                    <span class="editable-baseline font-semibold text-slate-700" onclick="event.stopPropagation(); startInlineBaseline('${escapeHtml(item.id)}')" title="Click to edit baseline">
                        ${baselineVal}<span class="text-xs text-slate-400">/${escapeHtml(unit)}</span>
                    </span>
                </div>
                <div class="mt-0.5">${verifiedBadgeHtml}</div>`;
        }

        // Date window & upcoming badge for best deal
        let dateBadgeHtml = '';
        if (bestDeal && bestTiming) {
            const displayWindow = bestTiming.windowStr;
            if (bestTiming.isUpcoming) {
                const upLabel = displayWindow || 'Upcoming';
                dateBadgeHtml = `<span class="badge badge-upcoming" title="Upcoming Preview Deal"><i class="fas fa-clock"></i> ${escapeHtml(upLabel)}</span>`;
            } else if (displayWindow) {
                dateBadgeHtml = `<span class="badge badge-date" title="Sale Window"><i class="far fa-calendar-alt"></i> ${escapeHtml(displayWindow)}</span>`;
            }
        }

        // Best Sale Column HTML (with 1-click + Pick Best on beating rows)
        let bestSaleHtml = '';
        if (bestDeal && bestDeal.normalized_unit_price != null) {
            const beat = !!bestDeal.beats_baseline;
            const savingsPct = bestDeal.savings_pct ? `${bestDeal.savings_pct}% off` : 'Beats Baseline';
            const beatBadge = beat
                ? `<span class="badge badge-beat ml-1"><i class="fas fa-arrow-down"></i> ${escapeHtml(savingsPct)}</span>`
                : '';
            const priceTextClass = beat ? 'text-emerald-700 text-base' : 'text-slate-800';
            const formattedBestPrice = Number(bestDeal.normalized_unit_price).toFixed(2);
            const bestPicked = isDealPicked('pricebook', bestDeal.id);
            const quickPickBtn = beat
                ? `<button type="button" onclick="event.stopPropagation(); addDealToPicks('${escapeHtml(bestDeal.id)}')" class="ml-auto px-2 py-0.5 rounded-lg text-[11px] font-bold border transition-all ${bestPicked ? 'bg-emerald-600 text-white border-emerald-600' : 'bg-amber-50 hover:bg-amber-100 text-amber-800 border-amber-200'}" title="Add best sale to This Week's Picks"><i class="fas ${bestPicked ? 'fa-check' : 'fa-plus'}"></i> ${bestPicked ? 'Picked' : 'Pick Best'}</button>`
                : '';

            bestSaleHtml = `
                <div class="flex items-center gap-1.5 flex-wrap">
                    <span class="font-bold ${priceTextClass}">
                        $${formattedBestPrice}<span class="text-xs font-normal text-slate-500">/${escapeHtml(unit)}</span>
                    </span>
                    ${beatBadge}
                    ${quickPickBtn}
                </div>
                <div class="flex items-center gap-1.5 flex-wrap mt-0.5">
                    <span class="text-xs text-slate-500 font-medium">${escapeHtml(bestDeal.store)}</span>
                    ${dateBadgeHtml}
                </div>`;
        } else {
            bestSaleHtml = `<span class="text-slate-400 text-sm">No circular sale this week</span>`;
        }

        // Notes / Conditions HTML
        let notesHtml = '';
        if (bestDeal && bestTiming) {
            const badges = [];
            if (isComboDeal(bestDeal)) {
                badges.push(`<span class="badge badge-combo"><i class="fas fa-layer-group"></i> Combo Ad &mdash; verify variant</span>`);
            }
            if (bestTiming.isUpcoming) {
                const upNote = bestTiming.windowStr || 'Upcoming';
                badges.push(`<span class="badge badge-upcoming"><i class="fas fa-clock"></i> ${escapeHtml(upNote)}</span>`);
            }
            if (bestDeal.is_bogo) {
                const bogoNote = bestDeal.notes_str && bestDeal.notes_str.includes('BOGO 1') ? 'BOGO 1\u00a2' : 'BOGO Free';
                badges.push(`<span class="badge badge-bogo"><i class="fas fa-tag"></i> ${bogoNote}</span>`);
            }
            if (bestDeal.is_digital_coupon) {
                badges.push(`<span class="badge badge-coupon"><i class="fas fa-ticket-alt"></i> Coupon</span>`);
            }
            for (const n of bestDeal.notes || []) {
                const ns = String(n);
                if (ns.startsWith('Limit')) {
                    badges.push(`<span class="badge badge-limit">${escapeHtml(ns)}</span>`);
                } else if (ns.includes('pack') || ns.includes('count') || ns.includes('oz') || ns.includes('lb')) {
                    if (!ns.includes('BOGO') && !ns.startsWith('Starts') && !ns.toLowerCase().includes('combo ad')) {
                        badges.push(`<span class="badge badge-store">${escapeHtml(ns)}</span>`);
                    }
                }
            }
            notesHtml = badges.join(' ') || `<span class="text-xs text-slate-400">Standard pack</span>`;
        } else {
            notesHtml = `<span class="text-slate-400 font-medium">&mdash;</span>`;
        }

        // Historical Low HTML
        let histLowHtml = '';
        if (item.historical_low_price != null) {
            const isFuture = item.historical_low_date && item.historical_low_date > todayStr;
            const histLowPriceStr = Number(item.historical_low_price).toFixed(2);
            const histDateClass = isFuture ? 'text-amber-600 font-semibold' : 'text-slate-400';
            const histStoreStr = item.historical_low_store || '';
            const histDateStr = item.historical_low_date || '';
            histLowHtml = `
                <div class="font-semibold text-slate-800">$${histLowPriceStr}<span class="text-xs text-slate-400">/${escapeHtml(unit)}</span></div>
                <div class="text-[11px] ${histDateClass}">${escapeHtml(histStoreStr)} (${escapeHtml(histDateStr)})</div>`;
        } else {
            histLowHtml = `<span class="text-slate-400 font-medium">&mdash;</span>`;
        }

        // Rolling Avg HTML
        const rollingAvgVal = item.rolling_avg_price != null ? Number(item.rolling_avg_price).toFixed(2) : null;
        const rollingAvgHtml = rollingAvgVal !== null
            ? `<span class="font-medium text-slate-700">$${rollingAvgVal}<span class="text-xs text-slate-400">/${escapeHtml(unit)}</span></span>`
            : `<span class="text-slate-400 font-medium">&mdash;</span>`;

        const starClass = item.is_priority ? 'fas fa-star star-active' : 'far fa-star star-inactive';
        const starTitle = item.is_priority
            ? 'Priority Alert: ON (Click to toggle)'
            : 'Passive Tracking (Click to make priority alert)';
        const reqBrandsStr = (item.required_brands || []).join(', ');
        const brandBadge = isStrict
            ? `<span class="badge badge-strict" title="Brand Strict Mode: ${escapeHtml(reqBrandsStr)}"><i class="fas fa-lock"></i> Strict</span>`
            : '';
        const rowBgClass = isExpanded ? 'bg-slate-50/60' : '';
        const chevronDir = isExpanded ? 'up' : 'down';

        html += `
            <tr class="hover:bg-slate-50/80 cursor-pointer transition-colors border-b border-slate-100 ${rowBgClass}" onclick="toggleRowExpand('${escapeHtml(item.id)}')">
                <td class="p-3.5 pl-4">
                    <div class="flex items-center gap-2.5">
                        <i class="${starClass} star-btn text-base" onclick="event.stopPropagation(); togglePriority('${escapeHtml(item.id)}', ${!item.is_priority})" title="${escapeHtml(starTitle)}"></i>
                        <div>
                            <div class="font-bold text-slate-800 text-sm flex items-center gap-1.5 flex-wrap">
                                <span>${escapeHtml(item.canonical_name)}</span>
                                ${brandBadge}
                                <span class="badge badge-store text-[11px] py-0">${escapeHtml(item.category)}</span>
                            </div>
                            <div class="text-[11px] text-slate-400">Unit: ${escapeHtml(unit)}</div>
                        </div>
                    </div>
                </td>
                <td class="p-3.5">${baselineHtml}</td>
                <td class="p-3.5">${bestSaleHtml}</td>
                <td class="p-3.5">${notesHtml}</td>
                <td class="p-3.5">${histLowHtml}</td>
                <td class="p-3.5 pr-4">
                    <div class="flex items-center justify-between">
                        <div>${rollingAvgHtml}</div>
                        <i class="fas fa-chevron-${chevronDir} text-slate-300 text-xs ml-2"></i>
                    </div>
                </td>
            </tr>`;

        // Expanded Drawer showing ALL active/upcoming store deals for this item
        if (isExpanded) {
            let drawerContent = '';
            if (itemAds.length === 0) {
                drawerContent = `<div class="p-4 text-center text-slate-400 text-sm italic">No store advertised this item in circulars this week.</div>`;
            } else {
                const sortedDrawerAds = [...itemAds].sort((a, b) => {
                    const aUp = getDealTiming(a).isUpcoming ? 1 : 0;
                    const bUp = getDealTiming(b).isUpcoming ? 1 : 0;
                    if (aUp !== bUp) return aUp - bUp;
                    return (a.normalized_unit_price || 999) - (b.normalized_unit_price || 999);
                });

                const drawerCardsHtml = sortedDrawerAds.map(ad => {
                    const adTiming = getDealTiming(ad);
                    const adWinDisplay = adTiming.windowStr;
                    let adDateBadge = '';
                    if (adTiming.isUpcoming) {
                        const upText = adWinDisplay || 'Upcoming';
                        adDateBadge = `<span class="badge badge-upcoming text-[10px] py-0"><i class="fas fa-clock"></i> ${escapeHtml(upText)}</span>`;
                    } else if (adWinDisplay) {
                        adDateBadge = `<span class="badge badge-date text-[10px] py-0"><i class="far fa-calendar-alt"></i> ${escapeHtml(adWinDisplay)}</span>`;
                    }

                    const adImgHtml = ad.image_url
                        ? `<img src="${escapeHtml(ad.image_url)}" alt="" class="w-16 h-16 object-contain rounded-lg bg-slate-50 border p-1 flex-shrink-0" />`
                        : `<div class="w-16 h-16 rounded-lg bg-slate-100 flex items-center justify-center text-slate-300 flex-shrink-0"><i class="fas fa-shopping-basket text-xl"></i></div>`;

                    const adBeatBadge = ad.beats_baseline
                        ? `<span class="badge badge-beat text-[10px] py-0">Beats Baseline</span>`
                        : '';
                    const adComboBadge = isComboDeal(ad)
                        ? `<span class="badge badge-combo text-[10px] py-0"><i class="fas fa-layer-group"></i> Combo Ad &mdash; verify variant</span>`
                        : '';

                    const adUnitPriceStr = (Number(ad.normalized_unit_price) || 0).toFixed(2);
                    const adPackHtml = ad.effective_price && ad.effective_price !== ad.normalized_unit_price
                        ? `<span class="text-xs font-normal text-slate-400">($${Number(ad.effective_price).toFixed(2)} pack)</span>`
                        : '';
                    const adNoteLine = ad.notes_str || ad.raw_description || '';
                    const picked = isDealPicked('pricebook', ad.id);
                    const pickBtnClass = picked
                        ? 'bg-emerald-600 text-white border-emerald-600'
                        : 'bg-amber-50 hover:bg-amber-100 text-amber-800 border-amber-200';
                    const pickBtnIcon = picked ? 'fa-check' : 'fa-plus';
                    const pickBtnText = picked ? 'Picked' : '+ Pick';
                    const links = resolveAdLinks(ad);
                    const extLinkTitle = links.storeAdUrl ? 'Open store ad' : 'View on Flipp';
                    const extLinkHtml = links.adUrl
                        ? `<a href="${escapeHtml(links.adUrl)}" target="_blank" rel="noopener noreferrer" onclick="event.stopPropagation()" class="btn-ext-link" title="${escapeHtml(extLinkTitle)}"><i class="fas fa-external-link-alt"></i></a>`
                        : '';

                    return `
                        <div class="bg-white rounded-xl border border-slate-200 p-3 shadow-xs flex gap-3 items-start">
                            ${adImgHtml}
                            <div class="flex-1 min-w-0">
                                <div class="flex justify-between items-start gap-1">
                                    <div class="font-bold text-xs text-slate-500 uppercase truncate">${escapeHtml(ad.store)}</div>
                                    <div class="flex items-center gap-1 flex-shrink-0 flex-wrap justify-end">
                                        ${adDateBadge}
                                        ${adBeatBadge}
                                    </div>
                                </div>
                                <div class="font-semibold text-sm text-slate-800 truncate" title="${escapeHtml(ad.raw_name)}">${escapeHtml(ad.raw_name)}</div>
                                <div class="flex items-center justify-between gap-2 mt-1">
                                    <div class="text-sm font-bold text-emerald-600">
                                        $${adUnitPriceStr}<span class="text-xs font-normal text-slate-500">/${escapeHtml(unit)}</span>
                                        ${adPackHtml}
                                    </div>
                                    <div class="flex items-center gap-1 flex-shrink-0">
                                        ${extLinkHtml}
                                        <button type="button" onclick="event.stopPropagation(); addDealToPicks('${escapeHtml(ad.id)}')" class="px-2.5 py-1 rounded-lg text-[11px] font-bold border transition-all flex items-center gap-1 flex-shrink-0 ${pickBtnClass}">
                                            <i class="fas ${pickBtnIcon}"></i> ${pickBtnText}
                                        </button>
                                    </div>
                                </div>
                                ${adComboBadge ? `<div class="mt-1">${adComboBadge}</div>` : ''}
                                <div class="text-[11px] text-slate-500 truncate mt-0.5">${escapeHtml(adNoteLine)}</div>
                            </div>
                        </div>`;
                }).join('');

                drawerContent = `
                    <div class="grid md:grid-cols-2 lg:grid-cols-3 gap-3 p-4">
                        ${drawerCardsHtml}
                    </div>`;
            }

            html += `
                <tr class="bg-slate-50 border-b border-slate-200">
                    <td colspan="6" class="p-0">
                        <div class="store-drawer open bg-slate-50 border-t border-dashed border-slate-200">
                            ${drawerContent}
                        </div>
                    </td>
                </tr>`;
        }
    }

    elements.priceBookBody.innerHTML = html;
}

// ----------------------------------------------------
// Tab 2: Redesigned Browse Circulars
// ----------------------------------------------------
function getBigStarPages() {
    if (state.bigstarFlyer && Array.isArray(state.bigstarFlyer.pages) && state.bigstarFlyer.pages.length > 0) {
        return state.bigstarFlyer.pages;
    }
    if (Array.isArray(state.syncState.bigstar_pages) && state.syncState.bigstar_pages.length > 0) {
        return state.syncState.bigstar_pages;
    }
    return [];
}

function buildRawMatchIndex() {
    const byRawId = new Map();

    // Index live currentAds first (always fresh with watchlist edits)
    for (const ad of state.currentAds) {
        if (getDealTiming(ad).isExpired) continue;
        const rId = String(ad.item_id || '');
        if (!rId) continue;
        if (!byRawId.has(rId)) {
            byRawId.set(rId, { watchlistIds: new Set(), beatsBaseline: false, deals: [] });
        }
        const entry = byRawId.get(rId);
        if (ad.watchlist_id) entry.watchlistIds.add(ad.watchlist_id);
        if (ad.beats_baseline) entry.beatsBaseline = true;
        entry.deals.push(ad);
    }

    return byRawId;
}

function getRawMatchStatus(raw, matchIndex) {
    const rawKey = String(raw.raw_id || raw.id || '');
    const indexed = matchIndex.get(rawKey);
    const exclSet = new Set((resolveRawWithAiCache(raw).excluded_watchlist_ids || []).map(String));
    const widSet = new Set((Array.isArray(raw.matched_watchlist_ids) ? raw.matched_watchlist_ids : []).filter(w => !exclSet.has(String(w))));
    if (indexed) {
        for (const wid of indexed.watchlistIds) {
            if (!exclSet.has(String(wid))) widSet.add(wid);
        }
    }
    const watchlistIds = Array.from(widSet);
    const beatsBaseline = Boolean((indexed && indexed.beatsBaseline) || (watchlistIds.length > 0 && raw.beats_baseline));
    return {
        isTracked: watchlistIds.length > 0,
        beatsBaseline,
        watchlistIds,
        primaryWatchlistId: watchlistIds[0] || null
    };
}

function getStoreDateSummary(storeItems) {
    let bestWindow = null;
    for (const it of storeItems) {
        const w = formatValidWindow(it.valid_from, it.valid_to);
        if (w.windowStr && !w.isUpcoming) {
            bestWindow = w.windowStr;
            break;
        }
        if (w.windowStr && !bestWindow) {
            bestWindow = w.windowStr;
        }
    }
    return bestWindow;
}

function renderBrowseStoreRibbon(nonExpiredRaw) {
    if (!elements.browseStoreRibbon) return;

    const groups = new Map();
    for (const it of nonExpiredRaw) {
        const cStore = getCanonicalStoreName(it.merchant);
        if (!groups.has(cStore)) groups.set(cStore, []);
        groups.get(cStore).push(it);
    }

    const primaryCount = nonExpiredRaw.filter(it => !isSecondaryStore(it.merchant)).length;
    const allCount = state.rawFeedFilters.showSecondaryInAll ? nonExpiredRaw.length : primaryCount;
    const selectedStore = state.rawFeedFilters.store;

    const pills = [];
    const allActiveClass = selectedStore === 'all' ? 'active' : '';
    pills.push(`
        <button type="button" onclick="selectBrowseStore('all')" class="store-pill ${allActiveClass}">
            <span>All Grocery Stores</span>
            <span class="opacity-80 font-bold">(${allCount})</span>
        </button>`);

    const primaryStores = Array.from(groups.keys())
        .filter(s => !SECONDARY_STORE_NAMES.has(s) && s !== 'Big Star / Harvest Foods')
        .sort((a, b) => {
            const ra = getStoreSortRank(a);
            const rb = getStoreSortRank(b);
            return ra !== rb ? ra - rb : a.localeCompare(b);
        });

    for (const storeName of primaryStores) {
        const items = groups.get(storeName) || [];
        const winStr = getStoreDateSummary(items);
        const isActive = selectedStore === storeName ? 'active' : '';
        const dateSpan = winStr ? `<span class="text-[10px] opacity-75 font-normal">${escapeHtml(winStr)}</span>` : '';
        pills.push(`
            <button type="button" onclick="selectBrowseStore('${escapeHtml(storeName)}')" class="store-pill ${isActive}">
                <span>${escapeHtml(storeName)}</span>
                <span class="opacity-80 font-bold">(${items.length})</span>
                ${dateSpan}
            </button>`);
    }

    // Unified Big Star / Harvest Foods pill (handles both Extracted Deals & Flyer Pages)
    const bigstarPages = getBigStarPages();
    const bigstarItems = groups.get('Big Star / Harvest Foods') || [];
    if (bigstarPages.length > 0 || bigstarItems.length > 0) {
        const isBsActive = selectedStore === '__bigstar__' ? 'active' : '';
        let bsCountLabel = '';
        if (bigstarItems.length > 0 && bigstarPages.length > 0) {
            bsCountLabel = `(${bigstarItems.length} deals \u2022 ${bigstarPages.length}p)`;
        } else if (bigstarItems.length > 0) {
            bsCountLabel = `(${bigstarItems.length} deals)`;
        } else {
            bsCountLabel = `(${bigstarPages.length} Pages)`;
        }
        pills.push(`
            <button type="button" onclick="selectBrowseStore('__bigstar__')" class="store-pill store-pill-bigstar ${isBsActive}">
                <i class="fas fa-images"></i>
                <span>Big Star / Harvest Foods</span>
                <span class="font-bold">${escapeHtml(bsCountLabel)}</span>
            </button>`);
    } else if (selectedStore === '__bigstar__') {
        state.rawFeedFilters.store = 'all';
    }

    // Toggle for DG & Target in "All Grocery Stores" + direct individual secondary pills
    const showSecActive = state.rawFeedFilters.showSecondaryInAll;
    const toggleSecClass = showSecActive
        ? 'bg-slate-700 text-white border-slate-700'
        : 'bg-slate-50 text-slate-600 border-slate-300 hover:bg-slate-100';
    const toggleSecLabel = showSecActive ? 'Showing DG &amp; Target' : '+ Show DG &amp; Target';
    pills.push(`
        <button type="button" onclick="toggleShowSecondaryStores()" class="store-pill border-dashed ${toggleSecClass}" title="Include or exclude Dollar General and Target when browsing All Grocery Stores">
            <i class="fas ${showSecActive ? 'fa-eye' : 'fa-eye-slash'} text-[11px]"></i>
            <span>${toggleSecLabel}</span>
        </button>`);

    for (const secName of ['Dollar General', 'Target']) {
        const items = groups.get(secName) || [];
        if (items.length === 0 && selectedStore !== secName) continue;
        const winStr = getStoreDateSummary(items);
        const isActive = selectedStore === secName ? 'active' : '';
        const dateSpan = winStr ? `<span class="text-[10px] opacity-75 font-normal">${escapeHtml(winStr)}</span>` : '';
        pills.push(`
            <button type="button" onclick="selectBrowseStore('${escapeHtml(secName)}')" class="store-pill store-pill-secondary ${isActive}">
                <span>${escapeHtml(secName)}</span>
                <span class="opacity-80 font-bold">(${items.length})</span>
                ${dateSpan}
            </button>`);
    }

    elements.browseStoreRibbon.innerHTML = pills.join('');
}

function renderBrowseDeptBar(storeScopedItems) {
    if (!elements.browseDeptBar) return;

    const counts = new Map();
    for (const it of storeScopedItems) {
        const dept = getItemDepartment(it);
        counts.set(dept, (counts.get(dept) || 0) + 1);
    }

    const activeDept = state.rawFeedFilters.department;
    const pills = [];
    const allActive = activeDept === 'all' ? 'active' : '';
    pills.push(`
        <button type="button" onclick="selectBrowseDept('all')" class="dept-pill ${allActive}">
            <span>All Departments</span>
            <span class="opacity-75">(${storeScopedItems.length})</span>
        </button>`);

    for (const dept of DEPARTMENTS_ORDER) {
        const c = counts.get(dept) || 0;
        if (c === 0 && activeDept !== dept) continue;
        const isAct = activeDept === dept ? 'active' : '';
        pills.push(`
            <button type="button" onclick="selectBrowseDept('${escapeHtml(dept)}')" class="dept-pill ${isAct}">
                <span>${escapeHtml(dept)}</span>
                <span class="opacity-75">(${c})</span>
            </button>`);
    }

    elements.browseDeptBar.innerHTML = pills.join('');
}

function updateBigStarModeToggleUI(hasDeals) {
    if (elements.btnBigstarModeDeals) {
        elements.btnBigstarModeDeals.disabled = !hasDeals;
        elements.btnBigstarModeDeals.className = state.bigstarViewMode === 'deals'
            ? 'px-3 py-1.5 rounded-lg bg-amber-600 text-white transition-all flex items-center gap-1.5 min-h-[34px]'
            : 'px-3 py-1.5 rounded-lg text-amber-900 hover:bg-amber-50 transition-all flex items-center gap-1.5 min-h-[34px]';
    }
    if (elements.btnBigstarModeFlyer) {
        elements.btnBigstarModeFlyer.className = state.bigstarViewMode === 'flyer'
            ? 'px-3 py-1.5 rounded-lg bg-amber-600 text-white transition-all flex items-center gap-1.5 min-h-[34px]'
            : 'px-3 py-1.5 rounded-lg text-amber-900 hover:bg-amber-50 transition-all flex items-center gap-1.5 min-h-[34px]';
    }
}

function renderBigStarViewer(bigstarItemsCount = 0) {
    if (!elements.browseBigstarViewer || !elements.browseItemsSection) return;

    const pages = getBigStarPages();
    const isBigStarSelected = state.rawFeedFilters.store === '__bigstar__';
    if (!isBigStarSelected) {
        if (elements.bigstarModeBar) elements.bigstarModeBar.classList.add('hidden');
        elements.browseBigstarViewer.classList.add('hidden');
        elements.browseItemsSection.classList.remove('hidden');
        return;
    }

    if (elements.bigstarModeBar) elements.bigstarModeBar.classList.remove('hidden');

    const effectiveMode = (bigstarItemsCount === 0 && pages.length > 0) ? 'flyer' : state.bigstarViewMode;
    if (state.bigstarViewMode !== effectiveMode) {
        state.bigstarViewMode = effectiveMode;
    }
    updateBigStarModeToggleUI(bigstarItemsCount > 0);

    if (effectiveMode === 'deals' || pages.length === 0) {
        elements.browseBigstarViewer.classList.add('hidden');
        elements.browseItemsSection.classList.remove('hidden');
        return;
    }

    elements.browseBigstarViewer.classList.remove('hidden');
    elements.browseItemsSection.classList.add('hidden');

    if (state.bigstarPageIndex < 0) state.bigstarPageIndex = 0;
    if (state.bigstarPageIndex >= pages.length) state.bigstarPageIndex = pages.length - 1;

    const currentUrl = pages[state.bigstarPageIndex];
    const titleText = (state.bigstarFlyer && state.bigstarFlyer.store_title) || state.syncState.bigstar_store_title || 'Big Star / West Monroe Harvest Foods';
    const srcUrl = (state.bigstarFlyer && state.bigstarFlyer.source_url) || state.syncState.bigstar_source_url || 'https://www.bigstarla.com/WeeklyAd/Store/3152/';

    if (elements.bigstarStoreTitle) {
        elements.bigstarStoreTitle.innerHTML = `<i class="fas fa-images text-amber-600"></i> <span>${escapeHtml(titleText)}</span>`;
    }
    if (elements.bigstarPageCounter) {
        elements.bigstarPageCounter.textContent = `Page ${state.bigstarPageIndex + 1} of ${pages.length} (Use Left/Right arrows or click image to zoom)`;
    }
    if (elements.bigstarSourceLink) {
        elements.bigstarSourceLink.href = srcUrl;
    }

    if (elements.bigstarMainImg) {
        elements.bigstarMainImg.src = currentUrl;
        if (state.bigstarZoom === 'fit') {
            elements.bigstarMainImg.className = 'bigstar-img-fit';
            elements.bigstarMainImg.style.width = '';
        } else {
            elements.bigstarMainImg.className = 'bigstar-img-zoomed';
            elements.bigstarMainImg.style.width = `${state.bigstarZoom}%`;
        }
    }

    if (elements.btnBigstarPrev) elements.btnBigstarPrev.disabled = state.bigstarPageIndex === 0;
    if (elements.btnBigstarNext) elements.btnBigstarNext.disabled = state.bigstarPageIndex >= pages.length - 1;

    document.querySelectorAll('.bigstar-zoom-btn').forEach(btn => {
        const z = btn.dataset.bigstarZoom;
        const active = String(state.bigstarZoom) === String(z);
        btn.className = active
            ? 'bigstar-zoom-btn px-2.5 py-1.5 rounded-lg bg-slate-800 text-white'
            : 'bigstar-zoom-btn px-2.5 py-1.5 rounded-lg text-slate-600 hover:text-slate-900';
    });

    if (elements.bigstarThumbs) {
        elements.bigstarThumbs.innerHTML = pages.map((url, idx) => {
            const activeBorder = idx === state.bigstarPageIndex
                ? 'border-amber-500 ring-2 ring-amber-400/50'
                : 'border-slate-200 opacity-75 hover:opacity-100';
            return `
                <button type="button" onclick="setBigStarPage(${idx})" class="flex-shrink-0 rounded-lg border-2 overflow-hidden bg-slate-100 p-0.5 transition-all ${activeBorder}" title="Page ${idx + 1}">
                    <img src="${escapeHtml(url)}" alt="Page ${idx + 1}" class="w-16 h-20 object-cover rounded" />
                </button>`;
        }).join('');
    }
}

function renderBrowseCard(it, matchIndex) {
    const meta = getRawDealMeta(it);
    const matchStatus = getRawMatchStatus(it, matchIndex);
    const canonicalStore = getCanonicalStoreName(it.merchant);
    const macsLoc = getMacsLocationBadge(it);
    const dept = getItemDepartment(it);
    const picked = isDealPicked('rawfeed', it.id);
    const readout = getRawSizeAndUnitReadout(it);
    const links = resolveAdLinks(it);

    let priceDisplay = it.price_text || 'See ad';
    if (meta.numericPrice !== null) {
        priceDisplay = readout.isPerLbAd
            ? `$${meta.numericPrice.toFixed(2)}/lb`
            : `$${meta.numericPrice.toFixed(2)}`;
    }

    const origPriceHtml = (meta.origPrice && meta.numericPrice && meta.origPrice > meta.numericPrice)
        ? `<div class="text-[11px] text-slate-400 line-through">$${meta.origPrice.toFixed(2)}</div>`
        : '';

    const sizePillHtml = readout.sizePillText
        ? `<span class="badge badge-size text-[10px] py-0">${escapeHtml(readout.sizePillText)}</span>`
        : '';
    const unitReadoutText = readout.packCheckoutText || readout.unitPriceText;
    const unitReadoutHtml = unitReadoutText
        ? `<span class="text-[11px] font-bold text-indigo-700">${escapeHtml(unitReadoutText)}</span>`
        : '';
    const sizeAndUnitRow = (sizePillHtml || unitReadoutHtml)
        ? `<div class="flex items-center justify-end gap-1 flex-wrap mt-0.5">${sizePillHtml}${unitReadoutHtml}</div>`
        : '';

    const discountBadge = (meta.discountPct && meta.discountPct > 0)
        ? `<span class="badge badge-beat text-[10px] py-0">${meta.discountPct}% off</span>`
        : '';

    let dateBadgeHtml = '';
    if (meta.isUpcoming) {
        dateBadgeHtml = `<span class="badge badge-upcoming text-[10px] py-0"><i class="fas fa-clock"></i> ${escapeHtml(meta.windowStr || 'Upcoming')}</span>`;
    } else if (meta.windowStr) {
        dateBadgeHtml = `<span class="badge badge-date text-[10px] py-0"><i class="far fa-calendar-alt"></i> ${escapeHtml(meta.windowStr)}</span>`;
    }

    const locBadgeHtml = macsLoc
        ? `<span class="badge badge-location">${escapeHtml(macsLoc)}</span>`
        : '';

    const condBadges = [];
    if (matchStatus.beatsBaseline) {
        condBadges.push(`<span class="badge badge-beat text-[10px] py-0"><i class="fas fa-arrow-down"></i> Beats Baseline</span>`);
    } else if (matchStatus.isTracked) {
        condBadges.push(`<span class="badge badge-tracked text-[10px] py-0"><i class="fas fa-check-circle"></i> Tracked</span>`);
    }
    if (meta.isBogo) condBadges.push(`<span class="badge badge-bogo text-[10px] py-0"><i class="fas fa-tag"></i> BOGO</span>`);
    if (meta.isMultibuy && meta.multibuy) condBadges.push(`<span class="badge badge-multibuy text-[10px] py-0">${meta.multibuy.qty}/$${meta.multibuy.total}</span>`);
    else if (meta.isMultibuy) condBadges.push(`<span class="badge badge-multibuy text-[10px] py-0">Multi-Buy</span>`);
    if (meta.isDigitalCoupon) condBadges.push(`<span class="badge badge-coupon text-[10px] py-0"><i class="fas fa-ticket-alt"></i> Coupon</span>`);

    const condRowHtml = condBadges.length > 0
        ? `<div class="flex flex-wrap gap-1 mb-2.5">${condBadges.join('')}</div>`
        : '';

    const rawImgHtml = it.image_url
        ? `<img src="${escapeHtml(it.image_url)}" alt="" loading="lazy" class="w-16 h-16 object-contain rounded-lg border bg-slate-50 p-1 flex-shrink-0" />`
        : `<div class="w-16 h-16 rounded-lg bg-slate-100 flex items-center justify-center text-slate-300 flex-shrink-0"><i class="fas fa-shopping-basket text-lg"></i></div>`;

    const itemTitle = it.name || '';
    const itemDesc = it.description || it.sale_story || '';
    const itemDescHtml = itemDesc
        ? `<p class="text-[11px] text-slate-500 mt-1 line-clamp-2 italic">${escapeHtml(itemDesc)}</p>`
        : '';

    const pickBtnClass = picked
        ? 'bg-emerald-600 text-white border-emerald-600'
        : 'bg-amber-50 hover:bg-amber-100 text-amber-800 border-amber-200';
    const pickBtnHtml = `
        <button type="button" onclick="event.stopPropagation(); addRawItemToPicks('${escapeHtml(it.id)}')" class="flex-1 py-2 px-2.5 rounded-lg text-xs font-bold border transition-all flex items-center justify-center gap-1 min-h-[38px] ${pickBtnClass}">
            <i class="fas ${picked ? 'fa-check' : 'fa-basket-shopping'}"></i> ${picked ? 'Picked' : '+ Pick'}
        </button>`;

    const trackBtnHtml = matchStatus.primaryWatchlistId
        ? `<button type="button" onclick="event.stopPropagation(); editWatchlistItem('${escapeHtml(matchStatus.primaryWatchlistId)}')" class="flex-1 py-2 px-2.5 bg-indigo-50 hover:bg-indigo-600 text-indigo-700 hover:text-white rounded-lg text-xs font-bold transition-all flex items-center justify-center gap-1 border border-indigo-200 hover:border-indigo-600 min-h-[38px]">
                <i class="fas fa-sliders"></i> Edit Rule
           </button>`
        : `<button type="button" onclick="event.stopPropagation(); openTrackModalFromRaw('${escapeHtml(it.id)}')" class="flex-1 py-2 px-2.5 bg-emerald-50 hover:bg-emerald-600 text-emerald-700 hover:text-white rounded-lg text-xs font-bold transition-all flex items-center justify-center gap-1 border border-emerald-200 hover:border-emerald-600 min-h-[38px]">
                <i class="fas fa-plus"></i> + Track
           </button>`;

    const extTitle = links.storeAdUrl ? 'View Store Ad' : 'View on Flipp';
    const extBtnHtml = links.adUrl
        ? `<a href="${escapeHtml(links.adUrl)}" target="_blank" rel="noopener noreferrer" onclick="event.stopPropagation()" class="btn-ext-link min-w-[38px] min-h-[38px] flex-shrink-0" title="${escapeHtml(extTitle)}"><i class="fas fa-external-link-alt"></i></a>`
        : '';

    return `
        <div onclick="openCircularDetailModal('${escapeHtml(it.id)}')" class="bg-white rounded-xl border border-slate-200 shadow-xs p-3.5 flex flex-col justify-between hover:border-emerald-400 hover:shadow-md transition-all group cursor-pointer">
            <div>
                <div class="flex justify-between items-start gap-2 mb-2">
                    <div class="flex flex-wrap items-center gap-1 min-w-0">
                        <span class="badge badge-store text-[11px] font-bold truncate">${escapeHtml(canonicalStore)}</span>
                        ${locBadgeHtml}
                        ${dateBadgeHtml}
                    </div>
                    <div class="text-right flex-shrink-0">
                        <div class="font-extrabold text-emerald-600 text-base leading-tight">${escapeHtml(priceDisplay)}</div>
                        ${origPriceHtml}
                        ${sizeAndUnitRow}
                        ${discountBadge}
                    </div>
                </div>
                <div class="flex gap-3 mb-2.5">
                    ${rawImgHtml}
                    <div class="min-w-0 flex-1">
                        <div class="text-[10px] font-bold uppercase tracking-wider text-slate-400 mb-0.5">${escapeHtml(dept)}</div>
                        <h4 class="font-bold text-slate-800 text-sm line-clamp-2 leading-snug group-hover:text-emerald-700 transition-colors">${escapeHtml(itemTitle)}</h4>
                        ${itemDescHtml}
                    </div>
                </div>
                ${condRowHtml}
            </div>
            <div class="flex items-center gap-2 pt-2 border-t border-slate-100">
                ${pickBtnHtml}
                ${trackBtnHtml}
                ${extBtnHtml}
            </div>
        </div>`;
}

function renderBrowseListRow(it, matchIndex) {
    const meta = getRawDealMeta(it);
    const matchStatus = getRawMatchStatus(it, matchIndex);
    const canonicalStore = getCanonicalStoreName(it.merchant);
    const macsLoc = getMacsLocationBadge(it);
    const picked = isDealPicked('rawfeed', it.id);
    const readout = getRawSizeAndUnitReadout(it);
    const links = resolveAdLinks(it);

    let priceDisplay = it.price_text || 'See ad';
    if (meta.numericPrice !== null) {
        priceDisplay = readout.isPerLbAd
            ? `$${meta.numericPrice.toFixed(2)}/lb`
            : `$${meta.numericPrice.toFixed(2)}`;
    }

    const origSpan = (meta.origPrice && meta.numericPrice && meta.origPrice > meta.numericPrice)
        ? `<span class="text-[11px] text-slate-400 line-through ml-1">$${meta.origPrice.toFixed(2)}</span>`
        : '';

    const discountSpan = (meta.discountPct && meta.discountPct > 0)
        ? `<span class="badge badge-beat text-[10px] py-0">${meta.discountPct}% off</span>`
        : '';

    const sizeBadgeRow = readout.sizePillText
        ? `<span class="badge badge-size text-[10px] py-0">${escapeHtml(readout.sizePillText)}</span>`
        : '';
    const unitReadoutText = readout.packCheckoutText || readout.unitPriceText;
    const unitSubHtml = unitReadoutText
        ? `<div class="text-[11px] font-bold text-indigo-700">${escapeHtml(unitReadoutText)}</div>`
        : '';

    const thumbHtml = it.image_url
        ? `<img src="${escapeHtml(it.image_url)}" alt="" loading="lazy" class="w-11 h-11 object-contain rounded-lg border bg-slate-50 p-0.5 flex-shrink-0" />`
        : `<div class="w-11 h-11 rounded-lg bg-slate-100 flex items-center justify-center text-slate-300 flex-shrink-0"><i class="fas fa-shopping-basket"></i></div>`;

    const badges = [];
    if (matchStatus.beatsBaseline) badges.push(`<span class="badge badge-beat text-[10px] py-0">Beats Baseline</span>`);
    else if (matchStatus.isTracked) badges.push(`<span class="badge badge-tracked text-[10px] py-0">Tracked</span>`);
    if (sizeBadgeRow) badges.push(sizeBadgeRow);
    if (meta.isBogo) badges.push(`<span class="badge badge-bogo text-[10px] py-0">BOGO</span>`);
    if (meta.isMultibuy && meta.multibuy) badges.push(`<span class="badge badge-multibuy text-[10px] py-0">${meta.multibuy.qty}/$${meta.multibuy.total}</span>`);
    else if (meta.isMultibuy) badges.push(`<span class="badge badge-multibuy text-[10px] py-0">Multi-Buy</span>`);
    if (meta.isDigitalCoupon) badges.push(`<span class="badge badge-coupon text-[10px] py-0">Coupon</span>`);
    if (macsLoc) badges.push(`<span class="badge badge-location">${escapeHtml(macsLoc)}</span>`);
    if (meta.isUpcoming) badges.push(`<span class="badge badge-upcoming text-[10px] py-0">${escapeHtml(meta.windowStr || 'Upcoming')}</span>`);
    else if (meta.windowStr) badges.push(`<span class="badge badge-date text-[10px] py-0">${escapeHtml(meta.windowStr)}</span>`);

    const pickBtnClass = picked
        ? 'bg-emerald-600 text-white border-emerald-600'
        : 'bg-amber-50 hover:bg-amber-100 text-amber-800 border-amber-200';
    const trackBtnHtml = matchStatus.primaryWatchlistId
        ? `<button type="button" onclick="event.stopPropagation(); editWatchlistItem('${escapeHtml(matchStatus.primaryWatchlistId)}')" class="px-2.5 py-1.5 bg-indigo-50 hover:bg-indigo-600 text-indigo-700 hover:text-white rounded-lg text-xs font-bold border border-indigo-200 transition-all whitespace-nowrap"><i class="fas fa-sliders"></i> Edit</button>`
        : `<button type="button" onclick="event.stopPropagation(); openTrackModalFromRaw('${escapeHtml(it.id)}')" class="px-2.5 py-1.5 bg-emerald-50 hover:bg-emerald-600 text-emerald-700 hover:text-white rounded-lg text-xs font-bold border border-emerald-200 transition-all whitespace-nowrap"><i class="fas fa-plus"></i> Track</button>`;

    const extTitle = links.storeAdUrl ? 'View Store Ad' : 'View on Flipp';
    const extLinkHtml = links.adUrl
        ? `<a href="${escapeHtml(links.adUrl)}" target="_blank" rel="noopener noreferrer" onclick="event.stopPropagation()" class="btn-ext-link" title="${escapeHtml(extTitle)}"><i class="fas fa-external-link-alt"></i></a>`
        : '';

    const descLine = it.description || it.sale_story || '';

    return `
        <div onclick="openCircularDetailModal('${escapeHtml(it.id)}')" class="p-3 hover:bg-slate-50 transition-colors flex flex-wrap sm:flex-nowrap items-center gap-3 cursor-pointer">
            ${thumbHtml}
            <div class="min-w-0 flex-1">
                <div class="flex items-center gap-1.5 flex-wrap">
                    <span class="font-bold text-sm text-slate-800">${escapeHtml(it.name || '')}</span>
                    <span class="badge badge-store text-[10px] py-0">${escapeHtml(canonicalStore)}</span>
                    ${badges.join('')}
                </div>
                ${descLine ? `<div class="text-xs text-slate-500 italic truncate mt-0.5">${escapeHtml(descLine)}</div>` : ''}
            </div>
            <div class="flex items-center gap-3 ml-auto flex-shrink-0">
                <div class="text-right">
                    <div class="font-extrabold text-emerald-600 text-sm">${escapeHtml(priceDisplay)}${origSpan}</div>
                    ${unitSubHtml}
                    ${discountSpan}
                </div>
                <div class="flex items-center gap-1.5">
                    ${extLinkHtml}
                    <button type="button" onclick="event.stopPropagation(); addRawItemToPicks('${escapeHtml(it.id)}')" class="px-2.5 py-1.5 rounded-lg text-xs font-bold border transition-all whitespace-nowrap ${pickBtnClass}">
                        <i class="fas ${picked ? 'fa-check' : 'fa-plus'}"></i> ${picked ? 'Picked' : 'Pick'}
                    </button>
                    ${trackBtnHtml}
                </div>
            </div>
        </div>`;
}

function renderRawFeed() {
    if (!elements.rawFeedContainer) return;

    const nonExpiredRaw = state.rawFeed.filter(it => !formatValidWindow(it.valid_from, it.valid_to).isExpired);
    const bigstarItemsCount = nonExpiredRaw.filter(it => getCanonicalStoreName(it.merchant) === 'Big Star / Harvest Foods').length;
    renderBrowseStoreRibbon(nonExpiredRaw);
    renderBigStarViewer(bigstarItemsCount);

    if (state.rawFeedFilters.store === '__bigstar__' && state.bigstarViewMode === 'flyer' && getBigStarPages().length > 0) {
        if (elements.rawFeedCount) {
            elements.rawFeedCount.textContent = `${getBigStarPages().length} flyer pages`;
        }
        return;
    }

    // 1. Store Scope Filtering (excludes DG & Target in 'all' unless toggled on)
    let storeScoped = nonExpiredRaw;
    if (state.rawFeedFilters.store === '__bigstar__') {
        storeScoped = storeScoped.filter(it => getCanonicalStoreName(it.merchant) === 'Big Star / Harvest Foods');
    } else if (state.rawFeedFilters.store === 'all') {
        if (!state.rawFeedFilters.showSecondaryInAll) {
            storeScoped = storeScoped.filter(it => !isSecondaryStore(it.merchant));
        }
    } else {
        storeScoped = storeScoped.filter(it => getCanonicalStoreName(it.merchant) === state.rawFeedFilters.store);
    }

    renderBrowseDeptBar(storeScoped);

    // 2. Department, Search, & Quick Filter Chips
    const matchIndex = buildRawMatchIndex();
    const chips = state.rawFeedFilters.chips;

    let items = storeScoped.filter(it => {
        if (state.rawFeedFilters.department !== 'all' && getItemDepartment(it) !== state.rawFeedFilters.department) {
            return false;
        }
        if (state.rawFeedFilters.searchQuery) {
            const q = state.rawFeedFilters.searchQuery.toLowerCase();
            const hay = `${it.name || ''} ${it.description || ''} ${it.brand || ''} ${it.sale_story || ''} ${it.merchant || ''}`.toLowerCase();
            if (!hay.includes(q)) return false;
        }
        const meta = getRawDealMeta(it);
        const mStatus = getRawMatchStatus(it, matchIndex);
        if (chips.tracked && !(mStatus.isTracked || mStatus.beatsBaseline)) return false;
        if (chips.bogo && !meta.isBogo) return false;
        if (chips.multibuy && !meta.isMultibuy) return false;
        if (chips.coupon && !meta.isDigitalCoupon) return false;
        if (chips.activeNow && (meta.isUpcoming || meta.isExpired)) return false;
        if (chips.upcoming && !meta.isUpcoming) return false;
        return true;
    });

    // 3. Sorting (in 'all' with showSecondaryInAll, DG & Target sort after all primary grocery stores)
    const sortBy = state.rawFeedFilters.sortBy;
    items.sort((a, b) => {
        if (state.rawFeedFilters.store === 'all') {
            const secA = isSecondaryStore(a.merchant) ? 1 : 0;
            const secB = isSecondaryStore(b.merchant) ? 1 : 0;
            if (secA !== secB) return secA - secB;
        }

        if (sortBy === 'lowest_price') {
            const pA = getRawDealMeta(a).numericPrice;
            const pB = getRawDealMeta(b).numericPrice;
            const vA = pA !== null ? pA : 999999;
            const vB = pB !== null ? pB : 999999;
            if (vA !== vB) return vA - vB;
        } else if (sortBy === 'biggest_discount') {
            const dA = getRawDealMeta(a).discountPct ?? -1;
            const dB = getRawDealMeta(b).discountPct ?? -1;
            if (dA !== dB) return dB - dA;
        }

        const rA = getStoreSortRank(getCanonicalStoreName(a.merchant));
        const rB = getStoreSortRank(getCanonicalStoreName(b.merchant));
        if (rA !== rB) return rA - rB;

        const deptA = DEPARTMENTS_ORDER.indexOf(getItemDepartment(a));
        const deptB = DEPARTMENTS_ORDER.indexOf(getItemDepartment(b));
        if (deptA !== deptB) return deptA - deptB;

        return String(a.name || '').localeCompare(String(b.name || ''));
    });

    if (elements.rawFeedCount) {
        elements.rawFeedCount.textContent = `${items.length} circular items`;
    }

    if (items.length === 0) {
        elements.rawFeedContainer.className = 'grid sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-4';
        elements.rawFeedContainer.innerHTML = `
            <div class="col-span-full p-12 text-center text-slate-400 bg-white rounded-2xl border border-slate-200">
                <i class="fas fa-newspaper text-4xl mb-3 text-slate-300"></i>
                <p>No circular items match your current store, department, or deal filters.</p>
            </div>`;
        if (elements.rawFeedPagination) elements.rawFeedPagination.classList.add('hidden');
        return;
    }

    const totalVisible = state.rawFeedFilters.pageSize * state.rawFeedFilters.page;
    const paginated = items.slice(0, totalVisible);

    if (state.rawFeedFilters.viewMode === 'list') {
        elements.rawFeedContainer.className = 'space-y-3';
        const byDept = new Map();
        for (const it of paginated) {
            const d = getItemDepartment(it);
            if (!byDept.has(d)) byDept.set(d, []);
            byDept.get(d).push(it);
        }

        const sections = [];
        for (const dept of DEPARTMENTS_ORDER) {
            const deptItems = byDept.get(dept);
            if (!deptItems || deptItems.length === 0) continue;
            const isCollapsed = state.collapsedBrowseDepts.has(dept);
            const chevron = isCollapsed ? 'down' : 'up';
            const rowsHtml = isCollapsed ? '' : deptItems.map(it => renderBrowseListRow(it, matchIndex)).join('');
            const bodyWrap = isCollapsed
                ? ''
                : `<div class="divide-y divide-slate-100">${rowsHtml}</div>`;

            sections.push(`
                <div class="bg-white rounded-2xl border border-slate-200 shadow-xs overflow-hidden">
                    <button type="button" onclick="toggleBrowseDeptCollapse('${escapeHtml(dept)}')" class="w-full px-4 py-3 bg-slate-50 hover:bg-slate-100 flex items-center justify-between text-left border-b border-slate-200">
                        <div class="flex items-center gap-2">
                            <span class="font-extrabold text-sm text-slate-800">${escapeHtml(dept)}</span>
                            <span class="badge badge-store text-[11px]">${deptItems.length}</span>
                        </div>
                        <i class="fas fa-chevron-${chevron} text-slate-400 text-xs"></i>
                    </button>
                    ${bodyWrap}
                </div>`);
        }
        elements.rawFeedContainer.innerHTML = sections.join('');
    } else {
        elements.rawFeedContainer.className = 'grid sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-4';
        elements.rawFeedContainer.innerHTML = paginated.map(it => renderBrowseCard(it, matchIndex)).join('');
    }

    if (elements.rawFeedPagination) {
        if (items.length > totalVisible) {
            elements.rawFeedPagination.classList.remove('hidden');
            if (elements.btnLoadMoreRaw) {
                elements.btnLoadMoreRaw.innerHTML = `<i class="fas fa-arrow-down"></i> Load More (${items.length - totalVisible} remaining)`;
            }
        } else {
            elements.rawFeedPagination.classList.add('hidden');
        }
    }
}

window.selectBrowseStore = (storeKey) => {
    state.rawFeedFilters.store = storeKey;
    state.rawFeedFilters.page = 1;
    renderRawFeed();
};

window.toggleShowSecondaryStores = () => {
    state.rawFeedFilters.showSecondaryInAll = !state.rawFeedFilters.showSecondaryInAll;
    if (state.rawFeedFilters.store !== 'all') {
        state.rawFeedFilters.store = 'all';
    }
    state.rawFeedFilters.page = 1;
    renderRawFeed();
};

window.selectBrowseDept = (dept) => {
    state.rawFeedFilters.department = dept;
    state.rawFeedFilters.page = 1;
    renderRawFeed();
};

window.toggleBrowseDeptCollapse = (dept) => {
    if (state.collapsedBrowseDepts.has(dept)) {
        state.collapsedBrowseDepts.delete(dept);
    } else {
        state.collapsedBrowseDepts.add(dept);
    }
    renderRawFeed();
};

window.setBigStarPage = (idx) => {
    const pages = getBigStarPages();
    if (pages.length === 0) return;
    state.bigstarPageIndex = Math.max(0, Math.min(pages.length - 1, idx));
    renderBigStarViewer(1);
};

window.setBigStarViewMode = (mode) => {
    state.bigstarViewMode = mode === 'flyer' ? 'flyer' : 'deals';
    renderRawFeed();
};

window.openBigStarFlyerPage = (pageIndex) => {
    window.closeCircularDetailModal();
    window.switchTab('rawfeed');
    state.rawFeedFilters.store = '__bigstar__';
    state.bigstarViewMode = 'flyer';
    const pages = getBigStarPages();
    if (pages.length > 0) {
        state.bigstarPageIndex = Math.max(0, Math.min(pages.length - 1, Number(pageIndex) || 0));
    }
    renderRawFeed();
};

function updateBrowseViewToggleUI() {
    const isList = state.rawFeedFilters.viewMode === 'list';
    if (elements.btnViewGrid) {
        elements.btnViewGrid.className = !isList
            ? 'px-3 py-1.5 rounded-lg text-xs font-bold flex items-center gap-1.5 bg-emerald-600 text-white transition-all'
            : 'px-3 py-1.5 rounded-lg text-xs font-bold flex items-center gap-1.5 text-slate-600 hover:text-slate-900 transition-all';
    }
    if (elements.btnViewList) {
        elements.btnViewList.className = isList
            ? 'px-3 py-1.5 rounded-lg text-xs font-bold flex items-center gap-1.5 bg-emerald-600 text-white transition-all'
            : 'px-3 py-1.5 rounded-lg text-xs font-bold flex items-center gap-1.5 text-slate-600 hover:text-slate-900 transition-all';
    }
}

function setupBrowseControls() {
    if (elements.browseSort) {
        elements.browseSort.addEventListener('change', (e) => {
            state.rawFeedFilters.sortBy = e.target.value;
            state.rawFeedFilters.page = 1;
            renderRawFeed();
        });
    }

    if (elements.btnViewGrid) {
        elements.btnViewGrid.addEventListener('click', () => {
            state.rawFeedFilters.viewMode = 'grid';
            saveBrowseViewMode('grid');
            updateBrowseViewToggleUI();
            renderRawFeed();
        });
    }

    if (elements.btnViewList) {
        elements.btnViewList.addEventListener('click', () => {
            state.rawFeedFilters.viewMode = 'list';
            saveBrowseViewMode('list');
            updateBrowseViewToggleUI();
            renderRawFeed();
        });
    }

    if (elements.browseQuickChips) {
        elements.browseQuickChips.querySelectorAll('[data-chip]').forEach(btn => {
            btn.addEventListener('click', () => {
                const chipKey = btn.dataset.chip;
                const nextVal = !state.rawFeedFilters.chips[chipKey];
                state.rawFeedFilters.chips[chipKey] = nextVal;
                if (chipKey === 'activeNow' && nextVal) {
                    state.rawFeedFilters.chips.upcoming = false;
                } else if (chipKey === 'upcoming' && nextVal) {
                    state.rawFeedFilters.chips.activeNow = false;
                }
                state.rawFeedFilters.page = 1;
                syncQuickChipButtonsUI();
                renderRawFeed();
            });
        });
    }
}

function syncQuickChipButtonsUI() {
    if (!elements.browseQuickChips) return;
    elements.browseQuickChips.querySelectorAll('[data-chip]').forEach(btn => {
        const key = btn.dataset.chip;
        if (state.rawFeedFilters.chips[key]) {
            btn.classList.add('active');
        } else {
            btn.classList.remove('active');
        }
    });
}

function setupBigStarViewerControls() {
    if (elements.btnBigstarPrev) {
        elements.btnBigstarPrev.addEventListener('click', () => window.setBigStarPage(state.bigstarPageIndex - 1));
    }
    if (elements.btnBigstarNext) {
        elements.btnBigstarNext.addEventListener('click', () => window.setBigStarPage(state.bigstarPageIndex + 1));
    }
    document.querySelectorAll('.bigstar-zoom-btn').forEach(btn => {
        btn.addEventListener('click', () => {
            const z = btn.dataset.bigstarZoom;
            state.bigstarZoom = z === 'fit' ? 'fit' : Number(z);
            renderBigStarViewer();
        });
    });
    if (elements.bigstarMainImg) {
        elements.bigstarMainImg.addEventListener('click', () => {
            state.bigstarZoom = state.bigstarZoom === 'fit' ? 150 : 'fit';
            renderBigStarViewer();
        });
    }

    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') {
            if (elements.detailModal && !elements.detailModal.classList.contains('hidden')) {
                window.closeCircularDetailModal();
                return;
            }
            if (elements.trackModal && !elements.trackModal.classList.contains('hidden')) {
                window.closeTrackModal();
                return;
            }
            if (state.picksDrawerOpen) {
                window.closePicksDrawer();
                return;
            }
        }
        if (state.currentTab === 'rawfeed' && state.rawFeedFilters.store === '__bigstar__') {
            const activeTag = document.activeElement ? document.activeElement.tagName : '';
            if (activeTag === 'INPUT' || activeTag === 'TEXTAREA' || activeTag === 'SELECT') return;
            if (e.key === 'ArrowLeft') {
                e.preventDefault();
                window.setBigStarPage(state.bigstarPageIndex - 1);
            } else if (e.key === 'ArrowRight') {
                e.preventDefault();
                window.setBigStarPage(state.bigstarPageIndex + 1);
            } else if (e.key === '+' || e.key === '=') {
                state.bigstarZoom = state.bigstarZoom === 'fit' ? 150 : Math.min(200, Number(state.bigstarZoom) + 50);
                renderBigStarViewer();
            } else if (e.key === '-') {
                state.bigstarZoom = state.bigstarZoom === 200 ? 150 : (state.bigstarZoom === 150 ? 100 : 'fit');
                renderBigStarViewer();
            }
        }
    });
}

// ----------------------------------------------------
// Circular Item Detail Modal
// ----------------------------------------------------
function inferQuickUnit(raw) {
    const dept = getItemDepartment(raw);
    const text = `${raw?.name || ''} ${raw?.description || ''}`.toLowerCase();
    if (dept === 'Meat & Seafood' || dept === 'Produce') return 'lb';
    if (dept === 'Dairy & Refrigerated') return text.includes('milk') ? 'gal' : 'oz';
    if (dept === 'Household & Pet') {
        if (/\b(?:ct|count|pods?|actionpacs?|pacs?|tabs?|rolls?|sheets?|bags?|wipes?)\b/i.test(text)) return 'ct';
        return 'oz';
    }
    if (/\b(?:lbs?|pounds?)\b/i.test(text)) return 'lb';
    if (/\b(?:oz|ounces?)\b/i.test(text)) return 'oz';
    if (/\b(?:ct|count|pods?|pacs?|rolls?|sheets?)\b/i.test(text)) return 'ct';
    if (/\b(?:gal|gallon|half gallon)\b/i.test(text)) return 'gal';
    return 'ea';
}

function renderCircularDetailModal(rawId) {
    const raw = state.rawFeed.find(r => r.id === rawId);
    if (!raw || !elements.detailModal) return;

    const meta = getRawDealMeta(raw);
    const canonicalStore = getCanonicalStoreName(raw.merchant);
    const macsLoc = getMacsLocationBadge(raw);
    const dept = getItemDepartment(raw);
    const matchIndex = buildRawMatchIndex();
    const matchStatus = getRawMatchStatus(raw, matchIndex);
    const readout = getRawSizeAndUnitReadout(raw);
    const estMath = readout.norm;
    const links = resolveAdLinks(raw);

    const badges = [`<span class="badge badge-store font-bold">${escapeHtml(canonicalStore)}</span>`];
    if (macsLoc) badges.push(`<span class="badge badge-location">${escapeHtml(macsLoc)}</span>`);
    badges.push(`<span class="badge badge-store">${escapeHtml(dept)}</span>`);
    if (readout.sizePillText) badges.push(`<span class="badge badge-size">${escapeHtml(readout.sizePillText)}</span>`);
    if (meta.isUpcoming) badges.push(`<span class="badge badge-upcoming"><i class="fas fa-clock"></i> ${escapeHtml(meta.windowStr || 'Upcoming')}</span>`);
    else if (meta.windowStr) badges.push(`<span class="badge badge-date"><i class="far fa-calendar-alt"></i> ${escapeHtml(meta.windowStr)}</span>`);
    if (meta.isBogo) badges.push(`<span class="badge badge-bogo"><i class="fas fa-tag"></i> BOGO</span>`);
    if (meta.isMultibuy && meta.multibuy) badges.push(`<span class="badge badge-multibuy">${meta.multibuy.qty}/$${meta.multibuy.total}</span>`);
    if (meta.isDigitalCoupon) badges.push(`<span class="badge badge-coupon"><i class="fas fa-ticket-alt"></i> Digital Coupon</span>`);
    if (matchStatus.beatsBaseline) badges.push(`<span class="badge badge-beat">Beats Baseline</span>`);
    else if (matchStatus.isTracked) badges.push(`<span class="badge badge-tracked">Tracked</span>`);

    elements.detailModalBadges.innerHTML = badges.join(' ');

    const imgBlock = raw.image_url
        ? `<div class="bg-slate-50 border border-slate-200 rounded-xl p-4 flex items-center justify-center"><img src="${escapeHtml(raw.image_url)}" alt="" class="max-h-60 object-contain rounded" /></div>`
        : `<div class="bg-slate-100 border border-slate-200 rounded-xl p-8 flex items-center justify-center text-slate-300"><i class="fas fa-shopping-basket text-5xl"></i></div>`;

    let priceDisplay = raw.price_text || 'See ad';
    if (meta.numericPrice !== null) {
        priceDisplay = readout.isPerLbAd
            ? `$${meta.numericPrice.toFixed(2)}/lb`
            : `$${meta.numericPrice.toFixed(2)}`;
    }
    const origDisplay = (meta.origPrice && meta.numericPrice && meta.origPrice > meta.numericPrice)
        ? `<span class="text-sm text-slate-400 line-through ml-2">$${meta.origPrice.toFixed(2)}</span>`
        : '';
    const discountPill = meta.discountPct
        ? `<span class="badge badge-beat">${meta.discountPct}% off</span>`
        : '';

    let unitEstHtml = '';
    if (readout.packCheckoutText && readout.sizePillText) {
        unitEstHtml = `<div class="text-sm font-semibold text-indigo-700 mt-1">Pack Size: ${escapeHtml(readout.sizePillText)} &bull; Est. Checkout: ${escapeHtml(readout.packCheckoutText)}</div>`;
    } else if (estMath.normalized_unit_price !== null) {
        const szNote = readout.sizePillText ? ` (${escapeHtml(readout.sizePillText)})` : '';
        unitEstHtml = `<div class="text-sm font-semibold text-indigo-700 mt-1">Est. Unit Price: $${estMath.normalized_unit_price.toFixed(2)} / ${escapeHtml(estMath.target_unit)}${szNote}</div>`;
    }

    const fullDesc = raw.description || 'No additional description in circular.';
    const saleStoryHtml = raw.sale_story
        ? `<div class="p-2.5 rounded-lg bg-amber-50 border border-amber-200 text-xs text-amber-900"><strong>Sale Story:</strong> ${escapeHtml(raw.sale_story)}</div>`
        : '';
    const brandHtml = raw.brand
        ? `<div class="text-xs text-slate-500"><strong>Brand:</strong> ${escapeHtml(raw.brand)}</div>`
        : '';

    const deptOptionsHtml = DEPARTMENTS_ORDER.map(d => {
        const selAttr = d === dept ? 'selected' : '';
        return `<option value="${escapeHtml(d)}" ${selAttr}>${escapeHtml(d)}</option>`;
    }).join('');

    let unmatchButtonsHtml = '';
    if (matchStatus.watchlistIds.length > 0) {
        const btns = matchStatus.watchlistIds.map(wid => {
            const wObj = state.watchlist.find(w => w.id === wid);
            const wLabel = wObj ? wObj.canonical_name : wid;
            return `<button type="button" onclick="unmatchFalsePositive('${escapeHtml(raw.id)}', '${escapeHtml(wid)}')" class="px-2.5 py-1.5 bg-rose-50 hover:bg-rose-600 text-rose-700 hover:text-white border border-rose-200 rounded-lg text-[11px] font-bold transition-all flex items-center gap-1 min-h-[34px]"><i class="fas fa-ban"></i> Unmatch: ${escapeHtml(wLabel)}</button>`;
        }).join('');
        unmatchButtonsHtml = `<div class="flex flex-wrap gap-1.5 pt-2 border-t border-slate-200">${btns}</div>`;
    }

    const teachOnceHtml = `
        <div class="bg-slate-50 p-3 rounded-xl border border-slate-200 space-y-2">
            <div class="flex flex-wrap items-center justify-between gap-2">
                <label for="detail-dept-override" class="text-xs font-bold text-slate-600 flex items-center gap-1.5">
                    <i class="fas fa-tag text-emerald-600"></i>
                    <span>Department (Teach Once):</span>
                </label>
                <select id="detail-dept-override" onchange="saveUserDepartmentOverride('${escapeHtml(raw.id)}', this.value)" class="bg-white border border-slate-300 text-slate-800 text-xs rounded-lg px-2.5 py-1.5 font-semibold focus:outline-none focus:ring-2 focus:ring-emerald-500/30 min-h-[34px]">
                    ${deptOptionsHtml}
                </select>
            </div>
            ${unmatchButtonsHtml}
        </div>`;

    elements.detailModalBody.innerHTML = `
        ${imgBlock}
        <div>
            <h3 class="text-lg font-extrabold text-slate-900 leading-snug">${escapeHtml(raw.name || 'Circular Item')}</h3>
            ${brandHtml}
            <div class="mt-2 flex items-baseline flex-wrap gap-2">
                <span class="text-2xl font-black text-emerald-600">${escapeHtml(priceDisplay)}</span>
                ${origDisplay}
                ${discountPill}
            </div>
            ${unitEstHtml}
        </div>
        <div class="text-xs text-slate-600 leading-relaxed bg-slate-50 p-3 rounded-xl border border-slate-200 italic">${escapeHtml(fullDesc)}</div>
        ${saleStoryHtml}
        ${teachOnceHtml}`;

    const picked = isDealPicked('rawfeed', raw.id);
    const pickBtnClass = picked
        ? 'bg-emerald-600 text-white border-emerald-600'
        : 'bg-amber-400 hover:bg-amber-300 text-slate-900 border-amber-300';
    const pickBtnLabel = picked ? "In This Week's Picks (+1)" : "+ Add to This Week's Picks";
    const pickBtnIcon = picked ? 'fa-check' : 'fa-basket-shopping';

    const trackActionBtn = matchStatus.primaryWatchlistId
        ? `<button type="button" onclick="closeCircularDetailModal(); editWatchlistItem('${escapeHtml(matchStatus.primaryWatchlistId)}')" class="px-4 py-2 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl text-xs font-bold flex items-center gap-1.5 min-h-[40px]">
                <i class="fas fa-sliders"></i> Edit Watchlist Rule
           </button>`
        : `<button type="button" onclick="closeCircularDetailModal(); openTrackModalFromRaw('${escapeHtml(raw.id)}')" class="px-4 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-bold flex items-center gap-1.5 min-h-[40px]">
                <i class="fas fa-plus"></i> + Track on Watchlist
           </button>`;

    const adLinkBtns = [];
    if (links.storeAdUrl) {
        adLinkBtns.push(`<a href="${escapeHtml(links.storeAdUrl)}" target="_blank" rel="noopener noreferrer" class="px-3.5 py-2 bg-sky-600 hover:bg-sky-700 text-white rounded-xl text-xs font-bold flex items-center gap-1.5 min-h-[40px]"><i class="fas fa-external-link-alt"></i> View Store Ad</a>`);
        if (links.flippUrl) {
            adLinkBtns.push(`<a href="${escapeHtml(links.flippUrl)}" target="_blank" rel="noopener noreferrer" class="px-3 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-xl text-xs font-bold flex items-center gap-1 min-h-[40px]" title="View item on Flipp"><i class="fas fa-external-link-alt"></i> Flipp</a>`);
        }
    } else if (links.flippUrl) {
        adLinkBtns.push(`<a href="${escapeHtml(links.flippUrl)}" target="_blank" rel="noopener noreferrer" class="px-3.5 py-2 bg-sky-600 hover:bg-sky-700 text-white rounded-xl text-xs font-bold flex items-center gap-1.5 min-h-[40px]"><i class="fas fa-external-link-alt"></i> View on Flipp</a>`);
    }
    if (canonicalStore === 'Big Star / Harvest Foods' && links.flyerPageIndex !== null && getBigStarPages().length > 0) {
        adLinkBtns.push(`<button type="button" onclick="openBigStarFlyerPage(${links.flyerPageIndex})" class="px-3.5 py-2 bg-amber-100 hover:bg-amber-200 text-amber-900 border border-amber-300 rounded-xl text-xs font-bold flex items-center gap-1.5 min-h-[40px]"><i class="fas fa-images"></i> View Flyer Page ${links.flyerPageIndex + 1}</button>`);
    }

    elements.detailModalActions.innerHTML = `
        ${adLinkBtns.join('')}
        <button type="button" onclick="addRawItemToPicks('${escapeHtml(raw.id)}')" class="px-4 py-2 rounded-xl text-xs font-extrabold border flex items-center gap-1.5 min-h-[40px] ${pickBtnClass}">
            <i class="fas ${pickBtnIcon}"></i> ${pickBtnLabel}
        </button>
        ${trackActionBtn}
        <button type="button" onclick="closeCircularDetailModal()" class="px-4 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-xl text-xs font-bold min-h-[40px]">Close</button>`;
}

window.saveUserDepartmentOverride = async (rawId, newDept) => {
    const raw = state.rawFeed.find(r => r.id === rawId);
    if (!raw || !DEPARTMENTS_ORDER.includes(newDept)) return;
    try {
        await ensureAuthReady();
        const fp = buildAiCacheKey(raw);
        const docId = aiCacheDocId(fp);
        const existing = state.aiCache.get(fp) || {};
        const nowIso = new Date().toISOString();

        await setDoc(doc(db, GROCERY_COLLECTIONS.ai_cache, docId), {
            id: docId,
            fingerprint: fp.slice(0, 600),
            source: 'user_override',
            confidence: 1.0,
            department: newDept,
            pricing_mode: existing.pricing_mode ?? null,
            extracted_size: existing.extracted_size ?? null,
            extracted_unit: existing.extracted_unit ?? null,
            excluded_watchlist_ids: Array.isArray(existing.excluded_watchlist_ids) ? existing.excluded_watchlist_ids : [],
            raw_name: (raw.name || '').slice(0, 400) || null,
            store: getCanonicalStoreName(raw.merchant).slice(0, 120) || null,
            updated_at: nowIso
        }, { merge: true });

        await updateDoc(doc(db, GROCERY_COLLECTIONS.raw_feed, raw.id), {
            department: newDept,
            department_source: 'user_override'
        });

        raw.department = newDept;
        raw.department_source = 'user_override';
        if (state.currentTab === 'rawfeed') renderRawFeed();
        if (state.detailModalRawId === raw.id) renderCircularDetailModal(raw.id);
        showToast(`Saved department override: "${newDept}" (remembered for future scans).`);
    } catch (err) {
        console.error('Error saving department override:', err);
        showToast('Failed to save department override: ' + (err.message || err));
    }
};

window.unmatchFalsePositive = async (rawId, watchlistId) => {
    const raw = state.rawFeed.find(r => r.id === rawId);
    if (!raw || !watchlistId) return;
    try {
        await ensureAuthReady();
        const fp = buildAiCacheKey(raw);
        const docId = aiCacheDocId(fp);
        const existing = state.aiCache.get(fp) || {};
        const exclSet = new Set([
            ...(Array.isArray(existing.excluded_watchlist_ids) ? existing.excluded_watchlist_ids : []),
            ...(Array.isArray(raw.excluded_watchlist_ids) ? raw.excluded_watchlist_ids : []),
            String(watchlistId)
        ].map(String));
        const exclList = Array.from(exclSet).slice(0, 20);
        const nowIso = new Date().toISOString();

        await setDoc(doc(db, GROCERY_COLLECTIONS.ai_cache, docId), {
            id: docId,
            fingerprint: fp.slice(0, 600),
            source: 'user_override',
            confidence: 1.0,
            department: existing.department ?? null,
            pricing_mode: existing.pricing_mode ?? null,
            extracted_size: existing.extracted_size ?? null,
            extracted_unit: existing.extracted_unit ?? null,
            excluded_watchlist_ids: exclList,
            raw_name: (raw.name || '').slice(0, 400) || null,
            store: getCanonicalStoreName(raw.merchant).slice(0, 120) || null,
            updated_at: nowIso
        }, { merge: true });

        const nextMatchedWids = (Array.isArray(raw.matched_watchlist_ids) ? raw.matched_watchlist_ids : [])
            .filter(id => String(id) !== String(watchlistId));
        await updateDoc(doc(db, GROCERY_COLLECTIONS.raw_feed, raw.id), {
            excluded_watchlist_ids: exclList,
            matched_watchlist_ids: nextMatchedWids
        });

        const rawItemKey = String(raw.raw_id || raw.id);
        const adsToDelete = state.currentAds.filter(a =>
            String(a.watchlist_id) === String(watchlistId)
            && (String(a.item_id) === rawItemKey || String(a.item_id) === String(raw.id))
        );
        const ops = adsToDelete.map(a => ({
            type: 'delete',
            ref: doc(db, GROCERY_COLLECTIONS.ads_current, a.id)
        }));
        if (ops.length > 0) {
            await commitInChunks(db, ops);
        }

        // Recompute stats for the affected watchlist item
        const wItem = state.watchlist.find(w => w.id === watchlistId);
        if (wItem) {
            const remainingItemAds = state.currentAds.filter(a =>
                String(a.watchlist_id) === String(watchlistId)
                && !adsToDelete.some(del => del.id === a.id)
                && !getDealTiming(a).isUpcoming
                && !getDealTiming(a).isExpired
            );
            const histSnap = await getDocs(
                query(collection(db, GROCERY_COLLECTIONS.price_history), where('watchlist_id', '==', watchlistId))
            );
            const validHist = histSnap.docs.map(d => ({ id: d.id, ...d.data() }));
            const stats = computeWatchlistStatsFromHistory(remainingItemAds, validHist);
            await updateDoc(doc(db, GROCERY_COLLECTIONS.watchlist, watchlistId), stats);
        }

        showToast('Unmatched false positive and remembered permanently.');
        if (state.detailModalRawId === raw.id) renderCircularDetailModal(raw.id);
    } catch (err) {
        console.error('Error unmatching false positive:', err);
        showToast('Failed to unmatch deal: ' + (err.message || err));
    }
};

window.openCircularDetailModal = (rawId) => {
    state.detailModalRawId = rawId;
    renderCircularDetailModal(rawId);
    if (elements.detailModal) elements.detailModal.classList.remove('hidden');
};

window.closeCircularDetailModal = () => {
    state.detailModalRawId = null;
    if (elements.detailModal) elements.detailModal.classList.add('hidden');
};

// ----------------------------------------------------
// Tab 3: Manage Watchlist Table
// ----------------------------------------------------
function renderWatchlistTable() {
    if (!elements.watchlistBody) return;

    if (state.watchlist.length === 0) {
        elements.watchlistBody.innerHTML = `
            <tr>
                <td colspan="7" class="p-8 text-center text-slate-400">
                    No watchlist items tracked yet.
                </td>
            </tr>`;
        return;
    }

    elements.watchlistBody.innerHTML = state.watchlist.map(item => {
        const starClass = item.is_priority ? 'fas fa-star star-active' : 'far fa-star star-inactive';
        const brandBadge = item.brand_mode === 'strict'
            ? `<span class="badge badge-strict">Strict: ${escapeHtml((item.required_brands || []).join(', '))}</span>`
            : `<span class="badge badge-store">Any</span>`;
        const verifiedBadge = renderBaselineVerifiedBadge(item);
        const unit = item.target_unit || 'ea';

        return `
            <tr class="hover:bg-slate-50 border-b border-slate-100 text-sm">
                <td class="p-3 pl-4">
                    <i class="${starClass} star-btn text-base" onclick="togglePriority('${escapeHtml(item.id)}', ${!item.is_priority})"></i>
                </td>
                <td class="p-3 font-bold text-slate-800">${escapeHtml(item.canonical_name)}</td>
                <td class="p-3"><span class="badge badge-store">${escapeHtml(item.category)}</span></td>
                <td class="p-3 font-semibold text-slate-700">${brandBadge}</td>
                <td class="p-3">${escapeHtml(unit)}</td>
                <td class="p-3">
                    <div class="font-semibold text-slate-800">$${(Number(item.baseline_price_per_unit) || 0).toFixed(2)}</div>
                    <div>${verifiedBadge}</div>
                </td>
                <td class="p-3 pr-4 text-right whitespace-nowrap">
                    <button type="button" onclick="editWatchlistItem('${escapeHtml(item.id)}')" class="text-indigo-600 hover:text-indigo-800 p-1.5" title="Edit Rule"><i class="fas fa-edit"></i></button>
                    <button type="button" onclick="deleteWatchlistItem('${escapeHtml(item.id)}')" class="text-rose-500 hover:text-rose-700 p-1.5 ml-1" title="Delete"><i class="fas fa-trash"></i></button>
                </td>
            </tr>`;
    }).join('');
}

// ----------------------------------------------------
// Smart Prefill, Live Rule Tester & Modal Handlers
// ----------------------------------------------------
function extractCoreMustHaveTokens(raw, brandMode = 'any') {
    let text = String(raw?.name || '').trim();
    if (!text) text = String(raw?.description || '').trim();
    if (!text) return '';

    // Remove brand words when brandMode is 'any'
    if (brandMode === 'any' && raw?.brand) {
        const brandTokens = String(raw.brand).toLowerCase().split(/[\s\-/,]+/).filter(Boolean);
        for (const bt of brandTokens) {
            if (bt.length >= 2) {
                const escaped = bt.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
                text = text.replace(new RegExp(`\\b${escaped}\\b`, 'gi'), ' ');
            }
        }
    }

    // Strip pack sizes, multi-buys, prices, and promo tags
    text = text
        .replace(/\b\d+(?:\.\d+)?\s*(?:-\s*\d+(?:\.\d+)?)?\s*(?:fl\.?\s*oz\.?|oz\.?|ounces?|lbs?|pounds?|g|grams?|kg|ml|l|gal(?:lon)?s?|qts?|quarts?|ct|count|pods?|pacs?|tabs?|pk\.?|packs?|rolls?|sheets?)\b/gi, ' ')
        .replace(/\b\d+\s*\/\s*\$\s*\d+(?:\.\d+)?\b/gi, ' ')
        .replace(/\$\s*\d+(?:\.\d+)?/g, ' ');

    const rawTokens = text
        .toLowerCase()
        .replace(/[^a-z0-9/\-\s]/g, ' ')
        .split(/\s+/)
        .map(t => t.replace(/^[-/]+|[-/]+$/g, ''))
        .filter(Boolean);

    const picked = [];
    for (const tok of rawTokens) {
        if (tok.length < 2) continue;
        if (/^\d+$/.test(tok)) continue;
        if (TOKEN_STOPWORDS.has(tok)) continue;
        if (!picked.includes(tok)) {
            picked.push(tok);
        }
        if (picked.length >= 4) break;
    }

    return picked.join(', ');
}

function buildDraftWatchlistItemFromModal() {
    const editingId = document.getElementById('modal-editing-id').value.trim();
    const existingItem = editingId ? state.watchlist.find(w => w.id === editingId) : null;
    const name = document.getElementById('modal-canonical-name').value.trim();
    const cat = document.getElementById('modal-category').value;
    const unit = document.getElementById('modal-target-unit').value;
    const baseline = parseFloat(document.getElementById('modal-baseline').value) || 0;
    const brandMode = document.getElementById('modal-brand-mode').value;
    const brands = document.getElementById('modal-required-brands').value.split(',').map(b => b.trim()).filter(Boolean);
    const mustHaveKw = document.getElementById('modal-must-have-kw').value.split(',').map(k => k.trim()).filter(Boolean);
    const includeKw = document.getElementById('modal-include-kw').value.split(',').map(k => k.trim()).filter(Boolean);
    const excludeKw = document.getElementById('modal-exclude-kw').value.split(',').map(k => k.trim()).filter(Boolean);
    const baselineUrl = document.getElementById('modal-baseline-url').value.trim();
    const priority = document.getElementById('modal-priority').checked;

    let inferredSource = existingItem?.baseline_source || 'Walmart';
    if (baselineUrl) {
        if (baselineUrl.toLowerCase().includes('samsclub.com')) inferredSource = "Sam's Club";
        else if (baselineUrl.toLowerCase().includes('walmart.com')) inferredSource = 'Walmart';
    }

    return {
        id: editingId || name.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '') || 'draft_item',
        canonical_name: name || 'Draft Item',
        category: cat,
        target_unit: unit,
        baseline_price_per_unit: baseline,
        baseline_source: inferredSource,
        baseline_url: baselineUrl || null,
        brand_mode: brandMode,
        required_brands: brands,
        is_priority: priority,
        must_have_keywords: mustHaveKw,
        include_keywords: includeKw,
        exclude_keywords: excludeKw,
        default_package_size: existingItem?.default_package_size || null
    };
}

function renderModalRulePreview() {
    if (!elements.modalPreviewCount || !elements.modalPreviewList) return;

    const draft = buildDraftWatchlistItemFromModal();
    const hasCriteria = draft.must_have_keywords.length > 0
        || draft.include_keywords.length > 0
        || (draft.canonical_name && draft.canonical_name !== 'Draft Item');

    if (!hasCriteria) {
        elements.modalPreviewCount.textContent = "Matches 0 items in this week's circulars";
        elements.modalPreviewList.innerHTML = `<div class="text-slate-400 italic">Enter a name or keywords to test against cached circulars.</div>`;
        return;
    }

    const matches = [];
    for (const raw of state.rawFeed) {
        if (formatValidWindow(raw.valid_from, raw.valid_to).isExpired) continue;
        const evals = evaluateRawItem(raw, [draft]);
        for (const deal of evals) {
            if (!deal.is_expired) matches.push(deal);
        }
    }

    matches.sort((a, b) => (a.normalized_unit_price ?? 9999) - (b.normalized_unit_price ?? 9999));

    const itemWord = matches.length === 1 ? 'item' : 'items';
    elements.modalPreviewCount.textContent = `Matches ${matches.length} ${itemWord} in this week's circulars`;

    if (matches.length === 0) {
        elements.modalPreviewList.innerHTML = `<div class="text-slate-400 italic">No active or upcoming circular items currently match these rules.</div>`;
        return;
    }

    const previewSlice = matches.slice(0, 8);
    const rowsHtml = previewSlice.map(deal => {
        const unitPriceStr = deal.normalized_unit_price !== null && deal.normalized_unit_price !== undefined
            ? `$${Number(deal.normalized_unit_price).toFixed(2)}/${escapeHtml(deal.target_unit)}`
            : 'See ad';
        const priceClass = deal.beats_baseline ? 'text-emerald-700 font-bold' : 'text-slate-700 font-semibold';
        const comboWarn = isComboDeal(deal)
            ? `<span class="badge badge-combo text-[10px] py-0 ml-1"><i class="fas fa-layer-group"></i> Combo Ad &mdash; verify variant</span>`
            : '';

        return `
            <div class="bg-white rounded-lg border border-slate-200 px-2.5 py-1.5 flex items-center justify-between gap-2">
                <div class="min-w-0 flex-1">
                    <div class="flex items-center gap-1.5 flex-wrap">
                        <span class="font-bold text-slate-600 text-[11px]">${escapeHtml(deal.store)}</span>
                        ${comboWarn}
                    </div>
                    <div class="text-slate-800 font-medium truncate" title="${escapeHtml(deal.raw_name)}">${escapeHtml(deal.raw_name)}</div>
                </div>
                <div class="text-right flex-shrink-0 ${priceClass}">${unitPriceStr}</div>
            </div>`;
    }).join('');

    const overflowNote = matches.length > 8
        ? `<div class="text-[11px] text-slate-400 text-center pt-1">Showing top 8 of ${matches.length} matched items.</div>`
        : '';

    elements.modalPreviewList.innerHTML = rowsHtml + overflowNote;
}

function scheduleLiveRulePreview() {
    if (modalPreviewTimer) clearTimeout(modalPreviewTimer);
    modalPreviewTimer = setTimeout(renderModalRulePreview, 150);
}

function setupModalListeners() {
    const fieldIds = [
        'modal-canonical-name',
        'modal-target-unit',
        'modal-baseline',
        'modal-brand-mode',
        'modal-required-brands',
        'modal-must-have-kw',
        'modal-include-kw',
        'modal-exclude-kw'
    ];
    for (const id of fieldIds) {
        const el = document.getElementById(id);
        if (!el) continue;
        el.addEventListener('input', scheduleLiveRulePreview);
        el.addEventListener('change', scheduleLiveRulePreview);
    }
}

window.openCustomItemModal = () => {
    document.getElementById('modal-editing-id').value = '';
    document.getElementById('modal-raw-id').value = '';
    document.getElementById('modal-canonical-name').value = '';
    document.getElementById('modal-category').value = 'Meat';
    document.getElementById('modal-target-unit').value = 'lb';
    document.getElementById('modal-baseline').value = '';
    document.getElementById('modal-brand-mode').value = 'any';
    document.getElementById('modal-required-brands').value = '';
    document.getElementById('modal-must-have-kw').value = '';
    document.getElementById('modal-include-kw').value = '';
    document.getElementById('modal-exclude-kw').value = '';
    document.getElementById('modal-baseline-url').value = '';
    document.getElementById('modal-priority').checked = false;

    if (elements.modalTitle) elements.modalTitle.textContent = 'Track Grocery Item';
    elements.trackModal.classList.remove('hidden');
    renderModalRulePreview();
};

window.openTrackModalFromRaw = (rawId) => {
    const raw = state.rawFeed.find(r => r.id === rawId);
    if (!raw) return;

    const dept = getItemDepartment(raw);
    const text = `${raw.name || ''} ${raw.description || ''}`.toLowerCase();
    let cat = 'Cereal/Pantry';
    if (dept === 'Meat & Seafood' || /\b(?:beef|chicken|pork|turkey|sausage|bacon|steak|shrimp|salmon)\b/i.test(text)) {
        cat = 'Meat';
    } else if (dept === 'Dairy & Refrigerated' || /\b(?:milk|cheese|butter|yogurt|cream|eggs)\b/i.test(text)) {
        cat = 'Dairy';
    } else if (dept === 'Produce') {
        cat = 'Produce';
    } else if (dept === 'Household & Pet') {
        cat = 'Household';
    }

    const unit = inferQuickUnit(raw);
    const norm = normalizeDeal(raw, { target_unit: unit, default_package_size: null });
    let suggestedBase = 0;
    if (norm.normalized_unit_price !== null && Number.isFinite(norm.normalized_unit_price) && norm.normalized_unit_price > 0) {
        suggestedBase = norm.normalized_unit_price * 1.15;
    } else {
        const rawPrice = raw.current_price !== undefined && raw.current_price !== null ? raw.current_price : raw.price;
        const numPrice = parseNumeric(rawPrice) || parseNumeric(raw.price_text) || 0;
        suggestedBase = numPrice * 1.15;
    }

    const mustHaveTokens = extractCoreMustHaveTokens(raw, 'any');

    document.getElementById('modal-editing-id').value = '';
    document.getElementById('modal-raw-id').value = rawId;
    document.getElementById('modal-canonical-name').value = raw.name || '';
    document.getElementById('modal-category').value = cat;
    document.getElementById('modal-target-unit').value = unit;
    document.getElementById('modal-baseline').value = suggestedBase > 0 ? suggestedBase.toFixed(2) : '';
    document.getElementById('modal-brand-mode').value = 'any';
    document.getElementById('modal-required-brands').value = raw.brand || '';
    document.getElementById('modal-must-have-kw').value = mustHaveTokens;
    document.getElementById('modal-include-kw').value = '';
    document.getElementById('modal-exclude-kw').value = '';
    document.getElementById('modal-baseline-url').value = '';
    document.getElementById('modal-priority').checked = false;

    if (elements.modalTitle) elements.modalTitle.textContent = 'Track Circular Item';
    elements.trackModal.classList.remove('hidden');
    renderModalRulePreview();
};

window.closeTrackModal = () => {
    if (elements.trackModal) elements.trackModal.classList.add('hidden');
};

window.editWatchlistItem = (itemId) => {
    if (!itemId) {
        window.openCustomItemModal();
        return;
    }

    const item = state.watchlist.find(w => w.id === itemId);
    if (!item) return;

    document.getElementById('modal-editing-id').value = item.id;
    document.getElementById('modal-raw-id').value = '';
    document.getElementById('modal-canonical-name').value = item.canonical_name || '';
    document.getElementById('modal-category').value = item.category || 'Meat';
    document.getElementById('modal-target-unit').value = item.target_unit || 'lb';
    document.getElementById('modal-baseline').value = item.baseline_price_per_unit ?? '';
    document.getElementById('modal-brand-mode').value = item.brand_mode || 'any';
    document.getElementById('modal-required-brands').value = (item.required_brands || []).join(', ');
    document.getElementById('modal-must-have-kw').value = (item.must_have_keywords || []).join(', ');
    document.getElementById('modal-include-kw').value = (item.include_keywords || []).join(', ');
    document.getElementById('modal-exclude-kw').value = (item.exclude_keywords || []).join(', ');
    document.getElementById('modal-baseline-url').value = item.baseline_url || '';
    document.getElementById('modal-priority').checked = !!item.is_priority;

    if (elements.modalTitle) elements.modalTitle.textContent = `Edit "${item.canonical_name}"`;
    elements.trackModal.classList.remove('hidden');
    renderModalRulePreview();
};

window.saveTrackedItemFromModal = async (e) => {
    e.preventDefault();

    const editingId = document.getElementById('modal-editing-id').value.trim();
    const name = document.getElementById('modal-canonical-name').value.trim();
    if (!name) return;

    const cat = document.getElementById('modal-category').value;
    const unit = document.getElementById('modal-target-unit').value;
    const baseline = parseFloat(document.getElementById('modal-baseline').value) || 0;
    const brandMode = document.getElementById('modal-brand-mode').value;
    const brands = document.getElementById('modal-required-brands').value.split(',').map(b => b.trim()).filter(Boolean);
    const mustHaveKw = document.getElementById('modal-must-have-kw').value.split(',').map(k => k.trim()).filter(Boolean);
    const includeKw = document.getElementById('modal-include-kw').value.split(',').map(k => k.trim()).filter(Boolean);
    const excludeKw = document.getElementById('modal-exclude-kw').value.split(',').map(k => k.trim()).filter(Boolean);
    const baselineUrl = document.getElementById('modal-baseline-url').value.trim();
    const priority = document.getElementById('modal-priority').checked;

    const existingItem = editingId ? state.watchlist.find(w => w.id === editingId) : null;
    const docId = editingId || name.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
    const nowIso = new Date().toISOString();

    const baselineChanged = !existingItem || Math.abs((Number(existingItem.baseline_price_per_unit) || 0) - baseline) > 0.0001;
    let baselineSource = existingItem?.baseline_source || 'Walmart';
    if (baselineUrl) {
        if (baselineUrl.toLowerCase().includes('samsclub.com')) baselineSource = "Sam's Club";
        else if (baselineUrl.toLowerCase().includes('walmart.com')) baselineSource = 'Walmart';
    }

    const itemData = {
        id: docId,
        canonical_name: name,
        category: cat,
        target_unit: unit,
        baseline_price_per_unit: baseline,
        baseline_source: baselineSource,
        baseline_url: baselineUrl || null,
        baseline_updated_at: baselineChanged ? nowIso : (existingItem?.baseline_updated_at || nowIso),
        baseline_verified_at: baselineChanged ? nowIso : (existingItem?.baseline_verified_at || existingItem?.baseline_updated_at || nowIso),
        baseline_verification_mode: baselineChanged ? 'manual' : (existingItem?.baseline_verification_mode || 'manual'),
        brand_mode: brandMode,
        required_brands: brands,
        is_priority: priority,
        must_have_keywords: mustHaveKw,
        include_keywords: includeKw,
        exclude_keywords: excludeKw,
        default_package_size: existingItem?.default_package_size || null,
        historical_low_price: existingItem?.historical_low_price !== undefined ? existingItem.historical_low_price : null,
        historical_low_store: existingItem?.historical_low_store || null,
        historical_low_date: existingItem?.historical_low_date || null,
        rolling_avg_price: existingItem?.rolling_avg_price !== undefined ? existingItem.rolling_avg_price : null
    };

    try {
        // 1. Save watchlist item
        await setDoc(doc(db, GROCERY_COLLECTIONS.watchlist, docId), itemData, { merge: true });

        // 2. Re-evaluate active/upcoming cached raw feed circulars for this item
        const matchedDeals = [];
        for (const raw of state.rawFeed) {
            if (formatValidWindow(raw.valid_from, raw.valid_to).isExpired) continue;
            const resolvedRaw = resolveRawWithAiCache(raw);
            const matches = evaluateRawItem(resolvedRaw, [itemData]);
            for (const deal of matches) {
                if (!deal.is_expired) matchedDeals.push(deal);
            }
        }

        const operations = [];
        const newDealIds = new Set();

        for (const deal of matchedDeals) {
            const storeSlug = slugifyStore(deal.store);
            const dealDocId = `${deal.watchlist_id}_${storeSlug}_${deal.item_id}`;
            newDealIds.add(dealDocId);
            operations.push({
                type: 'set',
                ref: doc(db, GROCERY_COLLECTIONS.ads_current, dealDocId),
                data: { ...deal, id: dealDocId }
            });
        }

        const existingItemDeals = state.currentAds.filter(a => a.watchlist_id === docId);
        for (const oldDeal of existingItemDeals) {
            if (!newDealIds.has(oldDeal.id)) {
                operations.push({
                    type: 'delete',
                    ref: doc(db, GROCERY_COLLECTIONS.ads_current, oldDeal.id)
                });
            }
        }

        // 3. Fetch multi-week price_history for this watchlist_id, prune invalidated false positives, and recompute stats
        const histSnap = await getDocs(
            query(collection(db, GROCERY_COLLECTIONS.price_history), where('watchlist_id', '==', docId))
        );
        const validHistoryDocs = [];
        let prunedHistoryCount = 0;

        for (const hDoc of histSnap.docs) {
            const hData = { id: hDoc.id, ...hDoc.data() };
            if (hData.raw_name) {
                const pseudoRaw = {
                    name: hData.raw_name || '',
                    description: hData.notes || '',
                    brand: hData.brand || '',
                    price_text: ''
                };
                const { matched } = matchWatchlistItem(pseudoRaw, itemData);
                if (!matched) {
                    operations.push({
                        type: 'delete',
                        ref: doc(db, GROCERY_COLLECTIONS.price_history, hDoc.id)
                    });
                    prunedHistoryCount++;
                    continue;
                }
            }
            validHistoryDocs.push(hData);
        }

        if (operations.length > 0) {
            await commitInChunks(db, operations);
        }

        // 4. Compute history-safe historical_low_* and rolling_avg_price across unique (store, date, price)
        const activeMatchedDeals = matchedDeals.filter(d => !d.is_upcoming && !d.is_expired);
        const computedStats = computeWatchlistStatsFromHistory(activeMatchedDeals, validHistoryDocs);
        await updateDoc(doc(db, GROCERY_COLLECTIONS.watchlist, docId), computedStats);

        closeTrackModal();
        const pruneMsg = prunedHistoryCount > 0 ? ` (pruned ${prunedHistoryCount} invalidated history docs)` : '';
        showToast(editingId
            ? `Updated "${name}" and synced ${matchedDeals.length} deals${pruneMsg}.`
            : `Added "${name}" to Watchlist! Matched ${matchedDeals.length} current sales.`);
        switchTab('pricebook');
    } catch (err) {
        console.error('Error saving tracked item:', err);
        showToast('Error saving item: ' + err.message);
    }
};

// ----------------------------------------------------
// Inline Baseline Editing (Marks Manual Verified)
// ----------------------------------------------------
window.startInlineBaseline = (itemId) => {
    state.editingBaselineId = itemId;
    renderPriceBook();
    setTimeout(() => {
        const inp = document.getElementById(`input-baseline-${itemId}`);
        if (inp) {
            inp.focus();
            inp.select();
        }
    }, 50);
};

window.cancelInlineBaseline = () => {
    state.editingBaselineId = null;
    renderPriceBook();
};

window.saveInlineBaseline = async (itemId) => {
    const inp = document.getElementById(`input-baseline-${itemId}`);
    if (!inp) return;
    const newPrice = parseFloat(inp.value);
    if (isNaN(newPrice) || newPrice < 0) return;

    const nowIso = new Date().toISOString();
    try {
        await updateDoc(doc(db, GROCERY_COLLECTIONS.watchlist, itemId), {
            baseline_price_per_unit: newPrice,
            baseline_updated_at: nowIso,
            baseline_verified_at: nowIso,
            baseline_verification_mode: 'manual'
        });

        const itemDeals = state.currentAds.filter(a => a.watchlist_id === itemId);
        if (itemDeals.length > 0) {
            const operations = itemDeals.map(deal => {
                const unitPrice = deal.normalized_unit_price;
                let beatsBaseline = false;
                let savingsAmount = 0.0;
                let savingsPct = 0.0;

                if (newPrice > 0 && unitPrice !== null && unitPrice < newPrice) {
                    beatsBaseline = true;
                    savingsAmount = parseFloat((newPrice - unitPrice).toFixed(4));
                    savingsPct = parseFloat((((newPrice - unitPrice) / newPrice) * 100).toFixed(1));
                }

                return {
                    type: 'update',
                    ref: doc(db, GROCERY_COLLECTIONS.ads_current, deal.id),
                    data: {
                        baseline_price_per_unit: newPrice,
                        beats_baseline: beatsBaseline,
                        savings_amount: savingsAmount,
                        savings_pct: savingsPct
                    }
                };
            });
            await commitInChunks(db, operations);
        }

        state.editingBaselineId = null;
        showToast('Baseline verified manually and matching deals updated!');
    } catch (err) {
        console.error('Error updating baseline:', err);
        showToast('Failed to update baseline: ' + err.message);
    }
};

// ----------------------------------------------------
// "This Week's Picks" Shopping Trip Drawer
// ----------------------------------------------------
function buildPickId(sourceType, sourceId) {
    const safeSource = String(sourceId || 'item').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 140);
    return `${sourceType}_${safeSource}`;
}

function updatePicksBadge() {
    const totalQty = state.weeklyPicks.reduce((sum, p) => sum + Math.max(1, Number(p.quantity) || 1), 0);
    if (elements.picksCountBadge) {
        elements.picksCountBadge.textContent = String(totalQty);
    }
}

window.openPicksDrawer = () => {
    state.picksDrawerOpen = true;
    if (elements.picksDrawerBackdrop) elements.picksDrawerBackdrop.classList.remove('hidden');
    if (elements.picksDrawer) elements.picksDrawer.classList.add('open');
    renderPicksDrawer();
};

window.closePicksDrawer = () => {
    state.picksDrawerOpen = false;
    if (elements.picksDrawer) elements.picksDrawer.classList.remove('open');
    if (elements.picksDrawerBackdrop) elements.picksDrawerBackdrop.classList.add('hidden');
};

async function upsertWeeklyPick(payload) {
    try {
        await ensureAuthReady();
        const existing = state.weeklyPicks.find(p => p.id === payload.id);
        if (existing) {
            const nextQty = Math.min(999, (Number(existing.quantity) || 1) + 1);
            await updateDoc(doc(db, GROCERY_COLLECTIONS.weekly_picks, payload.id), {
                quantity: nextQty,
                checked: false
            });
            showToast(`Updated "${payload.title}" quantity to ${nextQty}.`);
            return;
        }
        await setDoc(doc(db, GROCERY_COLLECTIONS.weekly_picks, payload.id), payload);
        showToast(`Added "${payload.title}" to This Week's Picks.`);
    } catch (err) {
        console.error('Error saving weekly pick:', err);
        showToast('Could not save pick: ' + (err.message || err));
    }
}

window.addDealToPicks = async (adId) => {
    const ad = state.currentAds.find(a => a.id === adId);
    if (!ad) return;

    const timing = getDealTiming(ad);
    const conditions = [];
    if (ad.is_bogo) conditions.push('BOGO');
    if (ad.is_digital_coupon) conditions.push('Digital Coupon');
    if (Array.isArray(ad.notes)) {
        for (const n of ad.notes) {
            const ns = String(n);
            if (/^limit\s+\d+/i.test(ns) || /^\d+\s*\/\s*\$/i.test(ns)) {
                conditions.push(ns);
            }
        }
    }

    const effPrice = ad.register_pack_price !== null && ad.register_pack_price !== undefined
        ? Number(ad.register_pack_price)
        : (ad.effective_price !== null && ad.effective_price !== undefined
            ? Number(ad.effective_price)
            : (ad.normalized_unit_price !== null && ad.normalized_unit_price !== undefined ? Number(ad.normalized_unit_price) : null));
    const links = resolveAdLinks(ad);

    const payload = {
        id: buildPickId('pricebook', ad.id),
        source_type: 'pricebook',
        source_id: String(ad.id),
        watchlist_id: ad.watchlist_id || null,
        title: ad.raw_name || ad.canonical_name || 'Grocery Deal',
        store: getCanonicalStoreName(ad.store || 'Store'),
        locations: [],
        quantity: 1,
        checked: false,
        effective_price: effPrice !== null && Number.isFinite(effPrice) ? parseFloat(effPrice.toFixed(2)) : null,
        register_pack_price: ad.register_pack_price !== null && ad.register_pack_price !== undefined ? Number(ad.register_pack_price) : null,
        is_per_lb_ad: !!ad.is_per_lb_ad,
        extracted_size: ad.extracted_size !== null && ad.extracted_size !== undefined ? Number(ad.extracted_size) : null,
        extracted_unit: ad.extracted_unit || null,
        normalized_unit_price: ad.normalized_unit_price !== null && ad.normalized_unit_price !== undefined ? Number(ad.normalized_unit_price) : null,
        target_unit: ad.target_unit || 'ea',
        price_text: effPrice !== null ? `$${effPrice.toFixed(2)}` : null,
        store_ad_url: links.storeAdUrl || null,
        flipp_url: links.flippUrl || null,
        ad_url: links.adUrl || null,
        flyer_id: ad.flyer_id ? String(ad.flyer_id) : null,
        valid_from: ad.valid_from || null,
        valid_to: ad.valid_to || null,
        date_window_str: timing.windowStr || null,
        is_bogo: !!ad.is_bogo,
        is_digital_coupon: !!ad.is_digital_coupon,
        is_multibuy: conditions.some(c => /\//.test(c)),
        conditions: Array.from(new Set(conditions)),
        image_url: ad.image_url || null,
        added_at: new Date().toISOString()
    };

    await upsertWeeklyPick(payload);
};

window.addRawItemToPicks = async (rawId) => {
    const raw = state.rawFeed.find(r => r.id === rawId);
    if (!raw) return;

    const resolved = resolveRawWithAiCache(raw);
    const meta = getRawDealMeta(resolved);
    const estUnit = inferQuickUnit(resolved);
    const estMath = normalizeDeal(resolved, { target_unit: estUnit, default_package_size: null });
    const effPrice = estMath.register_pack_price !== null && estMath.register_pack_price !== undefined
        ? estMath.register_pack_price
        : (estMath.effective_price !== null ? estMath.effective_price : meta.numericPrice);
    const links = resolveAdLinks(raw);

    const conditions = [];
    if (meta.isBogo) conditions.push('BOGO');
    if (meta.isDigitalCoupon) conditions.push('Digital Coupon');
    if (meta.isMultibuy && meta.multibuy) conditions.push(`${meta.multibuy.qty}/$${meta.multibuy.total}`);
    else if (meta.isMultibuy) conditions.push('Multi-Buy');
    for (const n of estMath.notes || []) {
        if (/^limit\s+\d+/i.test(String(n))) conditions.push(String(n));
    }

    const matchIndex = buildRawMatchIndex();
    const mStatus = getRawMatchStatus(raw, matchIndex);

    const payload = {
        id: buildPickId('rawfeed', raw.id),
        source_type: 'rawfeed',
        source_id: String(raw.id),
        watchlist_id: mStatus.primaryWatchlistId || null,
        title: raw.name || 'Circular Item',
        store: getCanonicalStoreName(raw.merchant || 'Store'),
        locations: Array.isArray(raw.locations) ? raw.locations : [],
        quantity: 1,
        checked: false,
        effective_price: effPrice !== null && Number.isFinite(effPrice) ? parseFloat(Number(effPrice).toFixed(2)) : null,
        register_pack_price: estMath.register_pack_price !== null && estMath.register_pack_price !== undefined ? Number(estMath.register_pack_price) : null,
        is_per_lb_ad: !!estMath.is_per_lb_ad,
        extracted_size: estMath.extracted_size !== null && estMath.extracted_size !== undefined ? Number(estMath.extracted_size) : null,
        extracted_unit: estMath.extracted_unit || null,
        normalized_unit_price: estMath.normalized_unit_price,
        target_unit: estMath.target_unit || estUnit,
        price_text: raw.price_text || (effPrice !== null ? `$${Number(effPrice).toFixed(2)}` : null),
        store_ad_url: links.storeAdUrl || null,
        flipp_url: links.flippUrl || null,
        ad_url: links.adUrl || null,
        flyer_id: raw.flyer_id ? String(raw.flyer_id) : null,
        valid_from: raw.valid_from || null,
        valid_to: raw.valid_to || null,
        date_window_str: meta.windowStr || null,
        is_bogo: meta.isBogo,
        is_digital_coupon: meta.isDigitalCoupon,
        is_multibuy: meta.isMultibuy,
        conditions: Array.from(new Set(conditions)),
        image_url: raw.image_url || null,
        added_at: new Date().toISOString()
    };

    await upsertWeeklyPick(payload);
};

window.updatePickQty = async (pickId, delta) => {
    const pick = state.weeklyPicks.find(p => p.id === pickId);
    if (!pick) return;
    const nextQty = (Number(pick.quantity) || 1) + delta;
    try {
        if (nextQty <= 0) {
            await deleteDoc(doc(db, GROCERY_COLLECTIONS.weekly_picks, pickId));
            return;
        }
        await updateDoc(doc(db, GROCERY_COLLECTIONS.weekly_picks, pickId), {
            quantity: Math.min(999, nextQty)
        });
    } catch (err) {
        console.error('Error updating pick qty:', err);
        showToast('Failed to update quantity.');
    }
};

window.togglePickChecked = async (pickId, checked) => {
    try {
        await updateDoc(doc(db, GROCERY_COLLECTIONS.weekly_picks, pickId), {
            checked: !!checked
        });
    } catch (err) {
        console.error('Error toggling pick:', err);
        showToast('Failed to toggle item.');
    }
};

window.deletePick = async (pickId) => {
    try {
        await deleteDoc(doc(db, GROCERY_COLLECTIONS.weekly_picks, pickId));
    } catch (err) {
        console.error('Error deleting pick:', err);
        showToast('Failed to remove pick.');
    }
};

window.clearCheckedPicks = async () => {
    const checked = state.weeklyPicks.filter(p => p.checked);
    if (checked.length === 0) {
        showToast('No checked items to clear.');
        return;
    }
    try {
        const ops = checked.map(p => ({
            type: 'delete',
            ref: doc(db, GROCERY_COLLECTIONS.weekly_picks, p.id)
        }));
        await commitInChunks(db, ops);
        showToast(`Cleared ${checked.length} checked items.`);
    } catch (err) {
        console.error('Error clearing checked picks:', err);
        showToast('Failed to clear checked items.');
    }
};

window.clearExpiredPicks = async () => {
    const expired = state.weeklyPicks.filter(p => getDealTiming(p).isExpired);
    if (expired.length === 0) {
        showToast('No expired picks found.');
        return;
    }
    try {
        const ops = expired.map(p => ({
            type: 'delete',
            ref: doc(db, GROCERY_COLLECTIONS.weekly_picks, p.id)
        }));
        await commitInChunks(db, ops);
        showToast(`Removed ${expired.length} expired picks.`);
    } catch (err) {
        console.error('Error clearing expired picks:', err);
        showToast('Failed to clear expired picks.');
    }
};

function renderPicksDrawer() {
    if (!elements.picksDrawerBody || !elements.picksDrawerSummary) return;

    if (state.picksPermissionError) {
        elements.picksDrawerSummary.textContent = 'Firestore rules deployment required';
        elements.picksDrawerBody.innerHTML = `
            <div class="p-4 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-900 space-y-1.5">
                <div class="font-bold flex items-center gap-1.5"><i class="fas fa-exclamation-triangle"></i> Firestore Permission Needed</div>
                <p>Deploy the updated <span class="code-pill">firestore.rules</span> (<span class="code-pill">grocery_weekly_picks</span>) to enable real-time Picks syncing.</p>
            </div>`;
        return;
    }

    const totalItems = state.weeklyPicks.reduce((sum, p) => sum + Math.max(1, Number(p.quantity) || 1), 0);
    const grandTotal = state.weeklyPicks.reduce((sum, p) => {
        const qty = Math.max(1, Number(p.quantity) || 1);
        const eff = Number(p.effective_price);
        return sum + (Number.isFinite(eff) && eff > 0 ? qty * eff : 0);
    }, 0);

    elements.picksDrawerSummary.textContent = `${totalItems} items \u2022 Est. $${grandTotal.toFixed(2)}`;

    if (state.weeklyPicks.length === 0) {
        elements.picksDrawerBody.innerHTML = `
            <div class="text-center py-12 px-4 text-slate-400 space-y-2">
                <i class="fas fa-basket-shopping text-4xl text-slate-300"></i>
                <p class="text-sm font-semibold text-slate-600">Your shopping trip list is empty</p>
                <p class="text-xs">Click <strong>+ Pick</strong> on any Price Book deal or Circular item to build your trip list grouped by store.</p>
            </div>`;
        return;
    }

    const byStore = new Map();
    for (const p of state.weeklyPicks) {
        const sName = getCanonicalStoreName(p.store || 'Other Store');
        if (!byStore.has(sName)) byStore.set(sName, []);
        byStore.get(sName).push(p);
    }

    const sortedStores = Array.from(byStore.keys()).sort((a, b) => {
        const ra = getStoreSortRank(a);
        const rb = getStoreSortRank(b);
        return ra !== rb ? ra - rb : a.localeCompare(b);
    });

    const storeCardsHtml = sortedStores.map(storeName => {
        const picks = byStore.get(storeName) || [];
        picks.sort((a, b) => {
            if (!!a.checked !== !!b.checked) return a.checked ? 1 : -1;
            return String(a.title || '').localeCompare(String(b.title || ''));
        });

        const storeCount = picks.reduce((sum, p) => sum + Math.max(1, Number(p.quantity) || 1), 0);
        const storeSubtotal = picks.reduce((sum, p) => {
            const qty = Math.max(1, Number(p.quantity) || 1);
            const eff = Number(p.effective_price);
            return sum + (Number.isFinite(eff) && eff > 0 ? qty * eff : 0);
        }, 0);

        const rowsHtml = picks.map(p => {
            const timing = getDealTiming(p);
            const qty = Math.max(1, Number(p.quantity) || 1);
            const eff = Number(p.effective_price);
            const hasEff = p.effective_price !== null && p.effective_price !== undefined && Number.isFinite(eff);
            const packPriceStr = hasEff ? `$${eff.toFixed(2)}` : (p.price_text || 'See ad');
            const hasUnit = p.normalized_unit_price !== null && p.normalized_unit_price !== undefined && Number.isFinite(Number(p.normalized_unit_price));
            let unitSubLabel = '';
            if (p.is_per_lb_ad && p.extracted_unit === 'lb' && Number(p.extracted_size) > 1 && hasUnit) {
                const szStr = Number(Number(p.extracted_size).toFixed(2)).toString();
                unitSubLabel = `$${Number(p.normalized_unit_price).toFixed(2)}/lb \u2022 ${szStr} lb pack (~${packPriceStr})`;
            } else if (hasUnit) {
                unitSubLabel = `($${Number(p.normalized_unit_price).toFixed(2)}/${escapeHtml(p.target_unit || 'ea')})`;
            }

            let timingBadge = '';
            if (timing.isExpired) {
                timingBadge = `<span class="badge badge-expired">${escapeHtml(timing.windowStr || 'Expired')}</span>`;
            } else if (timing.isUpcoming) {
                timingBadge = `<span class="badge badge-upcoming">${escapeHtml(timing.windowStr || 'Upcoming')}</span>`;
            } else if (timing.windowStr) {
                timingBadge = `<span class="badge badge-date">${escapeHtml(timing.windowStr)}</span>`;
            }

            const condBadges = [];
            if (p.is_bogo) condBadges.push(`<span class="badge badge-bogo text-[10px] py-0">BOGO</span>`);
            if (p.is_digital_coupon) condBadges.push(`<span class="badge badge-coupon text-[10px] py-0">Coupon</span>`);
            for (const c of (p.conditions || [])) {
                const cs = String(c);
                if (cs === 'BOGO' || cs === 'Digital Coupon') continue;
                if (/^limit/i.test(cs)) condBadges.push(`<span class="badge badge-limit text-[10px] py-0">${escapeHtml(cs)}</span>`);
                else condBadges.push(`<span class="badge badge-multibuy text-[10px] py-0">${escapeHtml(cs)}</span>`);
            }

            const titleClass = p.checked ? 'line-through text-slate-400' : 'text-slate-800';
            const checkedAttr = p.checked ? 'checked' : '';
            const rowOpacity = p.checked ? 'opacity-65 bg-slate-50' : 'bg-white';
            const pLinks = resolveAdLinks(p);
            const pExtLink = pLinks.adUrl
                ? `<a href="${escapeHtml(pLinks.adUrl)}" target="_blank" rel="noopener noreferrer" onclick="event.stopPropagation()" class="w-7 h-7 rounded-lg border border-slate-200 bg-slate-50 hover:bg-emerald-50 text-slate-500 hover:text-emerald-700 flex items-center justify-center" title="${escapeHtml(pLinks.storeAdUrl ? 'View Store Ad' : 'View on Flipp')}"><i class="fas fa-external-link-alt text-[11px]"></i></a>`
                : '';

            return `
                <div class="p-3 flex items-start gap-2.5 ${rowOpacity}">
                    <input type="checkbox" ${checkedAttr} onchange="togglePickChecked('${escapeHtml(p.id)}', this.checked)" class="mt-1 w-4 h-4 text-emerald-600 rounded border-slate-300 cursor-pointer flex-shrink-0" />
                    <div class="min-w-0 flex-1">
                        <div class="font-bold text-xs leading-snug ${titleClass}">${escapeHtml(p.title || '')}</div>
                        <div class="flex items-center gap-2 flex-wrap mt-1">
                            <span class="font-extrabold text-xs text-emerald-700">${escapeHtml(packPriceStr)}</span>
                            ${unitSubLabel ? `<span class="text-[11px] text-slate-500">${escapeHtml(unitSubLabel)}</span>` : ''}
                            ${timingBadge}
                        </div>
                        ${condBadges.length ? `<div class="flex flex-wrap gap-1 mt-1">${condBadges.join('')}</div>` : ''}
                    </div>
                    <div class="flex items-center gap-1 flex-shrink-0">
                        ${pExtLink}
                        <button type="button" onclick="updatePickQty('${escapeHtml(p.id)}', -1)" class="w-7 h-7 rounded-lg border border-slate-200 bg-slate-50 hover:bg-slate-100 text-slate-700 text-xs font-bold flex items-center justify-center" title="Decrease quantity">-</button>
                        <span class="w-6 text-center text-xs font-extrabold text-slate-800">${qty}</span>
                        <button type="button" onclick="updatePickQty('${escapeHtml(p.id)}', 1)" class="w-7 h-7 rounded-lg border border-slate-200 bg-slate-50 hover:bg-slate-100 text-slate-700 text-xs font-bold flex items-center justify-center" title="Increase quantity">+</button>
                        <button type="button" onclick="deletePick('${escapeHtml(p.id)}')" class="w-7 h-7 rounded-lg text-rose-400 hover:text-rose-600 hover:bg-rose-50 flex items-center justify-center ml-0.5" title="Remove"><i class="fas fa-trash-alt text-xs"></i></button>
                    </div>
                </div>`;
        }).join('');

        return `
            <div class="bg-white rounded-xl border border-slate-200 shadow-xs overflow-hidden">
                <div class="px-3.5 py-2.5 bg-slate-100 border-b border-slate-200 flex items-center justify-between gap-2">
                    <div class="font-extrabold text-xs uppercase tracking-wider text-slate-700 flex items-center gap-1.5">
                        <i class="fas fa-store text-emerald-600"></i>
                        <span>${escapeHtml(storeName)}</span>
                        <span class="badge badge-store text-[10px] py-0">${storeCount}</span>
                    </div>
                    <div class="text-xs font-extrabold text-emerald-700">Est. $${storeSubtotal.toFixed(2)}</div>
                </div>
                <div class="divide-y divide-slate-100">${rowsHtml}</div>
            </div>`;
    }).join('');

    elements.picksDrawerBody.innerHTML = storeCardsHtml;
}

window.copyTripListToClipboard = async () => {
    if (state.weeklyPicks.length === 0) {
        showToast('No items in This Week\'s Picks to copy.');
        return;
    }

    const byStore = new Map();
    for (const p of state.weeklyPicks) {
        const sName = getCanonicalStoreName(p.store || 'Other Store');
        if (!byStore.has(sName)) byStore.set(sName, []);
        byStore.get(sName).push(p);
    }

    const sortedStores = Array.from(byStore.keys()).sort((a, b) => {
        const ra = getStoreSortRank(a);
        const rb = getStoreSortRank(b);
        return ra !== rb ? ra - rb : a.localeCompare(b);
    });

    const lines = ["This Week's Grocery Picks:"];
    let grandTotal = 0;

    for (const storeName of sortedStores) {
        const picks = byStore.get(storeName) || [];
        const subtotal = picks.reduce((sum, p) => {
            const qty = Math.max(1, Number(p.quantity) || 1);
            const eff = Number(p.effective_price);
            return sum + (Number.isFinite(eff) && eff > 0 ? qty * eff : 0);
        }, 0);
        grandTotal += subtotal;

        lines.push('');
        lines.push(`## ${storeName} (Est. $${subtotal.toFixed(2)})`);
        for (const p of picks) {
            const mark = p.checked ? 'x' : ' ';
            const qty = Math.max(1, Number(p.quantity) || 1);
            const eff = Number(p.effective_price);
            const priceStr = (p.effective_price !== null && p.effective_price !== undefined && Number.isFinite(eff))
                ? `$${eff.toFixed(2)}`
                : (p.price_text || 'See ad');
            const timing = getDealTiming(p);
            const metaParts = [];
            if (qty > 1) metaParts.push(`qty ${qty}`);
            if (p.normalized_unit_price !== null && p.normalized_unit_price !== undefined) {
                metaParts.push(`$${Number(p.normalized_unit_price).toFixed(2)}/${p.target_unit || 'ea'}`);
            }
            if (p.conditions && p.conditions.length) metaParts.push(p.conditions.join(', '));
            if (timing.windowStr) metaParts.push(timing.windowStr);
            const metaSuffix = metaParts.length ? ` [${metaParts.join(' | ')}]` : '';
            lines.push(`- [${mark}] ${p.title} - ${priceStr}${metaSuffix}`);
        }
    }

    lines.push('');
    lines.push(`Estimated Trip Total: $${grandTotal.toFixed(2)}`);
    const text = lines.join('\n');

    try {
        if (navigator.clipboard && navigator.clipboard.writeText) {
            await navigator.clipboard.writeText(text);
        } else {
            const ta = document.createElement('textarea');
            ta.value = text;
            ta.style.position = 'fixed';
            ta.style.opacity = '0';
            document.body.appendChild(ta);
            ta.select();
            document.execCommand('copy');
            document.body.removeChild(ta);
        }
        showToast('Copied store-grouped trip checklist to clipboard!');
    } catch (err) {
        console.error('Clipboard copy failed:', err);
        showToast('Failed to copy trip list.');
    }
};

// ----------------------------------------------------
// Priority Star, Row Accordion, Watchlist CRUD & Re-Match
// ----------------------------------------------------
window.togglePriority = async (itemId, newStatus) => {
    try {
        await updateDoc(doc(db, GROCERY_COLLECTIONS.watchlist, itemId), {
            is_priority: newStatus
        });

        const itemDeals = state.currentAds.filter(a => a.watchlist_id === itemId);
        if (itemDeals.length > 0) {
            const operations = itemDeals.map(deal => ({
                type: 'update',
                ref: doc(db, GROCERY_COLLECTIONS.ads_current, deal.id),
                data: { is_priority: newStatus }
            }));
            await commitInChunks(db, operations);
        }

        showToast(`Priority alert ${newStatus ? 'activated' : 'deactivated'}.`);
    } catch (err) {
        console.error('Error toggling priority:', err);
        showToast('Failed to toggle priority: ' + err.message);
    }
};

window.toggleRowExpand = (itemId) => {
    if (state.expandedRows.has(itemId)) {
        state.expandedRows.delete(itemId);
    } else {
        state.expandedRows.add(itemId);
    }
    renderPriceBook();
};

window.deleteWatchlistItem = async (itemId) => {
    if (!confirm(`Are you sure you want to stop tracking "${itemId}"?`)) return;
    try {
        await deleteDoc(doc(db, GROCERY_COLLECTIONS.watchlist, itemId));

        const itemDeals = state.currentAds.filter(a => a.watchlist_id === itemId);
        if (itemDeals.length > 0) {
            const operations = itemDeals.map(deal => ({
                type: 'delete',
                ref: doc(db, GROCERY_COLLECTIONS.ads_current, deal.id)
            }));
            await commitInChunks(db, operations);
        }

        showToast('Watchlist item and active deals deleted.');
    } catch (err) {
        console.error('Error deleting item:', err);
        showToast('Error deleting item: ' + err.message);
    }
};

window.rematchRawFeed = async () => {
    if (elements.btnRematchNow) {
        elements.btnRematchNow.disabled = true;
        elements.btnRematchNow.innerHTML = `<i class="fas fa-spinner fa-spin mr-1 text-amber-500"></i> Matching...`;
    }

    try {
        if (!state.rawFeed.length || !state.watchlist.length) {
            showToast('Waiting for circulars or watchlist data to load...');
            return;
        }

        const matchedDeals = [];
        for (const raw of state.rawFeed) {
            if (formatValidWindow(raw.valid_from, raw.valid_to).isExpired) continue;
            const resolvedRaw = resolveRawWithAiCache(raw);
            const deals = evaluateRawItem(resolvedRaw, state.watchlist);
            for (const deal of deals) {
                if (!deal.is_expired) matchedDeals.push(deal);
            }
        }

        const operations = [];
        const existingDealIds = new Set(state.currentAds.map(d => d.id));
        const newDealIds = new Set();

        for (const deal of matchedDeals) {
            const storeSlug = slugifyStore(deal.store);
            const docId = `${deal.watchlist_id}_${storeSlug}_${deal.item_id}`;
            newDealIds.add(docId);
            operations.push({
                type: 'set',
                ref: doc(db, GROCERY_COLLECTIONS.ads_current, docId),
                data: { ...deal, id: docId }
            });
        }

        for (const oldId of existingDealIds) {
            if (!newDealIds.has(oldId)) {
                operations.push({
                    type: 'delete',
                    ref: doc(db, GROCERY_COLLECTIONS.ads_current, oldId)
                });
            }
        }

        if (operations.length > 0) {
            await commitInChunks(db, operations);
        }
        showToast(`Re-matched ${state.rawFeed.length} circular items against ${state.watchlist.length} watchlist items (${matchedDeals.length} active/upcoming deals found).`);
    } catch (err) {
        console.error('Error during re-matching:', err);
        showToast('Error re-matching raw feed: ' + err.message);
    } finally {
        if (elements.btnRematchNow) {
            elements.btnRematchNow.disabled = false;
            elements.btnRematchNow.innerHTML = `<i class="fas fa-bolt text-amber-500 mr-1"></i> Re-Match Raw Feed`;
        }
    }
};

// ----------------------------------------------------
// Sync Action Controls & Export CSV
// ----------------------------------------------------
function setupSyncActionButtons() {
    if (elements.btnOpenPicks) {
        elements.btnOpenPicks.addEventListener('click', window.openPicksDrawer);
    }
    if (elements.btnRematchNow) {
        elements.btnRematchNow.addEventListener('click', window.rematchRawFeed);
    }
    if (elements.btnExportCsv) {
        elements.btnExportCsv.addEventListener('click', exportPriceBookToCSV);
    }
    if (elements.btnLoadMoreRaw) {
        elements.btnLoadMoreRaw.addEventListener('click', () => {
            state.rawFeedFilters.page++;
            renderRawFeed();
        });
    }
}

function exportPriceBookToCSV() {
    const rows = [
        ['Item Name', 'Category', 'Priority', 'Brand Mode', 'Unit', 'Baseline Price', 'Baseline Source', 'Baseline Verified At', 'Current Best Store', 'Current Unit Price', 'Beats Baseline', 'Savings', 'Notes', 'Historical Low', 'Historical Low Store', 'Rolling Avg']
    ];

    const adsByItem = {};
    for (const ad of state.currentAds) {
        if (getDealTiming(ad).isExpired) continue;
        if (!adsByItem[ad.watchlist_id]) adsByItem[ad.watchlist_id] = [];
        adsByItem[ad.watchlist_id].push(ad);
    }

    for (const item of state.watchlist) {
        const itemAds = adsByItem[item.id] || [];
        itemAds.sort((a, b) => {
            const aUp = getDealTiming(a).isUpcoming ? 1 : 0;
            const bUp = getDealTiming(b).isUpcoming ? 1 : 0;
            if (aUp !== bUp) return aUp - bUp;
            return (a.normalized_unit_price || 999) - (b.normalized_unit_price || 999);
        });
        const best = itemAds[0] || {};

        rows.push([
            item.canonical_name || '',
            item.category || '',
            item.is_priority ? 'Yes' : 'No',
            item.brand_mode || '',
            item.target_unit || '',
            item.baseline_price_per_unit ?? '',
            item.baseline_source || 'Walmart',
            item.baseline_verified_at || item.baseline_updated_at || '',
            best.store || '',
            best.normalized_unit_price ?? '',
            best.beats_baseline ? 'YES' : 'NO',
            best.savings_amount ?? '',
            best.notes_str || '',
            item.historical_low_price ?? '',
            item.historical_low_store || '',
            item.rolling_avg_price ?? ''
        ].map(escapeCsvField));
    }

    const csvString = rows.map(row => row.join(',')).join('\r\n');
    const blob = new Blob([csvString], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.setAttribute('href', url);
    link.setAttribute('download', `monroe_grocery_price_book_${new Date().toISOString().slice(0, 10)}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// ----------------------------------------------------
// Tab & Filter Setup
// ----------------------------------------------------
function setupTabNavigation() {
    elements.tabs.forEach(tab => {
        tab.addEventListener('click', () => {
            const target = tab.dataset.tab;
            switchTab(target);
        });
    });
}

window.switchTab = (target) => {
    state.currentTab = target;
    elements.tabs.forEach(t => {
        if (t.dataset.tab === target) {
            t.classList.add('active', 'border-emerald-600', 'text-emerald-700', 'font-bold');
            t.classList.remove('text-slate-500', 'border-transparent');
        } else {
            t.classList.remove('active', 'border-emerald-600', 'text-emerald-700', 'font-bold');
            t.classList.add('text-slate-500', 'border-transparent');
        }
    });

    elements.tabContents.forEach(c => {
        if (c.id === `tab-${target}`) {
            c.classList.remove('hidden');
        } else {
            c.classList.add('hidden');
        }
    });

    if (target === 'rawfeed') renderRawFeed();
};

function setupFilterListeners() {
    if (elements.filterBeats) {
        elements.filterBeats.addEventListener('change', (e) => {
            state.filters.beatsBaselineOnly = e.target.checked;
            renderPriceBook();
        });
    }

    if (elements.filterPriority) {
        elements.filterPriority.addEventListener('change', (e) => {
            state.filters.priorityOnly = e.target.checked;
            renderPriceBook();
        });
    }

    if (elements.filterCategory) {
        elements.filterCategory.addEventListener('change', (e) => {
            state.filters.category = e.target.value;
            renderPriceBook();
        });
    }

    if (elements.filterStore) {
        elements.filterStore.addEventListener('change', (e) => {
            state.filters.store = e.target.value;
            renderPriceBook();
        });
    }

    if (elements.filterSearch) {
        elements.filterSearch.addEventListener('input', (e) => {
            state.filters.searchQuery = e.target.value.trim();
            renderPriceBook();
        });
    }

    if (elements.rawFeedSearch) {
        elements.rawFeedSearch.addEventListener('input', (e) => {
            state.rawFeedFilters.searchQuery = e.target.value.trim();
            state.rawFeedFilters.page = 1;
            renderRawFeed();
        });
    }
}

function updateCategoryOptions() {
    if (!elements.filterCategory) return;
    const currentVal = elements.filterCategory.value;
    const cats = Array.from(new Set(state.watchlist.map(w => w.category).filter(Boolean))).sort();
    elements.filterCategory.innerHTML = `<option value="all">All Categories</option>` +
        cats.map(c => `<option value="${escapeHtml(c)}" ${c === currentVal ? 'selected' : ''}>${escapeHtml(c)}</option>`).join('');
}

function updateStoreOptions() {
    if (!elements.filterStore) return;
    const currentVal = elements.filterStore.value;
    const activeAds = state.currentAds.filter(a => !getDealTiming(a).isExpired);
    const stores = Array.from(new Set(activeAds.map(a => a.store).filter(Boolean))).sort();
    elements.filterStore.innerHTML = `<option value="all">All Stores</option>` +
        stores.map(s => `<option value="${escapeHtml(s)}" ${s === currentVal ? 'selected' : ''}>${escapeHtml(s)}</option>`).join('');
}

// ----------------------------------------------------
// Toast Notification
// ----------------------------------------------------
function showToast(message) {
    const toast = document.createElement('div');
    toast.className = 'fixed bottom-5 right-5 bg-slate-900 text-white px-4 py-3 rounded-xl shadow-lg text-sm z-50 flex items-center gap-2 border border-slate-700 animate-fade-in';
    toast.innerHTML = `<i class="fas fa-check-circle text-emerald-400"></i> <span>${escapeHtml(message)}</span>`;
    document.body.appendChild(toast);
    setTimeout(() => {
        toast.style.opacity = '0';
        toast.style.transition = 'opacity 0.3s ease';
        setTimeout(() => toast.remove(), 300);
    }, 3500);
}
