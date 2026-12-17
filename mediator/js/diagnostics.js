// Unlinked Alyssa-Only Admin & Diagnostics Console for AI Mediator

import {
    db,
    auth,
    PROFILES,
    getSharedFoundationsCol,
    getSharedPatternsCol,
    getSharedActiveTopicsCol,
    getSharedActiveTopicDoc,
    getDiagnosticsToolLogsCol,
    getDocs,
    updateDoc,
    deleteDoc,
    writeBatch,
    query,
    orderBy,
    limit,
    onAuthStateChanged
} from "./firebase-config.js";
import {
    formatAuthError,
    signInProfile,
    verifyCurrentUserProfile,
    signOutProfile
} from "./auth.js";
import {
    resetMemoryCache,
    loadInitialSharedMemory,
    getCoreDossierData,
    getEpisodeIndexList,
    getEpisodeIndexMeta,
    normalizePatternCard,
    NOTE_CATEGORIES,
    getSharedLiveNotes,
    getPrivateNotes,
    saveLiveMemoryNote,
    deleteLiveMemoryNote
} from "./memory.js";
import { formatCoreDossier } from "./prompts.js";
import { escapeHtml, renderSafeMarkdown } from "./markdown.js";

const THEME_STORAGE_KEY = "ai_mediator_theme";
const EPISODE_PAGE_LIMIT = 100;

const state = {
    activeTab: "telemetry",
    logs: [],
    activeTopics: [],
    confirmDeleteTopicId: null,
    expandedLogIds: new Set(),
    patterns: [],
    foundations: [],
    episodesShowAll: false,
    notesScope: "shared",
    editingNoteId: null,
    confirmDeleteNoteId: null,
    isLoadingData: false
};

const els = {};

