// Main Application Controller for AI Mediator

import {
    db,
    auth,
    PROFILES,
    getUserSessionsCol,
    getUserSessionDoc,
    getSessionMessagesCol,
    getSessionMessageDoc,
    getDoc,
    getDocs,
    setDoc,
    updateDoc,
    deleteDoc,
    writeBatch,
    query,
    orderBy,
    onAuthStateChanged
} from "./firebase-config.js";
import {
    formatAuthError,
    fetchProfileStatus,
    signInProfile,
    initializeProfileFirstLogin,
    verifyCurrentUserProfile,
    changeUserPassword,
    signOutProfile,
    loadApiSecrets,
    saveApiSecrets,
    loadInviteGateAdmin,
    saveInviteGateAdmin
} from "./auth.js";
import {
    resetMemoryCache,
    loadInitialSharedMemory,
    getMemorySummary,
    getCoreDossierData,
    getPrivateContextSummary,
    MEDIATOR_TOOLS,
    executeMediatorTool
} from "./memory.js";
import { buildMediatorSystemPrompt } from "./prompts.js";
import { DEFAULT_GEMINI_MODEL, runMediatorTurn } from "./gemini.js";
import { escapeHtml, renderSafeMarkdown } from "./markdown.js";

const THEME_STORAGE_KEY = "ai_mediator_theme";

const state = {
    selectedAuthProfile: "alyssa",
    profileStatus: { alyssa_initialized: false, devyn_initialized: false },
    currentUser: null,
    profileKey: null,
    apiSecrets: { geminiApiKey: "", defaultModel: DEFAULT_GEMINI_MODEL },
    sessions: [],
    activeSessionId: null,
    messages: [],
    isSending: false,
    pendingRenameId: null,
    pendingDeleteId: null
};

const els = {};

function cacheElements() {
    const ids = [
        "auth-view", "app-view", "btn-auth-theme", "btn-theme-toggle",
        "card-profile-alyssa", "card-profile-devyn",
        "badge-status-alyssa", "badge-status-devyn",
        "form-signin", "signin-profile-label", "signin-password", "btn-signin-submit",
        "form-first-login", "setup-profile-label", "setup-passcode",
        "setup-password", "setup-password-confirm", "btn-setup-submit", "auth-error",
        "sidebar", "sidebar-backdrop", "btn-sidebar-collapse", "btn-sidebar-open",
        "btn-desktop-expand", "btn-new-chat", "session-filter-input", "session-list",
        "sidebar-avatar", "sidebar-profile-name", "sidebar-memory-badge",
        "btn-open-password", "btn-sign-out", "btn-open-api-secrets",
        "active-chat-title", "model-status-text", "api-key-warning",
        "api-key-warning-text", "btn-banner-paste-key",
        "chat-scroll", "welcome-state", "welcome-heading", "messages-list",
        "live-thinking", "live-thinking-text", "live-tool-pills",
        "chat-form", "chat-input", "btn-send",
        "modal-password", "form-change-password", "pw-current", "pw-new", "pw-confirm", "pw-status",
        "modal-api-secrets", "form-api-secrets", "secret-gemini-key", "secret-default-model",
        "secret-invite-passcode", "secret-invite-active", "secrets-status",
        "modal-rename-session", "form-rename-session", "rename-session-input",
        "modal-delete-session", "delete-session-text", "btn-confirm-delete-session"
    ];
    for (const id of ids) {
        els[id] = document.getElementById(id);
    }
}

// ============================================================
// THEME
// ============================================================
function applyTheme(mode) {
    const isDark = mode === "dark";
    document.documentElement.classList.toggle("dark", isDark);
    localStorage.setItem(THEME_STORAGE_KEY, isDark ? "dark" : "light");
    const iconHtml = isDark ? '<i class="fas fa-sun"></i>' : '<i class="fas fa-moon"></i>';
    if (els["btn-auth-theme"]) els["btn-auth-theme"].innerHTML = iconHtml;
    if (els["btn-theme-toggle"]) els["btn-theme-toggle"].innerHTML = iconHtml;
}

function initTheme() {
    const saved = localStorage.getItem(THEME_STORAGE_KEY);
    if (saved === "dark" || saved === "light") {
        applyTheme(saved);
        return;
    }
    const prefersDark = window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches;
    applyTheme(prefersDark ? "dark" : "light");
}

function toggleTheme() {
    const isDark = document.documentElement.classList.contains("dark");
    applyTheme(isDark ? "light" : "dark");
}

// ============================================================
// MODALS & SIDEBAR RESPONSIVENESS
// ============================================================
function openModal(id) {
    const modal = els[id];
    if (!modal) return;
    modal.classList.remove("hidden");
    modal.classList.add("flex");
}

function closeModal(id) {
    const modal = els[id];
    if (!modal) return;
    modal.classList.add("hidden");
    modal.classList.remove("flex");
}

function setStatusBox(el, text, isError = false) {
    if (!el) return;
    if (!text) {
        el.classList.add("hidden");
        el.textContent = "";
        return;
    }
    el.textContent = text;
    el.classList.remove("hidden", "bg-rose-50", "text-rose-700", "bg-emerald-50", "text-emerald-700");
    if (isError) {
        el.classList.add("bg-rose-50", "text-rose-700");
    } else {
        el.classList.add("bg-emerald-50", "text-emerald-700");
    }
}

function closeMobileSidebar() {
    els["sidebar"].classList.remove("is-mobile-open");
    els["sidebar-backdrop"].classList.add("hidden");
}

function openMobileSidebar() {
    els["sidebar"].classList.add("is-mobile-open");
    els["sidebar-backdrop"].classList.remove("hidden");
}

function toggleDesktopSidebarCollapse() {
    if (window.innerWidth < 768) {
        closeMobileSidebar();
        return;
    }
    const collapsed = els["sidebar"].classList.toggle("is-collapsed");
    if (collapsed) {
        els["btn-desktop-expand"].classList.remove("hidden");
        els["btn-desktop-expand"].classList.add("flex");
    } else {
        els["btn-desktop-expand"].classList.add("hidden");
        els["btn-desktop-expand"].classList.remove("flex");
    }
}

