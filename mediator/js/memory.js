// Tier-1 Shared Memory, Private Context Loader & On-Demand Function Calling Tools
//
// Canonical Firestore Schema (1:1 contract with ChatDB mediator_ingest.py):
// - AI_Mediator/shared/memory/core_dossier
//     { last_updated, updated_at, episode_count, pattern_count,
//       alyssa_communication_style, devyn_communication_style, shared_values_and_anchors,
//       recent_60_day_pulse, current_growth_wins, household_and_group_dynamics,
//       mediator_guidance_notes, pattern_directory: [{ pattern_id, title, summary_line }],
//       language_calibration?: { vocabulary_and_reading_level, phrasing_habits, interpretation_rules, writing_back_to_devyn_rules, calibration_summary, sample_count, source_files, last_updated },
//       shared_foundations: [{ doc_slug, title, summary }],
//       briefing_markdown }
// - AI_Mediator/shared/memory/episode_index
//     { updated_at, total_episodes, episodes: [{ ep_id, date_start, title, tags, thread_type, thread_name, significance }] }
// - AI_Mediator/shared/foundations/{doc_slug}
//     { doc_slug, title, source_filename, summary, key_facts_and_agreements, relevant_themes, mediator_usage_note, last_updated }
// - AI_Mediator/shared/patterns/{pattern_id}
//     { pattern_id, title, historical_baseline, recent_progress_and_strengths, recurring_triggers, helpful_interventions, ref_episode_ids, last_updated }
// - AI_Mediator/shared/episode_cards/{ep_id}
//     { ep_id, date_start, date_end, thread_type, thread_name, title, summary, who_initiated, trigger,
//       patterns_observed, alyssa_perspective, devyn_perspective, escalation_or_dynamic, repair_or_outcome,
//       devyn_language_vs_intent, what_worked, what_backfired, key_quotes, tags, significance,
//       is_routine_logistics, source_session_ids, chunk_ids }
// - AI_Mediator/shared/raw_chunks/{chunk_id}
//     { chunk_id, ep_id, date_start, date_end, ts_start_ms, ts_end_ms, thread_type, thread_name,
//       thread_slug, platform, participants, message_count, signal_tier, signal_score, keywords, messages }
// - AI_Mediator/users/{profileKey}/private_context
//     { visibility, doc_count, doc_slugs, updated_at }
// - AI_Mediator/users/{profileKey}/private_context/docs/{doc_slug}
//     { doc_slug, title, source_filename, summary, key_themes_and_concerns, relevant_tags, private_support_notes, last_updated }

import {
    getDoc,
    getSharedMemoryDoc,
    getSharedFoundationDoc,
    getSharedPatternDoc,
    getSharedEpisodeDoc,
    getSharedChunkDoc,
    getUserPrivateContextIndexDoc,
    getUserPrivateContextDoc
} from "./firebase-config.js";

const ARCHIVE_NOTICE = "Past historical archive record. Check date_start and date_end against today's date before treating any event as active or recent.";

const memoryState = {
    loaded: false,
    activeProfileKey: null,
    coreDossier: null,
    languageCalibration: null,
    sharedFoundations: [],
    privateContextIndex: null,
    privateContextSlugs: [],
    episodeIndexRaw: null,
    episodes: [],
    patternIds: [],
    patternsCache: new Map(),
    episodesCache: new Map(),
    chunksCache: new Map(),
    foundationsCache: new Map(),
    privateContextCache: new Map()
};

export function resetMemoryCache() {
    memoryState.loaded = false;
    memoryState.activeProfileKey = null;
    memoryState.coreDossier = null;
    memoryState.languageCalibration = null;
    memoryState.sharedFoundations = [];
    memoryState.privateContextIndex = null;
    memoryState.privateContextSlugs = [];
    memoryState.episodeIndexRaw = null;
    memoryState.episodes = [];
    memoryState.patternIds = [];
    memoryState.patternsCache.clear();
    memoryState.episodesCache.clear();
    memoryState.chunksCache.clear();
    memoryState.foundationsCache.clear();
    memoryState.privateContextCache.clear();
}