function cacheElements() {
    const ids = [
        "diag-loading", "diag-auth-gate", "diag-app",
        "btn-gate-theme", "btn-diag-theme", "btn-diag-refresh", "btn-diag-signout",
        "form-diag-signin", "diag-password", "btn-diag-signin", "diag-auth-error",
        "diag-last-refreshed",
        "tab-btn-telemetry", "tab-btn-patterns", "tab-btn-archive", "tab-btn-notes",
        "tab-count-telemetry", "tab-count-patterns", "tab-count-notes",
        "panel-telemetry", "panel-patterns", "panel-archive", "panel-notes",
        "telemetry-kpis", "filter-log-profile", "filter-log-flag", "filter-log-model",
        "btn-open-prune", "prune-menu", "btn-prune-keep100", "btn-prune-older30d",
        "active-topics-count-badge", "active-topics-status-box", "active-topics-table-body",
        "telemetry-status-box", "telemetry-table-body",
        "patterns-filter-input", "btn-patterns-expand-all", "btn-patterns-collapse-all", "patterns-list",
        "archive-dossier-meta", "archive-dossier-body", "foundations-count-badge", "foundations-list",
        "episodes-count-badge", "episodes-filter-input", "episodes-thread-filter", "episodes-sort",
        "episodes-table-body", "episodes-pagination-bar", "episodes-showing-label", "btn-episodes-show-all",
        "notes-subtab-shared", "notes-subtab-private", "notes-count-shared", "notes-count-private",
        "btn-notes-add", "notes-scope-banner", "notes-form-wrap", "notes-form-heading", "notes-form-scope-tag",
        "form-diag-note", "diag-note-title", "diag-note-category", "diag-note-content",
        "notes-form-status", "btn-notes-cancel", "btn-notes-save", "notes-filter-input", "diag-notes-list"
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
    if (els["btn-gate-theme"]) els["btn-gate-theme"].innerHTML = iconHtml;
    if (els["btn-diag-theme"]) els["btn-diag-theme"].innerHTML = iconHtml;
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
// FORMATTERS & STATUS HELPERS
// ============================================================
function setStatusBox(el, text, isError = false) {
    if (!el) return;
    if (!text) {
        el.classList.add("hidden");
        el.textContent = "";
        return;
    }
    el.textContent = text;
    el.classList.remove(
        "hidden",
        "bg-rose-50", "text-rose-700", "dark:bg-rose-950/50", "dark:text-rose-200",
        "bg-emerald-50", "text-emerald-700", "dark:bg-emerald-950/50", "dark:text-emerald-200"
    );
    if (isError) {
        el.classList.add("bg-rose-50", "text-rose-700", "dark:bg-rose-950/50", "dark:text-rose-200");
    } else {
        el.classList.add("bg-emerald-50", "text-emerald-700", "dark:bg-emerald-950/50", "dark:text-emerald-200");
    }
}

function formatIsoHuman(isoStr) {
    const raw = String(isoStr || "").trim();
    if (!raw) return "Unknown";
    const d = new Date(raw);
    if (Number.isNaN(d.getTime())) return raw;
    return d.toLocaleString(undefined, {
        month: "short",
        day: "numeric",
        year: "numeric",
        hour: "numeric",
        minute: "2-digit"
    });
}

function formatCompactNum(val) {
    const num = Number(val);
    if (!Number.isFinite(num)) return "0";
    return Math.round(num).toLocaleString();
}

function formatCategoryDisplay(catSlug) {
    const found = NOTE_CATEGORIES.find(c => c.value === catSlug);
    if (found) return found.label;
    return String(catSlug || "Context").replace(/[-_]+/g, " ");
}

// ============================================================
// DATA LOADING
// ============================================================
async function loadAllDiagnosticsData() {
    if (state.isLoadingData) return;
    state.isLoadingData = true;
    els["btn-diag-refresh"].disabled = true;
    els["diag-last-refreshed"].textContent = "Loading telemetry and shared archive...";

    try {
        const [_, logsSnap, patternsSnap, foundationsSnap, activeTopicsSnap] = await Promise.all([
            loadInitialSharedMemory("alyssa"),
            getDocs(query(getDiagnosticsToolLogsCol(), orderBy("timestamp", "desc"), limit(500)))
                .catch(err => {
                    console.warn("Could not load tool_logs:", err.message);
                    return null;
                }),
            getDocs(getSharedPatternsCol())
                .catch(err => {
                    console.warn("Could not load patterns:", err.message);
                    return null;
                }),
            getDocs(getSharedFoundationsCol())
                .catch(err => {
                    console.warn("Could not load foundations:", err.message);
                    return null;
                }),
            getDocs(getSharedActiveTopicsCol())
                .catch(err => {
                    console.warn("Could not load active_topics:", err.message);
                    return null;
                })
        ]);

        state.logs = logsSnap
            ? logsSnap.docs.map(d => ({ id: d.id, ...d.data() }))
            : [];

        // Deliberately map active_topics to metadata only (never retain devyn_lens/alyssa_lens text)
        state.activeTopics = activeTopicsSnap
            ? activeTopicsSnap.docs
                .map(d => {
                    const data = d.data() || {};
                    return {
                        topic_id: String(data.topic_id || d.id || "").trim(),
                        title: String(data.title || d.id || "").trim(),
                        status: data.status === "resolved" ? "resolved" : "active",
                        updated_at: String(data.updated_at || "").trim(),
                        expires_at: String(data.expires_at || "").trim(),
                        has_alyssa_lens: Boolean(data.alyssa_lens && typeof data.alyssa_lens === "object"),
                        has_devyn_lens: Boolean(data.devyn_lens && typeof data.devyn_lens === "object")
                    };
                })
                .sort((a, b) => String(b.updated_at || "").localeCompare(String(a.updated_at || "")))
            : [];
        state.confirmDeleteTopicId = null;

        state.patterns = patternsSnap
            ? patternsSnap.docs
                .map(d => normalizePatternCard(d.data(), d.id))
                .sort((a, b) => String(a.pattern_id).localeCompare(String(b.pattern_id)))
            : [];

        state.foundations = foundationsSnap
            ? foundationsSnap.docs
                .map(d => ({ doc_slug: d.id, ...d.data() }))
                .sort((a, b) => String(a.doc_slug).localeCompare(String(b.doc_slug)))
            : [];

        populateLogModelFilter();
        populateEpisodeThreadFilter();
        renderAllViews();
        els["diag-last-refreshed"].textContent = `Updated ${formatIsoHuman(new Date().toISOString())}`;
    } catch (err) {
        console.error("Diagnostics load failed:", err);
        setStatusBox(els["telemetry-status-box"], err?.message || "Failed to load diagnostics data.", true);
        els["diag-last-refreshed"].textContent = "Refresh failed";
    } finally {
        state.isLoadingData = false;
        els["btn-diag-refresh"].disabled = false;
    }
}

function renderAllViews() {
    updateTabCounts();
    renderActiveTopicsSection();
    renderTelemetryTab();
    renderPatternsTab();
    renderArchiveTab();
    renderNotesTab();
}

function updateTabCounts() {
    if (els["tab-count-telemetry"]) {
        els["tab-count-telemetry"].textContent = String(state.logs.length);
    }
    if (els["tab-count-patterns"]) {
        els["tab-count-patterns"].textContent = String(state.patterns.length);
    }
    const sharedCount = getSharedLiveNotes().length;
    const privCount = getPrivateNotes().length;
    if (els["tab-count-notes"]) {
        els["tab-count-notes"].textContent = String(sharedCount + privCount);
    }
    if (els["notes-count-shared"]) {
        els["notes-count-shared"].textContent = String(sharedCount);
    }
    if (els["notes-count-private"]) {
        els["notes-count-private"].textContent = String(privCount);
    }
}

function setActiveTab(tabKey) {
    const valid = ["telemetry", "patterns", "archive", "notes"];
    const clean = valid.includes(tabKey) ? tabKey : "telemetry";
    state.activeTab = clean;

    const pairs = [
        ["telemetry", els["tab-btn-telemetry"], els["panel-telemetry"]],
        ["patterns", els["tab-btn-patterns"], els["panel-patterns"]],
        ["archive", els["tab-btn-archive"], els["panel-archive"]],
        ["notes", els["tab-btn-notes"], els["panel-notes"]]
    ];
    for (const [key, btn, panel] of pairs) {
        const active = key === clean;
        if (btn) btn.setAttribute("aria-selected", active ? "true" : "false");
        if (panel) panel.classList.toggle("hidden", !active);
    }
}

// ============================================================
// TAB 1: TELEMETRY & TOOL LOGS
// ============================================================
function populateLogModelFilter() {
    const sel = els["filter-log-model"];
    if (!sel) return;
    const current = sel.value || "all";
    const models = Array.from(new Set(state.logs.map(l => String(l.model_used || "").trim()).filter(Boolean))).sort();
    const optionItems = ['<option value="all">All Models</option>'];
    for (const m of models) {
        optionItems.push(`<option value="${escapeHtml(m)}">${escapeHtml(m)}</option>`);
    }
    sel.innerHTML = optionItems.join("");
    sel.value = models.includes(current) ? current : "all";
}

function getFilteredLogs() {
    const profileFilter = els["filter-log-profile"]?.value || "all";
    const flagFilter = els["filter-log-flag"]?.value || "all";
    const modelFilter = els["filter-log-model"]?.value || "all";

    return state.logs.filter(log => {
        if (profileFilter !== "all" && log.profile_key !== profileFilter) return false;
        if (modelFilter !== "all" && log.model_used !== modelFilter) return false;

        const isExcessive = Boolean(log.excessive_tools) || Number(log.tool_call_count || 0) >= 4;
        const isError = log.status === "error";
        const isFallback = Boolean(log.fallback_used);

        if (flagFilter === "flagged" && !(isExcessive || isError)) return false;
        if (flagFilter === "excessive" && !isExcessive) return false;
        if (flagFilter === "error" && !isError) return false;
        if (flagFilter === "fallback" && !isFallback) return false;
        return true;
    });
}

function renderTelemetryKpis(filteredLogs) {
    const total = filteredLogs.length;
    let flaggedCount = 0;
    let fallbackCount = 0;
    let latencySum = 0;
    let inTokensSum = 0;
    let outTokensSum = 0;

    for (const log of filteredLogs) {
        const isExcessive = Boolean(log.excessive_tools) || Number(log.tool_call_count || 0) >= 4;
        if (isExcessive || log.status === "error") flaggedCount++;
        if (log.fallback_used) fallbackCount++;
        latencySum += Number(log.total_latency_ms || 0);
        inTokensSum += Number(log.input_tokens || 0);
        outTokensSum += Number(log.output_tokens || 0);
    }

    const avgLatency = total > 0 ? Math.round(latencySum / total) : 0;
    const cards = [
        {
            label: "Turns Shown",
            value: formatCompactNum(total),
            sub: `${state.logs.length} total loaded`,
            tone: "text-indigo-600 dark:text-indigo-400"
        },
        {
            label: "Flagged Turns",
            value: formatCompactNum(flaggedCount),
            sub: "4+ tools or error status",
            tone: flaggedCount > 0 ? "text-rose-600 dark:text-rose-400" : "text-emerald-600 dark:text-emerald-400"
        },
        {
            label: "Fallbacks Used",
            value: formatCompactNum(fallbackCount),
            sub: "Primary model fallback",
            tone: fallbackCount > 0 ? "text-amber-600 dark:text-amber-400" : "text-slate-700 dark:text-slate-200"
        },
        {
            label: "Avg Latency / Tokens",
            value: `${formatCompactNum(avgLatency)} ms`,
            sub: `${formatCompactNum(inTokensSum)} in / ${formatCompactNum(outTokensSum)} out`,
            tone: "text-teal-600 dark:text-teal-400"
        }
    ];

    const html = cards.map(c => (
        `<div class="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 shadow-xs">` +
            `<div class="text-[11px] font-bold uppercase tracking-wider text-slate-400">${escapeHtml(c.label)}</div>` +
            `<div class="mt-1 text-xl font-extrabold ${c.tone}">${escapeHtml(c.value)}</div>` +
            `<div class="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400 truncate">${escapeHtml(c.sub)}</div>` +
        `</div>`
    )).join("");
    els["telemetry-kpis"].innerHTML = html;
}

function renderTelemetryToolBreakdown(log) {
    const calls = Array.isArray(log.tool_calls) ? log.tool_calls : [];
    const sessionLine = log.session_id
        ? `<div class="text-[11px] text-slate-500 dark:text-slate-400 font-mono">session_id: ${escapeHtml(log.session_id)}</div>`
        : "";
    const errLine = log.error_message
        ? `<div class="p-2.5 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-xs text-rose-700 dark:text-rose-200"><strong>Error:</strong> ${escapeHtml(log.error_message)}</div>`
        : "";

    let callsHtml = `<div class="text-xs text-slate-400 dark:text-slate-500">No tool calls executed on this turn.</div>`;
    if (calls.length > 0) {
        const items = calls.map((tc, idx) => {
            const okBadge = tc.ok
                ? `<span class="px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-100 dark:bg-emerald-950 text-emerald-700 dark:text-emerald-300">ok</span>`
                : `<span class="px-2 py-0.5 rounded-full text-[10px] font-bold bg-rose-100 dark:bg-rose-950 text-rose-700 dark:text-rose-300">failed</span>`;
            return (
                `<div class="flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-xs">` +
                    `<div class="flex flex-wrap items-center gap-2 min-w-0">` +
                        `<span class="text-[10px] font-bold text-slate-400">#${idx + 1}</span>` +
                        `<span class="font-mono font-bold text-indigo-600 dark:text-indigo-400">${escapeHtml(tc.name || "unknown")}</span>` +
                        `<span class="px-2 py-0.5 rounded-md bg-slate-100 dark:bg-slate-800 font-mono text-[11px] text-slate-700 dark:text-slate-200 break-all">${escapeHtml(tc.target_id_or_scope || "")}</span>` +
                    `</div>` +
                    `<div class="flex items-center gap-2 shrink-0">` +
                        `<span class="text-[11px] text-slate-500 dark:text-slate-400">${formatCompactNum(tc.duration_ms)} ms</span>` +
                        okBadge +
                    `</div>` +
                `</div>`
            );
        }).join("");
        callsHtml = `<div class="space-y-1.5">${items}</div>`;
    }

    return `<div class="space-y-2.5">${sessionLine}${errLine}${callsHtml}</div>`;
}

function renderActiveTopicsSection() {
    const tbody = els["active-topics-table-body"];
    const badgeEl = els["active-topics-count-badge"];
    if (!tbody || !badgeEl) return;

    badgeEl.textContent = String(state.activeTopics.length);

    if (state.activeTopics.length === 0) {
        tbody.innerHTML = '<tr><td colspan="7" class="py-6 px-4 text-center text-xs text-slate-400 dark:text-slate-500">No active topics recorded yet.</td></tr>';
        return;
    }

    const nowIso = new Date().toISOString();
    const rows = [];
    for (const topic of state.activeTopics) {
        const safeId = escapeHtml(topic.topic_id);
        const safeTitle = escapeHtml(topic.title || topic.topic_id);
        const isResolved = topic.status === "resolved";
        const isExpired = !isResolved && Boolean(topic.expires_at) && topic.expires_at <= nowIso;

        const statusBadge = isResolved
            ? '<span class="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-bold bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300">resolved</span>'
            : '<span class="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-bold bg-emerald-100 dark:bg-emerald-950 text-emerald-700 dark:text-emerald-300">active</span>';
        const expiredBadge = isExpired
            ? ' <span class="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-100 dark:bg-amber-950 text-amber-800 dark:text-amber-200">expired</span>'
            : "";

        const alyssaBadge = topic.has_alyssa_lens
            ? '<span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-bold bg-indigo-100 dark:bg-indigo-950 text-indigo-700 dark:text-indigo-300"><i class="fas fa-check text-[10px]"></i>Yes</span>'
            : '<span class="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-semibold bg-slate-100 dark:bg-slate-800 text-slate-400 dark:text-slate-500">No</span>';

        const devynBadge = topic.has_devyn_lens
            ? '<span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-bold bg-teal-100 dark:bg-teal-950 text-teal-700 dark:text-teal-300"><i class="fas fa-check text-[10px]"></i>Yes</span>'
            : '<span class="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-semibold bg-slate-100 dark:bg-slate-800 text-slate-400 dark:text-slate-500">No</span>';

        const resolveBtnHtml = !isResolved
            ? `<button type="button" class="btn-topic-resolve min-w-[48px] min-h-[48px] px-3 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold text-emerald-700 dark:text-emerald-300 hover:bg-emerald-50 dark:hover:bg-emerald-950/40 inline-flex items-center justify-center gap-1.5" data-topic-id="${safeId}"><i class="fas fa-check text-[11px]"></i><span>Resolve</span></button>`
            : "";

        const isConfirming = state.confirmDeleteTopicId === topic.topic_id;
        const deleteActionsHtml = isConfirming
            ? `<button type="button" class="btn-topic-cancel-del min-w-[48px] min-h-[48px] px-3 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800" data-topic-id="${safeId}">Cancel</button>` +
              `<button type="button" class="btn-topic-confirm-del min-w-[48px] min-h-[48px] px-3 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold" data-topic-id="${safeId}">Confirm</button>`
            : `<button type="button" class="btn-topic-delete min-w-[48px] min-h-[48px] px-3 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 inline-flex items-center justify-center gap-1.5" data-topic-id="${safeId}"><i class="fas fa-trash text-[11px]"></i><span>Delete</span></button>`;

        rows.push(
            `<tr class="hover:bg-slate-50 dark:hover:bg-slate-800/40">` +
                `<td class="py-2.5 px-4 font-mono text-[11px] font-semibold text-indigo-600 dark:text-indigo-400 whitespace-nowrap">${safeId}</td>` +
                `<td class="py-2.5 px-3 text-slate-900 dark:text-white font-medium">${safeTitle}</td>` +
                `<td class="py-2.5 px-3 whitespace-nowrap">${statusBadge}${expiredBadge}</td>` +
                `<td class="py-2.5 px-3 whitespace-nowrap text-slate-600 dark:text-slate-300">${escapeHtml(formatIsoHuman(topic.updated_at))}</td>` +
                `<td class="py-2.5 px-3 whitespace-nowrap">${alyssaBadge}</td>` +
                `<td class="py-2.5 px-3 whitespace-nowrap">${devynBadge}</td>` +
                `<td class="py-2.5 px-4 text-right"><div class="inline-flex items-center justify-end gap-1.5">${resolveBtnHtml}${deleteActionsHtml}</div></td>` +
            `</tr>`
        );
    }
    tbody.innerHTML = rows.join("");
}

function renderTelemetryTab() {
    const filtered = getFilteredLogs();
    renderTelemetryKpis(filtered);

    const tbody = els["telemetry-table-body"];
    if (filtered.length === 0) {
        tbody.innerHTML = `<tr><td colspan="8" class="py-8 px-4 text-center text-xs text-slate-400 dark:text-slate-500">No telemetry logs match the current filters.</td></tr>`;
        return;
    }

    const rows = [];
    for (const log of filtered) {
        const safeId = escapeHtml(log.id);
        const isExpanded = state.expandedLogIds.has(log.id);
        const isError = log.status === "error";
        const toolCount = Number(log.tool_call_count || 0);
        const isExcessive = Boolean(log.excessive_tools) || toolCount >= 4;

        const profileBadge = log.profile_key === "alyssa"
            ? `<span class="px-2 py-0.5 rounded-full text-[11px] font-bold bg-indigo-100 dark:bg-indigo-950 text-indigo-700 dark:text-indigo-300">Alyssa</span>`
            : `<span class="px-2 py-0.5 rounded-full text-[11px] font-bold bg-teal-100 dark:bg-teal-950 text-teal-700 dark:text-teal-300">Devyn</span>`;

        const fallbackBadge = log.fallback_used
            ? `<span class="ml-1 px-1.5 py-0.5 rounded text-[10px] font-bold bg-amber-100 dark:bg-amber-950 text-amber-800 dark:text-amber-200">fallback</span>`
            : "";

        let toolBadgeClass = "bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200";
        if (isExcessive) {
            toolBadgeClass = "bg-amber-100 dark:bg-amber-950 text-amber-800 dark:text-amber-200 border border-amber-300 dark:border-amber-700";
        }

        const statusBadge = isError
            ? `<span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-bold bg-rose-100 dark:bg-rose-950 text-rose-700 dark:text-rose-300"><i class="fas fa-circle-exclamation text-[10px]"></i>error</span>`
            : `<span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-bold bg-emerald-100 dark:bg-emerald-950 text-emerald-700 dark:text-emerald-300"><i class="fas fa-check text-[10px]"></i>ok</span>`;

        const rowHighlight = isError
            ? "bg-rose-50/40 dark:bg-rose-950/15"
            : (isExcessive ? "bg-amber-50/40 dark:bg-amber-950/10" : "");

        const chevronClass = isExpanded ? "fa-chevron-down" : "fa-chevron-right";

        rows.push(
            `<tr class="hover:bg-slate-50 dark:hover:bg-slate-800/40 ${rowHighlight}">` +
                `<td class="py-3 px-4 whitespace-nowrap text-slate-700 dark:text-slate-200">${escapeHtml(formatIsoHuman(log.timestamp))}</td>` +
                `<td class="py-3 px-3 whitespace-nowrap">${profileBadge}</td>` +
                `<td class="py-3 px-3 whitespace-nowrap font-mono text-[11px] text-slate-700 dark:text-slate-200">${escapeHtml(log.model_used || "")}${fallbackBadge}</td>` +
                `<td class="py-3 px-3 whitespace-nowrap"><span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-bold ${toolBadgeClass}">${toolCount}${isExcessive ? ' <i class="fas fa-triangle-exclamation text-[10px]"></i>' : ""}</span></td>` +
                `<td class="py-3 px-3 whitespace-nowrap text-slate-600 dark:text-slate-300">${formatCompactNum(log.input_tokens)} / ${formatCompactNum(log.output_tokens)}</td>` +
                `<td class="py-3 px-3 whitespace-nowrap text-slate-600 dark:text-slate-300">${formatCompactNum(log.total_latency_ms)} ms</td>` +
                `<td class="py-3 px-3 whitespace-nowrap">${statusBadge}</td>` +
                `<td class="py-3 px-4 text-right">` +
                    `<button type="button" class="btn-toggle-log-row min-w-[48px] min-h-[48px] px-3 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 inline-flex items-center justify-center gap-1.5" data-log-id="${safeId}">` +
                        `<i class="fas ${chevronClass} text-[10px]"></i>` +
                        `<span>${isExpanded ? "Hide" : "Tools"}</span>` +
                    `</button>` +
                `</td>` +
            `</tr>`
        );

        if (isExpanded) {
            rows.push(
                `<tr class="bg-slate-50/80 dark:bg-slate-950/60">` +
                    `<td colspan="8" class="px-4 py-3">${renderTelemetryToolBreakdown(log)}</td>` +
                `</tr>`
            );
        }
    }
    tbody.innerHTML = rows.join("");
}

async function pruneToolLogs(mode) {
    els["prune-menu"].classList.add("hidden");
    setStatusBox(els["telemetry-status-box"], "Checking logs to prune...", false);

    try {
        const snap = await getDocs(query(getDiagnosticsToolLogsCol(), orderBy("timestamp", "desc")));
        const allDocs = snap.docs;
        let toDelete = [];

        if (mode === "keep100") {
            toDelete = allDocs.slice(100);
        } else if (mode === "older30d") {
            const cutoffIso = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();
            toDelete = allDocs.filter(d => {
                const ts = String(d.data()?.timestamp || "");
                return ts && ts < cutoffIso;
            });
        }

        if (toDelete.length === 0) {
            setStatusBox(els["telemetry-status-box"], "No logs matched the pruning rule.", false);
            return;
        }

        for (let i = 0; i < toDelete.length; i += 400) {
            const batch = writeBatch(db);
            const chunk = toDelete.slice(i, i + 400);
            for (const d of chunk) {
                batch.delete(d.ref);
            }
            await batch.commit();
        }

        await loadAllDiagnosticsData();
        setStatusBox(els["telemetry-status-box"], `Pruned ${toDelete.length} log record(s).`, false);
    } catch (err) {
        setStatusBox(els["telemetry-status-box"], err?.message || "Failed to prune logs.", true);
    }
}

// ============================================================
// TAB 2: PATTERNS
// ============================================================
function renderPatternsTab() {
    const filter = String(els["patterns-filter-input"]?.value || "").trim().toLowerCase();
    const listEl = els["patterns-list"];

    const filtered = state.patterns.filter(p => {
        if (!filter) return true;
        const blob = [
            p.pattern_id,
            p.title,
            p.historical_baseline,
            p.recent_progress_and_strengths,
            ...(p.recurring_triggers || []),
            ...(p.helpful_interventions || []),
            ...(p.ref_episode_ids || [])
        ].join(" ").toLowerCase();
        return blob.includes(filter);
    });

    if (filtered.length === 0) {
        const msg = state.patterns.length === 0
            ? "No patterns found in AI_Mediator/shared/patterns."
            : "No patterns match your search.";
        listEl.innerHTML = `<div class="p-8 rounded-2xl border border-dashed border-slate-200 dark:border-slate-800 text-center text-xs text-slate-400 dark:text-slate-500">${escapeHtml(msg)}</div>`;
        return;
    }

    const cards = filtered.map(p => {
        const triggersItems = (p.recurring_triggers || [])
            .map(t => `<li>${escapeHtml(t)}</li>`)
            .join("");
        const triggersBlock = triggersItems
            ? `<div><div class="text-[11px] font-bold uppercase tracking-wider text-amber-700 dark:text-amber-300 mb-1">Recurring Triggers</div><ul class="list-disc pl-5 space-y-1 text-xs text-slate-700 dark:text-slate-200">${triggersItems}</ul></div>`
            : "";

        const helpItems = (p.helpful_interventions || [])
            .map(h => `<li>${escapeHtml(h)}</li>`)
            .join("");
        const helpBlock = helpItems
            ? `<div><div class="text-[11px] font-bold uppercase tracking-wider text-emerald-700 dark:text-emerald-300 mb-1">Helpful Interventions</div><ul class="list-disc pl-5 space-y-1 text-xs text-slate-700 dark:text-slate-200">${helpItems}</ul></div>`
            : "";

        const epButtons = (p.ref_episode_ids || [])
            .map(epId => `<button type="button" class="btn-jump-episode min-h-[36px] px-2.5 py-1 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-indigo-100 dark:hover:bg-indigo-950 font-mono text-[11px] text-indigo-700 dark:text-indigo-300 border border-slate-200 dark:border-slate-700 transition-colors" data-ep-id="${escapeHtml(epId)}">${escapeHtml(epId)}</button>`)
            .join(" ");
        const refsBlock = epButtons
            ? `<div><div class="text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1.5">Referenced Episodes</div><div class="flex flex-wrap gap-1.5">${epButtons}</div></div>`
            : "";

        const baselineBlock = p.historical_baseline
            ? `<div class="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/80 dark:border-slate-700/80"><div class="text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1">Historical Baseline</div><p class="text-xs text-slate-700 dark:text-slate-200 leading-relaxed whitespace-pre-wrap">${escapeHtml(p.historical_baseline)}</p></div>`
            : "";

        const progressBlock = p.recent_progress_and_strengths
            ? `<div class="p-3 rounded-xl bg-emerald-50/60 dark:bg-emerald-950/20 border border-emerald-200/80 dark:border-emerald-800/70"><div class="text-[11px] font-bold uppercase tracking-wider text-emerald-700 dark:text-emerald-300 mb-1">Recent Progress &amp; Strengths</div><p class="text-xs text-slate-700 dark:text-slate-200 leading-relaxed whitespace-pre-wrap">${escapeHtml(p.recent_progress_and_strengths)}</p></div>`
            : "";

        const updatedBadge = p.last_updated
            ? `<span class="text-[11px] text-slate-400 dark:text-slate-500">Updated ${escapeHtml(p.last_updated)}</span>`
            : "";

        return (
            `<details class="pattern-card context-pill rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-4 py-3 shadow-xs">` +
                `<summary class="flex flex-wrap items-center justify-between gap-2 select-none min-h-[40px]">` +
                    `<div class="flex flex-wrap items-center gap-2 min-w-0">` +
                        `<span class="px-2 py-0.5 rounded-md bg-teal-50 dark:bg-teal-950/60 border border-teal-200 dark:border-teal-800 font-mono text-[11px] font-bold text-teal-700 dark:text-teal-300">${escapeHtml(p.pattern_id)}</span>` +
                        `<span class="text-sm font-bold text-slate-900 dark:text-white break-words">${escapeHtml(p.title)}</span>` +
                    `</div>` +
                    `<div class="flex items-center gap-2 shrink-0">` +
                        updatedBadge +
                        `<i class="fas fa-chevron-right pill-chevron text-xs text-slate-400 transition-transform"></i>` +
                    `</div>` +
                `</summary>` +
                `<div class="mt-3 pt-3 border-t border-slate-200 dark:border-slate-800 space-y-3">` +
                    baselineBlock +
                    progressBlock +
                    `<div class="grid md:grid-cols-2 gap-3">${triggersBlock}${helpBlock}</div>` +
                    refsBlock +
                `</div>` +
            `</details>`
        );
    }).join("");

    listEl.innerHTML = cards;
}

// ============================================================
// TAB 3: ARCHIVE DOSSIER, FOUNDATIONS & EPISODE INDEX
// ============================================================
function renderKeyValueBlock(val) {
    if (val === null || val === undefined || val === "") return "";
    if (typeof val === "string" || typeof val === "number" || typeof val === "boolean") {
        return `<div class="md-prose text-xs text-slate-700 dark:text-slate-200">${renderSafeMarkdown(String(val))}</div>`;
    }
    if (Array.isArray(val)) {
        if (val.length === 0) return "";
        const items = val.map(item => {
            if (item && typeof item === "object") {
                return `<li><pre class="text-[11px] whitespace-pre-wrap font-mono">${escapeHtml(JSON.stringify(item, null, 2))}</pre></li>`;
            }
            return `<li>${escapeHtml(String(item))}</li>`;
        }).join("");
        return `<ul class="list-disc pl-5 space-y-1 text-xs text-slate-700 dark:text-slate-200">${items}</ul>`;
    }
    if (typeof val === "object") {
        const entries = Object.entries(val).filter(([k, v]) => !k.startsWith("_") && v !== null && v !== undefined && v !== "");
        if (entries.length === 0) return "";
        const rows = entries.map(([k, v]) => {
            const inner = Array.isArray(v)
                ? `<ul class="list-disc pl-5 mt-1 space-y-0.5">${v.map(x => `<li>${escapeHtml(typeof x === "string" ? x : JSON.stringify(x))}</li>`).join("")}</ul>`
                : `<span class="text-slate-700 dark:text-slate-200"> ${escapeHtml(typeof v === "string" ? v : JSON.stringify(v))}</span>`;
            return `<div class="text-xs"><span class="font-bold text-slate-800 dark:text-slate-100">${escapeHtml(k)}:</span>${inner}</div>`;
        }).join("");
        return `<div class="space-y-1.5">${rows}</div>`;
    }
    return "";
}

function renderDossierSection() {
    const metaEl = els["archive-dossier-meta"];
    const bodyEl = els["archive-dossier-body"];
    const dossier = getCoreDossierData();

    if (!dossier || typeof dossier !== "object" || Object.keys(dossier).length === 0 || dossier._placeholder) {
        metaEl.innerHTML = `<div class="text-xs font-bold text-amber-800 dark:text-amber-200">No compiled core_dossier found in Firestore yet.</div>`;
        bodyEl.innerHTML = "";
        return;
    }

    const lastUpdated = dossier.last_updated || dossier.updated_at || dossier.updatedAtIso || "Unknown";
    const exactUpdatedAt = dossier.updated_at || dossier.updatedAtIso || "";
    const epCount = Number.isFinite(Number(dossier.episode_count)) ? `${dossier.episode_count} episodes` : "";
    const patCount = Number.isFinite(Number(dossier.pattern_count)) ? `${dossier.pattern_count} patterns` : "";
    const statsText = [epCount, patCount].filter(Boolean).join(" | ");

    const statsBadge = statsText
        ? `<span class="text-[11px] font-semibold px-2.5 py-0.5 rounded-full bg-white/80 dark:bg-slate-800 text-slate-700 dark:text-slate-200 border border-amber-200 dark:border-amber-800">${escapeHtml(statsText)}</span>`
        : "";
    const syncedText = exactUpdatedAt
        ? `<span class="text-[11px] text-amber-900/75 dark:text-amber-200/75">Synced: ${escapeHtml(formatIsoHuman(exactUpdatedAt))}</span>`
        : "";

    metaEl.innerHTML = (
        `<div class="flex flex-wrap items-center justify-between gap-2">` +
            `<span class="text-xs font-bold text-amber-900 dark:text-amber-200">AI_Mediator/shared/memory/core_dossier</span>` +
            statsBadge +
        `</div>` +
        `<div class="flex flex-wrap items-center gap-3 text-xs text-amber-900 dark:text-amber-100">` +
            `<span><strong>last_updated:</strong> ${escapeHtml(String(lastUpdated))}</span>` +
            syncedText +
        `</div>`
    );

    const blocks = [];
    if (dossier.language_calibration) {
        const calHtml = renderKeyValueBlock(dossier.language_calibration);
        blocks.push(
            `<div class="rounded-2xl border border-indigo-200 dark:border-indigo-800/70 bg-white dark:bg-slate-900 p-4 space-y-2 shadow-xs">` +
                `<div class="text-xs font-bold uppercase tracking-wider text-indigo-600 dark:text-indigo-400">Language Calibration</div>` +
                calHtml +
            `</div>`
        );
    }

    if (dossier.recent_60_day_pulse) {
        const pulseHtml = renderKeyValueBlock(dossier.recent_60_day_pulse);
        blocks.push(
            `<div class="rounded-2xl border border-emerald-200 dark:border-emerald-800/70 bg-white dark:bg-slate-900 p-4 space-y-2 shadow-xs">` +
                `<div class="text-xs font-bold uppercase tracking-wider text-emerald-600 dark:text-emerald-400">Recent 60-Day Pulse</div>` +
                pulseHtml +
            `</div>`
        );
    }

    if (typeof dossier.briefing_markdown === "string" && dossier.briefing_markdown.trim()) {
        const renderedBriefing = renderSafeMarkdown(dossier.briefing_markdown);
        blocks.push(
            `<div class="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 shadow-xs">` +
                `<div class="text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-2">Briefing Markdown</div>` +
                `<div class="md-prose text-slate-800 dark:text-slate-100">${renderedBriefing}</div>` +
            `</div>`
        );
    }

    const extraKeys = [
        ["current_growth_wins", "Current Growth Wins"],
        ["shared_values_and_anchors", "Shared Values & Anchors"],
        ["alyssa_communication_style", "Alyssa Communication Style"],
        ["devyn_communication_style", "Devyn Communication Style"],
        ["household_and_group_dynamics", "Household & Group Dynamics"],
        ["mediator_guidance_notes", "Mediator Guidance Notes"]
    ];
    const detailItems = [];
    for (const [key, label] of extraKeys) {
        const val = dossier[key];
        if (val === null || val === undefined || val === "") continue;
        const inner = renderKeyValueBlock(val);
        if (!inner) continue;
        detailItems.push(
            `<details class="context-pill rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-4 py-2.5">` +
                `<summary class="flex items-center justify-between gap-2 text-xs font-bold text-slate-800 dark:text-slate-100 select-none">` +
                    `<span>${escapeHtml(label)}</span>` +
                    `<i class="fas fa-chevron-right pill-chevron text-[10px] text-slate-400 transition-transform"></i>` +
                `</summary>` +
                `<div class="mt-2.5 pt-2.5 border-t border-slate-200 dark:border-slate-800">${inner}</div>` +
            `</details>`
        );
    }
    if (detailItems.length > 0) {
        blocks.push(`<div class="space-y-2">${detailItems.join("")}</div>`);
    }

    if (blocks.length === 0) {
        blocks.push(`<div class="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 md-prose">${renderSafeMarkdown(formatCoreDossier(dossier))}</div>`);
    }

    bodyEl.innerHTML = blocks.join("");
}

function renderFoundationsSection() {
    els["foundations-count-badge"].textContent = String(state.foundations.length);
    const listEl = els["foundations-list"];

    if (state.foundations.length === 0) {
        listEl.innerHTML = `<div class="p-6 rounded-2xl border border-dashed border-slate-200 dark:border-slate-800 text-center text-xs text-slate-400 dark:text-slate-500">No documents found in AI_Mediator/shared/foundations.</div>`;
        return;
    }

    const cards = state.foundations.map(f => {
        const themesHtml = Array.isArray(f.relevant_themes) && f.relevant_themes.length > 0
            ? `<div class="flex flex-wrap gap-1.5">${f.relevant_themes.map(t => `<span class="px-2 py-0.5 rounded-md bg-slate-100 dark:bg-slate-800 text-[11px] text-slate-600 dark:text-slate-300">${escapeHtml(t)}</span>`).join("")}</div>`
            : "";

        const summaryHtml = f.summary
            ? `<div><div class="text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1">Summary</div><div class="md-prose text-xs text-slate-700 dark:text-slate-200">${renderSafeMarkdown(String(f.summary))}</div></div>`
            : "";

        const factsHtml = f.key_facts_and_agreements
            ? `<div><div class="text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1">Key Facts &amp; Agreements</div>${renderKeyValueBlock(f.key_facts_and_agreements)}</div>`
            : "";

        const usageHtml = f.mediator_usage_note
            ? `<div class="p-3 rounded-xl bg-indigo-50/50 dark:bg-indigo-950/20 border border-indigo-200/70 dark:border-indigo-800/70 text-xs text-slate-700 dark:text-slate-200"><span class="font-bold">Mediator Usage Note:</span> ${escapeHtml(String(f.mediator_usage_note))}</div>`
            : "";

        const metaParts = [
            f.source_filename ? `Source: ${f.source_filename}` : "",
            f.last_updated ? `Updated: ${f.last_updated}` : ""
        ].filter(Boolean).join(" | ");
        const metaLine = metaParts
            ? `<div class="text-[11px] text-slate-400 dark:text-slate-500">${escapeHtml(metaParts)}</div>`
            : "";

        return (
            `<details class="context-pill rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-4 py-3 shadow-xs">` +
                `<summary class="flex flex-wrap items-center justify-between gap-2 select-none min-h-[40px]">` +
                    `<div class="flex flex-wrap items-center gap-2 min-w-0">` +
                        `<span class="px-2 py-0.5 rounded-md bg-indigo-50 dark:bg-indigo-950/60 border border-indigo-200 dark:border-indigo-800 font-mono text-[11px] font-bold text-indigo-700 dark:text-indigo-300">${escapeHtml(f.doc_slug)}</span>` +
                        `<span class="text-sm font-bold text-slate-900 dark:text-white break-words">${escapeHtml(f.title || f.doc_slug)}</span>` +
                    `</div>` +
                    `<i class="fas fa-chevron-right pill-chevron text-xs text-slate-400 transition-transform shrink-0"></i>` +
                `</summary>` +
                `<div class="mt-3 pt-3 border-t border-slate-200 dark:border-slate-800 space-y-3">` +
                    metaLine +
                    themesHtml +
                    summaryHtml +
                    factsHtml +
                    usageHtml +
                `</div>` +
            `</details>`
        );
    }).join("");

    listEl.innerHTML = cards;
}

function populateEpisodeThreadFilter() {
    const sel = els["episodes-thread-filter"];
    if (!sel) return;
    const current = sel.value || "all";
    const episodes = getEpisodeIndexList();
    const threads = Array.from(new Set(episodes.map(e => e.thread_type || e.thread_name).filter(Boolean))).sort();
    const options = ['<option value="all">All Threads</option>'];
    for (const t of threads) {
        options.push(`<option value="${escapeHtml(t)}">${escapeHtml(t)}</option>`);
    }
    sel.innerHTML = options.join("");
    sel.value = threads.includes(current) ? current : "all";
}

function renderEpisodeIndexSection() {
    const allEpisodes = getEpisodeIndexList();
    const indexMeta = getEpisodeIndexMeta();
    const queryStr = String(els["episodes-filter-input"]?.value || "").trim().toLowerCase();
    const threadFilter = els["episodes-thread-filter"]?.value || "all";
    const sortMode = els["episodes-sort"]?.value || "newest";

    const filtered = allEpisodes.filter(ep => {
        if (threadFilter !== "all" && ep.thread_type !== threadFilter && ep.thread_name !== threadFilter) {
            return false;
        }
        if (!queryStr) return true;
        const haystack = [
            ep.ep_id,
            ep.title,
            ep.date_start,
            ep.date_end,
            ep.thread_type,
            ep.thread_name,
            ...(ep.tags || []),
            ...(ep.pattern_ids || [])
        ].join(" ").toLowerCase();
        return haystack.includes(queryStr);
    });

    filtered.sort((a, b) => {
        if (sortMode === "significance") {
            const sigDiff = Number(b.significance || 0) - Number(a.significance || 0);
            if (sigDiff !== 0) return sigDiff;
        }
        const dA = String(a.date_start || a.date || "");
        const dB = String(b.date_start || b.date || "");
        return sortMode === "oldest" ? dA.localeCompare(dB) : dB.localeCompare(dA);
    });

    const totalText = `${filtered.length} of ${indexMeta.total_episodes || allEpisodes.length} episodes`;
    els["episodes-count-badge"].textContent = totalText;

    const tbody = els["episodes-table-body"];
    const pagBar = els["episodes-pagination-bar"];
    if (filtered.length === 0) {
        tbody.innerHTML = `<tr><td colspan="6" class="py-8 px-4 text-center text-xs text-slate-400 dark:text-slate-500">No episodes match your search.</td></tr>`;
        pagBar.classList.add("hidden");
        return;
    }

    const visible = state.episodesShowAll ? filtered : filtered.slice(0, EPISODE_PAGE_LIMIT);
    const rows = visible.map(ep => {
        const threadLabel = [ep.thread_type, ep.thread_name].filter(Boolean).join(" / ");
        const tagsHtml = (ep.tags || []).slice(0, 6)
            .map(t => `<span class="inline-block px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-[10px] text-slate-600 dark:text-slate-300">${escapeHtml(t)}</span>`)
            .join(" ");
        const sigText = ep.significance ? String(ep.significance) : "-";

        return (
            `<tr class="hover:bg-slate-50 dark:hover:bg-slate-800/40">` +
                `<td class="py-2.5 px-4 font-mono text-[11px] font-semibold text-indigo-600 dark:text-indigo-400 whitespace-nowrap">${escapeHtml(ep.ep_id)}</td>` +
                `<td class="py-2.5 px-3 whitespace-nowrap text-slate-600 dark:text-slate-300">${escapeHtml(ep.date_start || ep.date || "")}</td>` +
                `<td class="py-2.5 px-3 text-slate-900 dark:text-white font-medium">${escapeHtml(ep.title)}</td>` +
                `<td class="py-2.5 px-3 whitespace-nowrap text-slate-600 dark:text-slate-300">${escapeHtml(threadLabel)}</td>` +
                `<td class="py-2.5 px-3 whitespace-nowrap font-bold text-slate-700 dark:text-slate-200">${escapeHtml(sigText)}</td>` +
                `<td class="py-2.5 px-4"><div class="flex flex-wrap gap-1">${tagsHtml}</div></td>` +
            `</tr>`
        );
    }).join("");
    tbody.innerHTML = rows;

    if (filtered.length > EPISODE_PAGE_LIMIT && !state.episodesShowAll) {
        els["episodes-showing-label"].textContent = `Showing ${visible.length} of ${filtered.length} matching episodes`;
        pagBar.classList.remove("hidden");
    } else {
        pagBar.classList.add("hidden");
    }
}

function renderArchiveTab() {
    renderDossierSection();
    renderFoundationsSection();
    renderEpisodeIndexSection();
}

// ============================================================
// TAB 4: LIVE NOTES MANAGER (SHARED + ALYSSA PRIVATE)
// ============================================================
function populateNoteCategories(selected = "context") {
    const sel = els["diag-note-category"];
    if (!sel) return;
    const options = NOTE_CATEGORIES.map(c => ({ value: c.value, label: c.label }));
    if (selected && !options.some(o => o.value === selected)) {
        options.push({ value: selected, label: formatCategoryDisplay(selected) });
    }
    sel.innerHTML = options.map(o => `<option value="${escapeHtml(o.value)}">${escapeHtml(o.label)}</option>`).join("");
    sel.value = selected || "context";
}

function hideNoteForm() {
    state.editingNoteId = null;
    els["notes-form-wrap"].classList.add("hidden");
    els["form-diag-note"].reset();
    setStatusBox(els["notes-form-status"], "");
}

function openNoteForm(existingNote = null) {
    const isShared = state.notesScope === "shared";
    const isEdit = Boolean(existingNote && existingNote.note_id);
    state.editingNoteId = isEdit ? existingNote.note_id : null;

    els["notes-form-heading"].textContent = isEdit ? "Edit Note" : "Add Note";
    const tagEl = els["notes-form-scope-tag"];
    if (isShared) {
        tagEl.textContent = "Shared (Visible to Both)";
        tagEl.className = "text-[11px] font-bold px-2.5 py-0.5 rounded-full bg-indigo-100 dark:bg-indigo-950/70 text-indigo-700 dark:text-indigo-300";
    } else {
        tagEl.textContent = "Alyssa Private Only";
        tagEl.className = "text-[11px] font-bold px-2.5 py-0.5 rounded-full bg-teal-100 dark:bg-teal-950/70 text-teal-700 dark:text-teal-300";
    }

    populateNoteCategories(isEdit ? existingNote.category : "context");
    els["diag-note-title"].value = isEdit ? (existingNote.title || "") : "";
    els["diag-note-content"].value = isEdit ? (existingNote.content || "") : "";
    setStatusBox(els["notes-form-status"], "");
    els["notes-form-wrap"].classList.remove("hidden");
    els["diag-note-title"].focus();
}

function setNotesScope(scope) {
    state.notesScope = scope === "private" ? "private" : "shared";
    state.confirmDeleteNoteId = null;
    hideNoteForm();
    renderNotesTab();
}

function renderNotesTab() {
    const isShared = state.notesScope === "shared";
    els["notes-subtab-shared"].setAttribute("aria-selected", isShared ? "true" : "false");
    els["notes-subtab-private"].setAttribute("aria-selected", !isShared ? "true" : "false");

    if (isShared) {
        els["notes-scope-banner"].innerHTML = (
            `<div class="text-xs font-bold text-slate-800 dark:text-slate-100">Shared Overarching Notes (AI_Mediator/shared/live_notes)</div>` +
            `<p class="text-xs text-slate-500 dark:text-slate-400">Neutral facts, ground rules, and updates visible to both Alyssa and Devyn in background AI context.</p>`
        );
    } else {
        els["notes-scope-banner"].innerHTML = (
            `<div class="text-xs font-bold text-slate-800 dark:text-slate-100">Alyssa's Private Notes (AI_Mediator/users/alyssa/private_notes/notes)</div>` +
            `<p class="text-xs text-slate-500 dark:text-slate-400">Strictly locked to Alyssa's UID only.</p>`
        );
    }

    const notes = isShared ? getSharedLiveNotes() : getPrivateNotes();
    const filter = String(els["notes-filter-input"]?.value || "").trim().toLowerCase();
    const filtered = notes.filter(n => {
        if (!filter) return true;
        return `${n.title} ${n.category} ${n.content} ${n.note_id}`.toLowerCase().includes(filter);
    });

    const listEl = els["diag-notes-list"];
    if (filtered.length === 0) {
        const msg = filter ? "No notes match your search." : "No notes saved in this scope yet.";
        listEl.innerHTML = `<div class="p-8 rounded-2xl border border-dashed border-slate-200 dark:border-slate-800 text-center text-xs text-slate-400 dark:text-slate-500">${escapeHtml(msg)}</div>`;
        return;
    }

    const cards = filtered.map(note => {
        const safeId = escapeHtml(note.note_id);
        const safeTitle = escapeHtml(note.title);
        const safeCategory = escapeHtml(formatCategoryDisplay(note.category));
        const safeUpdated = escapeHtml(formatIsoHuman(note.updated_at));
        const safeContent = escapeHtml(note.content);
        const authorLabel = note.updated_by ? (PROFILES[note.updated_by]?.displayName || note.updated_by) : "";
        const authorHtml = authorLabel
            ? `<span class="text-[11px] text-slate-400 dark:text-slate-500">by ${escapeHtml(authorLabel)}</span>`
            : "";

        const isConfirming = state.confirmDeleteNoteId === note.note_id;
        const buttonsHtml = isConfirming
            ? (
                `<div class="flex flex-wrap items-center gap-1.5">` +
                    `<button type="button" class="btn-note-cancel-del min-h-[48px] px-3 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800" data-note-id="${safeId}">Cancel</button>` +
                    `<button type="button" class="btn-note-confirm-del min-h-[48px] px-3.5 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold" data-note-id="${safeId}">Confirm Delete</button>` +
                `</div>`
            )
            : (
                `<div class="flex items-center gap-1.5">` +
                    `<button type="button" class="btn-note-edit min-w-[48px] min-h-[48px] px-3 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 inline-flex items-center justify-center gap-1.5" data-note-id="${safeId}">` +
                        `<i class="fas fa-pen text-[11px]"></i><span>Edit</span>` +
                    `</button>` +
                    `<button type="button" class="btn-note-delete min-w-[48px] min-h-[48px] px-3 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 inline-flex items-center justify-center gap-1.5" data-note-id="${safeId}">` +
                        `<i class="fas fa-trash text-[11px]"></i><span>Delete</span>` +
                    `</button>` +
                `</div>`
            );

        return (
            `<article class="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-2.5 shadow-xs">` +
                `<div class="flex flex-wrap items-start justify-between gap-2">` +
                    `<div class="min-w-0 flex-1 space-y-1">` +
                        `<div class="flex flex-wrap items-center gap-1.5">` +
                            `<span class="inline-flex items-center px-2 py-0.5 rounded-md bg-slate-100 dark:bg-slate-800 text-[10px] font-bold uppercase tracking-wide text-slate-600 dark:text-slate-300">${safeCategory}</span>` +
                            `<span class="text-[11px] text-slate-400 dark:text-slate-500">${safeUpdated}</span>` +
                            authorHtml +
                        `</div>` +
                        `<h4 class="font-bold text-sm text-slate-900 dark:text-white break-words">${safeTitle}</h4>` +
                    `</div>` +
                    buttonsHtml +
                `</div>` +
                `<p class="text-xs sm:text-sm text-slate-700 dark:text-slate-200 whitespace-pre-wrap break-words leading-relaxed">${safeContent}</p>` +
                `<div class="text-[10px] font-mono text-slate-400 dark:text-slate-500 break-all">note_id: ${safeId}</div>` +
            `</article>`
        );
    }).join("");

    listEl.innerHTML = cards;
}

// ============================================================
// EVENT WIRING
// ============================================================
function bindEvents() {
    els["btn-gate-theme"].addEventListener("click", toggleTheme);
    els["btn-diag-theme"].addEventListener("click", toggleTheme);

    els["form-diag-signin"].addEventListener("submit", async (e) => {
        e.preventDefault();
        setStatusBox(els["diag-auth-error"], "");
        els["btn-diag-signin"].disabled = true;
        try {
            await signInProfile("alyssa", els["diag-password"].value);
        } catch (err) {
            setStatusBox(els["diag-auth-error"], formatAuthError(err), true);
        } finally {
            els["btn-diag-signin"].disabled = false;
        }
    });

    els["btn-diag-refresh"].addEventListener("click", loadAllDiagnosticsData);
    els["btn-diag-signout"].addEventListener("click", () => signOutProfile());

    document.querySelectorAll("[data-diag-tab]").forEach(btn => {
        btn.addEventListener("click", () => setActiveTab(btn.dataset.diagTab));
    });

    // Telemetry controls
    els["active-topics-table-body"].addEventListener("click", async (e) => {
        const resolveBtn = e.target.closest(".btn-topic-resolve");
        if (resolveBtn) {
            const topicId = resolveBtn.dataset.topicId;
            if (!topicId) return;
            resolveBtn.disabled = true;
            setStatusBox(els["active-topics-status-box"], "");
            try {
                const nowIso = new Date().toISOString();
                await updateDoc(getSharedActiveTopicDoc(topicId), {
                    status: "resolved",
                    updated_at: nowIso
                });
                const found = state.activeTopics.find(t => t.topic_id === topicId);
                if (found) {
                    found.status = "resolved";
                    found.updated_at = nowIso;
                }
                renderActiveTopicsSection();
                setStatusBox(els["active-topics-status-box"], `Marked "${topicId}" as resolved.`, false);
            } catch (err) {
                setStatusBox(els["active-topics-status-box"], err?.message || "Failed to resolve topic.", true);
            } finally {
                resolveBtn.disabled = false;
            }
            return;
        }

        const delBtn = e.target.closest(".btn-topic-delete");
        if (delBtn) {
            state.confirmDeleteTopicId = delBtn.dataset.topicId || null;
            renderActiveTopicsSection();
            return;
        }

        const cancelBtn = e.target.closest(".btn-topic-cancel-del");
        if (cancelBtn) {
            state.confirmDeleteTopicId = null;
            renderActiveTopicsSection();
            return;
        }

        const confirmBtn = e.target.closest(".btn-topic-confirm-del");
        if (confirmBtn) {
            const topicId = confirmBtn.dataset.topicId;
            if (!topicId) return;
            confirmBtn.disabled = true;
            setStatusBox(els["active-topics-status-box"], "");
            try {
                await deleteDoc(getSharedActiveTopicDoc(topicId));
                state.activeTopics = state.activeTopics.filter(t => t.topic_id !== topicId);
                state.confirmDeleteTopicId = null;
                renderActiveTopicsSection();
                setStatusBox(els["active-topics-status-box"], `Deleted active topic "${topicId}".`, false);
            } catch (err) {
                setStatusBox(els["active-topics-status-box"], err?.message || "Failed to delete topic.", true);
            } finally {
                confirmBtn.disabled = false;
            }
        }
    });

    els["filter-log-profile"].addEventListener("change", renderTelemetryTab);
    els["filter-log-flag"].addEventListener("change", renderTelemetryTab);
    els["filter-log-model"].addEventListener("change", renderTelemetryTab);

    els["telemetry-table-body"].addEventListener("click", (e) => {
        const btn = e.target.closest(".btn-toggle-log-row");
        if (!btn) return;
        const id = btn.dataset.logId;
        if (!id) return;
        if (state.expandedLogIds.has(id)) {
            state.expandedLogIds.delete(id);
        } else {
            state.expandedLogIds.add(id);
        }
        renderTelemetryTab();
    });

    els["btn-open-prune"].addEventListener("click", (e) => {
        e.stopPropagation();
        els["prune-menu"].classList.toggle("hidden");
    });

    document.addEventListener("click", (e) => {
        if (!els["prune-menu"].classList.contains("hidden") && !e.target.closest("#prune-menu") && !e.target.closest("#btn-open-prune")) {
            els["prune-menu"].classList.add("hidden");
        }
    });

    els["btn-prune-keep100"].addEventListener("click", () => pruneToolLogs("keep100"));
    els["btn-prune-older30d"].addEventListener("click", () => pruneToolLogs("older30d"));

    // Patterns controls
    els["patterns-filter-input"].addEventListener("input", renderPatternsTab);
    els["btn-patterns-expand-all"].addEventListener("click", () => {
        els["patterns-list"].querySelectorAll("details.pattern-card").forEach(d => { d.open = true; });
    });
    els["btn-patterns-collapse-all"].addEventListener("click", () => {
        els["patterns-list"].querySelectorAll("details.pattern-card").forEach(d => { d.open = false; });
    });
    els["patterns-list"].addEventListener("click", (e) => {
        const epBtn = e.target.closest(".btn-jump-episode");
        if (!epBtn) return;
        const epId = epBtn.dataset.epId || "";
        if (!epId) return;
        els["episodes-filter-input"].value = epId;
        state.episodesShowAll = false;
        setActiveTab("archive");
        renderEpisodeIndexSection();
        els["episodes-filter-input"].scrollIntoView({ behavior: "smooth", block: "center" });
    });

    // Episode index controls
    els["episodes-filter-input"].addEventListener("input", () => {
        state.episodesShowAll = false;
        renderEpisodeIndexSection();
    });
    els["episodes-thread-filter"].addEventListener("change", () => {
        state.episodesShowAll = false;
        renderEpisodeIndexSection();
    });
    els["episodes-sort"].addEventListener("change", renderEpisodeIndexSection);
    els["btn-episodes-show-all"].addEventListener("click", () => {
        state.episodesShowAll = true;
        renderEpisodeIndexSection();
    });

    // Live Notes Manager controls
    document.querySelectorAll("[data-notes-scope]").forEach(btn => {
        btn.addEventListener("click", () => setNotesScope(btn.dataset.notesScope));
    });
    els["btn-notes-add"].addEventListener("click", () => openNoteForm(null));
    els["btn-notes-cancel"].addEventListener("click", hideNoteForm);
    els["notes-filter-input"].addEventListener("input", renderNotesTab);

    els["form-diag-note"].addEventListener("submit", async (e) => {
        e.preventDefault();
        setStatusBox(els["notes-form-status"], "");
        els["btn-notes-save"].disabled = true;
        try {
            const isEdit = Boolean(state.editingNoteId);
            await saveLiveMemoryNote({
                scope: state.notesScope,
                title: els["diag-note-title"].value,
                category: els["diag-note-category"].value,
                content: els["diag-note-content"].value,
                noteId: isEdit ? state.editingNoteId : "",
                avoidOverwriteOnCreate: !isEdit,
                context: { profileKey: "alyssa" }
            });
            hideNoteForm();
            updateTabCounts();
            renderNotesTab();
        } catch (err) {
            setStatusBox(els["notes-form-status"], err?.message || "Could not save note.", true);
        } finally {
            els["btn-notes-save"].disabled = false;
        }
    });

    els["diag-notes-list"].addEventListener("click", async (e) => {
        const editBtn = e.target.closest(".btn-note-edit");
        if (editBtn) {
            const nid = editBtn.dataset.noteId;
            const list = state.notesScope === "shared" ? getSharedLiveNotes() : getPrivateNotes();
            const found = list.find(n => n.note_id === nid);
            if (found) openNoteForm(found);
            return;
        }

        const delBtn = e.target.closest(".btn-note-delete");
        if (delBtn) {
            state.confirmDeleteNoteId = delBtn.dataset.noteId;
            renderNotesTab();
            return;
        }

        const cancelBtn = e.target.closest(".btn-note-cancel-del");
        if (cancelBtn) {
            state.confirmDeleteNoteId = null;
            renderNotesTab();
            return;
        }

        const confirmBtn = e.target.closest(".btn-note-confirm-del");
        if (confirmBtn) {
            const nid = confirmBtn.dataset.noteId;
            confirmBtn.disabled = true;
            try {
                await deleteLiveMemoryNote({
                    scope: state.notesScope,
                    noteId: nid,
                    reason: "Deleted from Diagnostics Console",
                    context: { profileKey: "alyssa" }
                });
                state.confirmDeleteNoteId = null;
                if (state.editingNoteId === nid) hideNoteForm();
                updateTabCounts();
                renderNotesTab();
            } catch (err) {
                setStatusBox(els["notes-form-status"], err?.message || "Could not delete note.", true);
                els["notes-form-wrap"].classList.remove("hidden");
            } finally {
                confirmBtn.disabled = false;
            }
        }
    });
}

// ============================================================
// BOOTSTRAP & STRICT ALYSSA-ONLY AUTH GUARD
// ============================================================
document.addEventListener("DOMContentLoaded", () => {
    cacheElements();
    initTheme();
    bindEvents();

    onAuthStateChanged(auth, async (user) => {
        if (!user) {
            resetMemoryCache();
            state.logs = [];
            state.activeTopics = [];
            state.confirmDeleteTopicId = null;
            state.patterns = [];
            state.foundations = [];
            els["diag-loading"].classList.add("hidden");
            els["diag-app"].classList.add("hidden");
            els["diag-auth-gate"].classList.remove("hidden");
            return;
        }

        const check = await verifyCurrentUserProfile(user);
        if (!check || !check.ok || check.profileKey !== "alyssa") {
            resetMemoryCache();
            state.logs = [];
            state.activeTopics = [];
            state.confirmDeleteTopicId = null;
            state.patterns = [];
            state.foundations = [];
            els["diag-app"].classList.add("hidden");
            window.location.replace("./index.html");
            return;
        }

        els["diag-loading"].classList.add("hidden");
        els["diag-auth-gate"].classList.add("hidden");
        els["diag-app"].classList.remove("hidden");
        await loadAllDiagnosticsData();
    });
});