// ============================================================
// AUTH UI
// ============================================================
function renderAuthProfileSelection() {
    const sel = state.selectedAuthProfile;
    const isAlyssa = sel === "alyssa";

    const alyssaCard = els["card-profile-alyssa"];
    const devynCard = els["card-profile-devyn"];

    alyssaCard.className = isAlyssa
        ? "profile-card min-h-[96px] p-4 rounded-2xl border-2 border-indigo-500 bg-indigo-50/70 dark:bg-indigo-950/40 text-left transition-all flex flex-col justify-between"
        : "profile-card min-h-[96px] p-4 rounded-2xl border-2 border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/50 text-left transition-all flex flex-col justify-between";

    devynCard.className = !isAlyssa
        ? "profile-card min-h-[96px] p-4 rounded-2xl border-2 border-teal-500 bg-teal-50/70 dark:bg-teal-950/40 text-left transition-all flex flex-col justify-between"
        : "profile-card min-h-[96px] p-4 rounded-2xl border-2 border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/50 text-left transition-all flex flex-col justify-between";

    const setBadge = (el, initialized) => {
        el.textContent = initialized ? "Ready" : "First Login";
        el.className = initialized
            ? "text-[11px] font-bold px-2 py-0.5 rounded-full bg-emerald-100 dark:bg-emerald-950 text-emerald-700 dark:text-emerald-300"
            : "text-[11px] font-bold px-2 py-0.5 rounded-full bg-amber-100 dark:bg-amber-950 text-amber-700 dark:text-amber-300";
    };
    setBadge(els["badge-status-alyssa"], state.profileStatus.alyssa_initialized);
    setBadge(els["badge-status-devyn"], state.profileStatus.devyn_initialized);

    const displayName = PROFILES[sel].displayName;
    const initialized = Boolean(state.profileStatus[`${sel}_initialized`]);
    els["signin-profile-label"].textContent = displayName;
    els["setup-profile-label"].textContent = displayName;
    els["auth-error"].classList.add("hidden");

    if (initialized) {
        els["form-signin"].classList.remove("hidden");
        els["form-first-login"].classList.add("hidden");
    } else {
        els["form-signin"].classList.add("hidden");
        els["form-first-login"].classList.remove("hidden");
    }
}

async function refreshAuthStatus() {
    state.profileStatus = await fetchProfileStatus();
    renderAuthProfileSelection();
}

function showAuthError(msg) {
    els["auth-error"].textContent = msg;
    els["auth-error"].classList.remove("hidden");
}

// ============================================================
// SESSIONS & MESSAGES (FIRESTORE PERSISTENCE)
// ============================================================
function createClientId(prefix) {
    const rand = Math.random().toString(36).slice(2, 8);
    return `${prefix}_${Date.now()}_${rand}`;
}

function deriveSessionTitle(firstText) {
    const clean = String(firstText || "").replace(/\s+/g, " ").trim();
    if (!clean) return "New Conversation";
    return clean.length > 46 ? clean.slice(0, 46).trimEnd() + "..." : clean;
}

async function loadSessionsList() {
    if (!state.profileKey) return;
    const q = query(getUserSessionsCol(state.profileKey), orderBy("updatedAtMs", "desc"));
    const snap = await getDocs(q);
    state.sessions = snap.docs.map(d => ({ id: d.id, ...d.data() }));
    renderSessionsList();
}