export function getMemorySummary() {
    const foundationSlugs = memoryState.sharedFoundations.map(f => f.doc_slug).filter(Boolean);
    return {
        loaded: memoryState.loaded,
        profileKey: memoryState.activeProfileKey,
        hasDossier: Boolean(memoryState.coreDossier && Object.keys(memoryState.coreDossier).length > 0 && !memoryState.coreDossier._placeholder),
        episodeCount: memoryState.episodes.length,
        patternIds: memoryState.patternIds.slice(),
        sharedFoundationSlugs: foundationSlugs,
        privateDocSlugs: memoryState.privateContextSlugs.slice(),
        privateDocCount: memoryState.privateContextSlugs.length,
        hasLanguageCalibration: Boolean(memoryState.languageCalibration)
    };
}

export function getCoreDossierData() {
    return memoryState.coreDossier;
}

export function getLanguageCalibration() {
    return memoryState.languageCalibration;
}

export function getSharedFoundationsList() {
    return memoryState.sharedFoundations.slice();
}

export function getPrivateContextSummary() {
    const idx = memoryState.privateContextIndex;
    return {
        profileKey: memoryState.activeProfileKey,
        visibility: String(idx?.visibility || "").trim(),
        docCount: memoryState.privateContextSlugs.length,
        docSlugs: memoryState.privateContextSlugs.slice(),
        updatedAt: String(idx?.updated_at || idx?.updatedAtIso || "").trim()
    };
}

function normalizeStringArray(val, maxItems = 200) {
    if (!val) return [];
    let arr = [];
    if (Array.isArray(val)) {
        arr = val.map(v => String(v || "").trim()).filter(Boolean);
    } else if (typeof val === "string") {
        arr = val.split(",").map(s => s.trim()).filter(Boolean);
    }
    return arr.slice(0, maxItems);
}

function isValidSlug(slug) {
    const s = String(slug || "").trim();
    return Boolean(s) && !s.includes("/") && !s.includes("\\") && s !== "." && s !== ".." && !s.includes("..");
}

function normalizeSharedFoundations(rawList) {
    if (!Array.isArray(rawList)) return [];
    const out = [];
    for (const item of rawList) {
        if (!item || typeof item !== "object") continue;
        const docSlug = String(item.doc_slug || item.slug || item.id || "").trim();
        if (!docSlug) continue;
        out.push({
            doc_slug: docSlug,
            title: String(item.title || docSlug).trim(),
            summary: String(item.summary || "").trim()
        });
    }
    return out;
}

function normalizeEpisodeEntry(raw, fallbackId = "") {
    if (!raw || typeof raw !== "object") return null;
    const epId = String(raw.ep_id || raw.id || raw.episode_id || fallbackId || "").trim();
    if (!epId) return null;

    const dateStart = String(raw.date_start || raw.date_from || raw.date || "").trim();
    const dateEnd = String(raw.date_end || raw.date_to || dateStart || "").trim();
    const dateVal = dateStart || String(raw.date || "").trim();
    const threadName = String(raw.thread_name || raw.thread_title || "").trim();
    const threads = normalizeStringArray(raw.threads || raw.thread_titles);
    if (threadName && !threads.includes(threadName)) {
        threads.unshift(threadName);
    }

    const sigNum = Number(raw.significance);
    const significance = Number.isFinite(sigNum) && sigNum > 0 ? Math.round(sigNum) : null;

    return {
        ep_id: epId,
        title: String(raw.title || epId).trim(),
        date: dateVal,
        date_start: dateStart,
        date_end: dateEnd,
        date_from: dateStart,
        date_to: dateEnd,
        tags: normalizeStringArray(raw.tags),
        pattern_ids: normalizeStringArray(raw.pattern_ids || raw.patterns),
        thread_type: String(raw.thread_type || raw.source || "").trim(),
        thread_name: threadName,
        threads,
        significance,
        summary: String(raw.summary || raw.brief || "").trim(),
        chunk_ids: normalizeStringArray(raw.chunk_ids)
    };
}

