// braindump.js
// Unified Gemini AI Studio Brain Dump & Task Omnibox,
// Unified Staging Review, and Full-Power Bulk Triage Management.

import { state, ALL_USERS } from './state.js';
import * as api from './api.js';
import { showToast } from './toast.js';
import { renderTodoTasks, normalizeTask, classifyTaskOwnership, expandCategoryOnReactivation } from './todos.js';
import { renderRollingSchedule, isDailyRoutine, completeRoutineForDate, isRoutineCompletedOnDate, normalizeChoreTitle, findMatchingRoutineForChore, getRoutineCompletionForDate, routineAppliesToDate } from './routines.js';
import { rebuildCompletedToday, renderDoneTodayFeed, updateLeaderboardUI } from './leaderboard.js';
import { saveCloudPreference } from './preferences.js';
import {
    getLocalTodayKey, renderCategoryCombobox, registerCustomCategory,
    toMillisSafe, isCompletedTodoExpired, getEligibleTaskCategories,
    isCategoryVisibleForTasks, getNiptoOnlyLowerSet, isInternalLockedCategory
} from './utils.js';

function escapeHtml(str) {
    if (!str) return '';
    return String(str)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

// ==========================================
// 1. GEMINI AI PARSER & MULTI-MODEL FALLBACK
// ==========================================
export const DEFAULT_GEMINI_MODEL = 'gemini-4-hydrogen';
const GEMINI_LOG_MAX_CHARS = 40000;
const pendingGeminiLogWrites = new Map();
let isApplyingStaging = false;

function truncateLogStr(val, maxLen = GEMINI_LOG_MAX_CHARS) {
    if (val === null || val === undefined) return '';
    const str = String(val);
    if (str.length <= maxLen) return str;
    return str.slice(0, maxLen) + `\n... [truncated ${str.length - maxLen} chars]`;
}

function getCurrentActorContext() {
    const isTogether = Boolean(state.isTogetherMode);
    if (!isTogether && Array.isArray(state.activeUsers) && state.activeUsers.length === 1) {
        const uid = state.activeUsers[0];
        const u = ALL_USERS.find(user => user.uid === uid);
        if (u) {
            return { actorUid: u.uid, actorName: u.name, isTogetherMode: false, activeUserObj: u };
        }
    }
    const uid = (Array.isArray(state.activeUsers) && state.activeUsers[0]) ? state.activeUsers[0] : '';
    const fallbackName = ALL_USERS.find(u => u.uid === uid)?.name || 'Unknown';
    return {
        actorUid: uid,
        actorName: isTogether ? 'Anyone (Together Mode)' : fallbackName,
        isTogetherMode: isTogether,
        activeUserObj: null
    };
}

function writeGeminiLogNonBlocking(logData) {
    try {
        if (typeof window === 'undefined' || typeof window.getNiptoCollection !== 'function') return null;
        const docRef = window.getNiptoCollection('gemini_logs').doc();
        const logDocId = docRef.id;
        const payload = {
            ...logData,
            createdAt: window.firebase?.firestore?.FieldValue?.serverTimestamp
                ? window.firebase.firestore.FieldValue.serverTimestamp()
                : new Date().toISOString()
        };
        const writePromise = docRef.set(payload).catch(e => {
            console.warn("Could not write gemini_logs entry:", e);
        });
        pendingGeminiLogWrites.set(logDocId, writePromise);
        return logDocId;
    } catch (e) {
        console.warn("Could not initialize gemini_logs write:", e);
        return null;
    }
}

function updateGeminiLogNonBlocking(logDocId, patch) {
    if (!logDocId || typeof window === 'undefined' || typeof window.getNiptoCollection !== 'function') return;
    const prior = pendingGeminiLogWrites.get(logDocId) || Promise.resolve();
    prior.then(() => {
        return window.getNiptoCollection('gemini_logs').doc(logDocId).update(patch);
    }).catch(e => {
        console.warn("Could not update gemini_logs entry:", e);
    }).finally(() => {
        pendingGeminiLogWrites.delete(logDocId);
    });
}

const BRAINDUMP_UNIFIED_INSTRUCTION = `You are an expert AI task manager for a household chore system.
You are given CURRENT_LOGGED_IN_USER, AVAILABLE_USERS, USER_GROUPS, AVAILABLE_CATEGORIES, a JSON array of CURRENT_TASKS (containing open "todo" items, "routine" items, and repeatable "nipto_chore" catalog items), and an unstructured natural language BRAIN DUMP / RAMBLE from the user.
Analyze every mentioned item in the ramble against CURRENT_TASKS and output a JSON array of operations:
[
  {
    "action": "create" | "quick_complete" | "update" | "complete" | "delete" | "create_category",
    "id": "matched_task_id_if_updating_completing_or_deleting (null for create, quick_complete, or create_category)",
    "type": "todo" | "routine" | "project" | "nipto_chore",
    "title": "Task title (or new category name when action is create_category)",
    "description": "Any extra notes, context, or instructions mentioned (empty string if none; null on update if unchanged)",
    "subtasks": [{"name": "Subtask step 1", "points": 5}, {"name": "Subtask step 2", "points": 10}],
    "assignees": ["One or more names from AVAILABLE_USERS (e.g. [\"DJ\", \"Ayden\"]), [] for Anyone, or null on update/complete if not specified"],
    "category": "Any category from AVAILABLE_CATEGORIES, 'Quick Add' when action is quick_complete, OR a new concise Title-Case category name when the user asks to create/use a new category",
    "points": "Multiple of 5 from 5 to 100 (or null on update/complete when the user did NOT mention a point amount)",
    "priority": "high" | "medium" | "low",
    "frictionTag": "" | "quick" | "low_brain" | "deep_focus",
    "schedule": {"type": "daily"|"weekly", "daysOfWeek": [0,1,2,3,4,5,6], "timeOfDay": "Morning"|"Afternoon"|"Evening"|"Anytime", "points": 5},
    "linkedNiptoTask": "matched nipto_chore id from CURRENT_TASKS if type is 'routine' and a matching repeatable nipto_chore exists (null if none or not a routine; null on update if unchanged)",
    "reason": "Short summary of why this action was proposed (e.g. 'New To-Do with 3 steps', 'Quick task - create & award 15 pts', 'Matched Nipto chore (override 15 pts)', 'New custom category', 'Increased points to 10', 'Marked completed')"
  }
]

Action Rules:
- Group Aliases & Multi-Assignee Rules:
  - "the boys" / "boys" -> ["DJ", "Ayden"]
  - "the adults" / "adults" -> ["Alyssa", "Kenny", "Carrina", "Devyn"]
  - Always emit "assignees" as a JSON array of canonical user names from AVAILABLE_USERS (never put "Anyone" inside the array — use [] for Anyone).
  - Support combining pronouns, individuals, and groups (e.g. "me and Devyn" -> [CURRENT_LOGGED_IN_USER, "Devyn"]; "Alyssa and the boys" -> ["Alyssa", "DJ", "Ayden"]).
- First-Person Pronoun Resolution:
  - When CURRENT_LOGGED_IN_USER is a specific user (not "Anyone (Together Mode)"), first-person pronouns ("I", "me", "my", "myself", "I did...", "I finished...", "I need to...", "assign to me", "give me...") map to [CURRENT_LOGGED_IN_USER].
  - When CURRENT_LOGGED_IN_USER is "Anyone (Together Mode)", first-person pronouns map to [].
  - On "create", if no person, group, or first-person pronoun is mentioned, default "assignees" to [].
- Category Creation & Assignment:
  - When the user asks to create a category AND create or move tasks into it, set "category": "<NewCategory>" directly on those "create" or "update" task operations — do NOT emit a dummy task named "Create category <NewCategory>".
  - When the user asks ONLY to create a category with no tasks mentioned, emit {"action": "create_category", "id": null, "type": "todo", "title": "<NewCategory>", "category": "<NewCategory>", "assignees": [], "reason": "New custom category"}.
  - Otherwise choose the best category from AVAILABLE_CATEGORIES (except "quick_complete", which always uses "Quick Add").
- Matching Completed Items ("complete" vs. "quick_complete"):
  - Whenever the user reports something they or someone else ALREADY DID / COMPLETED (e.g. "I unloaded the dishwasher", "DJ mowed the lawn for 20 pts", "the boys cleaned the garage for 20 points", "I cleaned out the fridge for 15 points"):
    1. FIRST check CURRENT_TASKS for a matching open "todo", "routine", OR repeatable "nipto_chore" (accounting for past vs. present tense and articles, e.g. "unloaded the dishwasher" -> "Unload dishwasher", "mowed the grass" -> "Mow lawn").
    2. Precedence if multiple items share a similar name: open "todo" first, "routine" second, "nipto_chore" third.
    3. If a match exists (and the user did NOT explicitly say "quick task" / "quick add"), emit "action": "complete" with the matched item's exact "id" and "type".
    4. For "points" on "complete": if the user explicitly mentioned a point amount in the brain dump (even if different from CURRENT_TASKS), ALWAYS output the user's brain dump amount (multiple of 5 from 5 to 100). If the user did NOT mention a point amount for that item, set "points": null so the existing item's points are preserved.
    5. ONLY if NO matching "todo", "routine", or "nipto_chore" exists in CURRENT_TASKS (or the user explicitly asks to log a quick task / quick add), emit "action": "quick_complete" with "id": null, "type": "todo", "category": "Quick Add", "subtasks": [], "points" set to the requested multiple of 5 (default 5 if unspecified), and "assignees" set to the person(s) who did it.
  - Shared vs. per-person points for completions:
    - If multiple people did ONE task together for a shared total (e.g. "the boys cleaned the garage for 20 points"), emit ONE operation with "assignees": ["DJ", "Ayden"] and "points": 20 (points split across doers).
    - If the user says people "each" did something or "each get X points" (e.g. "the boys each get 10 pts for cleaning their rooms"), emit a separate operation per person so each receives the full X points.
- Nipto Catalog Chore Guard ("nipto_chore"):
  - Items with "type": "nipto_chore" are repeatable catalog chores from Nipto. ONLY match them with "action": "complete" when someone already completed that chore.
  - You MAY reference a "nipto_chore" item's exact "id" in the "linkedNiptoTask" field when creating or updating a "routine".
  - NEVER emit "update" or "delete" for a "nipto_chore". If someone asks to assign or schedule a future chore, emit "action": "create" with "type": "todo".
- "create": Brand new open items not matching any existing open todo/routine.
  - subtasks: If the task/project has multiple steps, components, or instructions, output an array of objects {"name": "...", "points": 5..100 step 5} (default points: 5 per subtask). When subtasks is non-empty, set parent points = 0 (points are awarded per subtask).
  - type: "routine" for recurring/scheduled chores (e.g. daily animal feedings, weekly trash), "project" for big ideas/someday items, "todo" for actionable one-off tasks (default).
  - For daily routines (every day, animal feeding/watering), set schedule.type = "daily" and daysOfWeek = [0,1,2,3,4,5,6]. Only set schedule.type = "weekly" when specific days of the week (1 to 6 days) are explicitly requested.
  - Routine linkedNiptoTask: Whenever creating a "routine", check "nipto_chore" items in CURRENT_TASKS for a matching repeatable chore (ignoring parenthetical qualifiers like "(Weekdays)" or "(Devyn)"). Set "linkedNiptoTask" to that chore's exact "id" (or null if none matches). If the user did NOT explicitly specify points when creating the routine and a linked chore matches, use the linked chore's "points".
  - points: Must ALWAYS be a multiple of 5 from 5 to 100 (5, 10, 15, ..., 100). Default to 5 if not specified; set parent points to 0 ONLY when subtasks is non-empty.
  - priority: Default to "low" when type is "project" unless the user explicitly asks for medium/high urgency; otherwise default to "medium".
  - frictionTag: "" (standard), "quick" (<5m), "low_brain", or "deep_focus".
- "update": The user wants to modify fields on an existing open todo/routine/project (e.g. change category, change points, add subtasks, move to projects, edit title, set priority, or change schedule). Match its exact id in CURRENT_TASKS.
  - When updating a "routine", check "nipto_chore" items in CURRENT_TASKS for a matching repeatable chore (ignoring parenthetical qualifiers like "(Weekdays)" or "(Devyn)") and set "linkedNiptoTask" to its exact "id" if the user asked to link/match it (or null if unchanged).
  - On "update", set "assignees": null unless the user explicitly asked to assign or reassign the task.
  - On "update", set "points": null unless the user explicitly mentioned a new point amount.
  - On "update", set "subtasks": null unless the user explicitly asked to add, edit, or replace subtasks.
- "delete": The user explicitly asked to delete or remove an existing todo/routine/project. Match its exact id.
Output pure JSON array only.`;

// Queries the Google AI Studio API for all eligible text generation models, ranked best-first
export async function discoverEligibleGeminiModels(apiKey) {
    const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models?key=${apiKey}`);
    if (!res.ok) {
        const errBody = await res.json().catch(() => ({}));
        throw new Error(errBody.error?.message || `HTTP ${res.status}`);
    }
    const data = await res.json();
    const models = data.models || [];

    const eligible = models.filter(m => {
        const id = (m.name || '').replace(/^models\//, '').toLowerCase();
        const supportsGen = Array.isArray(m.supportedGenerationMethods) && m.supportedGenerationMethods.includes('generateContent');
        const isExcluded = /(tts|image|imagen|veo|embed|aqa|audio|robotics|computer-use|learnlm|genie|transcribe|omni|nano-banana)/i.test(id);
        const isGemini = id.startsWith('gemini-');
        return supportsGen && isGemini && !isExcluded;
    }).map(m => (m.name || '').replace(/^models\//, ''));

    if (eligible.length === 0) {
        return [DEFAULT_GEMINI_MODEL];
    }

    eligible.sort((a, b) => {
        const al = a.toLowerCase();
        const bl = b.toLowerCase();
        if (al === DEFAULT_GEMINI_MODEL) return -1;
        if (bl === DEFAULT_GEMINI_MODEL) return 1;

        const aIsHydrogen = al.includes('hydrogen') ? 1 : 0;
        const bIsHydrogen = bl.includes('hydrogen') ? 1 : 0;
        if (aIsHydrogen !== bIsHydrogen) return bIsHydrogen - aIsHydrogen;

        const aIsG4 = al.includes('gemini-4') ? 1 : 0;
        const bIsG4 = bl.includes('gemini-4') ? 1 : 0;
        if (aIsG4 !== bIsG4) return bIsG4 - aIsG4;

        const aIsFlash = al.includes('flash') ? 1 : 0;
        const bIsFlash = bl.includes('flash') ? 1 : 0;
        if (aIsFlash !== bIsFlash) return bIsFlash - aIsFlash;

        const parseVer = (str) => {
            const match = str.match(/gemini-(\d+(?:\.\d+)?)/i);
            return match ? parseFloat(match[1]) : 0;
        };
        const verA = parseVer(a);
        const verB = parseVer(b);
        if (verA !== verB) return verB - verA;

        const isStandardA = al.endsWith('-flash') ? 1 : 0;
        const isStandardB = bl.endsWith('-flash') ? 1 : 0;
        return isStandardB - isStandardA;
    });

    return Array.from(new Set(eligible));
}

export async function discoverActiveGeminiFlashModel(apiKey) {
    const list = await discoverEligibleGeminiModels(apiKey);
    return list[0] || DEFAULT_GEMINI_MODEL;
}

async function callGeminiGenerateSingle(apiKey, model, text, customInstruction = null, customGenConfig = null) {
    const cleanModel = (model || DEFAULT_GEMINI_MODEL).replace(/^models\//, '');
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${cleanModel}:generateContent?key=${apiKey}`;
    const body = {
        contents: [
            {
                parts: [{ text: text }]
            }
        ],
        generationConfig: customGenConfig || {
            responseMimeType: "application/json"
        }
    };

    if (customInstruction) {
        body.systemInstruction = {
            parts: [{ text: customInstruction }]
        };
    }

    const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body)
    });

    if (!res.ok) {
        const errBody = await res.json().catch(() => ({}));
        const errMsg = errBody.error?.message || `HTTP ${res.status}`;
        const err = new Error(errMsg);
        err.status = res.status;
        err.code = errBody.error?.code;
        err.statusText = errBody.error?.status;
        throw err;
    }

    return await res.json();
}