function formatShortDate(ms) {
    if (!ms) return "";
    const d = new Date(ms);
    if (Number.isNaN(d.getTime())) return "";
    return d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

function renderSessionsList() {
    const filter = String(els["session-filter-input"].value || "").trim().toLowerCase();
    const listEl = els["session-list"];
    const filtered = state.sessions.filter(s => {
        if (!filter) return true;
        return `${s.title || ""} ${s.lastMessagePreview || ""}`.toLowerCase().includes(filter);
    });

    if (filtered.length === 0) {
        const emptyText = filter ? "No matching chats" : "No saved chats yet";
        listEl.innerHTML = `<div class="px-3 py-6 text-center text-xs text-slate-400 dark:text-slate-500">${escapeHtml(emptyText)}</div>`;
        return;
    }

    const itemsHtml = [];
    for (const s of filtered) {
        const isActive = s.id === state.activeSessionId;
        const rowClass = isActive
            ? "bg-white dark:bg-slate-800 border-indigo-200 dark:border-indigo-700 shadow-xs"
            : "border-transparent hover:bg-white/70 dark:hover:bg-slate-800/60";
        const safeTitle = escapeHtml(s.title || "New Conversation");
        const safeDate = escapeHtml(formatShortDate(s.updatedAtMs));
        const safeId = escapeHtml(s.id);

        itemsHtml.push(
            `<div class="session-row group flex items-center gap-1 rounded-xl border ${rowClass} pr-1 transition-colors" data-session-id="${safeId}">` +
                `<button type="button" class="btn-select-session flex-1 min-w-0 min-h-[48px] px-3 py-2 text-left" data-session-id="${safeId}">` +
                    `<div class="text-sm font-semibold text-slate-800 dark:text-slate-100 truncate">${safeTitle}</div>` +
                    `<div class="text-[11px] text-slate-400 dark:text-slate-500 truncate">${safeDate}</div>` +
                `</button>` +
                `<button type="button" class="btn-rename-session min-w-[40px] min-h-[44px] rounded-lg text-slate-400 hover:text-indigo-600 dark:hover:text-indigo-400 flex items-center justify-center shrink-0" data-session-id="${safeId}" title="Rename chat" aria-label="Rename chat">` +
                    `<i class="fas fa-pen text-xs"></i>` +
                `</button>` +
                `<button type="button" class="btn-delete-session min-w-[40px] min-h-[44px] rounded-lg text-slate-400 hover:text-rose-600 dark:hover:text-rose-400 flex items-center justify-center shrink-0" data-session-id="${safeId}" title="Delete chat" aria-label="Delete chat">` +
                    `<i class="fas fa-trash text-xs"></i>` +
                `</button>` +
            `</div>`
        );
    }
    listEl.innerHTML = itemsHtml.join("");
}

async function selectSession(sessionId) {
    if (!state.profileKey || !sessionId) return;
    state.activeSessionId = sessionId;
    const sess = state.sessions.find(s => s.id === sessionId);
    els["active-chat-title"].textContent = sess?.title || "Conversation";
    renderSessionsList();

    const msgQuery = query(getSessionMessagesCol(state.profileKey, sessionId), orderBy("createdAtMs", "asc"));
    const snap = await getDocs(msgQuery);
    state.messages = snap.docs.map(d => ({ id: d.id, ...d.data() }));
    renderMessages();
    closeMobileSidebar();
}

function startNewChat() {
    state.activeSessionId = null;
    state.messages = [];
    els["active-chat-title"].textContent = "New Conversation";
    renderSessionsList();
    renderMessages();
    closeMobileSidebar();
    els["chat-input"].focus();
}

function getToolIconClass(toolName) {
    if (toolName === "read_private_context") return "fas fa-lock text-teal-500";
    if (toolName === "read_shared_foundation") return "fas fa-book-open text-amber-500";
    if (toolName === "read_raw_chunk") return "fas fa-scroll text-slate-500";
    if (toolName === "get_pattern") return "fas fa-diagram-project text-indigo-500";
    if (toolName === "search_episodes") return "fas fa-clock-rotate-left text-indigo-500";
    return "fas fa-database text-indigo-500";
}

function sanitizePillMetaForStorage(meta) {
    if (!meta || typeof meta !== "object") return null;
    const clean = {};

    if (Array.isArray(meta.episodes)) {
        clean.episodes = meta.episodes.slice(0, 4).map(ep => ({
            ep_id: String(ep?.ep_id || "").slice(0, 120),
            title: String(ep?.title || "").slice(0, 200),
            date_start: String(ep?.date_start || "").slice(0, 20),
            date_end: String(ep?.date_end || "").slice(0, 20),
            thread_type: String(ep?.thread_type || "").slice(0, 40),
            thread_name: String(ep?.thread_name || "").slice(0, 120),
            significance: Number.isFinite(Number(ep?.significance)) ? Number(ep.significance) : null,
            who_initiated: String(ep?.who_initiated || "").slice(0, 40),
            patterns_observed: Array.isArray(ep?.patterns_observed)
                ? ep.patterns_observed.slice(0, 8).map(s => String(s || "").slice(0, 120)).filter(Boolean)
                : [],
            devyn_language_vs_intent: String(ep?.devyn_language_vs_intent || "").slice(0, 400),
            key_quotes: Array.isArray(ep?.key_quotes)
                ? ep.key_quotes.slice(0, 3).map(s => String(s || "").slice(0, 240)).filter(Boolean)
                : [],
            source_session_ids: Array.isArray(ep?.source_session_ids)
                ? ep.source_session_ids.slice(0, 10).map(s => String(s || "").slice(0, 100)).filter(Boolean)
                : []
        }));
    }

    if (meta.pattern && typeof meta.pattern === "object") {
        const pt = meta.pattern;
        clean.pattern = {
            pattern_id: String(pt.pattern_id || "").slice(0, 120),
            title: String(pt.title || "").slice(0, 200),
            last_updated: String(pt.last_updated || "").slice(0, 30),
            historical_baseline: String(pt.historical_baseline || "").slice(0, 600),
            recent_progress_and_strengths: String(pt.recent_progress_and_strengths || "").slice(0, 600),
            recurring_triggers: Array.isArray(pt.recurring_triggers)
                ? pt.recurring_triggers.slice(0, 6).map(s => String(s || "").slice(0, 180)).filter(Boolean)
                : [],
            helpful_interventions: Array.isArray(pt.helpful_interventions)
                ? pt.helpful_interventions.slice(0, 6).map(s => String(s || "").slice(0, 180)).filter(Boolean)
                : [],
            ref_episode_ids: Array.isArray(pt.ref_episode_ids)
                ? pt.ref_episode_ids.slice(0, 12).map(s => String(s || "").slice(0, 120)).filter(Boolean)
                : []
        };
    }

    if (meta.chunk && typeof meta.chunk === "object") {
        clean.chunk = {
            chunk_id: String(meta.chunk.chunk_id || "").slice(0, 140),
            ep_id: String(meta.chunk.ep_id || "").slice(0, 120),
            date_start: String(meta.chunk.date_start || "").slice(0, 30),
            date_end: String(meta.chunk.date_end || "").slice(0, 30),
            thread_name: String(meta.chunk.thread_name || "").slice(0, 120),
            thread_type: String(meta.chunk.thread_type || "").slice(0, 40),
            platform: String(meta.chunk.platform || "").slice(0, 40),
            message_count: Number(meta.chunk.message_count || 0)
        };
    }

    if (meta.doc_slug) clean.doc_slug = String(meta.doc_slug).slice(0, 160);
    if (meta.title) clean.title = String(meta.title).slice(0, 180);
    if (meta.last_updated) clean.last_updated = String(meta.last_updated).slice(0, 30);
    if (Array.isArray(meta.relevant_tags)) {
        clean.relevant_tags = meta.relevant_tags.slice(0, 12).map(s => String(s || "").slice(0, 80)).filter(Boolean);
    }
    if (Array.isArray(meta.relevant_themes)) {
        clean.relevant_themes = meta.relevant_themes.slice(0, 12).map(s => String(s || "").slice(0, 80)).filter(Boolean);
    }

    return Object.keys(clean).length > 0 ? clean : null;
}

function sanitizePillForStorage(p) {
    const out = {
        tool: String(p?.tool || "").slice(0, 60),
        label: String(p?.label || "").slice(0, 200),
        detail: String(p?.detail || "").slice(0, 200)
    };
    const cleanMeta = sanitizePillMetaForStorage(p?.meta);
    if (cleanMeta) out.meta = cleanMeta;
    return out;
}

function renderEpisodeForensicCardHtml(ep) {
    if (!ep || typeof ep !== "object") return "";
    const dateStart = String(ep.date_start || "").trim();
    const dateEnd = String(ep.date_end || "").trim();
    const dateText = (dateStart && dateEnd && dateStart !== dateEnd)
        ? `${dateStart} to ${dateEnd}`
        : (dateStart || dateEnd || "Undated archive");

    const titleText = escapeHtml(ep.title || ep.ep_id || "Archived episode");
    const threadLabel = ep.thread_name || ep.thread_type || "";
    const threadBadgeHtml = threadLabel
        ? `<span class="inline-flex items-center px-2 py-0.5 rounded-md bg-slate-200/70 dark:bg-slate-700/70 text-[10px] font-semibold text-slate-600 dark:text-slate-300">${escapeHtml(threadLabel)}</span>`
        : "";
    const initBadgeHtml = ep.who_initiated
        ? `<span class="inline-flex items-center px-2 py-0.5 rounded-md bg-indigo-50 dark:bg-indigo-950/70 text-[10px] font-semibold text-indigo-700 dark:text-indigo-300 border border-indigo-200/70 dark:border-indigo-800/70">Initiated: ${escapeHtml(ep.who_initiated)}</span>`
        : "";

    let patternsHtml = "";
    if (Array.isArray(ep.patterns_observed) && ep.patterns_observed.length > 0) {
        const patternTags = ep.patterns_observed
            .map(pat => `<span class="inline-block px-1.5 py-0.5 rounded bg-amber-50 dark:bg-amber-950/60 text-amber-800 dark:text-amber-200 border border-amber-200/70 dark:border-amber-800/70 text-[10px]">${escapeHtml(pat)}</span>`)
            .join(" ");
        patternsHtml = `<div class="flex flex-wrap items-center gap-1 mt-1.5"><span class="text-[10px] font-semibold uppercase tracking-wide text-slate-400 mr-0.5">Patterns:</span>${patternTags}</div>`;
    }

    const langIntentHtml = ep.devyn_language_vs_intent
        ? `<div class="mt-1.5 text-[11px] text-slate-600 dark:text-slate-300 leading-snug"><span class="font-semibold text-slate-700 dark:text-slate-200">Language vs. intent:</span> ${escapeHtml(ep.devyn_language_vs_intent)}</div>`
        : "";

    let quotesHtml = "";
    if (Array.isArray(ep.key_quotes) && ep.key_quotes.length > 0) {
        const quoteItems = ep.key_quotes
            .slice(0, 3)
            .map(q => `<li class="italic text-[11px] text-slate-600 dark:text-slate-300 break-words">&ldquo;${escapeHtml(q)}&rdquo;</li>`)
            .join("");
        quotesHtml = `<ul class="mt-1.5 pl-3 border-l-2 border-indigo-300 dark:border-indigo-700 space-y-0.5">${quoteItems}</ul>`;
    }

    const sessionsHtml = (Array.isArray(ep.source_session_ids) && ep.source_session_ids.length > 0)
        ? `<div class="mt-1.5 text-[10px] text-slate-400 dark:text-slate-500 break-all">Sessions: ${escapeHtml(ep.source_session_ids.join(", "))}</div>`
        : "";

    return (
        `<div class="forensic-card rounded-lg bg-white/80 dark:bg-slate-900/70 border border-slate-200/80 dark:border-slate-700/80 p-2.5 space-y-1 min-w-0">` +
            `<div class="flex flex-wrap items-center justify-between gap-1.5">` +
                `<span class="text-[11px] font-bold text-slate-800 dark:text-slate-100 break-words">${titleText}</span>` +
                `<span class="text-[10px] font-medium text-slate-500 dark:text-slate-400 shrink-0">${escapeHtml(dateText)}</span>` +
            `</div>` +
            `<div class="flex flex-wrap items-center gap-1">${threadBadgeHtml}${initBadgeHtml}</div>` +
            patternsHtml +
            langIntentHtml +
            quotesHtml +
            sessionsHtml +
        `</div>`
    );
}

function renderPatternCardHtml(pt) {
    if (!pt || typeof pt !== "object") return "";
    const headerTitle = escapeHtml(pt.title || pt.pattern_id || "Pattern");
    const updatedHtml = pt.last_updated
        ? `<span class="text-[10px] text-slate-400 dark:text-slate-500">Updated ${escapeHtml(pt.last_updated)}</span>`
        : "";
    const baselineHtml = pt.historical_baseline
        ? `<div class="text-[11px] text-slate-600 dark:text-slate-300"><span class="font-semibold text-slate-700 dark:text-slate-200">Historical baseline:</span> ${escapeHtml(pt.historical_baseline)}</div>`
        : "";
    const progressHtml = pt.recent_progress_and_strengths
        ? `<div class="text-[11px] text-slate-600 dark:text-slate-300"><span class="font-semibold text-emerald-700 dark:text-emerald-300">Recent progress:</span> ${escapeHtml(pt.recent_progress_and_strengths)}</div>`
        : "";
    const triggersHtml = (Array.isArray(pt.recurring_triggers) && pt.recurring_triggers.length > 0)
        ? `<div class="text-[11px] text-slate-600 dark:text-slate-300"><span class="font-semibold">Triggers:</span> ${escapeHtml(pt.recurring_triggers.join("; "))}</div>`
        : "";
    const helpsHtml = (Array.isArray(pt.helpful_interventions) && pt.helpful_interventions.length > 0)
        ? `<div class="text-[11px] text-slate-600 dark:text-slate-300"><span class="font-semibold">Helpful:</span> ${escapeHtml(pt.helpful_interventions.join("; "))}</div>`
        : "";
    const refsHtml = (Array.isArray(pt.ref_episode_ids) && pt.ref_episode_ids.length > 0)
        ? `<div class="text-[10px] text-slate-400 dark:text-slate-500 break-all">Ref episodes: ${escapeHtml(pt.ref_episode_ids.join(", "))}</div>`
        : "";

    return (
        `<div class="forensic-card rounded-lg bg-white/80 dark:bg-slate-900/70 border border-slate-200/80 dark:border-slate-700/80 p-2.5 space-y-1 min-w-0">` +
            `<div class="flex flex-wrap items-center justify-between gap-1.5">` +
                `<span class="text-[11px] font-bold text-slate-800 dark:text-slate-100">${headerTitle}</span>` +
                updatedHtml +
            `</div>` +
            baselineHtml +
            progressHtml +
            triggersHtml +
            helpsHtml +
            refsHtml +
        `</div>`
    );
}

function buildToolPillsHtml(toolPills) {
    if (!Array.isArray(toolPills) || toolPills.length === 0) return "";
    const listItems = toolPills.map(p => {
        const toolName = String(p?.tool || "");
        const iconClass = getToolIconClass(toolName);
        const label = escapeHtml(p?.label || toolName || "Retrieved history");
        const detail = p?.detail ? ` <span class="text-slate-400 break-all">(${escapeHtml(p.detail)})</span>` : "";

        let extraHtml = "";
        if (toolName === "search_episodes" && Array.isArray(p?.meta?.episodes) && p.meta.episodes.length > 0) {
            const episodeCards = p.meta.episodes.map(renderEpisodeForensicCardHtml).filter(Boolean).join("");
            if (episodeCards) {
                extraHtml = `<div class="mt-1.5 space-y-1.5">${episodeCards}</div>`;
            }
        } else if (toolName === "get_pattern" && p?.meta?.pattern) {
            const patternCard = renderPatternCardHtml(p.meta.pattern);
            if (patternCard) {
                extraHtml = `<div class="mt-1.5">${patternCard}</div>`;
            }
        } else if (toolName === "read_raw_chunk" && p?.meta?.chunk) {
            const ck = p.meta.chunk;
            const ckRange = (ck.date_start && ck.date_end && ck.date_start !== ck.date_end)
                ? `${ck.date_start} to ${ck.date_end}`
                : (ck.date_start || ck.date_end || "");
            const ckParts = [ck.thread_name, ck.platform, ckRange, ck.message_count ? `${ck.message_count} msgs` : ""].filter(Boolean);
            if (ckParts.length > 0) {
                extraHtml = `<div class="mt-1 text-[11px] text-slate-500 dark:text-slate-400">${escapeHtml(ckParts.join(" | "))}</div>`;
            }
        } else if ((toolName === "read_private_context" || toolName === "read_shared_foundation") && p?.meta) {
            const tags = toolName === "read_private_context" ? p.meta.relevant_tags : p.meta.relevant_themes;
            const metaBits = [];
            if (p.meta.last_updated) metaBits.push(`Updated ${p.meta.last_updated}`);
            if (Array.isArray(tags) && tags.length > 0) metaBits.push(`Tags: ${tags.join(", ")}`);
            if (metaBits.length > 0) {
                extraHtml = `<div class="mt-1 text-[11px] text-slate-500 dark:text-slate-400">${escapeHtml(metaBits.join(" | "))}</div>`;
            }
        }

        return (
            `<li class="text-xs text-slate-600 dark:text-slate-300 min-w-0">` +
                `<div class="flex items-start gap-1.5">` +
                    `<i class="${iconClass} text-[10px] mt-1 shrink-0"></i>` +
                    `<div class="min-w-0 flex-1"><span>${label}</span>${detail}${extraHtml}</div>` +
                `</div>` +
            `</li>`
        );
    }).join("");

    const summaryText = toolPills.length === 1
        ? escapeHtml(toolPills[0]?.label || "Checked historical context")
        : `Checked ${toolPills.length} context sources`;
    const summaryIconClass = toolPills.length === 1
        ? getToolIconClass(toolPills[0]?.tool)
        : "fas fa-database text-indigo-500";

    return (
        `<details class="context-pill mb-2.5 block max-w-full rounded-xl bg-slate-100 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700 px-3 py-1.5 text-xs text-slate-600 dark:text-slate-300">` +
            `<summary class="flex items-center gap-2 font-medium select-none min-w-0">` +
                `<i class="${summaryIconClass} text-[11px] shrink-0"></i>` +
                `<span class="truncate">${summaryText}</span>` +
                `<i class="fas fa-chevron-right pill-chevron text-[10px] text-slate-400 transition-transform ml-auto shrink-0"></i>` +
            `</summary>` +
            `<ul class="mt-2 pt-2 border-t border-slate-200 dark:border-slate-700 space-y-2 list-none pl-0">${listItems}</ul>` +
        `</details>`
    );
}

function renderMessages() {
    const listEl = els["messages-list"];
    const welcomeEl = els["welcome-state"];

    if (state.messages.length === 0) {
        welcomeEl.classList.remove("hidden");
        listEl.innerHTML = "";
        return;
    }

    welcomeEl.classList.add("hidden");
    const blocks = [];
    for (const msg of state.messages) {
        if (msg.role === "user") {
            const safeText = escapeHtml(msg.content || "").replace(/\n/g, "<br />");
            blocks.push(
                `<div class="flex justify-end">` +
                    `<div class="max-w-[85%] sm:max-w-[75%] rounded-2xl rounded-tr-sm bg-indigo-600 text-white px-4 py-3 text-sm sm:text-base leading-relaxed shadow-xs break-words">${safeText}</div>` +
                `</div>`
            );
        } else {
            const pillsHtml = buildToolPillsHtml(msg.toolPills);
            const bodyHtml = renderSafeMarkdown(msg.content || "");
            const modelFooter = msg.modelUsed
                ? `<div class="mt-2 text-[11px] text-slate-400 dark:text-slate-500">${escapeHtml(msg.modelUsed)}</div>`
                : "";
            blocks.push(
                `<div class="flex items-start gap-3">` +
                    `<div class="w-8 h-8 rounded-xl bg-indigo-600/10 dark:bg-indigo-500/20 text-indigo-600 dark:text-indigo-400 flex items-center justify-center shrink-0 mt-1">` +
                        `<i class="fas fa-scale-balanced text-sm"></i>` +
                    `</div>` +
                    `<div class="flex-1 min-w-0 bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 rounded-2xl rounded-tl-sm px-4 py-3.5 shadow-xs">` +
                        pillsHtml +
                        `<div class="md-prose text-slate-800 dark:text-slate-100">${bodyHtml}</div>` +
                        modelFooter +
                    `</div>` +
                `</div>`
            );
        }
    }

    listEl.innerHTML = blocks.join("");
    els["chat-scroll"].scrollTop = els["chat-scroll"].scrollHeight;
}

async function deleteSessionAndMessages(sessionId) {
    if (!state.profileKey || !sessionId) return;
    const msgSnap = await getDocs(getSessionMessagesCol(state.profileKey, sessionId));
    const docs = msgSnap.docs;

    for (let i = 0; i < docs.length; i += 400) {
        const batch = writeBatch(db);
        const chunk = docs.slice(i, i + 400);
        for (const d of chunk) {
            batch.delete(d.ref);
        }
        await batch.commit();
    }
    await deleteDoc(getUserSessionDoc(state.profileKey, sessionId));

    state.sessions = state.sessions.filter(s => s.id !== sessionId);
    if (state.activeSessionId === sessionId) {
        startNewChat();
    } else {
        renderSessionsList();
    }
}

// ============================================================
// SEND MESSAGE & AGENT LOOP
// ============================================================
function autoResizeComposer() {
    const ta = els["chat-input"];
    ta.style.height = "auto";
    ta.style.height = Math.min(ta.scrollHeight, 176) + "px";
}

function showLiveThinking(statusText) {
    els["live-thinking"].classList.remove("hidden");
    els["live-thinking-text"].textContent = statusText || "Thinking...";
    els["chat-scroll"].scrollTop = els["chat-scroll"].scrollHeight;
}

function addLiveToolPill(pill) {
    if (!pill || !pill.label) return;
    const span = document.createElement("span");
    const iconClass = getToolIconClass(pill.tool);
    span.className = "inline-flex items-center gap-1.5 text-[11px] font-medium px-2.5 py-1 rounded-full bg-indigo-50 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-800";
    span.innerHTML = `<i class="${iconClass} text-[10px]"></i><span>${escapeHtml(pill.label)}</span>`;
    els["live-tool-pills"].appendChild(span);
    els["chat-scroll"].scrollTop = els["chat-scroll"].scrollHeight;
}

function hideLiveThinking() {
    els["live-thinking"].classList.add("hidden");
    els["live-tool-pills"].innerHTML = "";
}

async function handleSendMessage(rawText) {
    const userText = String(rawText || "").trim();
    if (!userText || state.isSending || !state.currentUser || !state.profileKey) return;

    const apiKey = (state.apiSecrets.geminiApiKey || "").trim();
    if (!apiKey) {
        els["api-key-warning"].classList.remove("hidden");
        openModal("modal-api-secrets");
        return;
    }

    state.isSending = true;
    els["btn-send"].disabled = true;
    els["chat-input"].value = "";
    autoResizeComposer();

    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    let sessionId = state.activeSessionId;
    let isBrandNewSession = false;

    try {
        if (!sessionId) {
            isBrandNewSession = true;
            sessionId = createClientId("sess");
            const title = deriveSessionTitle(userText);
            const sessionDoc = {
                title,
                ownerUid: state.currentUser.uid,
                profileKey: state.profileKey,
                createdAtMs: nowMs,
                updatedAtMs: nowMs,
                createdAtIso: nowIso,
                updatedAtIso: nowIso,
                lastMessagePreview: userText.slice(0, 140),
                messageCount: 1
            };
            const userMsgId = createClientId("msg");
            const userMsgDoc = {
                role: "user",
                content: userText,
                ownerUid: state.currentUser.uid,
                createdAtMs: nowMs,
                createdAtIso: nowIso
            };

            const batch = writeBatch(db);
            batch.set(getUserSessionDoc(state.profileKey, sessionId), sessionDoc);
            batch.set(getSessionMessageDoc(state.profileKey, sessionId, userMsgId), userMsgDoc);
            await batch.commit();

            state.activeSessionId = sessionId;
            state.sessions.unshift({ id: sessionId, ...sessionDoc });
            els["active-chat-title"].textContent = title;
            renderSessionsList();
        } else {
            const userMsgId = createClientId("msg");
            const userMsgDoc = {
                role: "user",
                content: userText,
                ownerUid: state.currentUser.uid,
                createdAtMs: nowMs,
                createdAtIso: nowIso
            };
            await setDoc(getSessionMessageDoc(state.profileKey, sessionId, userMsgId), userMsgDoc);
            await updateDoc(getUserSessionDoc(state.profileKey, sessionId), {
                updatedAtMs: nowMs,
                updatedAtIso: nowIso,
                lastMessagePreview: userText.slice(0, 140),
                messageCount: state.messages.length + 1
            });
            const existing = state.sessions.find(s => s.id === sessionId);
            if (existing) {
                existing.updatedAtMs = nowMs;
                existing.lastMessagePreview = userText.slice(0, 140);
                existing.messageCount = state.messages.length + 1;
                state.sessions.sort((a, b) => (b.updatedAtMs || 0) - (a.updatedAtMs || 0));
                renderSessionsList();
            }
        }

        const priorHistory = state.messages.slice();
        state.messages.push({ id: `local_u_${nowMs}`, role: "user", content: userText, createdAtMs: nowMs });
        renderMessages();
        showLiveThinking("Reviewing context...");

        const memSummary = getMemorySummary();
        const systemInstruction = buildMediatorSystemPrompt({
            profileKey: state.profileKey,
            coreDossierData: getCoreDossierData(),
            privateContextIndex: getPrivateContextSummary(),
            availablePatternIds: memSummary.patternIds,
            episodeCount: memSummary.episodeCount
        });

        const result = await runMediatorTurn({
            apiKey,
            preferredModel: state.apiSecrets.defaultModel || DEFAULT_GEMINI_MODEL,
            systemInstruction,
            priorMessages: priorHistory,
            userText,
            tools: MEDIATOR_TOOLS,
            executeTool: (name, args) => executeMediatorTool(name, args, { profileKey: state.profileKey }),
            onStatus: (evt) => {
                if (evt.type === "tool") {
                    showLiveThinking(evt.pill?.label || "Checking shared history...");
                    addLiveToolPill(evt.pill);
                } else if (evt.type === "info") {
                    showLiveThinking(evt.label);
                }
            }
        });

        const replyMs = Date.now();
        const replyIso = new Date(replyMs).toISOString();
        const replyMsgId = createClientId("msg");
        const cleanPills = (result.toolPills || []).map(sanitizePillForStorage);

        const assistantDoc = {
            role: "assistant",
            content: result.text,
            ownerUid: state.currentUser.uid,
            createdAtMs: replyMs,
            createdAtIso: replyIso,
            modelUsed: result.modelUsed,
            toolPills: cleanPills
        };

        await setDoc(getSessionMessageDoc(state.profileKey, sessionId, replyMsgId), assistantDoc);
        await updateDoc(getUserSessionDoc(state.profileKey, sessionId), {
            updatedAtMs: replyMs,
            updatedAtIso: replyIso,
            lastMessagePreview: result.text.replace(/\s+/g, " ").slice(0, 140),
            messageCount: state.messages.length + 1
        });

        state.messages.push({ id: replyMsgId, ...assistantDoc });
        els["model-status-text"].textContent = result.modelUsed || DEFAULT_GEMINI_MODEL;

        const sessObj = state.sessions.find(s => s.id === sessionId);
        if (sessObj) {
            sessObj.updatedAtMs = replyMs;
            sessObj.messageCount = state.messages.length;
            state.sessions.sort((a, b) => (b.updatedAtMs || 0) - (a.updatedAtMs || 0));
            renderSessionsList();
        }
        renderMessages();
    } catch (err) {
        console.error("Mediator turn failed:", err);
        state.messages.push({
            id: `local_err_${Date.now()}`,
            role: "assistant",
            content: `I ran into an error while replying: **${err.message || "Request failed"}**`
        });
        renderMessages();
        if (isBrandNewSession && !state.activeSessionId) {
            await loadSessionsList().catch(() => {});
        }
    } finally {
        hideLiveThinking();
        state.isSending = false;
        els["btn-send"].disabled = false;
    }
}

// ============================================================
// AUTH SESSION HYDRATION
// ============================================================
async function enterAuthenticatedWorkspace(user, profileKey) {
    state.currentUser = user;
    state.profileKey = profileKey;
    const profile = PROFILES[profileKey];

    els["auth-view"].classList.add("hidden");
    els["app-view"].classList.remove("hidden");

    els["sidebar-avatar"].textContent = profile.displayName[0];
    els["sidebar-avatar"].className = profileKey === "alyssa"
        ? "w-8 h-8 rounded-lg bg-indigo-600 text-white font-bold text-xs flex items-center justify-center shrink-0"
        : "w-8 h-8 rounded-lg bg-teal-600 text-white font-bold text-xs flex items-center justify-center shrink-0";
    els["sidebar-profile-name"].textContent = profile.displayName;
    els["welcome-heading"].textContent = `Hi ${profile.displayName}, what is on your mind?`;

    if (profileKey === "alyssa") {
        els["btn-open-api-secrets"].classList.remove("hidden");
    } else {
        els["btn-open-api-secrets"].classList.add("hidden");
    }

    const [secrets, memSummary] = await Promise.all([
        loadApiSecrets(),
        loadInitialSharedMemory(profileKey),
        loadSessionsList()
    ]);

    state.apiSecrets = secrets;
    els["model-status-text"].textContent = secrets.defaultModel || DEFAULT_GEMINI_MODEL;
    if (memSummary.hasDossier) {
        const privSuffix = memSummary.privateDocCount > 0 ? ` | ${memSummary.privateDocCount} private` : "";
        els["sidebar-memory-badge"].textContent = `${memSummary.episodeCount} episodes${privSuffix}`;
    } else {
        els["sidebar-memory-badge"].textContent = memSummary.privateDocCount > 0
            ? `Ready (${memSummary.privateDocCount} private)`
            : "Ready (no dossier yet)";
    }

    if (!secrets.geminiApiKey) {
        els["api-key-warning"].classList.remove("hidden");
        if (profileKey === "alyssa") {
            els["btn-banner-paste-key"].classList.remove("hidden");
            els["api-key-warning-text"].textContent = "Gemini API key is not configured yet in Firestore.";
            openModal("modal-api-secrets");
        } else {
            els["btn-banner-paste-key"].classList.add("hidden");
            els["api-key-warning-text"].textContent = "Gemini API key is not configured yet. Ask Alyssa to paste it in API Key & Setup Gate.";
        }
    } else {
        els["api-key-warning"].classList.add("hidden");
    }

    if (state.sessions.length > 0) {
        await selectSession(state.sessions[0].id);
    } else {
        startNewChat();
    }
}

function exitToAuthScreen() {
    state.currentUser = null;
    state.profileKey = null;
    state.sessions = [];
    state.activeSessionId = null;
    state.messages = [];
    resetMemoryCache();

    els["app-view"].classList.add("hidden");
    els["auth-view"].classList.remove("hidden");
    els["signin-password"].value = "";
    els["setup-password"].value = "";
    els["setup-password-confirm"].value = "";
    els["setup-passcode"].value = "";
    refreshAuthStatus();
}

// ============================================================
// EVENT WIRING
// ============================================================
function bindEvents() {
    els["btn-auth-theme"].addEventListener("click", toggleTheme);
    els["btn-theme-toggle"].addEventListener("click", toggleTheme);

    els["card-profile-alyssa"].addEventListener("click", () => {
        state.selectedAuthProfile = "alyssa";
        renderAuthProfileSelection();
    });
    els["card-profile-devyn"].addEventListener("click", () => {
        state.selectedAuthProfile = "devyn";
        renderAuthProfileSelection();
    });

    els["form-signin"].addEventListener("submit", async (e) => {
        e.preventDefault();
        els["auth-error"].classList.add("hidden");
        els["btn-signin-submit"].disabled = true;
        try {
            await signInProfile(state.selectedAuthProfile, els["signin-password"].value);
        } catch (err) {
            showAuthError(formatAuthError(err));
        } finally {
            els["btn-signin-submit"].disabled = false;
        }
    });

    els["form-first-login"].addEventListener("submit", async (e) => {
        e.preventDefault();
        els["auth-error"].classList.add("hidden");
        els["btn-setup-submit"].disabled = true;
        try {
            await initializeProfileFirstLogin(
                state.selectedAuthProfile,
                els["setup-password"].value,
                els["setup-password-confirm"].value,
                els["setup-passcode"].value
            );
            await refreshAuthStatus();
        } catch (err) {
            showAuthError(formatAuthError(err));
        } finally {
            els["btn-setup-submit"].disabled = false;
        }
    });

    els["btn-sidebar-open"].addEventListener("click", openMobileSidebar);
    els["sidebar-backdrop"].addEventListener("click", closeMobileSidebar);
    els["btn-sidebar-collapse"].addEventListener("click", toggleDesktopSidebarCollapse);
    els["btn-desktop-expand"].addEventListener("click", toggleDesktopSidebarCollapse);

    els["btn-new-chat"].addEventListener("click", startNewChat);
    els["session-filter-input"].addEventListener("input", renderSessionsList);

    els["session-list"].addEventListener("click", (e) => {
        const selectBtn = e.target.closest(".btn-select-session");
        if (selectBtn) {
            selectSession(selectBtn.dataset.sessionId);
            return;
        }
        const renameBtn = e.target.closest(".btn-rename-session");
        if (renameBtn) {
            const sid = renameBtn.dataset.sessionId;
            const sess = state.sessions.find(s => s.id === sid);
            state.pendingRenameId = sid;
            els["rename-session-input"].value = sess?.title || "";
            openModal("modal-rename-session");
            return;
        }
        const delBtn = e.target.closest(".btn-delete-session");
        if (delBtn) {
            const sid = delBtn.dataset.sessionId;
            const sess = state.sessions.find(s => s.id === sid);
            state.pendingDeleteId = sid;
            els["delete-session-text"].textContent = `Delete "${sess?.title || "this chat"}" and all of its messages?`;
            openModal("modal-delete-session");
        }
    });

    els["form-rename-session"].addEventListener("submit", async (e) => {
        e.preventDefault();
        const sid = state.pendingRenameId;
        const newTitle = els["rename-session-input"].value.trim();
        if (!sid || !newTitle || !state.profileKey) return;
        await updateDoc(getUserSessionDoc(state.profileKey, sid), {
            title: newTitle.slice(0, 160),
            updatedAtMs: Date.now()
        });
        const sess = state.sessions.find(s => s.id === sid);
        if (sess) sess.title = newTitle.slice(0, 160);
        if (state.activeSessionId === sid) els["active-chat-title"].textContent = newTitle.slice(0, 160);
        renderSessionsList();
        closeModal("modal-rename-session");
    });

    els["btn-confirm-delete-session"].addEventListener("click", async () => {
        const sid = state.pendingDeleteId;
        if (!sid) return;
        els["btn-confirm-delete-session"].disabled = true;
        try {
            await deleteSessionAndMessages(sid);
            closeModal("modal-delete-session");
        } finally {
            els["btn-confirm-delete-session"].disabled = false;
        }
    });

    els["btn-sign-out"].addEventListener("click", () => signOutProfile());

    els["btn-open-password"].addEventListener("click", () => {
        setStatusBox(els["pw-status"], "");
        els["form-change-password"].reset();
        openModal("modal-password");
    });

    els["form-change-password"].addEventListener("submit", async (e) => {
        e.preventDefault();
        setStatusBox(els["pw-status"], "");
        try {
            await changeUserPassword(
                els["pw-current"].value,
                els["pw-new"].value,
                els["pw-confirm"].value
            );
            setStatusBox(els["pw-status"], "Password updated successfully.", false);
            els["form-change-password"].reset();
        } catch (err) {
            setStatusBox(els["pw-status"], formatAuthError(err), true);
        }
    });

    const openSecretsModal = async () => {
        setStatusBox(els["secrets-status"], "");
        els["secret-gemini-key"].value = state.apiSecrets.geminiApiKey || "";
        els["secret-default-model"].value = state.apiSecrets.defaultModel || DEFAULT_GEMINI_MODEL;
        const gate = await loadInviteGateAdmin();
        if (gate) {
            els["secret-invite-passcode"].value = "";
            els["secret-invite-active"].checked = Boolean(gate.active);
        }
        openModal("modal-api-secrets");
    };
    els["btn-open-api-secrets"].addEventListener("click", openSecretsModal);
    els["btn-banner-paste-key"].addEventListener("click", openSecretsModal);

    els["form-api-secrets"].addEventListener("submit", async (e) => {
        e.preventDefault();
        setStatusBox(els["secrets-status"], "");
        try {
            const saved = await saveApiSecrets({
                geminiApiKey: els["secret-gemini-key"].value,
                defaultModel: els["secret-default-model"].value
            });
            state.apiSecrets = saved;
            els["model-status-text"].textContent = saved.defaultModel;
            els["api-key-warning"].classList.add("hidden");

            const passVal = els["secret-invite-passcode"].value.trim();
            if (passVal) {
                await saveInviteGateAdmin({
                    passcode: passVal,
                    active: els["secret-invite-active"].checked
                });
            }
            setStatusBox(els["secrets-status"], "Saved securely to Firestore.", false);
        } catch (err) {
            setStatusBox(els["secrets-status"], formatAuthError(err), true);
        }
    });

    document.querySelectorAll("[data-close-modal]").forEach(btn => {
        btn.addEventListener("click", () => closeModal(btn.dataset.closeModal));
    });

    document.querySelectorAll(".starter-card").forEach(card => {
        card.addEventListener("click", () => {
            const promptText = card.dataset.prompt || "";
            if (promptText) handleSendMessage(promptText);
        });
    });

    els["chat-input"].addEventListener("input", autoResizeComposer);
    els["chat-input"].addEventListener("keydown", (e) => {
        if (e.key === "Enter" && !e.shiftKey) {
            e.preventDefault();
            handleSendMessage(els["chat-input"].value);
        }
    });

    els["chat-form"].addEventListener("submit", (e) => {
        e.preventDefault();
        handleSendMessage(els["chat-input"].value);
    });
}

// ============================================================
// BOOTSTRAP
// ============================================================
document.addEventListener("DOMContentLoaded", () => {
    cacheElements();
    initTheme();
    bindEvents();
    refreshAuthStatus();

    onAuthStateChanged(auth, async (user) => {
        if (!user) {
            exitToAuthScreen();
            return;
        }
        const check = await verifyCurrentUserProfile(user);
        if (!check || !check.ok) {
            // During active first-login registration, the claim batch may still be in flight
            if (check?.reason === "profile-unclaimed") {
                setTimeout(async () => {
                    const retry = await verifyCurrentUserProfile(auth.currentUser);
                    if (retry && retry.ok) {
                        await enterAuthenticatedWorkspace(auth.currentUser, retry.profileKey);
                    }
                }, 700);
                return;
            }
            await signOutProfile().catch(() => {});
            showAuthError("Signed-in session is not linked to an initialized Alyssa or Devyn profile.");
            exitToAuthScreen();
            return;
        }
        await enterAuthenticatedWorkspace(user, check.profileKey);
    });
});