function normalizeEpisodeCard(raw, fallbackEp = null) {
    const src = (raw && typeof raw === "object") ? raw : {};
    const fb = (fallbackEp && typeof fallbackEp === "object") ? fallbackEp : {};
    const epId = String(src.ep_id || src.id || fb.ep_id || "").trim();
    const dateStart = String(src.date_start || src.date_from || src.date || fb.date_start || fb.date || "").trim();
    const dateEnd = String(src.date_end || src.date_to || dateStart || fb.date_end || "").trim();
    const sigRaw = Number(src.significance ?? fb.significance);
    const significance = Number.isFinite(sigRaw) && sigRaw > 0 ? Math.round(sigRaw) : null;

    const card = {
        ep_id: epId,
        date_start: dateStart,
        date_end: dateEnd,
        thread_type: String(src.thread_type || fb.thread_type || "").trim(),
        thread_name: String(src.thread_name || fb.thread_name || "").trim(),
        title: String(src.title || fb.title || epId).trim(),
        summary: String(src.summary || fb.summary || "").trim(),
        who_initiated: String(src.who_initiated || "").trim(),
        trigger: String(src.trigger || "").trim(),
        patterns_observed: normalizeStringArray(src.patterns_observed || src.patterns),
        alyssa_perspective: String(src.alyssa_perspective || "").trim(),
        devyn_perspective: String(src.devyn_perspective || "").trim(),
        escalation_or_dynamic: String(src.escalation_or_dynamic || "").trim(),
        repair_or_outcome: String(src.repair_or_outcome || "").trim(),
        devyn_language_vs_intent: String(src.devyn_language_vs_intent || "").trim(),
        what_worked: normalizeStringArray(src.what_worked),
        what_backfired: normalizeStringArray(src.what_backfired),
        key_quotes: normalizeStringArray(src.key_quotes, 3),
        tags: normalizeStringArray(src.tags || fb.tags),
        significance,
        is_routine_logistics: Boolean(src.is_routine_logistics),
        source_session_ids: normalizeStringArray(src.source_session_ids),
        chunk_ids: normalizeStringArray(src.chunk_ids || fb.chunk_ids)
    };

    // Preserve legacy fields only if present when v2 equivalents are absent
    if (src.facts_summary && !card.summary) card.facts_summary = String(src.facts_summary);
    if (src.perspectives) card.perspectives = src.perspectives;
    if (src.outcome && !card.repair_or_outcome) card.outcome = String(src.outcome);
    if (Array.isArray(src.threads) && src.threads.length > 0) card.threads = normalizeStringArray(src.threads);
    return card;
}

function normalizePatternCard(raw, patternId) {
    const src = (raw && typeof raw === "object") ? raw : {};
    const pid = String(src.pattern_id || patternId || "").trim();
    const card = {
        pattern_id: pid,
        title: String(src.title || pid).trim(),
        historical_baseline: String(src.historical_baseline || "").trim(),
        recent_progress_and_strengths: String(src.recent_progress_and_strengths || "").trim(),
        recurring_triggers: normalizeStringArray(src.recurring_triggers || src.triggers),
        helpful_interventions: normalizeStringArray(src.helpful_interventions),
        ref_episode_ids: normalizeStringArray(src.ref_episode_ids || src.episode_ids),
        last_updated: String(src.last_updated || src.updatedAtIso || "").trim()
    };

    if (src.summary) card.summary = String(src.summary).trim();
    if (src.typical_cycle) card.typical_cycle = String(src.typical_cycle).trim();
    if (src.progress_notes && !card.recent_progress_and_strengths) {
        card.progress_notes = String(src.progress_notes).trim();
    }
    return card;
}

function extractPatternIds(dossierData, indexData) {
    const ids = new Set();
    const addFrom = (src) => {
        if (!src) return;
        if (Array.isArray(src)) {
            for (const item of src) {
                if (typeof item === "string" && item.trim()) ids.add(item.trim());
                else if (item && typeof item === "object") {
                    const pid = item.pattern_id || item.id || item.slug;
                    if (pid) ids.add(String(pid).trim());
                }
            }
        } else if (typeof src === "object") {
            for (const k of Object.keys(src)) {
                if (k && !k.startsWith("_")) ids.add(k.trim());
            }
        }
    };
    if (indexData) {
        addFrom(indexData.patterns);
        addFrom(indexData.pattern_ids);
    }
    if (dossierData) {
        addFrom(dossierData.pattern_directory);
        addFrom(dossierData.active_patterns);
        addFrom(dossierData.patterns);
        addFrom(dossierData.pattern_ids);
    }
    for (const ep of memoryState.episodes) {
        for (const pid of ep.pattern_ids) ids.add(pid);
    }
    return Array.from(ids);
}

