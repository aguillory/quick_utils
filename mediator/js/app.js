// Main Application Controller for AI Mediator

import {
    db,
    auth,
    PROFILES,
    getUserSessionsCol,
    getUserSessionDoc,
    getSessionMessagesCol,
    getSessionMessageDoc,
    getDiagnosticsToolLogDoc,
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
    getSharedLiveNotes,
    getPrivateNotes,
    getActiveTopics,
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
        "live-thinking", "live-thinking-text",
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
            const bodyHtml = renderSafeMarkdown(msg.content || "");
            blocks.push(
                `<div class="flex items-start gap-3">` +
                    `<div class="w-8 h-8 rounded-xl bg-indigo-600/10 dark:bg-indigo-500/20 text-indigo-600 dark:text-indigo-400 flex items-center justify-center shrink-0 mt-1">` +
                        `<i class="fas fa-scale-balanced text-sm"></i>` +
                    `</div>` +
                    `<div class="flex-1 min-w-0 bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 rounded-2xl rounded-tl-sm px-4 py-3.5 shadow-xs">` +
                        `<div class="md-prose text-slate-800 dark:text-slate-100">${bodyHtml}</div>` +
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

function showLiveThinking(statusText = "Thinking...") {
    els["live-thinking"].classList.remove("hidden");
    els["live-thinking-text"].textContent = statusText || "Thinking...";
    els["chat-scroll"].scrollTop = els["chat-scroll"].scrollHeight;
}

function hideLiveThinking() {
    els["live-thinking"].classList.add("hidden");
}

async function writeTurnTelemetryLog({
    profileKey,
    sessionId,
    telemetry,
    fallbackModel,
    turnStartMs,
    status,
    errorMessage = ""
}) {
    if (!profileKey) return;
    try {
        const logId = createClientId("log");
        const safeCalls = Array.isArray(telemetry?.tool_calls)
            ? telemetry.tool_calls.slice(0, 50).map(tc => ({
                name: String(tc?.name || "unknown").slice(0, 80),
                target_id_or_scope: String(tc?.target_id_or_scope || "unknown").slice(0, 120),
                duration_ms: Math.max(0, Math.round(Number(tc?.duration_ms) || 0)),
                ok: Boolean(tc?.ok)
            }))
            : [];
        const callCount = safeCalls.length;
        const latencyMs = Number.isFinite(Number(telemetry?.total_latency_ms))
            ? Math.max(0, Math.min(600000, Math.round(Number(telemetry.total_latency_ms))))
            : Math.max(0, Math.min(600000, Math.round(Date.now() - (turnStartMs || Date.now()))));
        const inTokens = Number.isFinite(Number(telemetry?.input_tokens))
            ? Math.max(0, Math.min(50000000, Math.round(Number(telemetry.input_tokens))))
            : 0;
        const outTokens = Number.isFinite(Number(telemetry?.output_tokens))
            ? Math.max(0, Math.min(50000000, Math.round(Number(telemetry.output_tokens))))
            : 0;

        const payload = {
            timestamp: new Date().toISOString(),
            profile_key: profileKey,
            session_id: String(sessionId || "").slice(0, 160),
            model_used: String(telemetry?.model_used || fallbackModel || DEFAULT_GEMINI_MODEL).slice(0, 120),
            fallback_used: Boolean(telemetry?.fallback_used),
            tool_call_count: callCount,
            tool_calls: safeCalls,
            excessive_tools: callCount >= 4,
            input_tokens: inTokens,
            output_tokens: outTokens,
            total_latency_ms: latencyMs,
            status: status === "error" ? "error" : "ok"
        };

        if (payload.status === "error" && errorMessage) {
            payload.error_message = String(errorMessage).replace(/\s+/g, " ").trim().slice(0, 500);
        }

        await setDoc(getDiagnosticsToolLogDoc(logId), payload);
    } catch (logErr) {
        console.warn("Telemetry log skipped:", logErr?.message || logErr);
    }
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
    const turnStartMs = nowMs;
    const configuredModel = state.apiSecrets.defaultModel || DEFAULT_GEMINI_MODEL;
    let sessionId = state.activeSessionId;
    let isBrandNewSession = false;
    let turnTelemetry = null;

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
        showLiveThinking("Thinking...");

        const memSummary = getMemorySummary();
        const systemInstruction = buildMediatorSystemPrompt({
            profileKey: state.profileKey,
            coreDossierData: getCoreDossierData(),
            privateContextIndex: getPrivateContextSummary(),
            sharedLiveNotes: getSharedLiveNotes(),
            privateNotes: getPrivateNotes(),
            activeTopics: getActiveTopics(8),
            availablePatternIds: memSummary.patternIds,
            episodeCount: memSummary.episodeCount
        });

        const result = await runMediatorTurn({
            apiKey,
            preferredModel: configuredModel,
            systemInstruction,
            priorMessages: priorHistory,
            userText,
            tools: MEDIATOR_TOOLS,
            executeTool: (name, args) => executeMediatorTool(name, args, { profileKey: state.profileKey })
        });
        turnTelemetry = result.telemetry || null;

        const replyMs = Date.now();
        const replyIso = new Date(replyMs).toISOString();
        const replyMsgId = createClientId("msg");

        const assistantDoc = {
            role: "assistant",
            content: result.text,
            ownerUid: state.currentUser.uid,
            createdAtMs: replyMs,
            createdAtIso: replyIso,
            modelUsed: result.modelUsed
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

        void writeTurnTelemetryLog({
            profileKey: state.profileKey,
            sessionId,
            telemetry: turnTelemetry,
            fallbackModel: configuredModel,
            turnStartMs,
            status: "ok"
        });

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
        void writeTurnTelemetryLog({
            profileKey: state.profileKey,
            sessionId: sessionId || "",
            telemetry: turnTelemetry || err?.telemetry || null,
            fallbackModel: configuredModel,
            turnStartMs,
            status: "error",
            errorMessage: err?.message || "Request failed"
        });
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

    const [secrets] = await Promise.all([
        loadApiSecrets(),
        loadInitialSharedMemory(profileKey),
        loadSessionsList()
    ]);

    state.apiSecrets = secrets;
    els["model-status-text"].textContent = secrets.defaultModel || DEFAULT_GEMINI_MODEL;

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
