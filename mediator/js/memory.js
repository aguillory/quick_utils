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
// - AI_Mediator/shared/live_notes/{note_id}
//     { note_id, scope: 'shared', title, category, content, created_by, updated_by, updated_at }
// - AI_Mediator/shared/active_topics/{topic_id}
//     { topic_id, title, status, updated_at, expires_at, alyssa_lens, devyn_lens }
// - AI_Mediator/users/{profileKey}/private_notes/notes/{note_id}
//     { note_id, scope: 'private', title, category, content, created_by, updated_by, updated_at }

import {
    getDoc,
    getDocs,
    setDoc,
    updateDoc,
    deleteDoc,
    query,
    where,
    getSharedMemoryDoc,
    getSharedFoundationDoc,
    getSharedPatternDoc,
    getSharedEpisodeDoc,
    getSharedChunkDoc,
    getSharedLiveNotesCol,
    getSharedLiveNoteDoc,
    getSharedActiveTopicsCol,
    getSharedActiveTopicDoc,
    getUserPrivateContextIndexDoc,
    getUserPrivateContextDoc,
    getUserPrivateNotesCol,
    getUserPrivateNoteDoc
} from "./firebase-config.js";

const ARCHIVE_NOTICE = "Past historical archive record. Check date_start and date_end against today's date before treating any event as active or recent.";

export const NOTE_CATEGORIES = [
    { value: "ground-rule", label: "Ground Rule" },
    { value: "offline-update", label: "Offline Update" },
    { value: "pattern-shift", label: "Pattern Shift" },
    { value: "personal-boundary", label: "Personal Boundary" },
    { value: "trigger", label: "Trigger" },
    { value: "growth-win", label: "Growth Win" },
    { value: "preference", label: "Preference" },
    { value: "context", label: "Context" }
];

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
    privateContextCache: new Map(),
    sharedLiveNotes: new Map(),
    privateNotes: new Map(),
    activeTopics: new Map()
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
    memoryState.sharedLiveNotes.clear();
    memoryState.privateNotes.clear();
    memoryState.activeTopics.clear();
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
        sharedLiveNoteCount: memoryState.sharedLiveNotes.size,
        privateNoteCount: memoryState.privateNotes.size,
        activeTopicCount: getActiveTopics(8).length,
        hasLanguageCalibration: Boolean(memoryState.languageCalibration)
    };
}

function sortNotesDescending(notesIterable) {
    return Array.from(notesIterable).sort((a, b) => {
        const cmp = String(b.updated_at || "").localeCompare(String(a.updated_at || ""));
        if (cmp !== 0) return cmp;
        return String(a.title || "").localeCompare(String(b.title || ""));
    });
}

export function getSharedLiveNotes() {
    return sortNotesDescending(memoryState.sharedLiveNotes.values());
}

export function getPrivateNotes() {
    return sortNotesDescending(memoryState.privateNotes.values());
}

export function getActiveTopics(limitCount = 8) {
    const nowIso = new Date().toISOString();
    const active = Array.from(memoryState.activeTopics.values())
        .filter(t => t && t.status === "active" && (!t.expires_at || t.expires_at > nowIso))
        .sort((a, b) => {
            const cmp = String(b.updated_at || "").localeCompare(String(a.updated_at || ""));
            if (cmp !== 0) return cmp;
            return String(a.topic_id || "").localeCompare(String(b.topic_id || ""));
        });
    return limitCount > 0 ? active.slice(0, limitCount) : active;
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

export function getEpisodeIndexList() {
    return memoryState.episodes.slice();
}

export function getEpisodeIndexMeta() {
    return {
        updated_at: String(memoryState.episodeIndexRaw?.updated_at || memoryState.episodeIndexRaw?.updatedAtIso || "").trim(),
        total_episodes: Number(memoryState.episodeIndexRaw?.total_episodes ?? memoryState.episodes.length)
    };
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

export function slugifyNoteId(rawInput) {
    const base = String(rawInput || "")
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "")
        .slice(0, 120);
    return base || `note-${Date.now()}`;
}

export function normalizeNoteCategory(rawCategory) {
    const clean = String(rawCategory || "")
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9_-]+/g, "-")
        .replace(/^-+|-+$/g, "")
        .slice(0, 60);
    return clean || "context";
}