// Calls Gemini with automatic fallback across eligible models on 404, 400, 429 (quota), or 503
export async function callGeminiWithFallback(
    apiKey,
    preferredModel,
    promptText,
    customInstruction = null,
    customGenConfig = null,
    onStatusUpdate = null,
    auditMeta = {}
) {
    let primary = (preferredModel || DEFAULT_GEMINI_MODEL).trim().replace(/^models\//, '');
    if (!primary) {
        primary = DEFAULT_GEMINI_MODEL;
    }

    const startedMs = Date.now();
    const actor = getCurrentActorContext();
    const fallbackAttempts = [];
    const baseLog = {
        createdAtIso: new Date().toISOString(),
        source: auditMeta?.source || 'unknown',
        actorUid: actor.actorUid,
        actorName: actor.actorName,
        isTogetherMode: actor.isTogetherMode,
        requestedModel: primary,
        userInput: truncateLogStr(auditMeta?.userInput || '', 10000),
        systemInstructionSent: truncateLogStr(customInstruction || ''),
        fullPromptSent: truncateLogStr(promptText || '')
    };

    try {
        const data = await callGeminiGenerateSingle(apiKey, primary, promptText, customInstruction, customGenConfig);
        const rawResponseText = data?.candidates?.[0]?.content?.parts?.[0]?.text || JSON.stringify(data || '');
        const logDocId = writeGeminiLogNonBlocking({
            ...baseLog,
            modelUsed: primary,
            fallbackAttempts,
            rawResponseText: truncateLogStr(rawResponseText),
            status: 'success',
            errorMessage: '',
            httpStatus: 200,
            durationMs: Date.now() - startedMs
        });
        return { data, modelUsed: primary, logDocId };
    } catch (firstErr) {
        fallbackAttempts.push({
            model: primary,
            errorMessage: firstErr.message || String(firstErr),
            httpStatus: firstErr.status || null
        });

        const isRecoverable =
            firstErr.status === 404 ||
            firstErr.status === 429 ||
            firstErr.status === 503 ||
            firstErr.status === 400 ||
            /no longer available|not found|deprecated|quota|rate limit|resource_exhausted|overloaded/i.test(firstErr.message || '') ||
            /RESOURCE_EXHAUSTED/i.test(firstErr.statusText || '');

        if (!isRecoverable) {
            writeGeminiLogNonBlocking({
                ...baseLog,
                modelUsed: primary,
                fallbackAttempts,
                rawResponseText: '',
                status: 'error',
                errorMessage: firstErr.message || String(firstErr),
                httpStatus: firstErr.status || null,
                durationMs: Date.now() - startedMs
            });
            throw firstErr;
        }

        console.warn(`Primary Gemini model "${primary}" failed (${firstErr.message}). Discovering eligible fallback models...`);
        if (onStatusUpdate) {
            onStatusUpdate(`Primary model (${primary}) unavailable or quota reached. Trying eligible fallback model...`);
        }

        let fallbackQueue = [];
        try {
            const candidates = await discoverEligibleGeminiModels(apiKey);
            fallbackQueue = candidates.filter(m => m !== primary);
        } catch (discErr) {
            fallbackAttempts.push({
                model: 'models_discovery',
                errorMessage: discErr.message || String(discErr),
                httpStatus: discErr.status || null
            });
        }

        let lastErr = firstErr;
        for (const candidateModel of fallbackQueue) {
            try {
                if (onStatusUpdate) {
                    onStatusUpdate(`Retrying with ${candidateModel}...`);
                }
                const data = await callGeminiGenerateSingle(apiKey, candidateModel, promptText, customInstruction, customGenConfig);

                // If primary was 404/deprecated, persist the valid model
                if (firstErr.status === 404 || /not found|no longer available|deprecated/i.test(firstErr.message || '')) {
                    api.saveIntegrationsConfigToFirestore({ geminiModel: candidateModel }).catch(() => {});
                }
                const rawResponseText = data?.candidates?.[0]?.content?.parts?.[0]?.text || JSON.stringify(data || '');
                const logDocId = writeGeminiLogNonBlocking({
                    ...baseLog,
                    modelUsed: candidateModel,
                    fallbackAttempts,
                    rawResponseText: truncateLogStr(rawResponseText),
                    status: 'success',
                    errorMessage: '',
                    httpStatus: 200,
                    durationMs: Date.now() - startedMs
                });
                return { data, modelUsed: candidateModel, logDocId };
            } catch (candErr) {
                fallbackAttempts.push({
                    model: candidateModel,
                    errorMessage: candErr.message || String(candErr),
                    httpStatus: candErr.status || null
                });
                lastErr = candErr;
            }
        }

        writeGeminiLogNonBlocking({
            ...baseLog,
            modelUsed: primary,
            fallbackAttempts,
            rawResponseText: '',
            status: 'error',
            errorMessage: lastErr.message || String(lastErr),
            httpStatus: lastErr.status || null,
            durationMs: Date.now() - startedMs
        });
        throw lastErr;
    }
}

// ==========================================
// 2. UNIFIED BRAIN DUMP OMNIBOX PARSER
// ==========================================
export function refreshBrainDumpUser() {
    const el = document.getElementById('brainDumpActiveUser');
    if (!el) return;
    const actor = getCurrentActorContext();
    if (actor.activeUserObj) {
        el.textContent = actor.activeUserObj.name;
        el.style.color = actor.activeUserObj.color || 'var(--primary)';
    } else if (state.isTogetherMode) {
        el.textContent = 'Anyone (Together Mode)';
        el.style.color = 'var(--text-muted)';
    } else {
        el.textContent = actor.actorName || 'Anyone';
        el.style.color = 'var(--primary)';
    }
}

export function insertBrainDumpHint(snippet) {
    const input = document.getElementById('brainDumpInput');
    if (!input) return;
    const val = input.value || '';
    const start = typeof input.selectionStart === 'number' ? input.selectionStart : val.length;
    const end = typeof input.selectionEnd === 'number' ? input.selectionEnd : val.length;
    const before = val.slice(0, start);
    const after = val.slice(end);
    const needsLeadingSpace = before.length > 0 && !/[\s\n]$/.test(before);
    const insertText = (needsLeadingSpace ? ' ' : '') + snippet;
    input.value = before + insertText + after;
    const nextPos = before.length + insertText.length;
    input.focus();
    if (typeof input.setSelectionRange === 'function') {
        input.setSelectionRange(nextPos, nextPos);
    }
}

const QUICK_ADD_CATEGORY = '\u26A1 Quick Add';
const USER_GROUP_ALIASES = {
    boys: ['DJ', 'Ayden'],
    adults: ['Alyssa', 'Kenny', 'Carrina', 'Devyn']
};

function expandUserGroupMembers(groupKey) {
    const rawMembers = USER_GROUP_ALIASES[groupKey] || [];
    const resolved = [];
    const seen = new Set();
    for (const memberName of rawMembers) {
        const matched = ALL_USERS.find(u => u.name && u.name.toLowerCase() === memberName.toLowerCase());
        const canonical = matched ? matched.name : memberName;
        const lower = canonical.toLowerCase();
        if (!seen.has(lower)) {
            seen.add(lower);
            resolved.push(canonical);
        }
    }
    return resolved;
}

function normalizeStagingAssignees(rawAssignees, selfUserName) {
    if (rawAssignees === null || rawAssignees === undefined) return null;

    const rawList = Array.isArray(rawAssignees) ? rawAssignees : [rawAssignees];
    const resolved = [];
    const seen = new Set();

    const pushUnique = (name) => {
        if (!name) return;
        const clean = String(name).trim();
        if (!clean) return;
        const lower = clean.toLowerCase();
        if (lower === 'anyone') return;
        if (!seen.has(lower)) {
            seen.add(lower);
            resolved.push(clean);
        }
    };

    for (const entry of rawList) {
        if (entry === null || entry === undefined) continue;
        const str = String(entry).trim();
        if (!str) continue;

        const parts = str
            .split(/\s*(?:,|&|\/|\band\b)\s*/i)
            .map(p => p.trim())
            .filter(Boolean);

        for (const token of parts) {
            const lower = token.toLowerCase();
            if (['the boys', 'boys', 'the kids', 'kids'].includes(lower)) {
                expandUserGroupMembers('boys').forEach(pushUnique);
            } else if (['the adults', 'adults', 'grownups', 'grown-ups', 'parents'].includes(lower)) {
                expandUserGroupMembers('adults').forEach(pushUnique);
            } else if (['i', 'me', 'my', 'myself', 'current_user', 'current user'].includes(lower)) {
                if (selfUserName && selfUserName !== 'Anyone') {
                    pushUnique(selfUserName);
                }
            } else if (['anyone', 'everyone', 'unassigned', 'all', 'the family', 'family'].includes(lower)) {
                continue;
            } else {
                const matchedUser = ALL_USERS.find(u =>
                    (u.name && u.name.toLowerCase() === lower) || u.uid === token
                );
                if (matchedUser) {
                    pushUnique(matchedUser.name);
                }
            }
        }
    }

    return resolved;
}

function resolveStagingAssigneeUids(item) {
    const names = Array.isArray(item?.assignees) ? item.assignees : [];
    const uids = [];
    const seen = new Set();
    for (const name of names) {
        const clean = String(name || '').trim();
        if (!clean || clean.toLowerCase() === 'anyone') continue;
        const matched = ALL_USERS.find(u =>
            (u.name && u.name.toLowerCase() === clean.toLowerCase()) || u.uid === clean
        );
        if (matched && !seen.has(matched.uid)) {
            seen.add(matched.uid);
            uids.push(matched.uid);
        }
    }
    return uids;
}

function formatStagingAssigneesSummary(item) {
    if (item?.keepExistingAssignees) {
        return item.existingAssigneesLabel || 'Keep Current';
    }
    if (Array.isArray(item?.assignees) && item.assignees.length > 0) {
        return item.assignees.join(', ');
    }
    return 'Anyone';
}

const VERB_IRREGULAR_MAP = {
    took: 'take',
    swept: 'sweep',
    fed: 'feed',
    made: 'make',
    did: 'do',
    ran: 'run',
    put: 'put',
    cleaned: 'clean',
    vacuumed: 'vacuum',
    mowed: 'mow',
    washed: 'wash',
    folded: 'fold',
    unloaded: 'unload',
    loaded: 'load',
    watered: 'water',
    dusted: 'dust',
    wiped: 'wipe',
    mopped: 'mop',
    emptied: 'empty',
    tidied: 'tidy',
    carried: 'carry',
    organized: 'organize',
    scrubbed: 'scrub',
    raked: 'rake',
    trashed: 'trash',
    baked: 'bake'
};
const VERB_CANONICAL_SET = new Set(Object.values(VERB_IRREGULAR_MAP));
const MATCH_STOP_WORDS = new Set(['the', 'a', 'an']);

function canonicalizeChoreMatchKey(str) {
    const cleaned = String(str || '')
        .toLowerCase()
        .replace(/[\u2018\u2019]/g, "'")
        .replace(/[^a-z0-9\s]/g, ' ')
        .trim();
    if (!cleaned) return '';
    const tokens = cleaned
        .split(/\s+/)
        .filter(t => t && !MATCH_STOP_WORDS.has(t))
        .map(w => {
            if (Object.prototype.hasOwnProperty.call(VERB_IRREGULAR_MAP, w)) {
                return VERB_IRREGULAR_MAP[w];
            }
            if (VERB_CANONICAL_SET.has(w)) {
                return w;
            }
            if (w.length > 4 && w.endsWith('ied')) {
                return w.slice(0, -3) + 'y';
            }
            const doubledEdMatch = w.match(/^(.+)(pp|bb|nn|mm|gg|dd|tt)ed$/);
            if (doubledEdMatch) {
                return doubledEdMatch[1] + doubledEdMatch[2][0];
            }
            if (w.length >= 5 && w.endsWith('ed')) {
                return w.slice(0, -2);
            }
            if (w.length >= 4 && w.endsWith('e')) {
                return w.slice(0, -1);
            }
            return w;
        });
    return tokens.join(' ');
}

function findExistingItemForCompletion(rawTitle, activeTodos = [], activeRoutines = [], niptoChores = []) {
    const normTitle = normalizeChoreTitle(rawTitle);
    const canonKey = canonicalizeChoreMatchKey(rawTitle);
    if (!normTitle && !canonKey) return null;

    const pools = [activeTodos, activeRoutines, niptoChores];
    if (normTitle) {
        for (const pool of pools) {
            const exact = pool.find(t => normalizeChoreTitle(t.title) === normTitle);
            if (exact) return exact;
        }
    }
    if (canonKey) {
        for (const pool of pools) {
            const fuzzy = pool.find(t => canonicalizeChoreMatchKey(t.title) === canonKey);
            if (fuzzy) return fuzzy;
        }
    }
    return null;
}

function getEligibleLinkedNiptoTasks() {
    return (state.tasks || [])
        .filter(t => t && t.uid && !api.isGenericAssignedTask(t))
        .slice()
        .sort((a, b) => {
            const catCmp = String(a.category || 'General').localeCompare(String(b.category || 'General'));
            return catCmp !== 0 ? catCmp : String(a.name || '').localeCompare(String(b.name || ''));
        });
}

function resolveRoutineLinkedNiptoTask(rawLinked, title, existingLinkedUid = null, action = 'create') {
    const eligibleTasks = getEligibleLinkedNiptoTasks();
    if (eligibleTasks.length === 0) return null;

    if (typeof rawLinked === 'string') {
        const cleanRaw = rawLinked.trim();
        if (cleanRaw) {
            const byUid = eligibleTasks.find(t => t.uid === cleanRaw);
            if (byUid) return byUid;
            const normRaw = normalizeChoreTitle(cleanRaw);
            if (normRaw) {
                const byName = eligibleTasks.find(t => normalizeChoreTitle(t.name) === normRaw);
                if (byName) return byName;
            }
        } else if (action === 'update') {
            return null;
        }
    }

    if (action === 'update' && (rawLinked === null || rawLinked === undefined) && existingLinkedUid) {
        const existingMatch = eligibleTasks.find(t => t.uid === existingLinkedUid);
        if (existingMatch) return existingMatch;
    }

    const rawTitle = String(title || '').trim();
    if (!rawTitle) return null;

    const strippedTitle = rawTitle.replace(/\s*\([^)]*\)\s*$/, '').trim();
    const candidates = strippedTitle && strippedTitle !== rawTitle
        ? [rawTitle, strippedTitle]
        : [rawTitle];

    for (const cand of candidates) {
        const normCand = normalizeChoreTitle(cand);
        if (normCand) {
            const exact = eligibleTasks.find(t => normalizeChoreTitle(t.name) === normCand);
            if (exact) return exact;
        }
    }

    for (const cand of candidates) {
        const canonCand = canonicalizeChoreMatchKey(cand);
        if (canonCand) {
            const fuzzy = eligibleTasks.find(t => canonicalizeChoreMatchKey(t.name) === canonCand);
            if (fuzzy) return fuzzy;
        }
    }

    return null;
}

function buildLinkedNiptoTaskOptionsHtml(selectedUid = '') {
    const eligible = getEligibleLinkedNiptoTasks();
    const opts = ['<option value="">-- None (Standalone / Match by Title) --</option>'];
    for (const t of eligible) {
        const cat = escapeHtml(t.category || 'General');
        const name = escapeHtml(t.name || '');
        const pts = Number(t.value) > 0 ? ` (+${Number(t.value)} pts)` : '';
        const sel = selectedUid && t.uid === selectedUid ? ' selected' : '';
        opts.push(`<option value="${escapeHtml(t.uid)}"${sel}>[${cat}] ${name}${pts}</option>`);
    }
    return opts.join('');
}