export async function loadInitialSharedMemory(profileKey) {
    resetMemoryCache();
    if (profileKey !== "alyssa" && profileKey !== "devyn") {
        throw new Error(`Invalid profileKey for memory load: "${String(profileKey || "")}"`);
    }
    memoryState.activeProfileKey = profileKey;

    const [dossierSnap, indexSnap, privateIdxSnap] = await Promise.all([
        getDoc(getSharedMemoryDoc("core_dossier")).catch(err => {
            console.warn("Could not load core_dossier:", err.message);
            return null;
        }),
        getDoc(getSharedMemoryDoc("episode_index")).catch(err => {
            console.warn("Could not load episode_index:", err.message);
            return null;
        }),
        Promise.resolve()
            .then(() => getDoc(getUserPrivateContextIndexDoc(profileKey)))
            .catch(err => {
                console.warn(`Could not load private_context index for ${profileKey}:`, err.message);
                return null;
            })
    ]);

    const dossierData = dossierSnap && dossierSnap.exists() ? dossierSnap.data() : null;
    memoryState.coreDossier = dossierData;
    memoryState.languageCalibration = (dossierData && typeof dossierData.language_calibration === "object" && dossierData.language_calibration !== null)
        ? dossierData.language_calibration
        : null;
    memoryState.sharedFoundations = normalizeSharedFoundations(dossierData?.shared_foundations);

    memoryState.episodeIndexRaw = indexSnap && indexSnap.exists() ? indexSnap.data() : null;
    const rawEpisodes = memoryState.episodeIndexRaw?.episodes || memoryState.episodeIndexRaw?.items || null;
    const normalized = [];
    if (Array.isArray(rawEpisodes)) {
        for (const item of rawEpisodes) {
            const ep = normalizeEpisodeEntry(item);
            if (ep) normalized.push(ep);
        }
    } else if (rawEpisodes && typeof rawEpisodes === "object") {
        for (const [k, v] of Object.entries(rawEpisodes)) {
            const ep = normalizeEpisodeEntry(v, k);
            if (ep) normalized.push(ep);
        }
    }

    const privateData = privateIdxSnap && privateIdxSnap.exists() ? privateIdxSnap.data() : null;
    memoryState.privateContextIndex = privateData;
    memoryState.privateContextSlugs = normalizeStringArray(privateData?.doc_slugs, 500);

    memoryState.episodes = normalized;
    memoryState.patternIds = extractPatternIds(memoryState.coreDossier, memoryState.episodeIndexRaw);
    memoryState.loaded = true;
    return getMemorySummary();
}

export const MEDIATOR_TOOLS = [
    {
        type: "function",
        name: "get_pattern",
        description: "Fetch detailed historical baseline, recent progress, recurring triggers, helpful interventions, and representative episode IDs for a specific relationship pattern.",
        parameters: {
            type: "object",
            properties: {
                pattern_id: {
                    type: "string",
                    description: "Slug identifier of the pattern (e.g. 'reassurance-trap' or 'shared-space-boundaries')."
                }
            },
            required: ["pattern_id"]
        }
    },
    {
        type: "function",
        name: "search_episodes",
        description: "Filter indexed past episodes by keyword query, tag, date range, thread type, or exact ep_ids, then fetch full v2 forensic episode cards (top 4 matches).",
        parameters: {
            type: "object",
            properties: {
                query: {
                    type: "string",
                    description: "Keywords or topic to match against episode titles, IDs, tags, and thread names."
                },
                ep_ids: {
                    type: "array",
                    items: { type: "string" },
                    description: "Optional list of exact ep_id values (such as ref_episode_ids from a PatternCard) to load directly."
                },
                tag: {
                    type: "string",
                    description: "Optional tag or pattern slug filter."
                },
                date_from: {
                    type: "string",
                    description: "Optional start date filter (YYYY-MM-DD)."
                },
                date_to: {
                    type: "string",
                    description: "Optional end date filter (YYYY-MM-DD)."
                },
                thread_type: {
                    type: "string",
                    description: "Optional conversation thread filter (e.g. 'dm', 'group', or specific thread name)."
                }
            }
        }
    },
    {
        type: "function",
        name: "read_raw_chunk",
        description: "Fetch a raw transcript chunk by chunk_id ONLY when exact message wording or who-said-what sequence must be verified.",
        parameters: {
            type: "object",
            properties: {
                chunk_id: {
                    type: "string",
                    description: "Exact chunk_id referenced in an episode card."
                }
            },
            required: ["chunk_id"]
        }
    },
    {
        type: "function",
        name: "read_shared_foundation",
        description: "Fetch a shared foundation document from AI_Mediator/shared/foundations/{doc_slug} when shared background context, facts, or agreements are relevant.",
        parameters: {
            type: "object",
            properties: {
                doc_slug: {
                    type: "string",
                    description: "Exact doc_slug listed in core_dossier.shared_foundations."
                }
            },
            required: ["doc_slug"]
        }
    },
    {
        type: "function",
        name: "read_private_context",
        description: "Fetch one of the currently logged-in user's own private reflection/context documents by doc_slug. Never accessible across partners.",
        parameters: {
            type: "object",
            properties: {
                doc_slug: {
                    type: "string",
                    description: "Exact doc_slug from the logged-in user's private_context doc_slugs list."
                }
            },
            required: ["doc_slug"]
        }
    }
];