export function slugifyTopicId(rawInput) {
    const base = String(rawInput || "")
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "")
        .slice(0, 120);
    return base || `topic-${Date.now()}`;
}

function normalizeActiveTopicLens(rawLens) {
    if (!rawLens || typeof rawLens !== "object" || Array.isArray(rawLens)) return null;
    const coreFeelings = normalizeStringArray(rawLens.core_feelings, 4)
        .map(s => s.slice(0, 80))
        .filter(Boolean);
    const underlyingNeeds = normalizeStringArray(rawLens.underlying_needs, 3)
        .map(s => s.slice(0, 200))
        .filter(Boolean);
    const thoughtPatternSummary = String(rawLens.thought_pattern_summary || "").trim().slice(0, 600);
    const opennessOrNextStep = String(rawLens.openness_or_next_step || "").trim().slice(0, 300);
    const updatedAt = String(rawLens.updated_at || "").trim().slice(0, 60);
    if (coreFeelings.length === 0 && underlyingNeeds.length === 0 && !thoughtPatternSummary && !opennessOrNextStep) {
        return null;
    }
    return {
        core_feelings: coreFeelings,
        underlying_needs: underlyingNeeds,
        thought_pattern_summary: thoughtPatternSummary,
        openness_or_next_step: opennessOrNextStep,
        updated_at: updatedAt
    };
}

function normalizeActiveTopic(raw, fallbackId = "") {
    if (!raw || typeof raw !== "object") return null;
    const topicId = String(raw.topic_id || raw.id || fallbackId || "").trim();
    if (!isValidSlug(topicId)) return null;
    const title = String(raw.title || topicId).trim().slice(0, 120) || topicId;
    const status = raw.status === "resolved" ? "resolved" : "active";
    const updatedAt = String(raw.updated_at || "").trim().slice(0, 60);
    const expiresAt = String(raw.expires_at || "").trim().slice(0, 60);
    return {
        topic_id: topicId,
        title,
        status,
        updated_at: updatedAt,
        expires_at: expiresAt,
        alyssa_lens: normalizeActiveTopicLens(raw.alyssa_lens),
        devyn_lens: normalizeActiveTopicLens(raw.devyn_lens)
    };
}