export async function parseWithGemini() {
    const inputEl = document.getElementById('brainDumpInput');
    const parseBtn = document.getElementById('btnParseGemini');
    const statusEl = document.getElementById('brainDumpStatus');

    const text = inputEl ? inputEl.value.trim() : '';
    if (!text) {
        alert("Please enter or paste your brain dump text first.");
        return;
    }

    const apiKey = (state.integrationsConfig?.geminiApiKey || '').trim();
    if (!apiKey) {
        alert("Gemini API Key is not configured. Please open Settings and enter your API key.");
        if (window.openSettingsModal) window.openSettingsModal();
        return;
    }

    const mapUidsToNames = (uids = []) => {
        if (!Array.isArray(uids) || uids.length === 0) return ['Anyone'];
        const names = uids.map(uid => ALL_USERS.find(u => u.uid === uid)?.name || uid).filter(Boolean);
        return names.length > 0 ? names : ['Anyone'];
    };

    const activeTodos = (state.todoTasksData || []).filter(t => !t.completed).map(t => {
        const norm = normalizeTask(t);
        return {
            id: norm.id,
            title: norm.name,
            type: norm.type,
            category: norm.category || 'Home',
            points: norm.points || 5,
            priority: norm.priority || 'medium',
            assignees: mapUidsToNames(norm.assignees),
            subtasks: Array.isArray(norm.subTasks) ? norm.subTasks.map(st => ({
                id: st.id || null,
                name: st.name || st.text || '',
                points: api.clampStep5Points(st.points, 5),
                completed: Boolean(st.completed)
            })) : [],
            schedule: null,
            description: norm.description || ''
        };
    });

    const activeRoutines = (state.routines || []).map(r => ({
        id: r.uid,
        title: r.name,
        type: 'routine',
        category: r.category || 'Home',
        points: api.getRoutinePoints(r),
        priority: r.priority || 'medium',
        assignees: mapUidsToNames(r.assignees),
        schedule: isDailyRoutine(r) ? 'daily' : 'weekly',
        linkedNiptoTask: r.linkedNiptoTask || null,
        description: ''
    }));

    const niptoChores = (state.tasks || [])
        .filter(t => t && t.uid && t.name && !api.isGenericAssignedTask(t) && !isInternalLockedCategory(t.category || 'General'))
        .map(t => ({
            id: t.uid,
            title: t.name,
            type: 'nipto_chore',
            category: t.category || 'General',
            points: Number(t.value) > 0 ? Number(t.value) : 5,
            priority: 'medium',
            assignees: ['Anyone'],
            schedule: null,
            description: ''
        }));

    const nonNiptoContext = [...activeTodos, ...activeRoutines];
    const tasksContext = [...activeTodos, ...activeRoutines, ...niptoChores];
    const actor = getCurrentActorContext();
    const currentLoggedInUser = actor.activeUserObj ? actor.activeUserObj.name : 'Anyone (Together Mode)';
    const selfUserName = actor.activeUserObj ? actor.activeUserObj.name : 'Anyone';
    const availableUsers = ALL_USERS.map(u => u.name);
    const availableCategories = getEligibleTaskCategories();
    const userGroupsMap = {
        'the boys': expandUserGroupMembers('boys'),
        'the adults': expandUserGroupMembers('adults')
    };

    const configuredModel = (state.integrationsConfig?.geminiModel || DEFAULT_GEMINI_MODEL).trim() || DEFAULT_GEMINI_MODEL;

    if (parseBtn) {
        parseBtn.disabled = true;
        parseBtn.innerHTML = "Thinking (Gemini)...";
    }
    if (statusEl) {
        statusEl.textContent = `Analyzing with ${configuredModel}...`;
        statusEl.style.color = "var(--primary)";
    }

    const payloadText = `CURRENT_LOGGED_IN_USER: ${currentLoggedInUser}
AVAILABLE_USERS: ${JSON.stringify(availableUsers)}
USER_GROUPS: ${JSON.stringify(userGroupsMap)}
AVAILABLE_CATEGORIES: ${JSON.stringify(availableCategories)}

CURRENT_TASKS:
${JSON.stringify(tasksContext, null, 2)}

USER BRAIN DUMP / RAMBLE:
"${text}"`;

    try {
        const { data, modelUsed, logDocId } = await callGeminiWithFallback(
            apiKey,
            configuredModel,
            payloadText,
            BRAINDUMP_UNIFIED_INSTRUCTION,
            { responseMimeType: "application/json" },
            (msg) => {
                if (statusEl) {
                    statusEl.textContent = msg;
                    statusEl.style.color = "var(--warning, #f59e0b)";
                }
            },
            { source: 'brain_dump', userInput: text }
        );

        const candidateText = data.candidates?.[0]?.content?.parts?.[0]?.text;
        if (!candidateText) {
            if (logDocId) {
                updateGeminiLogNonBlocking(logDocId, {
                    status: 'parse_error',
                    parseError: 'Gemini returned empty response.'
                });
            }
            throw new Error("Gemini returned empty response.");
        }

        let cleanedText = candidateText.trim();
        if (cleanedText.startsWith('```')) {
            cleanedText = cleanedText.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim();
        }

        let parsedItems;
        try {
            parsedItems = JSON.parse(cleanedText);
        } catch (parseErr) {
            if (logDocId) {
                updateGeminiLogNonBlocking(logDocId, {
                    status: 'parse_error',
                    parseError: parseErr.message || String(parseErr)
                });
            }
            throw parseErr;
        }

        if (!Array.isArray(parsedItems)) {
            if (parsedItems.items && Array.isArray(parsedItems.items)) parsedItems = parsedItems.items;
            else if (parsedItems.tasks && Array.isArray(parsedItems.tasks)) parsedItems = parsedItems.tasks;
            else if (parsedItems.operations && Array.isArray(parsedItems.operations)) parsedItems = parsedItems.operations;
            else parsedItems = [parsedItems];
        }

        const createCatTitleRe = /^(?:create|add|make|new)\s+(?:a\s+|the\s+)?category(?:\s+called|\s+named)?\s*[:\-]?\s*["']?(.+?)["']?$/i;
        const usedCatsLower = new Set(
            parsedItems
                .filter(it => it && it.action !== 'create_category' && it.category && !createCatTitleRe.test(it.title || ''))
                .map(it => String(it.category).trim().toLowerCase())
        );

        const cleanedOperations = [];
        for (const rawItem of parsedItems) {
            if (!rawItem || typeof rawItem !== 'object') continue;
            const copy = { ...rawItem };
            const dummyMatch = (copy.title || '').trim().match(createCatTitleRe);
            if (dummyMatch && copy.action === 'create') {
                const targetCat = (dummyMatch[1] || copy.category || '').trim();
                if (targetCat && usedCatsLower.has(targetCat.toLowerCase())) {
                    continue;
                }
                if (targetCat) {
                    copy.action = 'create_category';
                    copy.category = targetCat;
                    copy.title = targetCat;
                    copy.reason = copy.reason || 'New custom category';
                }
            }
            cleanedOperations.push(copy);
        }

        const niptoOnlyLower = getNiptoOnlyLowerSet();
        const hiddenCatsLower = new Set(
            (state.categoryConfig?.hiddenCategories || []).map(c => String(c || '').trim().toLowerCase()).filter(Boolean)
        );

        const forceQuickAddOnly = /\bquick\s+(?:task|add|chore)\b/i.test(text);
        const mentionedFiveInText = /\b(?:5|five)\s*(?:pts?|points?)\b/i.test(text);

        state.brainDumpStaging = cleanedOperations.map((item, idx) => {
            const rawAction = String(item.action || '').trim().toLowerCase();
            const isCompletionIntent = rawAction === 'complete' || rawAction === 'quick_complete';

            let current = null;
            let matchedByTitle = false;
            let action = ['create', 'quick_complete', 'update', 'complete', 'delete', 'create_category'].includes(rawAction)
                ? rawAction
                : 'create';

            if (isCompletionIntent) {
                current = item.id ? tasksContext.find(t => t.id === item.id) : null;
                if (!current && !forceQuickAddOnly && item.title) {
                    const matched = findExistingItemForCompletion(item.title, activeTodos, activeRoutines, niptoChores);
                    if (matched) {
                        current = matched;
                        item.id = matched.id;
                        matchedByTitle = true;
                    }
                }
                if (current && !(forceQuickAddOnly && rawAction === 'quick_complete')) {
                    action = 'complete';
                } else {
                    current = null;
                    item.id = null;
                    action = 'quick_complete';
                }
            } else if (rawAction !== 'create_category') {
                const candidateById = item.id ? nonNiptoContext.find(t => t.id === item.id) : null;
                const matchedNiptoById = (!candidateById && item.id) ? niptoChores.find(t => t.id === item.id) : null;
                if (candidateById) {
                    current = candidateById;
                } else if (matchedNiptoById) {
                    item.id = null;
                    if (action === 'update') {
                        action = 'create';
                        item.type = 'todo';
                    }
                }
                if (!current && item.title) {
                    const normTitle = normalizeChoreTitle(item.title);
                    const itemIsRoutine = item.type === 'routine';
                    const matched = normTitle
                        ? nonNiptoContext.find(t => normalizeChoreTitle(t.title) === normTitle && (t.type === 'routine') === itemIsRoutine)
                        : null;
                    if (matched) {
                        current = matched;
                        item.id = matched.id;
                        matchedByTitle = true;
                    }
                }
                if (!['create', 'update', 'delete'].includes(rawAction)) {
                    action = current ? 'update' : 'create';
                }
                if (matchedByTitle && action !== 'delete') {
                    action = 'update';
                }
            }

            const isQuickComplete = action === 'quick_complete';
            const isNiptoChore = !isQuickComplete && Boolean(current && current.type === 'nipto_chore');
            const rawTodo = (!isQuickComplete && !isNiptoChore && item.id) ? (state.todoTasksData || []).find(t => t.id === item.id) : null;
            const rawRoutine = (!isQuickComplete && !isNiptoChore && item.id) ? (state.routines || []).find(r => r.uid === item.id) : null;
            const rawDoc = rawTodo || rawRoutine;

            if (action === 'create_category') {
                const newCatName = (item.category || item.title || '').trim();
                return {
                    stagingId: 'stage_' + Date.now() + '_' + idx,
                    selected: Boolean(newCatName),
                    action: 'create_category',
                    id: null,
                    type: 'todo',
                    title: newCatName || 'New Category',
                    description: '',
                    subtasks: [],
                    assignees: [],
                    keepExistingAssignees: false,
                    existingAssigneeUids: [],
                    existingAssigneesLabel: 'Anyone',
                    category: newCatName || 'Home',
                    isExplicitCategoryCreate: true,
                    points: 0,
                    _prevPoints: 5,
                    pointsOverridden: false,
                    nativePoints: 0,
                    priority: 'medium',
                    priorityTouched: false,
                    frictionTag: '',
                    schedule: null,
                    linkedNiptoTask: null,
                    reason: item.reason || 'New custom category',
                    current: null
                };
            }

            const itemType = isQuickComplete
                ? 'todo'
                : (isNiptoChore
                    ? 'nipto_chore'
                    : (['todo', 'project', 'routine'].includes(item.type)
                        ? item.type
                        : (current ? current.type : (item.targetType === 'routine' ? 'routine' : 'todo'))));

            const existingSubs = (!isQuickComplete && !isNiptoChore && rawTodo && Array.isArray(rawTodo.subTasks))
                ? rawTodo.subTasks
                : ((!isQuickComplete && !isNiptoChore && current && Array.isArray(current.subtasks)) ? current.subtasks : []);

            const normalizeSubItem = (s) => {
                const subName = (typeof s === 'string' ? s : (s?.name || s?.text || '')).trim();
                if (!subName) return null;
                const matchedExisting = existingSubs.find(es =>
                    (s && typeof s === 'object' && s.id && es.id === s.id) ||
                    ((es.name || es.text || '').trim().toLowerCase() === subName.toLowerCase())
                );
                const rawPts = (s && typeof s === 'object' && s.points !== undefined)
                    ? s.points
                    : matchedExisting?.points;
                return {
                    id: (s && typeof s === 'object' && s.id) || matchedExisting?.id || null,
                    name: subName,
                    points: api.clampStep5Points(rawPts, 5)
                };
            };

            let subtasks = [];
            if (!isQuickComplete && !isNiptoChore) {
                if (Array.isArray(item.subtasks) && item.subtasks.length > 0) {
                    subtasks = item.subtasks.map(normalizeSubItem).filter(Boolean);
                } else if (action === 'update' && existingSubs.length > 0) {
                    subtasks = existingSubs.map(normalizeSubItem).filter(Boolean);
                } else if (Array.isArray(item.subtasks)) {
                    subtasks = item.subtasks.map(normalizeSubItem).filter(Boolean);
                } else if (existingSubs.length > 0) {
                    subtasks = existingSubs.map(normalizeSubItem).filter(Boolean);
                }
            }

            // Normalize routine schedule cleanly
            let normalizedSched = null;
            if (!isQuickComplete && !isNiptoChore && itemType === 'routine') {
                const rawSched = item.schedule;
                if (rawSched && typeof rawSched === 'object') {
                    const rawDays = Array.isArray(rawSched.daysOfWeek)
                        ? Array.from(new Set(rawSched.daysOfWeek.map(d => Number(d)).filter(d => !isNaN(d) && d >= 0 && d <= 6)))
                        : [];
                    const isWeekly = rawSched.type === 'weekly' && rawDays.length > 0 && rawDays.length < 7;
                    normalizedSched = {
                        type: isWeekly ? 'weekly' : 'daily',
                        daysOfWeek: isWeekly ? rawDays : [0, 1, 2, 3, 4, 5, 6],
                        timeOfDay: rawSched.timeOfDay || 'Anytime',
                        points: api.clampStep5Points(rawSched.points || item.points, 5)
                    };
                } else if (typeof rawSched === 'string' && rawSched.toLowerCase() === 'weekly') {
                    normalizedSched = { type: 'weekly', daysOfWeek: [1, 3, 5], timeOfDay: 'Anytime', points: api.clampStep5Points(item.points, 5) };
                } else {
                    normalizedSched = { type: 'daily', daysOfWeek: [0, 1, 2, 3, 4, 5, 6], timeOfDay: 'Anytime', points: api.clampStep5Points(item.points, 5) };
                }
            }

            const existingAssigneeUids = (!isNiptoChore && Array.isArray(rawDoc?.assignees))
                ? rawDoc.assignees.map(a => String(a || '').trim()).filter(Boolean)
                : [];
            const existingAssigneesLabel = existingAssigneeUids.length > 0
                ? mapUidsToNames(existingAssigneeUids).join(' & ')
                : 'Anyone';

            const rawAssInput = item.assignees !== undefined ? item.assignees : item.assignee;
            const normAssignees = normalizeStagingAssignees(rawAssInput, selfUserName);
            let finalAssignees = [];
            let keepExistingAssignees = false;

            if (action === 'update') {
                if (normAssignees === null && existingAssigneeUids.length > 0) {
                    keepExistingAssignees = true;
                    finalAssignees = mapUidsToNames(existingAssigneeUids).filter(n => n !== 'Anyone');
                } else {
                    keepExistingAssignees = false;
                    finalAssignees = normAssignees || [];
                }
            } else if (isQuickComplete || action === 'complete') {
                keepExistingAssignees = false;
                if (Array.isArray(normAssignees) && normAssignees.length > 0) {
                    finalAssignees = normAssignees;
                } else if (selfUserName && selfUserName !== 'Anyone') {
                    finalAssignees = [selfUserName];
                } else if (Array.isArray(state.activeUsers) && state.activeUsers.length > 0) {
                    finalAssignees = mapUidsToNames(state.activeUsers).filter(n => n !== 'Anyone');
                } else {
                    finalAssignees = [];
                }
            } else {
                keepExistingAssignees = false;
                finalAssignees = normAssignees || [];
            }

            let catVal = 'Home';
            let isExplicitCategoryCreate = false;
            if (isQuickComplete) {
                catVal = QUICK_ADD_CATEGORY;
                isExplicitCategoryCreate = false;
            } else if (isNiptoChore) {
                catVal = (current && current.category) ? current.category : 'General';
                isExplicitCategoryCreate = false;
            } else {
                const rawProposedCat = (item.category || (current ? current.category : 'Home') || 'Home').trim();
                const proposedLower = rawProposedCat.toLowerCase();
                const escapedCat = rawProposedCat.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
                const userMentionedCat = Boolean(rawProposedCat && new RegExp(`\\b${escapedCat}\\b`, 'i').test(text));
                const isHiddenOrNipto = hiddenCatsLower.has(proposedLower) || niptoOnlyLower.has(proposedLower);
                catVal = rawProposedCat || 'Home';

                if (isInternalLockedCategory(catVal)) {
                    catVal = (current && isCategoryVisibleForTasks(current.category)) ? current.category : 'Home';
                } else if (isHiddenOrNipto && !userMentionedCat && !(current && current.category && current.category.toLowerCase() === proposedLower)) {
                    catVal = (current && isCategoryVisibleForTasks(current.category)) ? current.category : 'Home';
                } else if (userMentionedCat || !availableCategories.some(c => c.toLowerCase() === proposedLower)) {
                    isExplicitCategoryCreate = Boolean(
                        action === 'create' || action === 'update'
                    ) && !availableCategories.some(c => c.toLowerCase() === proposedLower);
                }
            }

            const isRoutineTarget = !isQuickComplete && !isNiptoChore && itemType === 'routine';
            const linkedTaskObj = isRoutineTarget
                ? resolveRoutineLinkedNiptoTask(item.linkedNiptoTask, item.title || (current ? current.title : ''), rawRoutine?.linkedNiptoTask || null, action)
                : null;
            const resolvedLinkedNiptoTask = linkedTaskObj ? linkedTaskObj.uid : null;

            const isContainer = !isQuickComplete && !isNiptoChore && itemType !== 'routine' && subtasks.length > 0;
            const rawPtsNum = (item.points !== null && item.points !== undefined && item.points !== '') ? Number(item.points) : NaN;
            let resolvedPoints = 5;
            let pointsOverridden = false;
            const nativePoints = current ? (Number(current.points) > 0 ? Number(current.points) : 5) : 0;

            if (current && (action === 'complete' || action === 'update')) {
                const isUnmentionedDefaultFive = rawPtsNum === 5 && Number(current.points) !== 5 && !mentionedFiveInText;
                const hasExplicitBrainDumpPts = Number.isFinite(rawPtsNum) && rawPtsNum > 0 && !isUnmentionedDefaultFive;
                if (isNiptoChore) {
                    resolvedPoints = hasExplicitBrainDumpPts ? api.clampStep5Points(rawPtsNum, 5) : nativePoints;
                    pointsOverridden = hasExplicitBrainDumpPts && resolvedPoints !== nativePoints;
                } else if (isContainer) {
                    if (action === 'complete' && hasExplicitBrainDumpPts) {
                        resolvedPoints = api.clampStep5Points(rawPtsNum, 5);
                        pointsOverridden = true;
                    } else {
                        resolvedPoints = 0;
                        pointsOverridden = false;
                    }
                } else {
                    const curPts = api.clampStep5Points(current.points, 5);
                    resolvedPoints = hasExplicitBrainDumpPts ? api.clampStep5Points(rawPtsNum, 5) : curPts;
                    pointsOverridden = hasExplicitBrainDumpPts && resolvedPoints !== curPts;
                }
            } else if (isQuickComplete) {
                resolvedPoints = api.clampStep5Points(item.points, 5);
            } else if (action === 'create' && isRoutineTarget && linkedTaskObj && Number(linkedTaskObj.value) > 0) {
                const linkedPts = api.clampStep5Points(linkedTaskObj.value, 5);
                const isUnmentionedDefaultFive = rawPtsNum === 5 && Number(linkedTaskObj.value) !== 5 && !mentionedFiveInText;
                const hasExplicitPts = Number.isFinite(rawPtsNum) && rawPtsNum > 0 && !isUnmentionedDefaultFive;
                resolvedPoints = hasExplicitPts ? api.clampStep5Points(rawPtsNum, 5) : linkedPts;
                pointsOverridden = hasExplicitPts && resolvedPoints !== linkedPts;
            } else {
                resolvedPoints = isContainer ? 0 : api.clampStep5Points(item.points, 5);
            }

            const defaultPri = itemType === 'project' ? 'low' : 'medium';
            const resolvedPri = (isQuickComplete || isNiptoChore)
                ? 'medium'
                : (['high', 'medium', 'low'].includes(item.priority)
                    ? item.priority
                    : (current ? current.priority : defaultPri));
            const resolvedFriction = isQuickComplete ? (item.frictionTag || 'quick') : (item.frictionTag || '');
            const defaultReason = isQuickComplete
                ? 'Quick task \u2014 create & award points'
                : (isNiptoChore
                    ? (pointsOverridden ? `Matched Nipto chore (override ${resolvedPoints} pts)` : 'Matched Nipto chore')
                    : (matchedByTitle
                        ? 'Matched existing item by title'
                        : (action === 'create' ? 'New item' : (action === 'complete' ? (pointsOverridden ? `Marked complete (override ${resolvedPoints} pts)` : 'Marked complete') : 'Updated'))));

            const isInvalidDelete = action === 'delete' && !current;

            return {
                stagingId: 'stage_' + Date.now() + '_' + idx,
                selected: !isInvalidDelete,
                action,
                id: isQuickComplete ? null : (item.id || (current ? current.id : null)),
                type: itemType,
                title: (isNiptoChore && current) ? current.title : (item.title || (current ? current.title : 'Untitled Task')),
                description: (item.description !== undefined && item.description !== null) ? item.description : (current ? current.description : ''),
                subtasks,
                assignees: finalAssignees,
                keepExistingAssignees,
                existingAssigneeUids,
                existingAssigneesLabel,
                category: catVal,
                isExplicitCategoryCreate,
                points: resolvedPoints,
                _prevPoints: current ? api.clampStep5Points(current.points, 5) : resolvedPoints,
                pointsOverridden,
                nativePoints: current ? nativePoints : resolvedPoints,
                priority: resolvedPri,
                priorityTouched: Boolean(current),
                frictionTag: resolvedFriction,
                schedule: normalizedSched,
                linkedNiptoTask: resolvedLinkedNiptoTask,
                reason: matchedByTitle
                    ? (isNiptoChore ? (pointsOverridden ? `Matched Nipto chore (override ${resolvedPoints} pts)` : 'Matched Nipto chore') : 'Matched existing item by title')
                    : (pointsOverridden && action === 'complete'
                        ? `${item.reason || defaultReason} (Brain Dump ${resolvedPoints} pts vs ${nativePoints} pts)`
                        : (item.reason || defaultReason)),
                current: isQuickComplete ? null : (current || null)
            };
        });

        if (logDocId) {
            const parsedSummary = state.brainDumpStaging.slice(0, 50).map(st => ({
                action: st.action,
                type: st.type,
                title: st.title,
                category: st.category,
                assignee: formatStagingAssigneesSummary(st),
                points: st.points,
                linkedNiptoTask: st.linkedNiptoTask || null
            }));
            updateGeminiLogNonBlocking(logDocId, {
                parsedActionCount: state.brainDumpStaging.length,
                parsedSummary
            });
        }

        renderBrainDumpStaging();
        if (statusEl) {
            const quickCount = state.brainDumpStaging.filter(i => i.action === 'quick_complete').length;
            const newCount = state.brainDumpStaging.filter(i => i.action === 'create' || i.action === 'create_category').length;
            const updateCount = state.brainDumpStaging.length - newCount - quickCount;
            statusEl.textContent = `Analyzed ${state.brainDumpStaging.length} operations (${newCount} new, ${quickCount} quick done, ${updateCount} updates) via ${modelUsed}. Review below.`;
            statusEl.style.color = "var(--success)";
        }
    } catch (err) {
        console.error("Gemini parse error:", err);
        if (statusEl) {
            statusEl.textContent = `Parse error: ${err.message}`;
            statusEl.style.color = "var(--danger)";
        }
        alert("Failed to parse with Gemini: " + err.message);
    } finally {
        if (parseBtn) {
            parseBtn.disabled = false;
            parseBtn.innerHTML = "&#x2728; Process with Gemini AI";
        }
    }
}

// Fallback: Raw line-by-line task ingestion
export function rawLineByLineAdd() {
    const inputEl = document.getElementById('brainDumpInput');
    const statusEl = document.getElementById('brainDumpStatus');
    const text = inputEl ? inputEl.value.trim() : '';
    if (!text) {
        alert("Please enter some lines of text first.");
        return;
    }

    const lines = text.split('\n')
        .map(l => l.trim().replace(/^[-*\u2022]\s*/, ''))
        .filter(l => l.length > 0);

    if (lines.length === 0) return;

    const actor = getCurrentActorContext();
    const selfAssignee = actor.activeUserObj ? actor.activeUserObj.name : 'Anyone';

    state.brainDumpStaging = lines.map((line, idx) => {
        let cleanTitle = line;
        let parsedAssignees = [];

        const meMatch = cleanTitle.match(/^(?:i\s+(?:need|have|want|gotta)\s+to\s+|me\s*:\s*)/i);
        if (meMatch) {
            if (selfAssignee && selfAssignee !== 'Anyone') parsedAssignees = [selfAssignee];
            cleanTitle = cleanTitle.slice(meMatch[0].length).trim();
        } else {
            const colonMatch = cleanTitle.match(/^([^:]+):\s*(.+)$/);
            if (colonMatch) {
                const candidateAssignees = normalizeStagingAssignees(colonMatch[1].trim(), selfAssignee);
                if (Array.isArray(candidateAssignees) && candidateAssignees.length > 0) {
                    parsedAssignees = candidateAssignees;
                    cleanTitle = colonMatch[2].trim();
                }
            }
        }

        if (!cleanTitle) {
            cleanTitle = line;
        } else {
            cleanTitle = cleanTitle.charAt(0).toUpperCase() + cleanTitle.slice(1);
        }

        const normCleanTitle = normalizeChoreTitle(cleanTitle);
        const matched = normCleanTitle
            ? (state.todoTasksData || []).find(t => !t.completed && normalizeChoreTitle(t.name) === normCleanTitle)
            : null;
        const matchedNorm = matched ? normalizeTask(matched) : null;
        const existingAssigneeUids = matched && Array.isArray(matched.assignees)
            ? matched.assignees.map(a => String(a || '').trim()).filter(Boolean)
            : [];
        const existingAssigneesLabel = existingAssigneeUids.length > 0
            ? existingAssigneeUids.map(uid => ALL_USERS.find(u => u.uid === uid)?.name || uid).join(' & ')
            : 'Anyone';

        const keepExistingAssignees = Boolean(matched && parsedAssignees.length === 0 && existingAssigneeUids.length > 0);
        const finalAssignees = keepExistingAssignees
            ? existingAssigneeUids.map(uid => ALL_USERS.find(u => u.uid === uid)?.name).filter(Boolean)
            : parsedAssignees;

        const matchedSubtasks = (matched && Array.isArray(matched.subTasks))
            ? matched.subTasks.map(st => ({
                id: st.id || null,
                name: st.name || st.text || '',
                points: api.clampStep5Points(st.points, 5)
            }))
            : [];

        return {
            stagingId: 'stage_' + Date.now() + '_' + idx,
            selected: true,
            action: matched ? 'update' : 'create',
            id: matched ? matched.id : null,
            type: matchedNorm ? matchedNorm.type : 'todo',
            title: cleanTitle,
            description: matchedNorm ? (matchedNorm.description || '') : '',
            subtasks: matchedSubtasks,
            assignees: finalAssignees,
            keepExistingAssignees,
            existingAssigneeUids,
            existingAssigneesLabel,
            category: matched ? (matched.category || 'Home') : 'Home',
            points: matched ? (matched.points || 5) : 5,
            _prevPoints: matched ? (matched.points || 5) : 5,
            priority: matchedNorm ? (matchedNorm.priority || 'medium') : 'medium',
            frictionTag: matched ? (matched.frictionTag || '') : '',
            schedule: null,
            linkedNiptoTask: null,
            reason: matched ? 'Matched existing item by title' : (finalAssignees.length > 0 ? `Raw line item (${finalAssignees.join(', ')})` : 'Raw line item'),
            current: matched ? {
                id: matched.id,
                title: matched.name,
                type: matchedNorm.type,
                category: matched.category || 'Home',
                points: matched.points || 5,
                priority: matchedNorm.priority || 'medium'
            } : null
        };
    });

    renderBrainDumpStaging();
    if (statusEl) {
        statusEl.textContent = `Loaded ${state.brainDumpStaging.length} raw items. Adjust and commit below.`;
        statusEl.style.color = "var(--success)";
    }
}

// ==========================================
// 3. FULL-DETAIL STAGING REVIEW UI
// ==========================================
export function addSubtaskToStaging(stagingIdx, text = '', points = 5) {
    const item = state.brainDumpStaging[stagingIdx];
    if (!item) return;
    if (!Array.isArray(item.subtasks)) item.subtasks = [];
    if (item.type !== 'routine' && item.subtasks.length === 0 && Number(item.points) > 0) {
        item._prevPoints = api.clampStep5Points(item.points, 5);
    }
    item.subtasks.push({ name: text, points: api.clampStep5Points(points, 5) });
    if (item.type !== 'routine') item.points = 0;
    renderBrainDumpStaging();
}

export function updateStagingSubtask(stagingIdx, subtaskIdx, text) {
    const item = state.brainDumpStaging[stagingIdx];
    if (!item || !item.subtasks || item.subtasks[subtaskIdx] === undefined) return;
    const prev = item.subtasks[subtaskIdx];
    if (prev && typeof prev === 'object') {
        item.subtasks[subtaskIdx] = { ...prev, name: text };
    } else {
        item.subtasks[subtaskIdx] = { name: text, points: 5 };
    }
}

export function updateStagingSubtaskPoints(stagingIdx, subtaskIdx, rawPoints) {
    const item = state.brainDumpStaging[stagingIdx];
    if (!item || !item.subtasks || item.subtasks[subtaskIdx] === undefined) return;
    const clamped = api.clampStep5Points(rawPoints, 5);
    const prev = item.subtasks[subtaskIdx];
    if (prev && typeof prev === 'object') {
        item.subtasks[subtaskIdx] = { ...prev, points: clamped };
    } else {
        item.subtasks[subtaskIdx] = { name: String(prev || ''), points: clamped };
    }
    renderBrainDumpStaging();
}

export function removeStagingSubtask(stagingIdx, subtaskIdx) {
    const item = state.brainDumpStaging[stagingIdx];
    if (!item || !item.subtasks) return;
    item.subtasks.splice(subtaskIdx, 1);
    if (item.subtasks.length === 0 && item.type !== 'routine') {
        item.points = api.clampStep5Points(item._prevPoints, 5);
    }
    renderBrainDumpStaging();
}

export function updateStagingRoutineSchedule(stagingIdx, freqType) {
    const item = state.brainDumpStaging[stagingIdx];
    if (!item) return;
    const prevSched = (item.schedule && typeof item.schedule === 'object') ? item.schedule : {};
    if (freqType === 'weekly') {
        const existingDays = Array.isArray(prevSched.daysOfWeek) && prevSched.daysOfWeek.length > 0 && prevSched.daysOfWeek.length < 7
            ? prevSched.daysOfWeek
            : [1, 3, 5];
        item.schedule = {
            ...prevSched,
            type: 'weekly',
            daysOfWeek: existingDays,
            timeOfDay: prevSched.timeOfDay || 'Anytime'
        };
    } else {
        item.schedule = {
            ...prevSched,
            type: 'daily',
            daysOfWeek: [0, 1, 2, 3, 4, 5, 6],
            timeOfDay: prevSched.timeOfDay || 'Anytime'
        };
    }
}

export function toggleStagingAssignee(index, userName) {
    const item = state.brainDumpStaging[index];
    if (!item) return;
    if (!Array.isArray(item.assignees)) item.assignees = [];
    const targetLower = String(userName || '').trim().toLowerCase();
    if (!targetLower) return;
    const existingIdx = item.assignees.findIndex(n => String(n || '').toLowerCase() === targetLower);
    if (existingIdx >= 0) {
        item.assignees.splice(existingIdx, 1);
    } else {
        const matched = ALL_USERS.find(u => u.name && u.name.toLowerCase() === targetLower);
        item.assignees.push(matched ? matched.name : userName);
    }
    item.keepExistingAssignees = false;
    renderBrainDumpStaging();
}

export function toggleStagingAssigneeGroup(index, groupKey) {
    const item = state.brainDumpStaging[index];
    if (!item) return;
    if (!Array.isArray(item.assignees)) item.assignees = [];
    const members = expandUserGroupMembers(groupKey);
    if (members.length === 0) return;

    const currentLower = new Set(item.assignees.map(n => String(n || '').toLowerCase()));
    const allSelected = members.every(m => currentLower.has(m.toLowerCase()));
    if (allSelected) {
        const memberLowerSet = new Set(members.map(m => m.toLowerCase()));
        item.assignees = item.assignees.filter(n => !memberLowerSet.has(String(n || '').toLowerCase()));
    } else {
        members.forEach(m => {
            if (!currentLower.has(m.toLowerCase())) {
                item.assignees.push(m);
                currentLower.add(m.toLowerCase());
            }
        });
    }
    item.keepExistingAssignees = false;
    renderBrainDumpStaging();
}

export function setStagingAssigneeMode(index, mode) {
    const item = state.brainDumpStaging[index];
    if (!item) return;
    if (mode === 'keep') {
        item.keepExistingAssignees = true;
    } else {
        item.assignees = [];
        item.keepExistingAssignees = false;
    }
    renderBrainDumpStaging();
}

export function toggleStagingQuickComplete(index, targetAction) {
    const item = state.brainDumpStaging[index];
    if (!item || item.id) return;
    const actor = getCurrentActorContext();
    const selfUserName = actor.activeUserObj ? actor.activeUserObj.name : '';

    if (targetAction === 'quick_complete') {
        item._nonQuickCategory = item.category || 'Home';
        item._nonQuickType = item.type || 'todo';
        item.action = 'quick_complete';
        item.type = 'todo';
        item.category = QUICK_ADD_CATEGORY;
        item.isExplicitCategoryCreate = false;
        item.subtasks = [];
        item.points = api.clampStep5Points(item.points || item._prevPoints, 5);
        item.frictionTag = item.frictionTag || 'quick';
        item.keepExistingAssignees = false;
        if (!Array.isArray(item.assignees)) item.assignees = [];
        if (item.assignees.length === 0 && selfUserName) {
            item.assignees = [selfUserName];
        }
        item.reason = 'Quick task \u2014 create & award points';
    } else {
        item.action = 'create';
        item.type = item._nonQuickType || 'todo';
        item.category = (item._nonQuickCategory && !isInternalLockedCategory(item._nonQuickCategory))
            ? item._nonQuickCategory
            : 'Home';
        item.reason = 'New item';
    }
    renderBrainDumpStaging();
}

function buildStagingAssigneePickerHtml(item, idx) {
    const isCompletion = item.action === 'quick_complete' || item.action === 'complete';
    const labelText = isCompletion ? 'Credit points to:' : 'Assigned to:';
    const selectedLower = new Set(
        (Array.isArray(item.assignees) ? item.assignees : []).map(n => String(n || '').toLowerCase())
    );
    const keepActive = Boolean(item.keepExistingAssignees);
    const anyoneActive = !keepActive && selectedLower.size === 0;

    const keepChipHtml = (item.action === 'update' && Array.isArray(item.existingAssigneeUids) && item.existingAssigneeUids.length > 0)
        ? `<button type="button" class="staging-assignee-chip is-keep ${keepActive ? 'is-active' : ''}" onclick="setStagingAssigneeMode(${idx}, 'keep')">Keep Current (${escapeHtml(item.existingAssigneesLabel || 'Assigned')})</button>`
        : '';

    const anyoneChipHtml = (item.action === 'create' || item.action === 'update')
        ? `<button type="button" class="staging-assignee-chip ${anyoneActive ? 'is-active' : ''}" onclick="setStagingAssigneeMode(${idx}, 'anyone')">Anyone</button>`
        : '';

    const userChipsHtml = ALL_USERS.map(u => {
        const isSel = !keepActive && selectedLower.has(u.name.toLowerCase());
        const safeName = escapeHtml(u.name).replace(/'/g, '&#39;');
        const activeStyle = isSel ? `border-color: ${u.color}; background: color-mix(in srgb, ${u.color} 14%, var(--card-bg)); color: ${u.color};` : '';
        return `<button type="button" class="staging-assignee-chip ${isSel ? 'is-active' : ''}" style="${activeStyle}" onclick="toggleStagingAssignee(${idx}, '${safeName}')">${escapeHtml(u.name)}</button>`;
    }).join('');

    const boysMembers = expandUserGroupMembers('boys');
    const adultsMembers = expandUserGroupMembers('adults');
    const boysActive = !keepActive && boysMembers.length > 0 && boysMembers.every(m => selectedLower.has(m.toLowerCase()));
    const adultsActive = !keepActive && adultsMembers.length > 0 && adultsMembers.every(m => selectedLower.has(m.toLowerCase()));

    const groupChipsHtml =
        `<button type="button" class="staging-assignee-chip is-group ${boysActive ? 'is-active' : ''}" onclick="toggleStagingAssigneeGroup(${idx}, 'boys')" title="Toggle DJ &amp; Ayden">&#x1F465; Boys</button>` +
        `<button type="button" class="staging-assignee-chip is-group ${adultsActive ? 'is-active' : ''}" onclick="toggleStagingAssigneeGroup(${idx}, 'adults')" title="Toggle Alyssa, Kenny, Carrina &amp; Devyn">&#x1F465; Adults</button>`;

    const emptyWarnHtml = (isCompletion && selectedLower.size === 0)
        ? `<span style="font-size: 10px; color: #d97706; font-weight: 700;">Defaults to active user</span>`
        : '';

    return `<div class="staging-assignee-row">
        <span class="staging-assignee-label">${labelText}</span>
        <div class="staging-assignee-picker">
            ${keepChipHtml}
            ${anyoneChipHtml}
            ${userChipsHtml}
            ${groupChipsHtml}
        </div>
        ${emptyWarnHtml}
    </div>`;
}

export function renderBrainDumpStaging() {
    const container = document.getElementById('brainDumpStaging');
    if (!container) return;

    if (!state.brainDumpStaging || state.brainDumpStaging.length === 0) {
        container.innerHTML = '<div style="text-align: center; color: var(--text-muted); padding: 20px;">No staged items. Dictate or paste a ramble in the Omnibox above to add, quick-log completed chores, update, or complete tasks.</div>';
        return;
    }

    const quickCompleteItems = state.brainDumpStaging.filter(item => item.action === 'quick_complete');
    const newItems = state.brainDumpStaging.filter(item => item.action === 'create' || item.action === 'create_category');
    const existingItems = state.brainDumpStaging.filter(item => item.action !== 'create' && item.action !== 'create_category' && item.action !== 'quick_complete');

    const summaryParts = [];
    if (quickCompleteItems.length > 0) summaryParts.push(`${quickCompleteItems.length} quick done`);
    summaryParts.push(`${newItems.length} new`);
    summaryParts.push(`${existingItems.length} updates/completions`);

    let html = `
    <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 14px; flex-wrap: wrap; gap: 10px; background: var(--bg-color); padding: 10px 14px; border-radius: 8px; border: 1px solid var(--border-color);">
        <div style="font-size: 14px; font-weight: 800;">
            Staging Review <span style="font-weight: normal; font-size: 12px; color: var(--text-muted);">(${summaryParts.join(', ')})</span>
        </div>
        <div style="display: flex; gap: 8px;">
            <button class="action-btn" onclick="clearBrainDumpStaging()" style="padding: 6px 12px; font-size: 13px;">Clear Staging</button>
            <button class="action-btn save-mode" onclick="applyUnifiedStagingToFirestore()" style="padding: 6px 14px; font-size: 13px; font-weight: 800;">
                &#x2714; Apply Selected Changes (${state.brainDumpStaging.filter(i => i.selected).length})
            </button>
        </div>
    </div>
    `;

    function renderStagingCard(item, idx) {
        if (item.action === 'create_category') {
            const isUnselectedCat = !item.selected;
            const opacityCat = item.selected ? '1' : '0.6';
            const checkedCat = item.selected ? 'checked' : '';
            const catReasonHtml = item.reason
                ? `<span style="font-size: 11px; color: var(--text-muted); background: var(--bg-color); padding: 2px 6px; border-radius: 4px; border: 1px solid var(--border-color);">${escapeHtml(item.reason)}</span>`
                : '';
            return `
            <div class="staging-card ${isUnselectedCat ? 'is-unselected' : ''}" style="background: var(--card-bg); border: 1px solid var(--border-color); border-radius: 8px; padding: 10px 12px; margin-bottom: 10px; opacity: ${opacityCat}; display: flex; align-items: center; gap: 8px; flex-wrap: wrap;">
                <input type="checkbox" ${checkedCat} onchange="updateStagingItem(${idx}, 'selected', this.checked)">
                <span style="background: rgba(16, 185, 129, 0.15); color: #059669; padding: 2px 8px; border-radius: 4px; font-weight: 800; font-size: 11px;">NEW CATEGORY</span>
                <input type="text" value="${escapeHtml(item.category || item.title)}" onchange="updateStagingItem(${idx}, 'category', this.value); updateStagingItem(${idx}, 'title', this.value);" style="flex: 1; min-width: 160px; padding: 4px 8px; font-size: 13px; font-weight: 700; border-radius: 4px; border: 1px solid var(--border-color); box-sizing: border-box; background: var(--bg-color); color: var(--text-main);" placeholder="Category name...">
                ${catReasonHtml}
                <button type="button" onclick="deleteStagingItem(${idx})" style="background: none; border: none; cursor: pointer; color: var(--danger); font-size: 16px; margin-left: auto;" title="Remove row">&times;</button>
            </div>
            `;
        }

        const isQuickComplete = item.action === 'quick_complete';
        const isNiptoChore = !isQuickComplete && item.type === 'nipto_chore';
        let actionBadge = '';
        if (isQuickComplete) actionBadge = '<span style="background: rgba(245, 158, 11, 0.16); color: #d97706; padding: 2px 8px; border-radius: 4px; font-weight: 800; font-size: 11px;">&#x26A1; QUICK DONE</span>';
        else if (item.action === 'complete' && isNiptoChore) actionBadge = '<span style="background: rgba(34, 197, 94, 0.15); color: #16a34a; padding: 2px 8px; border-radius: 4px; font-weight: 800; font-size: 11px;">COMPLETE &bull; NIPTO CHORE</span>';
        else if (item.action === 'complete') actionBadge = '<span style="background: rgba(34, 197, 94, 0.15); color: #16a34a; padding: 2px 8px; border-radius: 4px; font-weight: 800; font-size: 11px;">COMPLETE</span>';
        else if (item.action === 'delete') actionBadge = '<span style="background: rgba(239, 68, 68, 0.15); color: #dc2626; padding: 2px 8px; border-radius: 4px; font-weight: 800; font-size: 11px;">DELETE</span>';
        else if (item.action === 'update') actionBadge = '<span style="background: rgba(37, 99, 235, 0.15); color: #2563eb; padding: 2px 8px; border-radius: 4px; font-weight: 800; font-size: 11px;">UPDATE</span>';
        else actionBadge = '<span style="background: rgba(16, 185, 129, 0.15); color: #059669; padding: 2px 8px; border-radius: 4px; font-weight: 800; font-size: 11px;">NEW</span>';

        let quickSwitchBtnHtml = '';
        if (isQuickComplete) {
            quickSwitchBtnHtml = `<button type="button" class="action-btn" onclick="toggleStagingQuickComplete(${idx}, 'create')" style="padding: 2px 8px; font-size: 10px;" title="Create as an open To-Do instead of marking done immediately">Switch to Open To-Do</button>`;
        } else if (item.action === 'create' && !item.id) {
            quickSwitchBtnHtml = `<button type="button" class="action-btn" onclick="toggleStagingQuickComplete(${idx}, 'quick_complete')" style="padding: 2px 8px; font-size: 10px; border-color: rgba(245, 158, 11, 0.5); color: #d97706;" title="Log as completed Quick Add task and award points now">&#x26A1; Mark Done Now</button>`;
        }

        const cur = item.current;
        let curHtml = '';
        if (cur) {
            const curTypeLabel = cur.type === 'nipto_chore' ? 'Nipto Chore' : cur.type;
            const curPtsNum = Number(cur.points) || 5;
            const itemPtsNum = Number(item.points) || 0;
            const overrideSnippet = (item.action === 'complete' && itemPtsNum > 0 && itemPtsNum !== curPtsNum)
                ? ' &bull; <strong style="color: var(--primary);">' + (isNiptoChore ? 'Brain Dump Points: ' : 'Override: ') + itemPtsNum + ' pts</strong>'
                : '';
            curHtml = '<div style="font-size: 11px; color: var(--text-muted); padding: 4px 8px; background: var(--bg-color); border-radius: 4px;">' +
                'Current state: <strong>' + escapeHtml(cur.title) + '</strong> &bull; Type: ' + escapeHtml(curTypeLabel) + ' &bull; ' + curPtsNum + ' pts &bull; Pri: ' + (cur.priority || 'med') + ' &bull; Cat: ' + escapeHtml(cur.category || 'Home') + overrideSnippet +
                '</div>';
        }

        const reasonHtml = item.reason
            ? '<span style="font-size: 11px; color: var(--text-muted); background: var(--bg-color); padding: 2px 6px; border-radius: 4px; border: 1px solid var(--border-color);">' + escapeHtml(item.reason) + '</span>'
            : '';

        const assigneePickerHtml = buildStagingAssigneePickerHtml(item, idx);

        let scheduleHtml = '';
        let linkedNiptoHtml = '';
        if (!isQuickComplete && !isNiptoChore && item.type === 'routine') {
            const isWeekly = item.schedule && item.schedule.type === 'weekly';
            scheduleHtml = '<label style="display: flex; align-items: center; gap: 4px; color: var(--text-muted);">' +
                'Schedule:' +
                '<select onchange="updateStagingRoutineSchedule(' + idx + ', this.value)" style="padding: 2px 4px; font-size: 11px; border-radius: 4px; border: 1px solid var(--border-color);">' +
                '<option value="daily"' + (!isWeekly ? ' selected' : '') + '>Daily</option>' +
                '<option value="weekly"' + (isWeekly ? ' selected' : '') + '>Weekly</option>' +
                '</select>' +
                '</label>';
            const linkedOptionsHtml = buildLinkedNiptoTaskOptionsHtml(item.linkedNiptoTask || '');
            linkedNiptoHtml = `<label style="display: flex; align-items: center; gap: 4px; color: var(--text-muted);">Nipto:<select onchange="updateStagingItem(${idx}, 'linkedNiptoTask', this.value)" style="max-width: 220px; padding: 2px 4px; font-size: 11px; border-radius: 4px; border: 1px solid var(--border-color);">${linkedOptionsHtml}</select></label>`;
        }

        const isContainer = !isQuickComplete && !isNiptoChore && item.type !== 'routine' && Array.isArray(item.subtasks) && item.subtasks.length > 0;
        const allowOverrideContainerPts = isContainer && item.action === 'complete' && Boolean(item.pointsOverridden) && Number(item.points) > 0;
        const totalSubPts = isContainer
            ? item.subtasks.reduce((sum, s) => sum + api.clampStep5Points(typeof s === 'object' ? s.points : 5, 5), 0)
            : 0;
        const parentPtsVal = (isContainer && !allowOverrideContainerPts) ? 0 : api.clampStep5Points(item.points, 5);
        const doerCount = Array.isArray(item.assignees) ? item.assignees.length : 0;
        const splitIndicatorHtml = ((isQuickComplete || item.action === 'complete') && doerCount > 1 && parentPtsVal > 0)
            ? `<span style="font-size: 10px; color: var(--primary); font-weight: 700;">(${Math.ceil(parentPtsVal / doerCount)} pts each)</span>`
            : '';

        let controlsRowHtml = '';
        if (isQuickComplete || isNiptoChore) {
            const lockedCatPillHtml = isNiptoChore
                ? `<span class="staging-quick-badge" style="color: #1d4ed8; background: rgba(59, 130, 246, 0.14); border-color: rgba(59, 130, 246, 0.35);">&#x1F535; Nipto Chore (${escapeHtml(item.category || 'General')})</span>`
                : `<span class="staging-quick-badge">&#x26A1; Quick Add</span>`;
            controlsRowHtml = `
            <div style="display: flex; gap: 10px; flex-wrap: wrap; align-items: center; font-size: 11px;">
                ${lockedCatPillHtml}
                <label style="display: flex; align-items: center; gap: 4px; color: var(--text-muted);">
                    Points:
                    <input type="number" value="${parentPtsVal}" min="5" max="100" step="5" onchange="updateStagingItem(${idx}, 'points', this.value); this.value = window._clampStep5Staging ? window._clampStep5Staging(this.value) : this.value;" style="width: 52px; padding: 2px 4px; font-size: 11px; border-radius: 4px; border: 1px solid var(--border-color); text-align: center;">
                    ${splitIndicatorHtml}
                </label>
            </div>
            `;
        } else {
            const categoryComboboxHtml = renderCategoryCombobox({
                value: item.category || 'Home',
                placeholder: 'Category...',
                onChangeExpr: `updateStagingItem(${idx}, 'category', this.value)`,
                compact: true,
                style: 'width: 120px;'
            });
            const pointsInputHtml = (isContainer && !allowOverrideContainerPts)
                ? `<input type="number" value="0" min="0" disabled title="Container mode: points awarded per subtask (Total: ${totalSubPts} pts)" style="width: 48px; padding: 2px 4px; font-size: 11px; border-radius: 4px; border: 1px solid var(--border-color); text-align: center; opacity: 0.7;"> <span style="font-size: 10px; color: var(--primary); font-weight: 700;">(&Sigma; ${totalSubPts})</span>`
                : `<input type="number" value="${parentPtsVal}" min="5" max="100" step="5" onchange="updateStagingItem(${idx}, 'points', this.value); this.value = window._clampStep5Staging ? window._clampStep5Staging(this.value) : this.value;" style="width: 52px; padding: 2px 4px; font-size: 11px; border-radius: 4px; border: 1px solid var(--border-color); text-align: center;"> ${splitIndicatorHtml}`;

            controlsRowHtml = `
            <div style="display: flex; gap: 8px; flex-wrap: wrap; align-items: center; font-size: 11px;">
                <label style="display: flex; align-items: center; gap: 4px; color: var(--text-muted);">
                    Type:
                    <select onchange="updateStagingItem(${idx}, 'type', this.value); renderBrainDumpStaging();" style="padding: 2px 4px; font-size: 11px; border-radius: 4px; border: 1px solid var(--border-color);">
                        <option value="todo" ${item.type === 'todo' ? 'selected' : ''}>To-Do</option>
                        <option value="project" ${item.type === 'project' ? 'selected' : ''}>Project / Idea</option>
                        <option value="routine" ${item.type === 'routine' ? 'selected' : ''}>Routine</option>
                    </select>
                </label>

                <div style="display: flex; align-items: center; gap: 4px; color: var(--text-muted);">
                    <span>Cat:</span>
                    ${categoryComboboxHtml}
                </div>

                <label style="display: flex; align-items: center; gap: 4px; color: var(--text-muted);">
                    Points:
                    ${pointsInputHtml}
                </label>

                <label style="display: flex; align-items: center; gap: 4px; color: var(--text-muted);">
                    Priority:
                    <select onchange="updateStagingItem(${idx}, 'priority', this.value)" style="padding: 2px 4px; font-size: 11px; border-radius: 4px; border: 1px solid var(--border-color);">
                        <option value="high" ${item.priority === 'high' ? 'selected' : ''}>High</option>
                        <option value="medium" ${item.priority === 'medium' || !item.priority ? 'selected' : ''}>Med</option>
                        <option value="low" ${item.priority === 'low' ? 'selected' : ''}>Low</option>
                    </select>
                </label>

                <label style="display: flex; align-items: center; gap: 4px; color: var(--text-muted);">
                    Friction:
                    <select onchange="updateStagingItem(${idx}, 'frictionTag', this.value)" style="padding: 2px 4px; font-size: 11px; border-radius: 4px; border: 1px solid var(--border-color);">
                        <option value="" ${!item.frictionTag ? 'selected' : ''}>None</option>
                        <option value="quick" ${item.frictionTag === 'quick' ? 'selected' : ''}>&#x26A1; Quick (&lt;5m)</option>
                        <option value="low_brain" ${item.frictionTag === 'low_brain' ? 'selected' : ''}>&#x1F9E0; Low Brain</option>
                        <option value="deep_focus" ${item.frictionTag === 'deep_focus' ? 'selected' : ''}>&#x1F3AF; Deep Focus</option>
                    </select>
                </label>

                ${scheduleHtml}
                ${linkedNiptoHtml}
            </div>
            `;
        }

        let subtasksSectionHtml = '';
        if (!isQuickComplete && !isNiptoChore) {
            let subtasksHtml = '';
            if (item.subtasks && item.subtasks.length > 0) {
                const subtaskRows = item.subtasks.map((step, sIdx) => {
                    const stepName = typeof step === 'string' ? step : (step?.name || step?.text || '');
                    const stepPts = api.clampStep5Points(typeof step === 'object' ? step?.points : 5, 5);
                    return '<div style="display: flex; gap: 6px; align-items: center;">' +
                        '<span style="font-size: 11px; color: var(--text-muted);">&#x2022;</span>' +
                        '<input type="text" value="' + escapeHtml(stepName) + '" onchange="updateStagingSubtask(' + idx + ', ' + sIdx + ', this.value)" placeholder="Step description..." style="flex: 1; padding: 3px 6px; font-size: 11px; border-radius: 4px; border: 1px solid var(--border-color); box-sizing: border-box; background: var(--bg-color); color: var(--text-main);">' +
                        '<input type="number" min="5" max="100" step="5" value="' + stepPts + '" onchange="updateStagingSubtaskPoints(' + idx + ', ' + sIdx + ', this.value)" title="Subtask points (5-100, step 5)" style="width: 54px; padding: 3px 4px; font-size: 11px; border-radius: 4px; border: 1px solid var(--border-color); text-align: center; background: var(--bg-color); color: var(--text-main);">' +
                        '<button type="button" onclick="removeStagingSubtask(' + idx + ', ' + sIdx + ')" style="background: none; border: none; cursor: pointer; color: var(--danger); font-size: 14px;" title="Remove step">&times;</button>' +
                        '</div>';
                }).join('');

                subtasksHtml = '<div style="display: flex; flex-direction: column; gap: 4px; padding-left: 6px;">' + subtaskRows + '</div>';
            }

            subtasksSectionHtml = `
            <div>
                <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 4px;">
                    <span style="font-size: 11px; font-weight: 700; color: var(--text-muted);">
                        Subtasks / Steps (${item.subtasks?.length || 0})
                    </span>
                    <button type="button" onclick="addSubtaskToStaging(${idx}, '')" class="action-btn" style="padding: 2px 6px; font-size: 10px;">
                        + Add Step
                    </button>
                </div>
                ${subtasksHtml}
            </div>
            `;
        }

        const isUnselected = !item.selected;
        const opacityVal = item.selected ? '1' : '0.6';
        const checkedAttr = item.selected ? 'checked' : '';

        return `
        <div class="staging-card ${isUnselected ? 'is-unselected' : ''} ${isQuickComplete ? 'is-quick-complete' : ''}" style="background: var(--card-bg); border: 1px solid var(--border-color); border-radius: 8px; padding: 12px; margin-bottom: 12px; opacity: ${opacityVal}; display: flex; flex-direction: column; gap: 8px;">
            <div style="display: flex; align-items: center; gap: 8px; flex-wrap: wrap;">
                <input type="checkbox" ${checkedAttr} onchange="updateStagingItem(${idx}, 'selected', this.checked)">
                ${actionBadge}
                <input type="text" value="${escapeHtml(item.title)}" onchange="updateStagingItem(${idx}, 'title', this.value)" style="flex: 1; min-width: 180px; padding: 4px 8px; font-size: 13px; font-weight: 700; border-radius: 4px; border: 1px solid var(--border-color); box-sizing: border-box; background: var(--bg-color); color: var(--text-main);" placeholder="Task title...">
                ${quickSwitchBtnHtml}
                ${reasonHtml}
                <button type="button" onclick="deleteStagingItem(${idx})" style="background: none; border: none; cursor: pointer; color: var(--danger); font-size: 16px; margin-left: auto;" title="Remove row">&times;</button>
            </div>

            ${curHtml}

            ${controlsRowHtml}

            ${assigneePickerHtml}

            <div>
                <label style="font-size: 11px; font-weight: 700; color: var(--text-muted); display: block; margin-bottom: 2px;">Description / Notes:</label>
                <textarea rows="2" placeholder="Optional details, instructions, or notes..." onchange="updateStagingItem(${idx}, 'description', this.value)" style="width: 100%; padding: 6px 8px; font-size: 12px; border-radius: 4px; border: 1px solid var(--border-color); box-sizing: border-box; font-family: inherit; background: var(--bg-color); color: var(--text-main);">${escapeHtml(item.description || '')}</textarea>
            </div>

            ${subtasksSectionHtml}
        </div>
        `;
    }

    if (quickCompleteItems.length > 0) {
        const quickCardsHtml = state.brainDumpStaging
            .map((item, idx) => (item.action === 'quick_complete') ? renderStagingCard(item, idx) : '')
            .join('');
        html += `
        <div style="margin-bottom: 20px;">
            <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 8px;">
                <h4 style="margin: 0; font-size: 15px; display: flex; align-items: center; gap: 6px;">
                    &#x26A1; Quick Tasks to Log &amp; Complete (${quickCompleteItems.length})
                </h4>
                <label style="font-size: 12px; font-weight: 600; cursor: pointer;">
                    <input type="checkbox" checked onchange="toggleSectionStagingRows('quick_complete', this.checked)"> Select All Quick Done
                </label>
            </div>
            ${quickCardsHtml}
        </div>
        `;
    }

    if (newItems.length > 0) {
        const newCardsHtml = state.brainDumpStaging
            .map((item, idx) => (item.action === 'create' || item.action === 'create_category') ? renderStagingCard(item, idx) : '')
            .join('');
        html += `
        <div style="margin-bottom: 20px;">
            <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 8px;">
                <h4 style="margin: 0; font-size: 15px; display: flex; align-items: center; gap: 6px;">
                    &#x2728; New Items to Add (${newItems.length})
                </h4>
                <label style="font-size: 12px; font-weight: 600; cursor: pointer;">
                    <input type="checkbox" checked onchange="toggleSectionStagingRows('create', this.checked)"> Select All New
                </label>
            </div>
            ${newCardsHtml}
        </div>
        `;
    }

    if (existingItems.length > 0) {
        const existingCardsHtml = state.brainDumpStaging
            .map((item, idx) => (item.action !== 'create' && item.action !== 'create_category' && item.action !== 'quick_complete') ? renderStagingCard(item, idx) : '')
            .join('');
        html += `
        <div style="margin-bottom: 20px;">
            <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 8px;">
                <h4 style="margin: 0; font-size: 15px; display: flex; align-items: center; gap: 6px;">
                    &#x21BB; Updates &amp; Completions for Existing Items (${existingItems.length})
                </h4>
                <label style="font-size: 12px; font-weight: 600; cursor: pointer;">
                    <input type="checkbox" checked onchange="toggleSectionStagingRows('existing', this.checked)"> Select All Updates
                </label>
            </div>
            ${existingCardsHtml}
        </div>
        `;
    }

    container.innerHTML = html;
}

export function updateStagingItem(index, field, value) {
    const item = state.brainDumpStaging[index];
    if (!item) return;

    if (field === 'category') {
        if (item.action === 'quick_complete') {
            value = QUICK_ADD_CATEGORY;
        } else {
            value = registerCustomCategory(value, false) || 'Home';
            item.isExplicitCategoryCreate = true;
        }
    } else if (field === 'points') {
        const hasSubs = item.action !== 'quick_complete' && item.type !== 'nipto_chore' && item.type !== 'routine' && Array.isArray(item.subtasks) && item.subtasks.length > 0;
        const allowSubOverride = hasSubs && item.action === 'complete' && Boolean(item.pointsOverridden);
        value = (hasSubs && !allowSubOverride) ? 0 : api.clampStep5Points(value, 5);
        if (!hasSubs || allowSubOverride) {
            item.pointsOverridden = true;
        }
    } else if (field === 'priority') {
        item.priorityTouched = true;
    } else if (field === 'linkedNiptoTask') {
        const cleanUid = typeof value === 'string' ? value.trim() : '';
        const matchedTask = cleanUid
            ? (state.tasks || []).find(t => t && t.uid === cleanUid && !api.isGenericAssignedTask(t))
            : null;
        value = matchedTask ? matchedTask.uid : null;
        if (matchedTask && Number(matchedTask.value) > 0) {
            item.points = api.clampStep5Points(matchedTask.value, 5);
            item.pointsOverridden = false;
        }
    } else if (field === 'type') {
        if (value === 'routine') {
            if (!item.schedule) {
                item.schedule = {
                    type: 'daily',
                    daysOfWeek: [0, 1, 2, 3, 4, 5, 6],
                    timeOfDay: 'Anytime',
                    points: api.clampStep5Points(item._prevPoints || item.points, 5)
                };
            }
            if (!item.points || Number(item.points) <= 0) {
                item.points = api.clampStep5Points(item._prevPoints, 5);
            }
            if (!item.linkedNiptoTask) {
                const matchedTask = resolveRoutineLinkedNiptoTask(null, item.title, null, 'create');
                if (matchedTask) {
                    item.linkedNiptoTask = matchedTask.uid;
                    if (!item.pointsOverridden && Number(matchedTask.value) > 0) {
                        item.points = api.clampStep5Points(matchedTask.value, 5);
                    }
                }
            }
        } else {
            if (Array.isArray(item.subtasks) && item.subtasks.length > 0) {
                if (Number(item.points) > 0) item._prevPoints = api.clampStep5Points(item.points, 5);
                item.points = 0;
            }
            if (!item.priorityTouched && !item.current) {
                item.priority = (value === 'project') ? 'low' : 'medium';
            }
        }
    }

    item[field] = value;
    if (field === 'selected' || field === 'linkedNiptoTask' || (field === 'points' && (item.action === 'complete' || item.action === 'quick_complete'))) {
        renderBrainDumpStaging();
    }
}

export function deleteStagingItem(index) {
    state.brainDumpStaging.splice(index, 1);
    renderBrainDumpStaging();
}

export function toggleAllStagingRows(checked) {
    state.brainDumpStaging.forEach(item => { item.selected = checked; });
    renderBrainDumpStaging();
}

export function toggleSectionStagingRows(section, checked) {
    state.brainDumpStaging.forEach(item => {
        if (section === 'quick_complete' && item.action === 'quick_complete') item.selected = checked;
        else if (section === 'create' && (item.action === 'create' || item.action === 'create_category')) item.selected = checked;
        else if (section === 'existing' && item.action !== 'create' && item.action !== 'create_category' && item.action !== 'quick_complete') item.selected = checked;
    });
    renderBrainDumpStaging();
}

export function clearBrainDumpStaging() {
    state.brainDumpStaging = [];
    renderBrainDumpStaging();
    const statusEl = document.getElementById('brainDumpStatus');
    if (statusEl) statusEl.textContent = "";
}

// ==========================================
// 4. APPLY ALL STAGED CHANGES TO FIRESTORE
// ==========================================
function buildCleanRoutineSchedule(item) {
    const rawSched = item.schedule || {};
    const rawDays = Array.isArray(rawSched.daysOfWeek)
        ? Array.from(new Set(rawSched.daysOfWeek.map(d => Number(d)).filter(d => !isNaN(d) && d >= 0 && d <= 6)))
        : [];
    const isWeekly = rawSched.type === 'weekly' && rawDays.length > 0 && rawDays.length < 7;
    const timeOfDay = rawSched.timeOfDay || 'Anytime';

    if (isWeekly) {
        return {
            type: 'weekly',
            resetType: 'midnight',
            daysOfWeek: rawDays.sort((a, b) => a - b),
            timeOfDay
        };
    }
    return {
        type: 'daily',
        resetType: 'midnight',
        timeOfDay
    };
}

export async function applyUnifiedStagingToFirestore() {
    if (isApplyingStaging) return;

    const selected = state.brainDumpStaging.filter(item => item.selected);
    if (selected.length === 0) {
        alert("Please select at least one staged item to apply.");
        return;
    }

    const applyBtn = document.querySelector('#brainDumpStaging .save-mode');
    const prevApplyHtml = applyBtn ? applyBtn.innerHTML : '';
    isApplyingStaging = true;
    if (applyBtn) {
        applyBtn.disabled = true;
        applyBtn.textContent = 'Applying...';
    }

    try {
        const batch = window.db.batch();
        const nowIso = new Date().toISOString();
        const todayKey = getLocalTodayKey();
        const doerUid = state.activeUsers[0] || (ALL_USERS[0]?.uid || '');
        const doerName = ALL_USERS.find(u => u.uid === doerUid)?.name || 'User';

        let createdCount = 0;
        let quickCompletedCount = 0;
        let updatedCount = 0;
        let completedCount = 0;
        let deletedCount = 0;
        let hasBatchOps = false;

        for (const item of selected) {
            if (item.action === 'create_category') {
                const newCatName = registerCustomCategory(item.category || item.title || '', true);
                if (newCatName) createdCount++;
                continue;
            }

            if (item.action === 'quick_complete') {
                let compUids = resolveStagingAssigneeUids(item);
                if (compUids.length === 0) {
                    compUids = (Array.isArray(state.activeUsers) && state.activeUsers.length > 0)
                        ? [...state.activeUsers].filter(Boolean)
                        : (doerUid ? [doerUid] : []);
                }
                const compNamesLabel = compUids
                    .map(uid => ALL_USERS.find(u => u.uid === uid)?.name || 'Someone')
                    .join(', ') || doerName;
                const pts = api.clampStep5Points(item.points, 5);
                const chosenTask = api.findGenericAssignedTaskByPoints(pts);
                const linkedNiptoTask = chosenTask ? chosenTask.uid : null;
                const pointsPerUser = Math.ceil(pts / Math.max(1, compUids.length));

                let activityUids = [];
                if (pts > 0 && compUids.length > 0) {
                    try {
                        activityUids = await api.logCustomPointsToNipto(pts, item.title, compUids, nowIso, linkedNiptoTask);
                    } catch (niptoErr) {
                        console.warn("Could not log Brain Dump Quick Task points to Nipto API:", niptoErr);
                    }
                }

                const quickRef = window.getNiptoCollection('custom_tasks').doc();
                batch.set(quickRef, {
                    name: item.title,
                    type: 'todo',
                    bucket: 'actionable',
                    category: QUICK_ADD_CATEGORY,
                    location: 'N/A',
                    priority: 'medium',
                    points: pts,
                    assignees: compUids,
                    linkedNiptoTask: linkedNiptoTask,
                    frictionTag: item.frictionTag || 'quick',
                    description: item.description || '',
                    notes: item.description ? item.description : 'Quick added points',
                    createdBy: doerName,
                    subTasks: [],
                    completed: true,
                    completedAt: nowIso,
                    completedBy: compUids,
                    completedActivityUids: activityUids,
                    completedActivityUid: activityUids[0] || null,
                    createdAt: nowIso,
                    updatedAt: nowIso,
                    lastReviewedAt: nowIso
                });
                hasBatchOps = true;

                if (pts > 0 && activityUids.length === 0) {
                    for (const uid of compUids) {
                        await api.awardAllowancePoints(uid, pointsPerUser);
                    }
                }
                if (pts > 0) {
                    await api.recordDailyCompletion({
                        id: `todo_${quickRef.id}`,
                        itemId: quickRef.id,
                        sourceType: 'todo',
                        isQuickAdd: true,
                        title: item.title,
                        user: compNamesLabel,
                        userUid: compUids[0] || '',
                        userUids: compUids,
                        points: pts,
                        completedAt: nowIso,
                        dateKey: todayKey,
                        ...(activityUids.length > 0 ? { activityUids, activityUid: activityUids[0] } : {})
                    });
                }
                quickCompletedCount++;
                continue;
            }

            const id = item.id;
            const existingRoutineDoc = id ? state.routines?.find(r => r.uid === id) : null;
            const existingTodoDoc = id ? state.todoTasksData?.find(t => t.id === id) : null;
            const existingNiptoTask = id ? state.tasks?.find(t => t.uid === id && !api.isGenericAssignedTask(t)) : null;
            const isRoutineDoc = Boolean(existingRoutineDoc);

            // Safety guard: never mutate/register custom categories or touch custom_tasks for nipto_chore completions
            let catVal = 'Home';
            if (item.action === 'complete' && !existingRoutineDoc && !existingTodoDoc && existingNiptoTask) {
                catVal = existingNiptoTask.category || 'General';
            } else {
                const rawCatName = (item.category || 'Home').trim() || 'Home';
                const isAlreadyKnownVisible = getEligibleTaskCategories().some(c => c.toLowerCase() === rawCatName.toLowerCase());
                const shouldExplicitCreateCat = Boolean(item.isExplicitCategoryCreate || !isAlreadyKnownVisible);
                catVal = registerCustomCategory(rawCatName, shouldExplicitCreateCat) || 'Home';
            }

            if (item.action === 'create') {
                const assigneeUids = resolveStagingAssigneeUids(item);

                const hasTodoSubtasks = item.type !== 'routine' && Array.isArray(item.subtasks) && item.subtasks.length > 0;
                const pts = item.type === 'routine'
                    ? api.clampStep5Points(item.points, 5)
                    : (hasTodoSubtasks ? 0 : api.clampStep5Points(item.points, 5));

                if (item.type === 'routine') {
                    const routineRef = window.getNiptoCollection('routines').doc();
                    const scheduleData = buildCleanRoutineSchedule(item);
                    batch.set(routineRef, {
                        name: item.title,
                        type: 'routine',
                        completionType: 'shared',
                        assignees: assigneeUids,
                        schedule: scheduleData,
                        timeOfDay: scheduleData.timeOfDay,
                        linkedNiptoTask: item.linkedNiptoTask || null,
                        points: pts,
                        overdueAfterHours: 14,
                        frictionTag: item.frictionTag || '',
                        category: catVal,
                        createdBy: doerName,
                        createdAt: nowIso,
                        updatedAt: nowIso,
                        lastReviewedAt: nowIso,
                        lastCompleted: {},
                        lastCompletedBy: {},
                        completionsByDate: {}
                    });
                    hasBatchOps = true;
                } else {
                    const todoRef = window.getNiptoCollection('custom_tasks').doc();
                    const subTasks = (item.subtasks || []).map((s, i) => ({
                        id: (typeof s === 'object' && s.id) || ('st_' + Date.now() + '_' + i),
                        name: typeof s === 'string' ? s : (s.name || s.text || ''),
                        points: api.clampStep5Points(typeof s === 'object' ? s.points : 5, 5),
                        completed: false,
                        createdBy: doerName,
                        createdAt: nowIso
                    })).filter(st => st.name);

                    const effectiveHasSubtasks = subTasks.length > 0;
                    const finalPriority = ['high', 'medium', 'low'].includes(item.priority)
                        ? item.priority
                        : (item.type === 'project' ? 'low' : 'medium');

                    batch.set(todoRef, {
                        name: item.title,
                        type: item.type || 'todo',
                        bucket: item.type === 'project' ? 'project_idea' : 'actionable',
                        category: catVal,
                        location: 'N/A',
                        assignees: assigneeUids,
                        frictionTag: item.frictionTag || '',
                        priority: finalPriority,
                        points: effectiveHasSubtasks ? 0 : pts,
                        ...(effectiveHasSubtasks ? { linkedNiptoTask: null } : {}),
                        description: item.description || '',
                        notes: item.description || '',
                        createdBy: doerName,
                        subTasks: subTasks,
                        completed: false,
                        createdAt: nowIso,
                        updatedAt: nowIso,
                        lastReviewedAt: nowIso
                    });
                    hasBatchOps = true;
                }
                expandCategoryOnReactivation(item.type || 'todo', catVal);
                createdCount++;
            } else if (item.action === 'delete') {
                if (existingRoutineDoc) {
                    batch.delete(window.getNiptoCollection('routines').doc(id));
                    hasBatchOps = true;
                    deletedCount++;
                } else if (existingTodoDoc) {
                    batch.delete(window.getNiptoCollection('custom_tasks').doc(id));
                    hasBatchOps = true;
                    deletedCount++;
                }
            } else if (item.action === 'complete') {
                let compUids = resolveStagingAssigneeUids(item);
                if (compUids.length === 0) {
                    compUids = (Array.isArray(state.activeUsers) && state.activeUsers.length > 0)
                        ? [...state.activeUsers].filter(Boolean)
                        : (doerUid ? [doerUid] : []);
                }
                const compUid = compUids[0] || doerUid;
                const compNamesLabel = compUids
                    .map(uid => ALL_USERS.find(u => u.uid === uid)?.name || 'Someone')
                    .join(', ') || doerName;

                if (existingRoutineDoc) {
                    const defaultRoutinePts = api.getRoutinePoints(existingRoutineDoc);
                    const stagedPts = (item.points !== undefined && item.points !== null)
                        ? api.clampStep5Points(item.points, defaultRoutinePts)
                        : defaultRoutinePts;
                    const overridePts = (Boolean(item.pointsOverridden) || stagedPts !== defaultRoutinePts) ? stagedPts : null;
                    await completeRoutineForDate(id, todayKey, true, compUids.length > 1 ? compUids : compUid, null, overridePts);
                    completedCount++;
                } else if (existingNiptoTask) {
                    const nativePts = Number(existingNiptoTask.value) > 0 ? Number(existingNiptoTask.value) : 5;
                    const useOverride = Boolean(item.pointsOverridden) || (Number(item.points) > 0 && Number(item.points) !== nativePts);
                    const pts = useOverride ? api.clampStep5Points(item.points, 5) : nativePts;
                    const pointsPerUser = Math.ceil(pts / Math.max(1, compUids.length));
                    const choreTitle = item.title || existingNiptoTask.name || 'Chore';

                    let activityUids = [];
                    if (pts > 0 && compUids.length > 0) {
                        try {
                            if (!useOverride && state.apiToken) {
                                activityUids = await api.logActivityToNipto(existingNiptoTask.uid, nowIso, compUids);
                            } else if (useOverride) {
                                activityUids = await api.logCustomPointsToNipto(pts, choreTitle, compUids, nowIso, existingNiptoTask.uid);
                            }
                        } catch (niptoErr) {
                            console.warn("Could not log Brain Dump Nipto chore points:", niptoErr);
                        }
                    }

                    if (pts > 0 && activityUids.length === 0) {
                        for (const uid of compUids) {
                            await api.awardAllowancePoints(uid, pointsPerUser);
                        }
                    }

                    for (let uIdx = 0; uIdx < compUids.length; uIdx++) {
                        const uid = compUids[uIdx];
                        const uObj = ALL_USERS.find(u => u.uid === uid);
                        const actUid = activityUids[uIdx] || '';
                        const actId = actUid ? `nipto_${actUid}` : `nipto_${existingNiptoTask.uid}_${uid}_${Date.now()}_${uIdx}`;
                        await api.recordDailyCompletion({
                            id: actId,
                            itemId: existingNiptoTask.uid,
                            sourceType: 'nipto',
                            title: choreTitle,
                            user: uObj ? uObj.name : compNamesLabel,
                            userUid: uid,
                            points: pointsPerUser,
                            completedAt: nowIso,
                            dateKey: todayKey,
                            ...(actUid ? { activityUid: actUid } : {})
                        });
                    }

                    const normChoreName = normalizeChoreTitle(existingNiptoTask.name);
                    let matchedRoutines = (state.routines || []).filter(r =>
                        r.linkedNiptoTask === existingNiptoTask.uid ||
                        (normChoreName && normalizeChoreTitle(r.name) === normChoreName)
                    );
                    if (matchedRoutines.length > 1) {
                        const todayDateObj = new Date();
                        const byDate = matchedRoutines.filter(r => routineAppliesToDate(r, todayDateObj));
                        if (byDate.length > 0) matchedRoutines = byDate;
                    }
                    if (matchedRoutines.length > 1 && compUids.length > 0) {
                        const byAssignee = matchedRoutines.filter(r =>
                            Array.isArray(r.assignees) && r.assignees.some(uid => compUids.includes(uid))
                        );
                        if (byAssignee.length > 0) matchedRoutines = byAssignee;
                    }
                    for (const routine of matchedRoutines) {
                        const rStatus = getRoutineCompletionForDate(routine, todayKey);
                        if (!rStatus.isDone || rStatus.withoutPoints) {
                            await completeRoutineForDate(routine.uid, todayKey, true, compUid, {
                                completedByChore: true,
                                sourceChoreType: 'nipto',
                                sourceChoreId: existingNiptoTask.uid,
                                activityUids: activityUids || [],
                                points: pts,
                                creditedName: compNamesLabel,
                                completedAt: nowIso
                            });
                        }
                    }
                    completedCount++;
                } else if (existingTodoDoc) {
                    const isContainerTodo = (Array.isArray(existingTodoDoc.subTasks) && existingTodoDoc.subTasks.length > 0)
                        || (Array.isArray(item.subtasks) && item.subtasks.length > 0);
                    const remainingSubPts = isContainerTodo
                        ? (existingTodoDoc.subTasks || []).filter(st => !st.completed).reduce((s, st) => s + api.clampStep5Points(st.points, 5), 0)
                        : 0;
                    const pts = isContainerTodo
                        ? (Boolean(item.pointsOverridden) && Number(item.points) > 0 ? api.clampStep5Points(item.points, 5) : remainingSubPts)
                        : api.clampStep5Points(item.points ?? existingTodoDoc.points, 5);
                    let activityUids = [];
                    if (pts > 0) {
                        try {
                            activityUids = await api.logCustomPointsToNipto(
                                pts,
                                item.title || existingTodoDoc.name || 'To-Do',
                                compUids,
                                nowIso,
                                existingTodoDoc.linkedNiptoTask || null
                            );
                        } catch (niptoErr) {
                            console.warn("Could not log Brain Dump To-Do points to Nipto API:", niptoErr);
                        }
                    }
                    const todoUpdatePayload = {
                        completed: true,
                        completedAt: nowIso,
                        completedBy: compUids,
                        completedActivityUids: activityUids,
                        completedActivityUid: activityUids[0] || null,
                        ...(!isContainerTodo ? { points: pts } : {}),
                        lastReviewedAt: nowIso,
                        updatedAt: nowIso
                    };
                    if (isContainerTodo && Array.isArray(existingTodoDoc.subTasks)) {
                        todoUpdatePayload.subTasks = existingTodoDoc.subTasks.map(st => st.completed ? st : {
                            ...st,
                            completed: true,
                            completedAt: nowIso,
                            completedBy: compNamesLabel,
                            completedByUids: compUids
                        });
                    }
                    batch.update(window.getNiptoCollection('custom_tasks').doc(id), todoUpdatePayload);
                    hasBatchOps = true;
                    if (pts > 0 && activityUids.length === 0) {
                        const splitPts = Math.ceil(pts / Math.max(1, compUids.length));
                        for (const uid of compUids) {
                            await api.awardAllowancePoints(uid, splitPts);
                        }
                    }
                    if (pts > 0) {
                        await api.recordDailyCompletion({
                            id: `todo_${id}`,
                            itemId: id,
                            sourceType: 'todo',
                            title: item.title || existingTodoDoc.name || 'To-Do',
                            user: compNamesLabel,
                            userUid: compUid,
                            userUids: compUids,
                            points: pts,
                            completedAt: nowIso,
                            dateKey: todayKey,
                            ...(activityUids.length > 0 ? { activityUids, activityUid: activityUids[0] } : {})
                        });
                    }

                    const linkedRoutine = findMatchingRoutineForChore(existingTodoDoc, 'todo');
                    if (linkedRoutine) {
                        const rStatus = getRoutineCompletionForDate(linkedRoutine, todayKey);
                        if (!rStatus.isDone || rStatus.withoutPoints) {
                            await completeRoutineForDate(linkedRoutine.uid, todayKey, true, compUid, {
                                completedByChore: true,
                                sourceChoreType: 'todo',
                                sourceChoreId: id,
                                activityUids,
                                points: pts,
                                creditedName: compNamesLabel,
                                completedAt: nowIso
                            });
                        }
                    }
                    completedCount++;
                } else {
                    // Safety fallback: if target doc disappeared, log as quick_complete so points aren't lost
                    const pts = api.clampStep5Points(item.points, 5);
                    const chosenTask = api.findGenericAssignedTaskByPoints(pts);
                    const linkedNiptoTask = chosenTask ? chosenTask.uid : null;
                    const pointsPerUser = Math.ceil(pts / Math.max(1, compUids.length));
                    let activityUids = [];
                    if (pts > 0 && compUids.length > 0) {
                        try {
                            activityUids = await api.logCustomPointsToNipto(pts, item.title, compUids, nowIso, linkedNiptoTask);
                        } catch (niptoErr) {
                            console.warn("Could not log Brain Dump fallback quick task points:", niptoErr);
                        }
                    }
                    const quickRef = window.getNiptoCollection('custom_tasks').doc();
                    batch.set(quickRef, {
                        name: item.title,
                        type: 'todo',
                        bucket: 'actionable',
                        category: QUICK_ADD_CATEGORY,
                        location: 'N/A',
                        priority: 'medium',
                        points: pts,
                        assignees: compUids,
                        linkedNiptoTask: linkedNiptoTask,
                        frictionTag: item.frictionTag || 'quick',
                        description: item.description || '',
                        notes: item.description ? item.description : 'Quick added points',
                        createdBy: doerName,
                        subTasks: [],
                        completed: true,
                        completedAt: nowIso,
                        completedBy: compUids,
                        completedActivityUids: activityUids,
                        completedActivityUid: activityUids[0] || null,
                        createdAt: nowIso,
                        updatedAt: nowIso,
                        lastReviewedAt: nowIso
                    });
                    hasBatchOps = true;
                    if (pts > 0 && activityUids.length === 0) {
                        for (const uid of compUids) {
                            await api.awardAllowancePoints(uid, pointsPerUser);
                        }
                    }
                    if (pts > 0) {
                        await api.recordDailyCompletion({
                            id: `todo_${quickRef.id}`,
                            itemId: quickRef.id,
                            sourceType: 'todo',
                            isQuickAdd: true,
                            title: item.title,
                            user: compNamesLabel,
                            userUid: compUid,
                            userUids: compUids,
                            points: pts,
                            completedAt: nowIso,
                            dateKey: todayKey,
                            ...(activityUids.length > 0 ? { activityUids, activityUid: activityUids[0] } : {})
                        });
                    }
                    quickCompletedCount++;
                }
            } else {
                // action === 'update'
                let nextAssignees = null;
                if (item.keepExistingAssignees) {
                    nextAssignees = Array.isArray(item.existingAssigneeUids) ? [...item.existingAssigneeUids] : null;
                } else {
                    nextAssignees = resolveStagingAssigneeUids(item);
                }

                if (existingRoutineDoc) {
                    const scheduleData = buildCleanRoutineSchedule(item);
                    batch.update(window.getNiptoCollection('routines').doc(id), {
                        name: item.title,
                        category: catVal,
                        points: api.clampStep5Points(item.points, 5),
                        priority: item.priority || 'medium',
                        frictionTag: item.frictionTag || '',
                        ...(nextAssignees !== null ? { assignees: nextAssignees } : {}),
                        schedule: scheduleData,
                        timeOfDay: scheduleData.timeOfDay,
                        linkedNiptoTask: item.linkedNiptoTask || null,
                        updatedAt: nowIso,
                        lastReviewedAt: nowIso
                    });
                    hasBatchOps = true;
                    expandCategoryOnReactivation(item.type || 'routine', catVal);
                    updatedCount++;
                } else if (existingTodoDoc) {
                    if (item.type === 'routine') {
                        const newRoutineRef = window.getNiptoCollection('routines').doc();
                        const scheduleData = buildCleanRoutineSchedule(item);
                        const convertedAssignees = nextAssignees !== null ? nextAssignees : [];
                        batch.set(newRoutineRef, {
                            name: item.title,
                            type: 'routine',
                            completionType: 'shared',
                            assignees: convertedAssignees,
                            schedule: scheduleData,
                            timeOfDay: scheduleData.timeOfDay,
                            linkedNiptoTask: item.linkedNiptoTask || null,
                            points: api.clampStep5Points(item.points, 5),
                            category: catVal,
                            priority: item.priority || 'medium',
                            frictionTag: item.frictionTag || '',
                            createdAt: nowIso,
                            updatedAt: nowIso,
                            lastReviewedAt: nowIso,
                            completionsByDate: {}
                        });
                        batch.delete(window.getNiptoCollection('custom_tasks').doc(id));
                        hasBatchOps = true;
                    } else {
                        const existingTaskDoc = existingTodoDoc || item.current;
                        const existingSubList = Array.isArray(existingTaskDoc?.subTasks) ? existingTaskDoc.subTasks : [];
                        let nextSubTasks = null;
                        if (Array.isArray(item.subtasks) && item.subtasks.length > 0) {
                            nextSubTasks = item.subtasks.map((s, i) => {
                                const subName = (typeof s === 'string' ? s : (s?.name || s?.text || '')).trim();
                                if (!subName) return null;
                                const prevSt = existingSubList.find(es =>
                                    (typeof s === 'object' && s.id && es.id === s.id) ||
                                    ((es.name || es.text || '').trim().toLowerCase() === subName.toLowerCase())
                                );
                                return {
                                    id: (typeof s === 'object' && s.id) || prevSt?.id || ('st_' + Date.now() + '_' + i),
                                    name: subName,
                                    points: api.clampStep5Points(typeof s === 'object' ? s.points : prevSt?.points, 5),
                                    completed: prevSt ? Boolean(prevSt.completed) : false,
                                    completedAt: prevSt?.completedAt ?? null,
                                    completedBy: prevSt?.completedBy ?? null,
                                    completedByUids: Array.isArray(prevSt?.completedByUids) ? prevSt.completedByUids : [],
                                    completedActivityUids: Array.isArray(prevSt?.completedActivityUids) ? prevSt.completedActivityUids : [],
                                    completedActivityUid: prevSt?.completedActivityUid ?? null,
                                    linkedNiptoTask: prevSt?.linkedNiptoTask ?? null,
                                    createdBy: prevSt?.createdBy || doerName,
                                    createdAt: prevSt?.createdAt || nowIso
                                };
                            }).filter(Boolean);
                        } else if (Array.isArray(item.subtasks) && item.subtasks.length === 0 && existingSubList.length > 0) {
                            nextSubTasks = [];
                        }

                        const hasUpdatedSubtasks = Array.isArray(nextSubTasks)
                            ? nextSubTasks.length > 0
                            : existingSubList.length > 0;

                        const updates = {
                            name: item.title,
                            type: item.type,
                            bucket: item.type === 'project' ? 'project_idea' : 'actionable',
                            category: catVal,
                            ...(nextAssignees !== null ? { assignees: nextAssignees } : {}),
                            points: hasUpdatedSubtasks ? 0 : api.clampStep5Points(item.points, 5),
                            ...(hasUpdatedSubtasks ? { linkedNiptoTask: null } : {}),
                            priority: item.priority || (item.type === 'project' ? 'low' : 'medium'),
                            frictionTag: item.frictionTag || '',
                            description: item.description !== undefined ? item.description : '',
                            notes: item.description !== undefined ? item.description : '',
                            updatedAt: nowIso,
                            lastReviewedAt: nowIso
                        };
                        if (nextSubTasks !== null) {
                            updates.subTasks = nextSubTasks;
                        }
                        batch.update(window.getNiptoCollection('custom_tasks').doc(id), updates);
                        hasBatchOps = true;
                    }
                    expandCategoryOnReactivation(item.type || 'todo', catVal);
                    updatedCount++;
                }
            }
        }

        if (hasBatchOps) {
            await batch.commit();
        }
        const summaryToastParts = [`${createdCount} added`];
        if (quickCompletedCount > 0) summaryToastParts.push(`${quickCompletedCount} quick-logged`);
        summaryToastParts.push(`${updatedCount} updated`, `${completedCount} completed`, `${deletedCount} deleted`);
        showToast("unified_ok", `Applied ${selected.length} changes (${summaryToastParts.join(', ')})!`, 0, "");
        clearBrainDumpStaging();
        const inputEl = document.getElementById('brainDumpInput');
        if (inputEl) inputEl.value = "";

        rebuildCompletedToday();
        renderDoneTodayFeed();
        renderTodoTasks();
        renderRollingSchedule();
        renderBulkTriageList();
        updateLeaderboardUI();
    } catch (err) {
        console.error("Batch update error:", err);
        alert("Failed to apply changes: " + err.message);
    } finally {
        isApplyingStaging = false;
        if (applyBtn && applyBtn.isConnected) {
            applyBtn.disabled = false;
            applyBtn.innerHTML = prevApplyHtml;
        }
    }
}

export const commitBrainDumpToFirestore = applyUnifiedStagingToFirestore;
export const applyRambleUpdatesToFirestore = applyUnifiedStagingToFirestore;
export function switchBrainDumpMode() {}
export const analyzeRambleWithGemini = parseWithGemini;
export const renderRambleDiffStaging = renderBrainDumpStaging;
export function updateRambleRow(idx, field, val) { updateStagingItem(idx, field, val); }
export function updateRambleProp(idx, prop, val) { updateStagingItem(idx, prop, val); }
export const toggleAllRambleRows = toggleAllStagingRows;
export const clearRambleStaging = clearBrainDumpStaging;

// ==========================================
// 5. BULK TRIAGE & MANAGEMENT OVERHAUL
// ==========================================
export function switchManageSubtab(subtab) {
    state.manageSubtab = subtab;
    if (subtab === 'todos') state.bulkTypeFilter = 'todo';
    else if (subtab === 'routines') state.bulkTypeFilter = 'routine';
    else state.bulkTypeFilter = subtab || 'all';
    renderBulkTriageList();
}

export function filterManageList(query) {
    state.manageSearchQuery = (query || '').toLowerCase().trim();
    renderBulkTriageList();
}

export function setBulkTypeFilter(type) {
    state.bulkTypeFilter = type;
    renderBulkTriageList();
}

export function setBulkCategoryFilter(cat) {
    state.bulkCategoryFilter = cat;
    renderBulkTriageList();
}

export function setBulkPriorityFilter(pri) {
    state.bulkPriorityFilter = pri;
    renderBulkTriageList();
}

export function setBulkOwnershipFilter(own) {
    state.bulkOwnershipFilter = own;
    renderBulkTriageList();
}

export function setBulkSortBy(sortBy) {
    state.bulkSortBy = sortBy;
    renderBulkTriageList();
}

export async function updateInlineTaskField(sourceType, id, field, value) {
    const nowIso = new Date().toISOString();
    if (field === 'category') {
        value = registerCustomCategory(value) || 'Home';
    } else if (field === 'points') {
        if (sourceType === 'todo') {
            const existingTodo = state.todoTasksData?.find(item => item.id === id);
            if (existingTodo && Array.isArray(existingTodo.subTasks) && existingTodo.subTasks.length > 0) {
                value = 0;
            } else {
                value = api.clampStep5Points(value, 5);
            }
        } else {
            value = api.clampStep5Points(value, 5);
        }
    }
    try {
        if (sourceType === 'routine') {
            if (field === 'linkedNiptoTask') {
                const cleanUid = typeof value === 'string' ? value.trim() : '';
                const matchedTask = cleanUid
                    ? (state.tasks || []).find(t => t && t.uid === cleanUid && !api.isGenericAssignedTask(t))
                    : null;
                const linkedUid = matchedTask ? matchedTask.uid : null;
                const updates = {
                    linkedNiptoTask: linkedUid,
                    updatedAt: nowIso,
                    lastReviewedAt: nowIso
                };
                if (matchedTask && Number(matchedTask.value) > 0) {
                    updates.points = api.clampStep5Points(matchedTask.value, 5);
                }
                await api.updateFirestoreDocument('routines', id, updates);
                const r = state.routines?.find(item => item.uid === id);
                if (r) {
                    Object.assign(r, updates);
                }
                showToast("inline_ok", linkedUid ? `Linked Nipto chore!` : `Unlinked Nipto chore!`, 0, "");
                renderTodoTasks();
                renderBulkTriageList();
                renderRollingSchedule();
                return;
            }
            await api.updateFirestoreDocument('routines', id, {
                [field]: value,
                updatedAt: nowIso,
                lastReviewedAt: nowIso
            });
            const r = state.routines?.find(item => item.uid === id);
            if (r) {
                r[field] = value;
                r.updatedAt = nowIso;
                r.lastReviewedAt = nowIso;
            }
        } else {
            const updates = {
                [field]: value,
                updatedAt: nowIso,
                lastReviewedAt: nowIso
            };
            if (field === 'type') {
                updates.bucket = (value === 'project') ? 'project_idea' : 'actionable';
            }
            if (field === 'description') {
                updates.notes = value;
            }
            await api.updateFirestoreDocument('custom_tasks', id, updates);
            const t = state.todoTasksData?.find(item => item.id === id);
            if (t) {
                t[field] = value;
                if (field === 'type') t.bucket = updates.bucket;
                if (field === 'description') t.notes = value;
                t.updatedAt = nowIso;
                t.lastReviewedAt = nowIso;
            }
        }
        showToast("inline_ok", `Updated ${field}!`, 0, "");
        renderTodoTasks();
        if (field === 'category') renderBulkTriageList();
    } catch (e) {
        console.error("Inline update failed:", e);
        alert("Failed to update field: " + e.message);
    }
}

export function toggleBulkSectionCollapse(sectionKey) {
    if (!state.userPrefs.bulkCollapsedSections) state.userPrefs.bulkCollapsedSections = {};
    const curr = !!state.userPrefs.bulkCollapsedSections[sectionKey];
    state.userPrefs.bulkCollapsedSections[sectionKey] = !curr;
    saveCloudPreference('bulkCollapsedSections', state.userPrefs.bulkCollapsedSections);
    renderBulkTriageList();
}

export function toggleBulkShowArchivedDone() {
    state.showArchivedDoneInBulk = !state.showArchivedDoneInBulk;
    if (!state.showArchivedDoneInBulk) {
        (state.todoTasksData || []).forEach(t => {
            if (isCompletedTodoExpired(t)) {
                state.selectedTodoIds.delete(t.id);
            }
        });
    }
    renderBulkTriageList();
}

function getFilteredBulkData() {
    const query = state.manageSearchQuery || '';
    if (!state.bulkTypeFilter) state.bulkTypeFilter = 'all';
    const typeFilter = state.bulkTypeFilter;
    if (state.bulkCategoryFilter && state.bulkCategoryFilter !== 'all' && !isCategoryVisibleForTasks(state.bulkCategoryFilter)) {
        state.bulkCategoryFilter = 'all';
    }
    const categoryFilter = state.bulkCategoryFilter || 'all';
    const priorityFilter = state.bulkPriorityFilter || 'all';
    const ownershipFilter = state.bulkOwnershipFilter || 'all';
    const sortBy = state.bulkSortBy || 'default';
    const showArchivedDone = Boolean(state.showArchivedDoneInBulk);

    const activeUid = state.activeUsers[0] || (ALL_USERS[0]?.uid || '');
    const allRawTodos = (state.todoTasksData || [])
        .filter(t => !isInternalLockedCategory(t.category || 'Home'))
        .map(normalizeTask);
    const archivedDoneCount = allRawTodos.filter(t => isCompletedTodoExpired(t)).length;

    if (!showArchivedDone) {
        allRawTodos.forEach(t => {
            if (isCompletedTodoExpired(t)) state.selectedTodoIds.delete(t.id);
        });
    }

    const allTodos = showArchivedDone
        ? allRawTodos
        : allRawTodos.filter(t => !isCompletedTodoExpired(t));
    const allRoutines = (state.routines || []).filter(r => !isInternalLockedCategory(r.category || 'Home'));

    function getPriorityWeight(p) {
        if (!p) return 2;
        const lp = p.toLowerCase();
        if (lp === 'high') return 3;
        if (lp === 'medium') return 2;
        if (lp === 'low') return 1;
        return 2;
    }

    function matchesCat(cat) {
        if (categoryFilter === 'all') return true;
        return (cat || 'Home').toLowerCase() === categoryFilter.toLowerCase();
    }

    function matchesPri(pri) {
        if (priorityFilter === 'all') return true;
        return (pri || 'medium').toLowerCase() === priorityFilter.toLowerCase();
    }

    function matchesOwn(assignees = []) {
        if (ownershipFilter === 'all') return true;
        const own = classifyTaskOwnership({ assignees }, activeUid, ALL_USERS);
        if (ownershipFilter === 'me') return own.assignees.includes(activeUid);
        if (ownershipFilter === 'individual') return !own.isAnyone && own.assignees.length === 1;
        if (ownershipFilter === 'shared') return own.isAnyone || own.assignees.length > 1;
        if (ownershipFilter === 'unassigned') return own.isAnyone;
        return true;
    }

    let filteredTasks = allTodos.filter(t => matchesCat(t.category) && matchesPri(t.priority) && matchesOwn(t.assignees));
    if (query) {
        filteredTasks = filteredTasks.filter(t => {
            const nameMatch = (t.name || '').toLowerCase().includes(query);
            const descMatch = (t.description || '').toLowerCase().includes(query);
            const catMatch = (t.category || '').toLowerCase().includes(query);
            const creatorMatch = (t.createdBy || '').toLowerCase().includes(query);
            return nameMatch || descMatch || catMatch || creatorMatch;
        });
    }

    let filteredRoutines = allRoutines.filter(r => matchesCat(r.category) && matchesPri(r.priority) && matchesOwn(r.assignees));
    if (query) {
        filteredRoutines = filteredRoutines.filter(r => {
            const nameMatch = (r.name || '').toLowerCase().includes(query);
            const catMatch = (r.category || '').toLowerCase().includes(query);
            return nameMatch || catMatch;
        });
    }

    function sortTasks(list) {
        return list.slice().sort((a, b) => {
            if (a.completed !== b.completed) return a.completed ? 1 : -1;

            if (sortBy === 'priority') {
                const pA = getPriorityWeight(a.priority);
                const pB = getPriorityWeight(b.priority);
                if (pA !== pB) return pB - pA;
                return (b.points || 5) - (a.points || 5);
            } else if (sortBy === 'points') {
                return (b.points || 5) - (a.points || 5);
            } else if (sortBy === 'category') {
                return (a.category || 'Home').localeCompare(b.category || 'Home');
            } else if (sortBy === 'title') {
                return (a.name || '').localeCompare(b.name || '');
            } else {
                const pA = getPriorityWeight(a.priority);
                const pB = getPriorityWeight(b.priority);
                if (pA !== pB) return pB - pA;
                return (toMillisSafe(b.createdAt) || 0) - (toMillisSafe(a.createdAt) || 0);
            }
        });
    }

    function sortRoutines(list) {
        const todayKey = getLocalTodayKey();
        return list.slice().sort((a, b) => {
            const aDone = isRoutineCompletedOnDate(a, todayKey);
            const bDone = isRoutineCompletedOnDate(b, todayKey);
            if (aDone !== bDone) return aDone ? 1 : -1;

            if (sortBy === 'priority') {
                const pA = getPriorityWeight(a.priority);
                const pB = getPriorityWeight(b.priority);
                if (pA !== pB) return pB - pA;
                return api.getRoutinePoints(b) - api.getRoutinePoints(a);
            } else if (sortBy === 'points') {
                return api.getRoutinePoints(b) - api.getRoutinePoints(a);
            } else if (sortBy === 'category') {
                return (a.category || 'Home').localeCompare(b.category || 'Home');
            } else {
                return (a.name || '').localeCompare(b.name || '');
            }
        });
    }

    const todosList = sortTasks(filteredTasks.filter(t => t.type === 'todo'));
    const projectsList = sortTasks(filteredTasks.filter(t => t.type === 'project'));
    const routinesList = sortRoutines(filteredRoutines);

    return {
        typeFilter,
        categoryFilter,
        priorityFilter,
        ownershipFilter,
        sortBy,
        showArchivedDone,
        archivedDoneCount,
        allTodos,
        allRoutines,
        todosList,
        projectsList,
        routinesList
    };
}

export function renderBulkTriageList() {
    const container = document.getElementById('bulkTriageContainer');
    if (!container) return;

    const {
        typeFilter,
        categoryFilter,
        priorityFilter,
        ownershipFilter,
        sortBy,
        showArchivedDone,
        archivedDoneCount,
        allTodos,
        allRoutines,
        todosList,
        projectsList,
        routinesList
    } = getFilteredBulkData();

    const collapsedSections = state.userPrefs.bulkCollapsedSections || {};
    const totalSelected = state.selectedTodoIds.size + state.selectedRoutineIds.size;
    updateBulkActionBarVisibility(totalSelected);

    const visibleCategoryOptions = Array.from(new Set([
        ...getEligibleTaskCategories(),
        ...allTodos.map(t => (t.category || 'Home').trim()).filter(isCategoryVisibleForTasks),
        ...allRoutines.map(r => (r.category || 'Home').trim()).filter(isCategoryVisibleForTasks)
    ])).sort((a, b) => a.localeCompare(b));

    const bulkCatOptionsHtml = visibleCategoryOptions.map(cat =>
        `<option value="${escapeHtml(cat)}" ${categoryFilter.toLowerCase() === cat.toLowerCase() ? 'selected' : ''}>${escapeHtml(cat)}</option>`
    ).join('');

    const visibleTodosForSelect = typeFilter === 'todo'
        ? todosList
        : (typeFilter === 'project' ? projectsList : (typeFilter === 'all' ? [...todosList, ...projectsList] : []));
    const visibleRoutinesForSelect = (typeFilter === 'routine' || typeFilter === 'all') ? routinesList : [];
    const totalVisibleCount = visibleTodosForSelect.length + visibleRoutinesForSelect.length;
    const allVisibleChecked = totalVisibleCount > 0 &&
        visibleTodosForSelect.every(t => state.selectedTodoIds.has(t.id)) &&
        visibleRoutinesForSelect.every(r => state.selectedRoutineIds.has(r.uid));

    function renderBulkTaskRow(t) {
        const isChecked = state.selectedTodoIds.has(t.id);
        const isCompleted = !!t.completed;
        const catCombobox = renderCategoryCombobox({
            value: t.category || 'Home',
            placeholder: 'Category...',
            onChangeExpr: `updateInlineTaskField('todo', '${t.id}', 'category', this.value)`,
            compact: true,
            style: 'width: 120px;'
        });

        return `
        <div class="bulk-triage-row" style="display: flex; flex-direction: column; gap: 6px; padding: 10px; border-radius: 6px; border-bottom: 1px solid var(--border-color); background: ${isChecked ? 'rgba(37, 99, 235, 0.05)' : (isCompleted ? 'var(--bg-color)' : 'transparent')}; opacity: ${isCompleted ? 0.65 : 1};">
            <div style="display: flex; align-items: center; gap: 8px; flex-wrap: wrap;">
                <label class="bulk-select-cb-wrap" title="Select item for batch editing">
                    <input type="checkbox" class="bulk-select-cb" ${isChecked ? 'checked' : ''} onchange="toggleBulkItem('todo', '${t.id}', this.checked)">
                    <span class="bulk-select-label">Select</span>
                </label>

                <input type="text" value="${escapeHtml(t.name)}" onchange="updateInlineTaskField('todo', '${t.id}', 'name', this.value)" style="flex: 1; min-width: 140px; padding: 4px 8px; font-size: 13px; font-weight: 700; border-radius: 4px; border: 1px solid var(--border-color); text-decoration: ${isCompleted ? 'line-through' : 'none'}; box-sizing: border-box; background: var(--bg-color); color: var(--text-main);">

                <div style="display: flex; gap: 6px; align-items: center; margin-left: auto;">
                    <button type="button" class="btn-row-complete ${isCompleted ? 'is-done' : ''}" onclick="toggleTaskStatus('${t.id}', ${isCompleted})" title="${isCompleted ? 'Completed - click to undo' : 'Mark chore complete and award points'}">
                        ${isCompleted ? '&#x2714; Done (Undo)' : '&#x2714; Mark Done'}
                    </button>
                    <button type="button" class="action-btn" onclick="editTask('${t.id}')" title="Full Edit Modal" style="padding: 4px 8px; font-size: 11px;">&#x270E;</button>
                    <button type="button" class="action-btn" onclick="deleteTask('${t.id}')" title="Delete Task" style="padding: 4px 8px; font-size: 11px; color: var(--danger);">&#x1F5D1;</button>
                </div>
            </div>

            <div class="bulk-row-meta" style="display: flex; gap: 8px; align-items: center; flex-wrap: wrap; margin-left: 58px; font-size: 12px;">
                <label style="display: flex; align-items: center; gap: 3px; font-size: 11px; color: var(--text-muted);">
                    Type:
                    <select onchange="updateInlineTaskField('todo', '${t.id}', 'type', this.value)" style="padding: 2px 5px; font-size: 11px; border-radius: 4px; border: 1px solid var(--border-color);">
                        <option value="todo" ${t.type === 'todo' ? 'selected' : ''}>To-Do</option>
                        <option value="project" ${t.type === 'project' ? 'selected' : ''}>Project</option>
                    </select>
                </label>

                <label style="display: flex; align-items: center; gap: 3px; font-size: 11px; color: var(--text-muted);">
                    Priority:
                    <select onchange="updateInlineTaskField('todo', '${t.id}', 'priority', this.value)" style="padding: 2px 5px; font-size: 11px; border-radius: 4px; border: 1px solid var(--border-color);">
                        <option value="high" ${t.priority === 'high' ? 'selected' : ''}>High</option>
                        <option value="medium" ${t.priority === 'medium' ? 'selected' : ''}>Medium</option>
                        <option value="low" ${t.priority === 'low' ? 'selected' : ''}>Low</option>
                    </select>
                </label>

                <label style="display: flex; align-items: center; gap: 3px; font-size: 11px; color: var(--text-muted);">
                    Points:
                    ${(Array.isArray(t.subTasks) && t.subTasks.length > 0)
                        ? `<input type="number" value="0" min="0" disabled title="Container task: points awarded per subtask" style="width: 45px; padding: 2px 4px; font-size: 11px; border-radius: 4px; border: 1px solid var(--border-color); text-align: center; opacity: 0.7;">`
                        : `<input type="number" value="${api.clampStep5Points(t.points, 5)}" min="5" max="100" step="5" onchange="const p = window._clampStep5Staging(this.value); this.value = p; updateInlineTaskField('todo', '${t.id}', 'points', p);" style="width: 48px; padding: 2px 4px; font-size: 11px; border-radius: 4px; border: 1px solid var(--border-color); text-align: center;">`
                    }
                </label>

                <div style="display: flex; align-items: center; gap: 3px; font-size: 11px; color: var(--text-muted);">
                    <span>Cat:</span>
                    ${catCombobox}
                </div>

                <button type="button" class="action-btn" onclick="const d = document.getElementById('bulk-desc-${t.id}'); d.style.display = (d.style.display === 'none' ? 'block' : 'none');" style="padding: 2px 6px; font-size: 10px;">
                    ${t.description ? '&#x1F4DD; Note' : '+ Note'}
                </button>
            </div>

            <div id="bulk-desc-${t.id}" class="bulk-row-meta" style="display: none; margin-left: 58px; margin-top: 4px;">
                <input type="text" value="${escapeHtml(t.description || '')}" placeholder="Optional details/description..." onchange="updateInlineTaskField('todo', '${t.id}', 'description', this.value)" style="width: 100%; padding: 4px 8px; font-size: 12px; border-radius: 4px; border: 1px solid var(--border-color); box-sizing: border-box; background: var(--bg-color); color: var(--text-main);">
            </div>
        </div>
        `;
    }

    function renderBulkRoutineRow(r) {
        const isChecked = state.selectedRoutineIds.has(r.uid);
        const freq = isDailyRoutine(r) ? 'daily' : 'weekly';
        const pts = api.getRoutinePoints(r);
        const todayKey = getLocalTodayKey();
        const isDoneToday = isRoutineCompletedOnDate(r, todayKey);

        const toggleRoutineCall = isDoneToday
            ? 'undoRoutineForDate(\'' + r.uid + '\', \'' + todayKey + '\')'
            : 'completeRoutineForDate(\'' + r.uid + '\', \'' + todayKey + '\', true)';

        const catCombobox = renderCategoryCombobox({
            value: r.category || 'Home',
            placeholder: 'Category...',
            onChangeExpr: `updateInlineTaskField('routine', '${r.uid}', 'category', this.value)`,
            compact: true,
            style: 'width: 120px;'
        });

        const linkedOptionsHtml = buildLinkedNiptoTaskOptionsHtml(r.linkedNiptoTask || '');

        return `
        <div class="bulk-triage-row" style="display: flex; flex-direction: column; gap: 6px; padding: 10px; border-radius: 6px; border-bottom: 1px solid var(--border-color); background: ${isChecked ? 'rgba(37, 99, 235, 0.05)' : (isDoneToday ? 'var(--bg-color)' : 'transparent')}; opacity: ${isDoneToday ? 0.7 : 1};">
            <div style="display: flex; align-items: center; gap: 8px; flex-wrap: wrap;">
                <label class="bulk-select-cb-wrap" title="Select routine for batch editing">
                    <input type="checkbox" class="bulk-select-cb" ${isChecked ? 'checked' : ''} onchange="toggleBulkItem('routine', '${r.uid}', this.checked)">
                    <span class="bulk-select-label">Select</span>
                </label>

                <input type="text" value="${escapeHtml(r.name)}" onchange="updateInlineTaskField('routine', '${r.uid}', 'name', this.value)" style="flex: 1; min-width: 140px; padding: 4px 8px; font-size: 13px; font-weight: 700; border-radius: 4px; border: 1px solid var(--border-color); text-decoration: ${isDoneToday ? 'line-through' : 'none'}; box-sizing: border-box; background: var(--bg-color); color: var(--text-main);">

                <div style="display: flex; gap: 6px; align-items: center; margin-left: auto;">
                    <button type="button" class="btn-row-complete ${isDoneToday ? 'is-done' : ''}" onclick="${toggleRoutineCall}" title="${isDoneToday ? 'Completed today - click to undo' : 'Mark routine done today'}">
                        ${isDoneToday ? '&#x2714; Done (Undo)' : '&#x2714; Mark Done'}
                    </button>
                    <button type="button" class="action-btn" onclick="editRoutine('${r.uid}')" title="Edit Routine" style="padding: 4px 8px; font-size: 11px;">&#x270E;</button>
                    <button type="button" class="action-btn" onclick="deleteRoutine('${r.uid}')" title="Delete Routine" style="padding: 4px 8px; font-size: 11px; color: var(--danger);">&#x1F5D1;</button>
                </div>
            </div>

            <div class="bulk-row-meta" style="display: flex; gap: 8px; align-items: center; flex-wrap: wrap; margin-left: 58px; font-size: 12px;">
                <label style="display: flex; align-items: center; gap: 3px; font-size: 11px; color: var(--text-muted);">
                    Schedule:
                    <select onchange="updateRoutineScheduleInline('${r.uid}', this.value)" style="padding: 2px 5px; font-size: 11px; border-radius: 4px; border: 1px solid var(--border-color);">
                        <option value="daily" ${freq === 'daily' ? 'selected' : ''}>Daily</option>
                        <option value="weekly" ${freq === 'weekly' ? 'selected' : ''}>Weekly</option>
                    </select>
                </label>

                <label style="display: flex; align-items: center; gap: 3px; font-size: 11px; color: var(--text-muted);">
                    Priority:
                    <select onchange="updateInlineTaskField('routine', '${r.uid}', 'priority', this.value)" style="padding: 2px 5px; font-size: 11px; border-radius: 4px; border: 1px solid var(--border-color);">
                        <option value="high" ${r.priority === 'high' ? 'selected' : ''}>High</option>
                        <option value="medium" ${r.priority === 'medium' || !r.priority ? 'selected' : ''}>Medium</option>
                        <option value="low" ${r.priority === 'low' ? 'selected' : ''}>Low</option>
                    </select>
                </label>

                <label style="display: flex; align-items: center; gap: 3px; font-size: 11px; color: var(--text-muted);">
                    Points:
                    <input type="number" value="${api.clampStep5Points(pts, 5)}" min="5" max="100" step="5" onchange="const p = window._clampStep5Staging(this.value); this.value = p; updateInlineTaskField('routine', '${r.uid}', 'points', p);" style="width: 48px; padding: 2px 4px; font-size: 11px; border-radius: 4px; border: 1px solid var(--border-color); text-align: center;">
                </label>

                <div style="display: flex; align-items: center; gap: 3px; font-size: 11px; color: var(--text-muted);">
                    <span>Cat:</span>
                    ${catCombobox}
                </div>

                <label style="display: flex; align-items: center; gap: 3px; font-size: 11px; color: var(--text-muted);">
                    Nipto:
                    <select onchange="updateInlineTaskField('routine', '${r.uid}', 'linkedNiptoTask', this.value)" style="max-width: 190px; padding: 2px 5px; font-size: 11px; border-radius: 4px; border: 1px solid var(--border-color);">
                        ${linkedOptionsHtml}
                    </select>
                </label>

                <span style="font-size: 10px; color: var(--text-muted);">
                    ${escapeHtml(r.timeOfDay || 'Anytime')}
                </span>
            </div>
        </div>
        `;
    }

    const archivedBadgeCount = archivedDoneCount > 0 ? ` (${archivedDoneCount})` : '';
    const archivedToggleLabel = showArchivedDone
        ? `Showing Archived Done${archivedBadgeCount}`
        : `Show Archived Done (>3d)${archivedBadgeCount}`;

    let html = `
    <div style="display: flex; gap: 8px; flex-wrap: wrap; align-items: center; padding: 10px 14px; background: var(--bg-color); border: 1px solid var(--border-color); border-bottom: none; border-radius: 8px 8px 0 0;">
        <div style="display: flex; gap: 6px; flex-wrap: wrap; align-items: center;">
            <button class="filter-pill ${typeFilter === 'all' ? 'active' : ''}" onclick="setBulkTypeFilter('all')">All</button>
            <button class="filter-pill ${typeFilter === 'todo' ? 'active' : ''}" onclick="setBulkTypeFilter('todo')">&#x26A1; To-Dos</button>
            <button class="filter-pill ${typeFilter === 'project' ? 'active' : ''}" onclick="setBulkTypeFilter('project')">&#x1F4A1; Projects</button>
            <button class="filter-pill ${typeFilter === 'routine' ? 'active' : ''}" onclick="setBulkTypeFilter('routine')">&#x21BB; Routines</button>
            <button type="button" class="filter-pill ${showArchivedDone ? 'active' : ''}" onclick="toggleBulkShowArchivedDone()" title="Show or hide completed to-dos finished more than 3 days ago">${archivedToggleLabel}</button>
        </div>

        <select class="todo-compact-select" onchange="setBulkCategoryFilter(this.value)" title="Filter by Category">
            <option value="all" ${categoryFilter === 'all' ? 'selected' : ''}>Category: All</option>
            ${bulkCatOptionsHtml}
        </select>

        <select class="todo-compact-select" onchange="setBulkPriorityFilter(this.value)" title="Filter by Priority">
            <option value="all" ${priorityFilter === 'all' ? 'selected' : ''}>Priority: All</option>
            <option value="high" ${priorityFilter === 'high' ? 'selected' : ''}>High</option>
            <option value="medium" ${priorityFilter === 'medium' ? 'selected' : ''}>Medium</option>
            <option value="low" ${priorityFilter === 'low' ? 'selected' : ''}>Low</option>
        </select>

        <select class="todo-compact-select" onchange="setBulkOwnershipFilter(this.value)" title="Filter by Ownership">
            <option value="all" ${ownershipFilter === 'all' ? 'selected' : ''}>Ownership: All</option>
            <option value="me" ${ownershipFilter === 'me' ? 'selected' : ''}>Me</option>
            <option value="individual" ${ownershipFilter === 'individual' ? 'selected' : ''}>Individual (Single)</option>
            <option value="shared" ${ownershipFilter === 'shared' ? 'selected' : ''}>Shared / Anyone</option>
            <option value="unassigned" ${ownershipFilter === 'unassigned' ? 'selected' : ''}>Unassigned</option>
        </select>

        <label class="bulk-select-cb-wrap" title="Select or deselect all currently visible items" style="margin-left: auto;">
            <input type="checkbox" class="bulk-select-cb" ${allVisibleChecked ? 'checked' : ''} onchange="toggleBulkSelectAll(this.checked)">
            <span class="bulk-select-label">Select Visible (${totalVisibleCount})</span>
        </label>

        <select class="todo-compact-select" onchange="setBulkSortBy(this.value)" title="Sort list">
            <option value="default" ${sortBy === 'default' ? 'selected' : ''}>Sort: Active First</option>
            <option value="priority" ${sortBy === 'priority' ? 'selected' : ''}>Sort: Priority (High&rarr;Low)</option>
            <option value="points" ${sortBy === 'points' ? 'selected' : ''}>Sort: Points</option>
            <option value="category" ${sortBy === 'category' ? 'selected' : ''}>Sort: Category</option>
            <option value="title" ${sortBy === 'title' ? 'selected' : ''}>Sort: Title</option>
        </select>
    </div>

    <div style="background: var(--card-bg); border-radius: 0 0 8px 8px; border: 1px solid var(--border-color); padding: 8px;">
    `;

    if (typeFilter === 'all') {
        const isTodosCollapsed = !!collapsedSections['todos'];
        const isProjectsCollapsed = !!collapsedSections['projects'];
        const isRoutinesCollapsed = !!collapsedSections['routines'];
        const todosRowsHtml = todosList.length > 0
            ? todosList.map(renderBulkTaskRow).join('')
            : '<div style="text-align: center; color: var(--text-muted); padding: 20px;">No to-dos match filters.</div>';
        const projectsRowsHtml = projectsList.length > 0
            ? projectsList.map(renderBulkTaskRow).join('')
            : '<div style="text-align: center; color: var(--text-muted); padding: 20px;">No projects match filters.</div>';
        const routinesRowsHtml = routinesList.length > 0
            ? routinesList.map(renderBulkRoutineRow).join('')
            : '<div style="text-align: center; color: var(--text-muted); padding: 20px;">No routines match filters.</div>';

        html += `
        <div style="display: flex; flex-direction: column; gap: 16px;">
            <div style="border: 1px solid var(--border-color); border-radius: 8px;">
                <div style="display: flex; justify-content: space-between; align-items: center; padding: 10px 14px; background: var(--bg-color); cursor: pointer; border-radius: 8px 8px 0 0;" onclick="toggleBulkSectionCollapse('todos')">
                    <div style="font-weight: 800; font-size: 13px; display: flex; align-items: center; gap: 8px;">
                        <span>&#x26A1; To-Dos</span>
                        <span style="font-size: 11px; background: var(--card-bg); padding: 2px 6px; border-radius: 10px; border: 1px solid var(--border-color);">${todosList.length}</span>
                    </div>
                    <span style="font-size: 12px; color: var(--text-muted);">${isTodosCollapsed ? '&#x25B6;' : '&#x25BC;'}</span>
                </div>
                <div style="display: ${isTodosCollapsed ? 'none' : 'block'}; max-height: 480px; overflow-y: auto; padding: 8px;">
                    ${todosRowsHtml}
                </div>
            </div>

            <div style="border: 1px solid var(--border-color); border-radius: 8px;">
                <div style="display: flex; justify-content: space-between; align-items: center; padding: 10px 14px; background: var(--bg-color); cursor: pointer; border-radius: 8px 8px 0 0;" onclick="toggleBulkSectionCollapse('projects')">
                    <div style="font-weight: 800; font-size: 13px; display: flex; align-items: center; gap: 8px;">
                        <span>&#x1F4A1; Projects / Ideas</span>
                        <span style="font-size: 11px; background: var(--card-bg); padding: 2px 6px; border-radius: 10px; border: 1px solid var(--border-color);">${projectsList.length}</span>
                    </div>
                    <span style="font-size: 12px; color: var(--text-muted);">${isProjectsCollapsed ? '&#x25B6;' : '&#x25BC;'}</span>
                </div>
                <div style="display: ${isProjectsCollapsed ? 'none' : 'block'}; max-height: 480px; overflow-y: auto; padding: 8px;">
                    ${projectsRowsHtml}
                </div>
            </div>

            <div style="border: 1px solid var(--border-color); border-radius: 8px;">
                <div style="display: flex; justify-content: space-between; align-items: center; padding: 10px 14px; background: var(--bg-color); cursor: pointer; border-radius: 8px 8px 0 0;" onclick="toggleBulkSectionCollapse('routines')">
                    <div style="font-weight: 800; font-size: 13px; display: flex; align-items: center; gap: 8px;">
                        <span>&#x21BB; Routines</span>
                        <span style="font-size: 11px; background: var(--card-bg); padding: 2px 6px; border-radius: 10px; border: 1px solid var(--border-color);">${routinesList.length}</span>
                    </div>
                    <span style="font-size: 12px; color: var(--text-muted);">${isRoutinesCollapsed ? '&#x25B6;' : '&#x25BC;'}</span>
                </div>
                <div style="display: ${isRoutinesCollapsed ? 'none' : 'block'}; max-height: 480px; overflow-y: auto; padding: 8px;">
                    ${routinesRowsHtml}
                </div>
            </div>
        </div>
        `;
    } else if (typeFilter === 'todo') {
        const rowsHtml = todosList.length > 0 ? todosList.map(renderBulkTaskRow).join('') : '<div style="text-align: center; color: var(--text-muted); padding: 25px;">No to-dos match the selected filters.</div>';
        html += `<div style="max-height: 540px; overflow-y: auto; padding: 8px;">${rowsHtml}</div>`;
    } else if (typeFilter === 'project') {
        const rowsHtml = projectsList.length > 0 ? projectsList.map(renderBulkTaskRow).join('') : '<div style="text-align: center; color: var(--text-muted); padding: 25px;">No projects match the selected filters.</div>';
        html += `<div style="max-height: 540px; overflow-y: auto; padding: 8px;">${rowsHtml}</div>`;
    } else if (typeFilter === 'routine') {
        const rowsHtml = routinesList.length > 0 ? routinesList.map(renderBulkRoutineRow).join('') : '<div style="text-align: center; color: var(--text-muted); padding: 25px;">No routines match the selected filters.</div>';
        html += `<div style="max-height: 540px; overflow-y: auto; padding: 8px;">${rowsHtml}</div>`;
    }

    html += `</div>`;
    container.innerHTML = html;
}

export async function updateRoutineScheduleInline(routineId, freqType) {
    const routine = state.routines?.find(r => r.uid === routineId);
    if (!routine) return;

    const sched = { ...(routine.schedule || {}) };
    sched.type = freqType;
    if (freqType === 'daily') {
        sched.resetType = sched.resetType || 'midnight';
        delete sched.daysOfWeek;
        delete sched.days;
        delete sched.unit;
        delete sched.value;
    } else if (freqType === 'weekly') {
        if (!Array.isArray(sched.daysOfWeek) || sched.daysOfWeek.length === 0 || sched.daysOfWeek.length >= 7) {
            sched.daysOfWeek = [1, 3, 5];
        }
    }

    try {
        await api.updateFirestoreDocument('routines', routineId, { schedule: sched });
        routine.schedule = sched;
        showToast("routine_sched", `Updated schedule to ${freqType}!`, 0, "");
        renderRollingSchedule();
    } catch (e) {
        console.error("Error updating routine schedule:", e);
    }
}

export function toggleBulkItem(type, id, isChecked) {
    if (type === 'todo') {
        if (isChecked) state.selectedTodoIds.add(id);
        else state.selectedTodoIds.delete(id);
    } else {
        if (isChecked) state.selectedRoutineIds.add(id);
        else state.selectedRoutineIds.delete(id);
    }
    const total = state.selectedTodoIds.size + state.selectedRoutineIds.size;
    updateBulkActionBarVisibility(total);
}

export function toggleBulkSelectAll(checked) {
    const { typeFilter, todosList, projectsList, routinesList, showArchivedDone } = getFilteredBulkData();
    const targetTodos = typeFilter === 'todo'
        ? todosList
        : (typeFilter === 'project' ? projectsList : (typeFilter === 'all' ? [...todosList, ...projectsList] : []));
    const targetRoutines = (typeFilter === 'routine' || typeFilter === 'all') ? routinesList : [];

    if (checked) {
        targetTodos.forEach(t => {
            if (showArchivedDone || !isCompletedTodoExpired(t)) {
                state.selectedTodoIds.add(t.id);
            }
        });
        targetRoutines.forEach(r => state.selectedRoutineIds.add(r.uid));
    } else {
        targetTodos.forEach(t => state.selectedTodoIds.delete(t.id));
        targetRoutines.forEach(r => state.selectedRoutineIds.delete(r.uid));
    }
    renderBulkTriageList();
}

function updateBulkActionBarVisibility(count) {
    const bar = document.getElementById('stickyBulkActionBar');
    const countEl = document.getElementById('bulkSelectedCount');
    if (!bar) return;
    if (count > 0) {
        bar.style.display = 'flex';
        if (countEl) countEl.textContent = `${count} item${count > 1 ? 's' : ''} selected`;
    } else {
        bar.style.display = 'none';
    }
}

// Opens a modal with the Searchable / Creatable Category Combobox for Bulk Category Change
export function openBulkCategoryModal() {
    let modal = document.getElementById('bulkCategoryComboboxModal');
    if (!modal) {
        modal = document.createElement('div');
        modal.id = 'bulkCategoryComboboxModal';
        modal.className = 'modal-overlay';
        modal.style.cssText = 'display: none; position: fixed; top: 0; left: 0; right: 0; bottom: 0; background: rgba(0,0,0,0.5); align-items: center; justify-content: center; padding: 15px; z-index: 1300;';
        document.body.appendChild(modal);
    }

    const total = state.selectedTodoIds.size + state.selectedRoutineIds.size;
    modal.innerHTML = `
        <div class="modal" style="background: var(--card-bg, #fff); padding: 22px; border-radius: 12px; width: 100%; max-width: 380px; display: flex; flex-direction: column; gap: 14px; box-shadow: 0 8px 24px rgba(0,0,0,0.2);">
            <h3 style="margin: 0; font-size: 16px;">&#x1F4C1; Set Category for ${total} Selected Item${total > 1 ? 's' : ''}</h3>
            <p style="margin: 0; font-size: 12px; color: var(--text-muted);">Search an existing category or type a new name to create it:</p>
            ${renderCategoryCombobox({
                id: 'bulkCategoryComboboxInput',
                value: 'Home',
                placeholder: 'Search or create category...'
            })}
            <div style="display: flex; justify-content: flex-end; gap: 8px; margin-top: 8px;">
                <button type="button" class="action-btn" onclick="document.getElementById('bulkCategoryComboboxModal').style.display='none'">Cancel</button>
                <button type="button" class="action-btn save-mode" onclick="confirmBulkCategoryModal()">Apply Category</button>
            </div>
        </div>
    `;
    modal.style.display = 'flex';
    const inp = document.getElementById('bulkCategoryComboboxInput');
    if (inp) setTimeout(() => inp.focus(), 50);
}

export async function confirmBulkCategoryModal() {
    const inp = document.getElementById('bulkCategoryComboboxInput');
    const rawVal = inp ? inp.value.trim() : '';
    if (!rawVal) {
        alert("Please select or type a category.");
        return;
    }
    const cleanCat = registerCustomCategory(rawVal, true);
    const modal = document.getElementById('bulkCategoryComboboxModal');
    if (modal) modal.style.display = 'none';

    const todoIds = Array.from(state.selectedTodoIds);
    const routineIds = Array.from(state.selectedRoutineIds);
    const total = todoIds.length + routineIds.length;
    if (total === 0) return;

    const nowIso = new Date().toISOString();
    const batch = window.db.batch();
    todoIds.forEach(id => batch.update(window.getNiptoCollection('custom_tasks').doc(id), { category: cleanCat, updatedAt: nowIso }));
    routineIds.forEach(id => batch.update(window.getNiptoCollection('routines').doc(id), { category: cleanCat, updatedAt: nowIso }));
    await batch.commit();

    state.selectedTodoIds.clear();
    state.selectedRoutineIds.clear();
    showToast("bulk_cat", `Updated category to "${cleanCat}" for ${total} items.`, 0, "");
    renderBulkTriageList();
    renderTodoTasks();
    renderRollingSchedule();
}

export async function executeBulkAction(actionType) {
    const todoIds = Array.from(state.selectedTodoIds);
    const routineIds = Array.from(state.selectedRoutineIds);
    const total = todoIds.length + routineIds.length;
    if (total === 0) return;

    const nowIso = new Date().toISOString();

    if (actionType === 'category') {
        openBulkCategoryModal();
        return;
    }

    if (actionType === 'delete') {
        if (!confirm(`Delete ${total} selected item(s)? This cannot be undone.`)) return;
        const batch = window.db.batch();
        todoIds.forEach(id => batch.delete(window.getNiptoCollection('custom_tasks').doc(id)));
        routineIds.forEach(id => batch.delete(window.getNiptoCollection('routines').doc(id)));
        await batch.commit();
        state.selectedTodoIds.clear();
        state.selectedRoutineIds.clear();
        showToast("bulk_del", `Deleted ${total} items.`, 0, "");
        renderBulkTriageList();
        renderTodoTasks();
        renderRollingSchedule();
    } else if (actionType === 'complete') {
        const batch = window.db.batch();
        const todayKey = getLocalTodayKey();
        const doerUid = state.activeUsers[0] || (ALL_USERS[0]?.uid || '');
        const doerName = ALL_USERS.find(u => u.uid === doerUid)?.name || 'User';

        for (const id of todoIds) {
            const t = state.todoTasksData?.find(item => item.id === id);
            const isContainer = Array.isArray(t?.subTasks) && t.subTasks.length > 0;
            const pts = isContainer ? 0 : api.clampStep5Points(t?.points, 5);
            let activityUids = [];
            if (!isContainer && pts > 0) {
                try {
                    activityUids = await api.logCustomPointsToNipto(
                        pts,
                        t ? t.name : 'To-Do',
                        [doerUid],
                        nowIso,
                        t?.linkedNiptoTask || null
                    );
                } catch (niptoErr) {
                    console.warn("Could not log bulk To-Do points to Nipto API:", niptoErr);
                }
            }

            batch.update(window.getNiptoCollection('custom_tasks').doc(id), {
                completed: true,
                completedAt: nowIso,
                completedBy: [doerUid],
                completedActivityUids: activityUids,
                completedActivityUid: activityUids[0] || null,
                lastReviewedAt: nowIso,
                updatedAt: nowIso
            });
            if (t) {
                t.completed = true;
                t.completedAt = nowIso;
                t.completedBy = [doerUid];
                t.completedActivityUids = activityUids;
                t.completedActivityUid = activityUids[0] || null;
            }
            if (pts > 0 && activityUids.length === 0) {
                await api.awardAllowancePoints(doerUid, pts);
            }
            if (!isContainer && pts > 0) {
                await api.recordDailyCompletion({
                    id: `todo_${id}`,
                    itemId: id,
                    sourceType: 'todo',
                    title: t ? t.name : 'To-Do',
                    user: doerName,
                    userUid: doerUid,
                    points: pts,
                    completedAt: nowIso,
                    dateKey: todayKey,
                    ...(activityUids.length > 0 ? { activityUids, activityUid: activityUids[0] } : {})
                });
            }

            if (t) {
                const linkedRoutine = findMatchingRoutineForChore(t, 'todo');
                if (linkedRoutine) {
                    const rStatus = getRoutineCompletionForDate(linkedRoutine, todayKey);
                    if (!rStatus.isDone || rStatus.withoutPoints) {
                        await completeRoutineForDate(linkedRoutine.uid, todayKey, true, doerUid, {
                            completedByChore: true,
                            sourceChoreType: 'todo',
                            sourceChoreId: id,
                            activityUids,
                            points: pts,
                            creditedName: doerName,
                            completedAt: nowIso
                        });
                    }
                }
            }
        }
        await batch.commit();
        state.selectedTodoIds.clear();
        state.selectedRoutineIds.clear();
        showToast("bulk_comp", `Marked ${todoIds.length} To-Dos completed.`, 0, "");
        rebuildCompletedToday();
        renderDoneTodayFeed();
        renderBulkTriageList();
        renderTodoTasks();
        updateLeaderboardUI();
    } else if (actionType === 'assign') {
        const userPrompt = prompt("Assign to who? Enter name(s) separated by commas (Alyssa, Devyn, Carrina, Kenny, Ayden, DJ), 'the boys', 'the adults', or 'Anyone':", "Anyone");
        if (!userPrompt) return;
        const cleanPrompt = userPrompt.trim();
        const isAnyonePrompt = /^anyone$/i.test(cleanPrompt);
        const actor = getCurrentActorContext();
        const selfName = actor.activeUserObj ? actor.activeUserObj.name : '';
        const parsedNames = isAnyonePrompt ? [] : (normalizeStagingAssignees(cleanPrompt, selfName) || []);
        if (!isAnyonePrompt && parsedNames.length === 0) {
            alert("User(s) not recognized. Try names like 'DJ, Ayden', 'the boys', 'the adults', or 'Anyone'.");
            return;
        }
        const assignees = resolveStagingAssigneeUids({ assignees: parsedNames });
        const label = assignees.length > 0 ? parsedNames.join(', ') : 'Anyone';
        const batch = window.db.batch();
        todoIds.forEach(id => batch.update(window.getNiptoCollection('custom_tasks').doc(id), { assignees, updatedAt: nowIso }));
        routineIds.forEach(id => batch.update(window.getNiptoCollection('routines').doc(id), { assignees, updatedAt: nowIso }));
        await batch.commit();
        state.selectedTodoIds.clear();
        state.selectedRoutineIds.clear();
        showToast("bulk_assign", `Reassigned ${total} items to ${label}.`, 0, "");
        renderBulkTriageList();
        renderTodoTasks();
        renderRollingSchedule();
    } else if (actionType === 'type') {
        const typePrompt = prompt("Set Type for selected tasks ('todo', 'project', or 'routine'):", "todo");
        if (!typePrompt) return;
        const cleanType = typePrompt.trim().toLowerCase();
        if (!['todo', 'project', 'routine'].includes(cleanType)) {
            alert("Invalid type. Must be 'todo', 'project', or 'routine'.");
            return;
        }
        const batch = window.db.batch();
        todoIds.forEach(id => batch.update(window.getNiptoCollection('custom_tasks').doc(id), {
            type: cleanType,
            bucket: (cleanType === 'project') ? 'project_idea' : 'actionable',
            updatedAt: nowIso,
            lastReviewedAt: nowIso
        }));
        await batch.commit();
        state.selectedTodoIds.clear();
        showToast("bulk_type", `Set type to ${cleanType} for ${todoIds.length} tasks.`, 0, "");
        renderBulkTriageList();
        renderTodoTasks();
    } else if (actionType === 'points') {
        const ptsPrompt = prompt("Enter point value for selected items (e.g. 5, 10, 15):", "5");
        if (!ptsPrompt) return;
        const pts = parseInt(ptsPrompt, 10);
        if (isNaN(pts) || pts < 0) { alert("Invalid points."); return; }
        const batch = window.db.batch();
        todoIds.forEach(id => batch.update(window.getNiptoCollection('custom_tasks').doc(id), { points: pts, updatedAt: nowIso }));
        routineIds.forEach(id => batch.update(window.getNiptoCollection('routines').doc(id), { points: pts, updatedAt: nowIso }));
        await batch.commit();
        state.selectedTodoIds.clear();
        state.selectedRoutineIds.clear();
        showToast("bulk_pts", `Updated points to ${pts} for ${total} items.`, 0, "");
        renderBulkTriageList();
        renderTodoTasks();
        renderRollingSchedule();
    } else if (actionType === 'priority') {
        const priPrompt = prompt("Set priority ('high', 'medium', 'low'):", "medium");
        if (!priPrompt) return;
        const cleanPri = priPrompt.trim().toLowerCase();
        if (!['high', 'medium', 'low'].includes(cleanPri)) {
            alert("Invalid priority. Must be 'high', 'medium', or 'low'.");
            return;
        }
        const batch = window.db.batch();
        todoIds.forEach(id => batch.update(window.getNiptoCollection('custom_tasks').doc(id), { priority: cleanPri, updatedAt: nowIso, lastReviewedAt: nowIso }));
        routineIds.forEach(id => batch.update(window.getNiptoCollection('routines').doc(id), { priority: cleanPri, updatedAt: nowIso, lastReviewedAt: nowIso }));
        await batch.commit();
        state.selectedTodoIds.clear();
        state.selectedRoutineIds.clear();
        showToast("bulk_pri", `Updated priority for ${total} items.`, 0, "");
        renderBulkTriageList();
        renderTodoTasks();
    } else if (actionType === 'schedule') {
        const freqPrompt = prompt("Set Routine Frequency ('daily' or 'weekly'):", "daily");
        if (!freqPrompt) return;
        const cleanFreq = freqPrompt.trim().toLowerCase();
        if (!['daily', 'weekly'].includes(cleanFreq)) { alert("Must be 'daily' or 'weekly'."); return; }
        const batch = window.db.batch();
        routineIds.forEach(id => {
            const sched = cleanFreq === 'daily'
                ? { type: 'daily', resetType: 'midnight', timeOfDay: 'Morning' }
                : { type: 'weekly', resetType: 'midnight', daysOfWeek: [1, 3, 5], timeOfDay: 'Morning' };
            batch.update(window.getNiptoCollection('routines').doc(id), { schedule: sched, updatedAt: nowIso });
        });
        await batch.commit();
        state.selectedRoutineIds.clear();
        showToast("bulk_sched", `Updated schedule for ${routineIds.length} routines.`, 0, "");
        renderBulkTriageList();
        renderRollingSchedule();
    }
}

if (typeof window !== 'undefined') {
    window.refreshBrainDumpUser = refreshBrainDumpUser;
    window.insertBrainDumpHint = insertBrainDumpHint;
    window.parseWithGemini = parseWithGemini;
    window.rawLineByLineAdd = rawLineByLineAdd;
    window.renderBrainDumpStaging = renderBrainDumpStaging;
    window.updateStagingItem = updateStagingItem;
    window.toggleStagingAssignee = toggleStagingAssignee;
    window.toggleStagingAssigneeGroup = toggleStagingAssigneeGroup;
    window.setStagingAssigneeMode = setStagingAssigneeMode;
    window.toggleStagingQuickComplete = toggleStagingQuickComplete;
    window.updateStagingRoutineSchedule = updateStagingRoutineSchedule;
    window.deleteStagingItem = deleteStagingItem;
    window.addSubtaskToStaging = addSubtaskToStaging;
    window.updateStagingSubtask = updateStagingSubtask;
    window.updateStagingSubtaskPoints = updateStagingSubtaskPoints;
    window.removeStagingSubtask = removeStagingSubtask;
    window._clampStep5Staging = (v) => api.clampStep5Points(v, 5);
    window.toggleAllStagingRows = toggleAllStagingRows;
    window.toggleSectionStagingRows = toggleSectionStagingRows;
    window.clearBrainDumpStaging = clearBrainDumpStaging;
    window.applyUnifiedStagingToFirestore = applyUnifiedStagingToFirestore;
    window.commitBrainDumpToFirestore = applyUnifiedStagingToFirestore;

    window.switchBrainDumpMode = switchBrainDumpMode;
    window.analyzeRambleWithGemini = parseWithGemini;
    window.renderRambleDiffStaging = renderBrainDumpStaging;
    window.updateRambleRow = updateRambleRow;
    window.updateRambleProp = updateRambleProp;
    window.toggleAllRambleRows = toggleAllStagingRows;
    window.clearRambleStaging = clearBrainDumpStaging;
    window.applyRambleUpdatesToFirestore = applyUnifiedStagingToFirestore;

    window.switchManageSubtab = switchManageSubtab;
    window.filterManageList = filterManageList;
    window.renderBulkTriageList = renderBulkTriageList;
    window.toggleBulkSectionCollapse = toggleBulkSectionCollapse;
    window.toggleBulkItem = toggleBulkItem;
    window.toggleBulkSelectAll = toggleBulkSelectAll;
    window.executeBulkAction = executeBulkAction;
    window.openBulkCategoryModal = openBulkCategoryModal;
    window.confirmBulkCategoryModal = confirmBulkCategoryModal;
    window.updateInlineTaskField = updateInlineTaskField;
    window.updateRoutineScheduleInline = updateRoutineScheduleInline;
    window.setBulkTypeFilter = setBulkTypeFilter;
    window.setBulkCategoryFilter = setBulkCategoryFilter;
    window.setBulkPriorityFilter = setBulkPriorityFilter;
    window.setBulkOwnershipFilter = setBulkOwnershipFilter;
    window.setBulkSortBy = setBulkSortBy;
    window.toggleBulkShowArchivedDone = toggleBulkShowArchivedDone;
}