function formatHumanDate(isoDateStr) {
    const clean = String(isoDateStr || "").trim().slice(0, 10);
    const match = clean.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!match) return clean;
    const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
    const monthIdx = Number(match[2]) - 1;
    const day = Number(match[3]);
    if (monthIdx < 0 || monthIdx > 11) return clean;
    return `${months[monthIdx]} ${day}, ${match[1]}`;
}

function buildPatternPillMeta(card) {
    if (!card) return null;
    return {
        pattern_id: card.pattern_id,
        title: card.title,
        last_updated: card.last_updated || "",
        historical_baseline: String(card.historical_baseline || "").slice(0, 600),
        recent_progress_and_strengths: String(card.recent_progress_and_strengths || "").slice(0, 600),
        recurring_triggers: (card.recurring_triggers || []).slice(0, 6).map(s => String(s).slice(0, 180)),
        helpful_interventions: (card.helpful_interventions || []).slice(0, 6).map(s => String(s).slice(0, 180)),
        ref_episode_ids: (card.ref_episode_ids || []).slice(0, 12)
    };
}

function buildEpisodePillMeta(card) {
    return {
        ep_id: card.ep_id,
        title: String(card.title || "").slice(0, 200),
        date_start: String(card.date_start || "").slice(0, 20),
        date_end: String(card.date_end || "").slice(0, 20),
        thread_type: String(card.thread_type || "").slice(0, 40),
        thread_name: String(card.thread_name || "").slice(0, 120),
        significance: card.significance ?? null,
        who_initiated: String(card.who_initiated || "").slice(0, 40),
        patterns_observed: (card.patterns_observed || []).slice(0, 8).map(s => String(s).slice(0, 120)),
        devyn_language_vs_intent: String(card.devyn_language_vs_intent || "").slice(0, 400),
        key_quotes: (card.key_quotes || []).slice(0, 3).map(s => String(s).slice(0, 240)),
        source_session_ids: (card.source_session_ids || []).slice(0, 10).map(s => String(s).slice(0, 100))
    };
}

async function handleGetPattern(args = {}) {
    const rawId = String(args.pattern_id || "").trim();
    if (!isValidSlug(rawId)) {
        return {
            output: { error: "A valid pattern_id is required." },
            pill: { tool: "get_pattern", label: "Pattern lookup skipped (invalid ID)", detail: "" }
        };
    }

    const candidates = Array.from(new Set([
        rawId,
        rawId.toLowerCase().replace(/_/g, "-"),
        rawId.toLowerCase().replace(/-/g, "_")
    ]));

    for (const cid of candidates) {
        if (memoryState.patternsCache.has(cid)) {
            const cached = memoryState.patternsCache.get(cid);
            const labelName = cached?.title || cid;
            return {
                output: cached || { found: false, pattern_id: rawId },
                pill: {
                    tool: "get_pattern",
                    label: cached ? `Checked pattern: ${labelName}` : `Pattern not found: ${rawId}`,
                    detail: cid,
                    meta: cached ? { pattern: buildPatternPillMeta(cached) } : undefined
                }
            };
        }
    }

    let foundDoc = null;
    let usedId = rawId;
    for (const cid of candidates) {
        try {
            const snap = await getDoc(getSharedPatternDoc(cid));
            if (snap.exists()) {
                foundDoc = normalizePatternCard(snap.data(), cid);
                usedId = cid;
                break;
            }
        } catch (err) {
            console.warn(`get_pattern(${cid}) error:`, err.message);
        }
    }

    memoryState.patternsCache.set(usedId, foundDoc);
    if (!foundDoc) {
        return {
            output: { found: false, pattern_id: rawId, note: "No pattern document exists for this ID." },
            pill: { tool: "get_pattern", label: `Pattern not found: ${rawId}`, detail: rawId }
        };
    }

    return {
        output: foundDoc,
        pill: {
            tool: "get_pattern",
            label: `Checked pattern: ${foundDoc.title || usedId}`,
            detail: usedId,
            meta: { pattern: buildPatternPillMeta(foundDoc) }
        }
    };
}