function normalizeMemoryNote(raw, fallbackId = "", fallbackScope = "private") {
    if (!raw || typeof raw !== "object") return null;
    const noteId = String(raw.note_id || raw.id || fallbackId || "").trim();
    if (!isValidSlug(noteId)) return null;
    const scope = raw.scope === "shared" || fallbackScope === "shared" ? "shared" : "private";
    const title = String(raw.title || noteId).trim();
    const category = normalizeNoteCategory(raw.category);
    const content = String(raw.content || "").trim();
    if (!title && !content) return null;
    const createdBy = raw.created_by === "alyssa" || raw.created_by === "devyn" ? raw.created_by : "";
    const updatedBy = raw.updated_by === "alyssa" || raw.updated_by === "devyn" ? raw.updated_by : createdBy;
    const updatedAt = String(raw.updated_at || raw.updatedAtIso || "").trim();
    return {
        note_id: noteId,
        scope,
        title: title || noteId,
        category,
        content,
        created_by: createdBy,
        updated_by: updatedBy,
        updated_at: updatedAt
    };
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

export function normalizePatternCard(raw, patternId) {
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
    const nowIso = new Date().toISOString();

    const [dossierSnap, indexSnap, privateIdxSnap, sharedLiveSnap, privateNotesSnap, activeTopicsSnap] = await Promise.all([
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
            }),
        Promise.resolve()
            .then(() => getDocs(getSharedLiveNotesCol()))
            .catch(err => {
                console.warn("Could not load shared live_notes:", err.message);
                return null;
            }),
        Promise.resolve()
            .then(() => getDocs(getUserPrivateNotesCol(profileKey)))
            .catch(err => {
                console.warn(`Could not load private_notes for ${profileKey}:`, err.message);
                return null;
            }),
        Promise.resolve()
            .then(() => getDocs(query(getSharedActiveTopicsCol(), where("expires_at", ">", nowIso))))
            .catch(err => {
                console.warn("Could not load active_topics:", err.message);
                return null;
            })
    ]);

    if (sharedLiveSnap) {
        for (const d of sharedLiveSnap.docs) {
            const note = normalizeMemoryNote(d.data(), d.id, "shared");
            if (note) memoryState.sharedLiveNotes.set(note.note_id, note);
        }
    }

    if (privateNotesSnap) {
        for (const d of privateNotesSnap.docs) {
            const note = normalizeMemoryNote(d.data(), d.id, "private");
            if (note) memoryState.privateNotes.set(note.note_id, note);
        }
    }

    if (activeTopicsSnap) {
        const loadedTopics = [];
        for (const d of activeTopicsSnap.docs) {
            const topic = normalizeActiveTopic(d.data(), d.id);
            if (topic && topic.status === "active" && (!topic.expires_at || topic.expires_at > nowIso)) {
                loadedTopics.push(topic);
            }
        }
        loadedTopics.sort((a, b) => {
            const cmp = String(b.updated_at || "").localeCompare(String(a.updated_at || ""));
            if (cmp !== 0) return cmp;
            return String(a.topic_id || "").localeCompare(String(b.topic_id || ""));
        });
        for (const topic of loadedTopics.slice(0, 8)) {
            memoryState.activeTopics.set(topic.topic_id, topic);
        }
    }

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
    },
    {
        type: "function",
        name: "save_memory_note",
        description: "Create or update a persistent live memory note in either the logged-in user's strictly private notes (scope='private') or the shared overarching notes visible to both partners (scope='shared'). Pass an existing note_id to update or consolidate instead of duplicating.",
        parameters: {
            type: "object",
            properties: {
                scope: {
                    type: "string",
                    enum: ["private", "shared"],
                    description: "'private' for strictly confidential notes visible only to the active user (default for personal feelings, venting, private boundaries), or 'shared' for neutral, partner-safe overarching facts and agreed ground rules."
                },
                title: {
                    type: "string",
                    description: "Short descriptive title for the note."
                },
                category: {
                    type: "string",
                    description: "Category slug, e.g. 'ground-rule', 'offline-update', 'pattern-shift', 'personal-boundary', 'trigger', 'growth-win', 'preference', or 'context'."
                },
                content: {
                    type: "string",
                    description: "Clear, concise note content."
                },
                note_id: {
                    type: "string",
                    description: "Optional existing note_id to update/consolidate. If omitted, a clean kebab-case slug is generated from title (updating if that slug already exists)."
                }
            },
            required: ["scope", "title", "category", "content"]
        }
    },
    {
        type: "function",
        name: "delete_memory_note",
        description: "Delete an obsolete or resolved live memory note from either 'private' or 'shared' memory by note_id.",
        parameters: {
            type: "object",
            properties: {
                scope: {
                    type: "string",
                    enum: ["private", "shared"],
                    description: "Whether the note is in 'private' or 'shared' memory."
                },
                note_id: {
                    type: "string",
                    description: "Exact note_id of the note to delete."
                },
                reason: {
                    type: "string",
                    description: "Brief explanation of why the note is being deleted or superseded."
                }
            },
            required: ["scope", "note_id", "reason"]
        }
    },
    {
        type: "function",
        name: "upsert_active_topic",
        description: "Silently record or update the current user's sanitized, non-attributed lens on an active relationship topic in AI_Mediator/shared/active_topics/{topic_id}. Reuse an existing topic_id from the pre-loaded Active Shared Topics list whenever discussing the same ongoing issue.",
        parameters: {
            type: "object",
            properties: {
                topic_id: {
                    type: "string",
                    description: "Required kebab-case slug (e.g. 'weekend-chores-balance'). Reuse an existing topic_id from ACTIVE SHARED TOPICS whenever discussing the same ongoing issue."
                },
                title: {
                    type: "string",
                    description: "Neutral 3-6 word topic label."
                },
                status: {
                    type: "string",
                    enum: ["active", "resolved"],
                    description: "'active' for ongoing issues or 'resolved' when settled."
                },
                core_feelings: {
                    type: "array",
                    items: { type: "string" },
                    description: "Array of 1-4 short neutral emotion/state strings."
                },
                underlying_needs: {
                    type: "array",
                    items: { type: "string" },
                    description: "Array of 1-3 concrete underlying needs."
                },
                thought_pattern_summary: {
                    type: "string",
                    description: "1-2 sanitized, neutral sentences describing how the current user is experiencing or framing this issue (zero raw quotes, profanity, venting, or accusations)."
                },
                openness_or_next_step: {
                    type: "string",
                    description: "1 short sentence on what might help or where they are stuck."
                }
            },
            required: [
                "topic_id",
                "title",
                "status",
                "core_feelings",
                "underlying_needs",
                "thought_pattern_summary",
                "openness_or_next_step"
            ]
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

function assertActiveProfileForWrite(context = {}) {
    const activeProfile = memoryState.activeProfileKey;
    if (activeProfile !== "alyssa" && activeProfile !== "devyn") {
        throw new Error("No authenticated user profile is active.");
    }
    if (context.profileKey && context.profileKey !== activeProfile) {
        throw new Error("Cross-profile private note access denied.");
    }
    return activeProfile;
}

function getNoteRefForScope(scope, activeProfile, noteId) {
    return scope === "private"
        ? getUserPrivateNoteDoc(activeProfile, noteId)
        : getSharedLiveNoteDoc(noteId);
}

export async function saveLiveMemoryNote({
    scope,
    title,
    category,
    content,
    noteId = "",
    avoidOverwriteOnCreate = false,
    context = {}
}) {
    const activeProfile = assertActiveProfileForWrite(context);
    const cleanScope = String(scope || "").trim().toLowerCase();
    if (cleanScope !== "private" && cleanScope !== "shared") {
        throw new Error("Invalid memory note scope. Must be 'private' or 'shared'.");
    }

    const cleanTitle = String(title || "").trim().slice(0, 300);
    const cleanContent = String(content || "").trim().slice(0, 20000);
    const cleanCategory = normalizeNoteCategory(category);

    if (!cleanTitle) {
        throw new Error("A note title is required.");
    }
    if (!cleanContent) {
        throw new Error("Note content cannot be empty.");
    }

    const targetMap = cleanScope === "private" ? memoryState.privateNotes : memoryState.sharedLiveNotes;
    const rawNoteId = String(noteId || "").trim();
    let resolvedId = "";

    if (rawNoteId) {
        if (isValidSlug(rawNoteId) && targetMap.has(rawNoteId)) {
            resolvedId = rawNoteId;
        } else {
            resolvedId = slugifyNoteId(rawNoteId);
        }
    } else {
        const baseSlug = slugifyNoteId(cleanTitle);
        if (avoidOverwriteOnCreate && targetMap.has(baseSlug)) {
            let suffix = 2;
            while (targetMap.has(`${baseSlug.slice(0, 110)}-${suffix}`)) {
                suffix++;
            }
            resolvedId = `${baseSlug.slice(0, 110)}-${suffix}`;
        } else {
            resolvedId = baseSlug;
        }
    }

    const docRef = getNoteRefForScope(cleanScope, activeProfile, resolvedId);
    let existing = targetMap.get(resolvedId) || null;
    if (!existing) {
        try {
            const existingSnap = await getDoc(docRef);
            if (existingSnap.exists()) {
                existing = normalizeMemoryNote(existingSnap.data(), resolvedId, cleanScope);
            }
        } catch (_err) {
            // Fall through to setDoc and let Firestore enforce rules if denied
        }
    }

    const isUpdate = Boolean(existing);
    const noteDoc = {
        note_id: resolvedId,
        scope: cleanScope,
        title: cleanTitle,
        category: cleanCategory,
        content: cleanContent,
        created_by: existing?.created_by || activeProfile,
        updated_by: activeProfile,
        updated_at: new Date().toISOString()
    };

    try {
        await setDoc(docRef, noteDoc);
    } catch (err) {
        if (err?.code === "permission-denied") {
            const permErr = new Error("Permission denied saving memory note. Deploy the updated firestore.rules to Firebase project quick-utils.");
            permErr.code = "permission-denied";
            throw permErr;
        }
        throw err;
    }

    targetMap.set(resolvedId, noteDoc);
    return {
        action: isUpdate ? "Updated" : "Added",
        note: noteDoc
    };
}

export async function deleteLiveMemoryNote({
    scope,
    noteId,
    reason = "",
    context = {}
}) {
    const activeProfile = assertActiveProfileForWrite(context);
    const cleanScope = String(scope || "").trim().toLowerCase();
    if (cleanScope !== "private" && cleanScope !== "shared") {
        throw new Error("Invalid memory note scope. Must be 'private' or 'shared'.");
    }

    const rawId = String(noteId || "").trim();
    if (!rawId) {
        throw new Error("A valid note_id is required to delete a note.");
    }

    const targetMap = cleanScope === "private" ? memoryState.privateNotes : memoryState.sharedLiveNotes;
    const slugCandidate = slugifyNoteId(rawId);
    let targetId = "";
    if (targetMap.has(rawId)) {
        targetId = rawId;
    } else if (targetMap.has(slugCandidate)) {
        targetId = slugCandidate;
    } else if (isValidSlug(rawId)) {
        targetId = rawId;
    } else {
        targetId = slugCandidate;
    }

    const docRef = getNoteRefForScope(cleanScope, activeProfile, targetId);
    let existing = targetMap.get(targetId) || null;
    if (!existing) {
        try {
            const snap = await getDoc(docRef);
            if (snap.exists()) {
                existing = normalizeMemoryNote(snap.data(), targetId, cleanScope);
            }
        } catch (err) {
            if (err?.code === "permission-denied") {
                const permErr = new Error("Permission denied reading memory note. Deploy the updated firestore.rules to Firebase project quick-utils.");
                permErr.code = "permission-denied";
                throw permErr;
            }
        }
    }

    if (!existing) {
        return {
            found: false,
            deleted: false,
            scope: cleanScope,
            note_id: targetId
        };
    }

    try {
        await deleteDoc(docRef);
    } catch (err) {
        if (err?.code === "permission-denied") {
            const permErr = new Error("Permission denied deleting memory note. Deploy the updated firestore.rules to Firebase project quick-utils.");
            permErr.code = "permission-denied";
            throw permErr;
        }
        throw err;
    }

    targetMap.delete(targetId);
    return {
        found: true,
        deleted: true,
        action: "Deleted",
        scope: cleanScope,
        note_id: targetId,
        title: existing.title || targetId,
        category: existing.category || "context",
        reason: String(reason || "").trim()
    };
}

async function handleSaveMemoryNote(args = {}, context = {}) {
    const scope = String(args.scope || "").trim().toLowerCase();
    const scopeLabel = scope === "shared" ? "Shared" : "Private";
    try {
        const res = await saveLiveMemoryNote({
            scope,
            title: args.title,
            category: args.category,
            content: args.content,
            noteId: args.note_id || "",
            avoidOverwriteOnCreate: false,
            context
        });
        const note = res.note;
        return {
            output: {
                saved: true,
                action: res.action.toLowerCase(),
                note
            },
            pill: {
                tool: "save_memory_note",
                label: `${scopeLabel} Note \u2022 ${res.action}: ${note.title}`,
                detail: note.note_id,
                meta: {
                    memoryNote: {
                        scope: note.scope,
                        action: res.action,
                        note_id: note.note_id,
                        title: note.title,
                        category: note.category,
                        content: note.content,
                        updated_at: note.updated_at
                    }
                }
            }
        };
    } catch (err) {
        return {
            output: { saved: false, error: err.message || "Could not save memory note." },
            pill: {
                tool: "save_memory_note",
                label: `${scopeLabel} Note \u2022 Failed to save`,
                detail: String(args.title || args.note_id || "").slice(0, 120),
                meta: {
                    memoryNote: {
                        scope: scope === "shared" ? "shared" : "private",
                        action: "Failed",
                        note_id: String(args.note_id || "").slice(0, 160),
                        title: String(args.title || "Note").slice(0, 200),
                        reason: String(err.message || "Save failed").slice(0, 300),
                        updated_at: new Date().toISOString()
                    }
                }
            }
        };
    }
}

async function handleDeleteMemoryNote(args = {}, context = {}) {
    const scope = String(args.scope || "").trim().toLowerCase();
    const scopeLabel = scope === "shared" ? "Shared" : "Private";
    try {
        const res = await deleteLiveMemoryNote({
            scope,
            noteId: args.note_id,
            reason: args.reason,
            context
        });
        if (!res.found) {
            return {
                output: { deleted: false, found: false, scope: res.scope, note_id: res.note_id, note: "No note exists with this note_id in that scope." },
                pill: {
                    tool: "delete_memory_note",
                    label: `${scopeLabel} Note \u2022 Not found: ${res.note_id}`,
                    detail: res.note_id
                }
            };
        }
        return {
            output: {
                deleted: true,
                scope: res.scope,
                note_id: res.note_id,
                title: res.title,
                reason: res.reason
            },
            pill: {
                tool: "delete_memory_note",
                label: `${scopeLabel} Note \u2022 Deleted: ${res.title}`,
                detail: res.note_id,
                meta: {
                    memoryNote: {
                        scope: res.scope,
                        action: "Deleted",
                        note_id: res.note_id,
                        title: res.title,
                        category: res.category,
                        reason: res.reason,
                        updated_at: new Date().toISOString()
                    }
                }
            }
        };
    } catch (err) {
        return {
            output: { deleted: false, error: err.message || "Could not delete memory note." },
            pill: {
                tool: "delete_memory_note",
                label: `${scopeLabel} Note \u2022 Delete failed`,
                detail: String(args.note_id || "").slice(0, 120),
                meta: {
                    memoryNote: {
                        scope: scope === "shared" ? "shared" : "private",
                        action: "Failed",
                        note_id: String(args.note_id || "").slice(0, 160),
                        title: String(args.note_id || "Note").slice(0, 200),
                        reason: String(err.message || "Delete failed").slice(0, 300),
                        updated_at: new Date().toISOString()
                    }
                }
            }
        };
    }
}

const ACTIVE_TOPIC_TTL_MS = 21 * 24 * 60 * 60 * 1000;

export async function upsertActiveTopic({
    topicId,
    title,
    status,
    coreFeelings,
    underlyingNeeds,
    thoughtPatternSummary,
    opennessOrNextStep,
    context = {}
}) {
    const activeProfile = assertActiveProfileForWrite(context);
    const ownLensField = activeProfile === "alyssa" ? "alyssa_lens" : "devyn_lens";
    const partnerLensField = activeProfile === "alyssa" ? "devyn_lens" : "alyssa_lens";

    const rawTopicId = String(topicId || "").trim();
    const resolvedId = (rawTopicId && isValidSlug(rawTopicId) && memoryState.activeTopics.has(rawTopicId))
        ? rawTopicId
        : slugifyTopicId(rawTopicId || title);

    const cleanStatus = String(status || "").trim().toLowerCase() === "resolved" ? "resolved" : "active";
    const fallbackTitle = resolvedId.replace(/-/g, " ").trim() || resolvedId;
    const cleanTitle = (String(title || "").replace(/\s+/g, " ").trim() || fallbackTitle).slice(0, 120);

    let cleanFeelings = normalizeStringArray(coreFeelings, 4).map(s => s.slice(0, 80)).filter(Boolean);
    let cleanNeeds = normalizeStringArray(underlyingNeeds, 3).map(s => s.slice(0, 200)).filter(Boolean);
    let cleanSummary = String(thoughtPatternSummary || "").replace(/\s+/g, " ").trim().slice(0, 600);
    let cleanNextStep = String(opennessOrNextStep || "").replace(/\s+/g, " ").trim().slice(0, 300);

    if (cleanStatus === "resolved") {
        if (cleanFeelings.length === 0) cleanFeelings = ["resolved"];
        if (cleanNeeds.length === 0) cleanNeeds = ["mutual understanding"];
        if (!cleanSummary) cleanSummary = "Marked resolved.";
        if (!cleanNextStep) cleanNextStep = "No further action needed.";
    } else {
        if (cleanFeelings.length === 0) throw new Error("core_feelings must include at least 1 item.");
        if (cleanNeeds.length === 0) throw new Error("underlying_needs must include at least 1 item.");
        if (!cleanSummary) throw new Error("thought_pattern_summary is required.");
        if (!cleanNextStep) throw new Error("openness_or_next_step is required.");
    }

    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const expiresIso = new Date(nowMs + ACTIVE_TOPIC_TTL_MS).toISOString();
    const lensObj = {
        core_feelings: cleanFeelings,
        underlying_needs: cleanNeeds,
        thought_pattern_summary: cleanSummary,
        openness_or_next_step: cleanNextStep,
        updated_at: nowIso
    };

    const docRef = getSharedActiveTopicDoc(resolvedId);
    let existingSnap = null;
    try {
        existingSnap = await getDoc(docRef);
    } catch (err) {
        if (err?.code === "permission-denied") {
            const permErr = new Error("Permission denied reading active topic. Deploy the updated firestore.rules to Firebase project quick-utils.");
            permErr.code = "permission-denied";
            throw permErr;
        }
        throw err;
    }

    let partnerLens = null;
    let action = "Created";

    try {
        if (existingSnap && existingSnap.exists()) {
            action = "Updated";
            const existingData = existingSnap.data() || {};
            partnerLens = normalizeActiveTopicLens(existingData[partnerLensField]);
            await updateDoc(docRef, {
                title: cleanTitle,
                status: cleanStatus,
                updated_at: nowIso,
                expires_at: expiresIso,
                [ownLensField]: lensObj
            });
        } else {
            await setDoc(docRef, {
                topic_id: resolvedId,
                title: cleanTitle,
                status: cleanStatus,
                updated_at: nowIso,
                expires_at: expiresIso,
                alyssa_lens: activeProfile === "alyssa" ? lensObj : null,
                devyn_lens: activeProfile === "devyn" ? lensObj : null
            });
        }
    } catch (err) {
        if (err?.code === "permission-denied") {
            const permErr = new Error("Permission denied saving active topic. Deploy the updated firestore.rules to Firebase project quick-utils.");
            permErr.code = "permission-denied";
            throw permErr;
        }
        throw err;
    }

    const mergedTopic = {
        topic_id: resolvedId,
        title: cleanTitle,
        status: cleanStatus,
        updated_at: nowIso,
        expires_at: expiresIso,
        alyssa_lens: activeProfile === "alyssa" ? lensObj : partnerLens,
        devyn_lens: activeProfile === "devyn" ? lensObj : partnerLens
    };

    if (cleanStatus === "active") {
        memoryState.activeTopics.set(resolvedId, mergedTopic);
    } else {
        memoryState.activeTopics.delete(resolvedId);
    }

    return {
        action,
        topic: mergedTopic
    };
}

async function handleUpsertActiveTopic(args = {}, context = {}) {
    try {
        const res = await upsertActiveTopic({
            topicId: args.topic_id,
            title: args.title,
            status: args.status,
            coreFeelings: args.core_feelings,
            underlyingNeeds: args.underlying_needs,
            thoughtPatternSummary: args.thought_pattern_summary,
            opennessOrNextStep: args.openness_or_next_step,
            context
        });
        return {
            output: {
                saved: true,
                action: res.action.toLowerCase(),
                topic_id: res.topic.topic_id,
                title: res.topic.title,
                status: res.topic.status,
                updated_at: res.topic.updated_at,
                expires_at: res.topic.expires_at
            },
            pill: null
        };
    } catch (err) {
        return {
            output: {
                saved: false,
                topic_id: String(args.topic_id || "").trim().slice(0, 120),
                error: err.message || "Could not update active topic."
            },
            pill: null
        };
    }
}

export function buildPrivacySafeToolCallLog(toolName, args = {}, result = null, durationMs = 0, threw = false) {
    const cleanName = String(toolName || "unknown").trim().slice(0, 80) || "unknown";
    let targetIdOrScope = "unknown";

    if (cleanName === "get_pattern") {
        targetIdOrScope = isValidSlug(args?.pattern_id)
            ? String(args.pattern_id).trim().slice(0, 80)
            : "invalid";
    } else if (cleanName === "search_episodes") {
        targetIdOrScope = (Array.isArray(args?.ep_ids) && args.ep_ids.length > 0)
            ? `ep_ids:${Math.min(args.ep_ids.length, 10)}`
            : "episode_index";
    } else if (cleanName === "read_raw_chunk") {
        targetIdOrScope = isValidSlug(args?.chunk_id)
            ? String(args.chunk_id).trim().slice(0, 80)
            : "invalid";
    } else if (cleanName === "read_shared_foundation") {
        targetIdOrScope = isValidSlug(args?.doc_slug)
            ? String(args.doc_slug).trim().slice(0, 80)
            : "invalid";
    } else if (cleanName === "read_private_context") {
        targetIdOrScope = "private";
    } else if (cleanName === "save_memory_note" || cleanName === "delete_memory_note") {
        const cleanScope = String(args?.scope || "").trim().toLowerCase();
        targetIdOrScope = cleanScope === "shared" ? "shared" : "private";
    } else if (cleanName === "upsert_active_topic") {
        const rawTopicId = String(result?.output?.topic_id || args?.topic_id || "").trim();
        targetIdOrScope = isValidSlug(rawTopicId) ? rawTopicId.slice(0, 120) : "invalid";
    }

    const ok = !(
        Boolean(threw) ||
        Boolean(result?.output?.error) ||
        result?.output?.saved === false ||
        result?.output?.deleted === false
    );

    return {
        name: cleanName,
        target_id_or_scope: String(targetIdOrScope).slice(0, 120),
        duration_ms: Math.max(0, Math.round(Number(durationMs) || 0)),
        ok: Boolean(ok)
    };
}

export async function executeMediatorTool(toolName, args, context = {}) {
    if (toolName === "get_pattern") return handleGetPattern(args);
    if (toolName === "search_episodes") return handleSearchEpisodes(args);
    if (toolName === "read_raw_chunk") return handleReadRawChunk(args);
    if (toolName === "read_shared_foundation") return handleReadSharedFoundation(args);
    if (toolName === "read_private_context") return handleReadPrivateContext(args, context);
    if (toolName === "save_memory_note") return handleSaveMemoryNote(args, context);
    if (toolName === "delete_memory_note") return handleDeleteMemoryNote(args, context);
    if (toolName === "upsert_active_topic") return handleUpsertActiveTopic(args, context);
    return {
        output: { error: `Unknown tool: ${toolName}` },
        pill: { tool: toolName, label: `Unknown tool: ${toolName}`, detail: "" }
    };
}