async function handleSearchEpisodes(args = {}) {
    const queryStr = String(args.query || "").trim().toLowerCase();
    const requestedIds = normalizeStringArray(args.ep_ids, 10);
    const tagStr = String(args.tag || "").trim().toLowerCase();
    const dateFrom = String(args.date_from || "").trim().slice(0, 10);
    const dateTo = String(args.date_to || "").trim().slice(0, 10);
    const threadType = String(args.thread_type || "").trim().toLowerCase();

    if (memoryState.episodes.length === 0 && requestedIds.length === 0) {
        return {
            output: { total_matches: 0, returned_count: 0, episodes: [], note: "The episode index is currently empty." },
            pill: { tool: "search_episodes", label: "Checked episode index (0 indexed episodes)", detail: queryStr || "all" }
        };
    }

    let topMatches = [];
    let totalMatches = 0;

    if (requestedIds.length > 0) {
        const byId = new Map(memoryState.episodes.map(e => [e.ep_id, e]));
        const matched = requestedIds
            .filter(id => isValidSlug(id))
            .slice(0, 4)
            .map(id => byId.get(id) || normalizeEpisodeEntry({ ep_id: id, title: id }, id));
        topMatches = matched.filter(Boolean);
        totalMatches = requestedIds.length;
    } else {
        const terms = queryStr ? queryStr.split(/\s+/).filter(Boolean) : [];
        const scored = [];

        for (const ep of memoryState.episodes) {
            const epStart = (ep.date_start || ep.date || "").slice(0, 10);
            const epEnd = (ep.date_end || ep.date_start || ep.date || epStart).slice(0, 10);

            if (dateFrom && epEnd && epEnd < dateFrom) continue;
            if (dateTo && epStart && epStart > dateTo) continue;

            if (tagStr) {
                const allTags = [...ep.tags, ...ep.pattern_ids].map(t => t.toLowerCase());
                if (!allTags.some(t => t.includes(tagStr))) continue;
            }

            if (threadType) {
                const tt = `${ep.thread_type} ${ep.thread_name} ${ep.threads.join(" ")}`.toLowerCase();
                if (!tt.includes(threadType)) continue;
            }

            let score = 1 + (ep.significance ? ep.significance * 0.5 : 0);
            if (terms.length > 0) {
                const haystack = `${ep.ep_id} ${ep.title} ${ep.summary} ${ep.tags.join(" ")} ${ep.pattern_ids.join(" ")} ${ep.thread_name} ${ep.threads.join(" ")} ${ep.date_start}`.toLowerCase();
                let hits = 0;
                for (const term of terms) {
                    if (haystack.includes(term)) hits++;
                }
                if (hits === 0) continue;
                score = hits * 10 + (ep.title.toLowerCase().includes(queryStr) ? 15 : 0) + (ep.significance || 0);
            }

            scored.push({ ep, score });
        }

        scored.sort((a, b) => {
            if (b.score !== a.score) return b.score - a.score;
            const bDate = String(b.ep.date_start || b.ep.date || "");
            const aDate = String(a.ep.date_start || a.ep.date || "");
            return bDate.localeCompare(aDate);
        });

        totalMatches = scored.length;
        topMatches = scored.slice(0, 4).map(s => s.ep);
    }

    if (topMatches.length === 0) {
        return {
            output: { total_matches: 0, returned_count: 0, episodes: [] },
            pill: {
                tool: "search_episodes",
                label: `Searched episodes (${queryStr || tagStr || "date filter"}): 0 matches`,
                detail: queryStr || tagStr || "date filter"
            }
        };
    }

    const cards = await Promise.all(topMatches.map(async (ep) => {
        if (memoryState.episodesCache.has(ep.ep_id)) {
            return memoryState.episodesCache.get(ep.ep_id);
        }
        try {
            const snap = await getDoc(getSharedEpisodeDoc(ep.ep_id));
            const card = snap.exists()
                ? normalizeEpisodeCard({ ep_id: ep.ep_id, ...snap.data() }, ep)
                : normalizeEpisodeCard(ep, ep);
            memoryState.episodesCache.set(ep.ep_id, card);
            return card;
        } catch (err) {
            console.warn(`episode_card(${ep.ep_id}) error:`, err.message);
            return normalizeEpisodeCard(ep, ep);
        }
    }));

    const firstDate = formatHumanDate(cards[0]?.date_start || cards[0]?.date || "");
    const label = cards.length === 1
        ? `Reviewed episode: ${firstDate || cards[0].title || cards[0].ep_id}`
        : `Reviewed ${cards.length} episodes${firstDate ? ` (${firstDate}...)` : ""}`;

    return {
        output: {
            archive_notice: ARCHIVE_NOTICE,
            total_matches: totalMatches,
            returned_count: cards.length,
            episodes: cards
        },
        pill: {
            tool: "search_episodes",
            label,
            detail: cards.map(c => c.ep_id).join(", "),
            meta: {
                episodes: cards.map(buildEpisodePillMeta)
            }
        }
    };
}

async function handleReadRawChunk(args = {}) {
    const chunkId = String(args.chunk_id || "").trim();
    if (!isValidSlug(chunkId)) {
        return {
            output: { error: "A valid chunk_id is required." },
            pill: { tool: "read_raw_chunk", label: "Transcript lookup skipped (invalid ID)", detail: "" }
        };
    }

    const makeChunkPill = (chunkData) => {
        const dateStart = chunkData.date_start || "";
        const dateEnd = chunkData.date_end || "";
        const dateLbl = chunkData.date_label
            || (dateStart ? formatHumanDate(dateStart) : "")
            || formatHumanDate(chunkData.date || "")
            || chunkId;
        return {
            tool: "read_raw_chunk",
            label: `Verified transcript: ${dateLbl}`,
            detail: chunkId,
            meta: {
                chunk: {
                    chunk_id: chunkData.chunk_id || chunkId,
                    ep_id: String(chunkData.ep_id || ""),
                    date_start: String(dateStart),
                    date_end: String(dateEnd),
                    thread_name: String(chunkData.thread_name || chunkData.thread_title || ""),
                    thread_type: String(chunkData.thread_type || ""),
                    platform: String(chunkData.platform || chunkData.source || ""),
                    message_count: Number(chunkData.message_count || (Array.isArray(chunkData.messages) ? chunkData.messages.length : 0))
                }
            }
        };
    };

    if (memoryState.chunksCache.has(chunkId)) {
        const cached = memoryState.chunksCache.get(chunkId);
        if (!cached) {
            return {
                output: { found: false, chunk_id: chunkId },
                pill: { tool: "read_raw_chunk", label: `Transcript chunk not found: ${chunkId}`, detail: chunkId }
            };
        }
        return {
            output: { archive_notice: ARCHIVE_NOTICE, ...cached },
            pill: makeChunkPill(cached)
        };
    }

    try {
        const snap = await getDoc(getSharedChunkDoc(chunkId));
        const chunkData = snap.exists() ? { chunk_id: chunkId, ...snap.data() } : null;
        memoryState.chunksCache.set(chunkId, chunkData);
        if (!chunkData) {
            return {
                output: { found: false, chunk_id: chunkId },
                pill: { tool: "read_raw_chunk", label: `Transcript chunk not found: ${chunkId}`, detail: chunkId }
            };
        }
        return {
            output: { archive_notice: ARCHIVE_NOTICE, ...chunkData },
            pill: makeChunkPill(chunkData)
        };
    } catch (err) {
        return {
            output: { error: err.message || "Could not read raw chunk." },
            pill: { tool: "read_raw_chunk", label: `Could not read chunk: ${chunkId}`, detail: chunkId }
        };
    }
}

async function handleReadSharedFoundation(args = {}) {
    const docSlug = String(args.doc_slug || "").trim();
    if (!isValidSlug(docSlug)) {
        return {
            output: { error: "A valid doc_slug is required." },
            pill: { tool: "read_shared_foundation", label: "Shared context lookup skipped (invalid slug)", detail: "" }
        };
    }

    const makePill = (docData) => ({
        tool: "read_shared_foundation",
        label: `Checked shared context: ${docData.title || docSlug}`,
        detail: docSlug,
        meta: {
            doc_slug: docData.doc_slug || docSlug,
            title: String(docData.title || docSlug).slice(0, 180),
            relevant_themes: normalizeStringArray(docData.relevant_themes, 12),
            last_updated: String(docData.last_updated || "").slice(0, 30)
        }
    });

    if (memoryState.foundationsCache.has(docSlug)) {
        const cached = memoryState.foundationsCache.get(docSlug);
        if (!cached) {
            return {
                output: { found: false, doc_slug: docSlug },
                pill: { tool: "read_shared_foundation", label: `Shared context not found: ${docSlug}`, detail: docSlug }
            };
        }
        return { output: cached, pill: makePill(cached) };
    }

    try {
        const snap = await getDoc(getSharedFoundationDoc(docSlug));
        const docData = snap.exists() ? { doc_slug: docSlug, ...snap.data() } : null;
        memoryState.foundationsCache.set(docSlug, docData);
        if (!docData) {
            return {
                output: { found: false, doc_slug: docSlug, note: "No shared foundation document exists for this doc_slug." },
                pill: { tool: "read_shared_foundation", label: `Shared context not found: ${docSlug}`, detail: docSlug }
            };
        }
        return { output: docData, pill: makePill(docData) };
    } catch (err) {
        return {
            output: { error: err.message || "Could not read shared foundation document." },
            pill: { tool: "read_shared_foundation", label: `Could not read shared context: ${docSlug}`, detail: docSlug }
        };
    }
}

async function handleReadPrivateContext(args = {}, context = {}) {
    const docSlug = String(args.doc_slug || "").trim();
    if (!isValidSlug(docSlug)) {
        return {
            output: { error: "A valid doc_slug is required." },
            pill: { tool: "read_private_context", label: "Private note lookup skipped (invalid slug)", detail: "" }
        };
    }

    const activeProfile = memoryState.activeProfileKey;
    if (activeProfile !== "alyssa" && activeProfile !== "devyn") {
        return {
            output: { error: "No authenticated user profile is active." },
            pill: { tool: "read_private_context", label: "Private note lookup blocked (no profile)", detail: docSlug }
        };
    }
    if (context.profileKey && context.profileKey !== activeProfile) {
        return {
            output: { error: "Cross-profile private context access denied." },
            pill: { tool: "read_private_context", label: "Private note lookup blocked (profile mismatch)", detail: docSlug }
        };
    }

    const makePill = (docData) => ({
        tool: "read_private_context",
        label: `Checked private note: ${docData.title || docSlug}`,
        detail: docSlug,
        meta: {
            doc_slug: docData.doc_slug || docSlug,
            title: String(docData.title || docSlug).slice(0, 180),
            relevant_tags: normalizeStringArray(docData.relevant_tags, 12),
            last_updated: String(docData.last_updated || "").slice(0, 30)
        }
    });

    const cacheKey = `${activeProfile}:${docSlug}`;
    if (memoryState.privateContextCache.has(cacheKey)) {
        const cached = memoryState.privateContextCache.get(cacheKey);
        if (!cached) {
            return {
                output: { found: false, doc_slug: docSlug },
                pill: { tool: "read_private_context", label: `Private note not found: ${docSlug}`, detail: docSlug }
            };
        }
        return { output: cached, pill: makePill(cached) };
    }

    try {
        const snap = await getDoc(getUserPrivateContextDoc(activeProfile, docSlug));
        const docData = snap.exists() ? { doc_slug: docSlug, ...snap.data() } : null;
        memoryState.privateContextCache.set(cacheKey, docData);
        if (!docData) {
            return {
                output: { found: false, doc_slug: docSlug, note: "No private context document exists for this doc_slug." },
                pill: { tool: "read_private_context", label: `Private note not found: ${docSlug}`, detail: docSlug }
            };
        }
        return { output: docData, pill: makePill(docData) };
    } catch (err) {
        return {
            output: { error: err.message || "Could not read private context document." },
            pill: { tool: "read_private_context", label: `Could not read private note: ${docSlug}`, detail: docSlug }
        };
    }
}

export async function executeMediatorTool(toolName, args, context = {}) {
    if (toolName === "get_pattern") return handleGetPattern(args);
    if (toolName === "search_episodes") return handleSearchEpisodes(args);
    if (toolName === "read_raw_chunk") return handleReadRawChunk(args);
    if (toolName === "read_shared_foundation") return handleReadSharedFoundation(args);
    if (toolName === "read_private_context") return handleReadPrivateContext(args, context);
    return {
        output: { error: `Unknown tool: ${toolName}` },
        pill: { tool: toolName, label: `Unknown tool: ${toolName}`, detail: "" }
    };
}
