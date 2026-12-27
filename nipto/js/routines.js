// routines.js
// 3-Column Routine Board: Past (Missed), Current (Today), Upcoming (Next 3 Days)
// Clean row-based rendering, compact assignee pills, and admin dismiss without points.

import { state, ALL_USERS, NIPTO_PUBLIC_URL } from './state.js';
import * as api from './api.js';
import { showToast } from './toast.js';
import { drawLeaderboard, updateLeaderboardUI, rebuildCompletedToday, renderDoneTodayFeed } from './leaderboard.js';
import { getLocalTodayKey, getLocalWeekBounds, registerCustomCategory } from './utils.js';
import { saveCloudCollapsed } from './preferences.js';

export { NIPTO_PUBLIC_URL };
export const getRoutinePoints = api.getRoutinePoints;

// Double-tap & in-flight idempotency guard keyed by `${routineId}_${dateKey}`
const inFlightRoutineOps = new Set();
let isSavingRoutine = false;

export function normalizeChoreTitle(str) {
    return String(str || '')
        .trim()
        .toLowerCase()
        .replace(/[\u2018\u2019]/g, "'")
        .replace(/\s+/g, ' ');
}

export function findMatchingRoutineForChore(choreObj, sourceType = 'todo') {
    if (!choreObj || !Array.isArray(state.routines) || state.routines.length === 0) return null;

    if (sourceType === 'todo') {
        const rawBucket = String(choreObj.bucket || '').toLowerCase();
        const effectiveType = (choreObj.type && ['todo', 'project', 'routine'].includes(choreObj.type))
            ? choreObj.type
            : ((rawBucket === 'project' || rawBucket === 'projects' || rawBucket === 'project_idea') ? 'project' : 'todo');
        if (effectiveType !== 'todo') return null;

        const linkedTaskObj = choreObj.linkedNiptoTask
            ? (state.tasks || []).find(t => t.uid === choreObj.linkedNiptoTask)
            : null;
        const hasValidLinkedNipto = Boolean(linkedTaskObj && !api.isGenericAssignedTask(linkedTaskObj));

        const fkMatch = state.routines.find(r =>
            (choreObj.linkedRoutineId && r.uid === choreObj.linkedRoutineId) ||
            (choreObj.id && r.linkedTodoId === choreObj.id) ||
            (hasValidLinkedNipto && r.linkedNiptoTask === choreObj.linkedNiptoTask)
        );
        if (fkMatch) return fkMatch;
    } else if (sourceType === 'nipto') {
        const niptoTaskObj = (state.tasks || []).find(t => t.uid === choreObj.uid) || choreObj;
        if (api.isGenericAssignedTask(niptoTaskObj)) return null;
        const fkMatch = state.routines.find(r => r.linkedNiptoTask === choreObj.uid);
        if (fkMatch) return fkMatch;
    }

    const targetTitle = normalizeChoreTitle(choreObj.name || choreObj.title);
    if (!targetTitle) return null;

    const matched = state.routines.find(r => normalizeChoreTitle(r.name) === targetTitle) || null;
    if (matched && sourceType === 'todo' && choreObj.id && choreObj.linkedRoutineId !== matched.uid) {
        choreObj.linkedRoutineId = matched.uid;
        matched.linkedTodoId = choreObj.id;
        if (typeof window !== 'undefined' && typeof window.getNiptoCollection === 'function') {
            api.updateFirestoreDocument('custom_tasks', choreObj.id, { linkedRoutineId: matched.uid }).catch(() => {});
            api.updateFirestoreDocument('routines', matched.uid, { linkedTodoId: choreObj.id }).catch(() => {});
        }
    }
    return matched;
}

const DAILY_CARE_ROUTINE_SLUGS = new Set([
    "feed orion",
    "check kevin's water",
    "check kevins water",
    "feed turtle",
    "collect eggs"
]);

function escapeHtml(str) {
    if (!str) return '';
    return String(str)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

// Format local YYYY-MM-DD
function toLocalDateKey(d) {
    return getLocalTodayKey(d);
}

// Determines if a routine runs every single day.
// Rule: Daily routines ONLY ever exist on Today's board—never in Past (Missed) or Upcoming.
export function isDailyRoutine(task) {
    if (!task) return false;

    // 1. Check known daily animal care titles/slugs first ("Feed Orion", "Check Kevin's Water", etc.)
    const rawTitle = String(task.name || task.title || '').trim().toLowerCase().replace(/[\u2018\u2019]/g, "'");
    if (DAILY_CARE_ROUTINE_SLUGS.has(rawTitle)) {
        return true;
    }

    const sched = (task.schedule && typeof task.schedule === 'object') ? task.schedule : null;
    const schedType = String((sched && sched.type) || (typeof task.schedule === 'string' ? task.schedule : '') || task.frequency || task.recurrence || '').trim().toLowerCase();

    // 2. Explicit daily schedule type takes immediate precedence over any stale properties
    if (schedType === 'daily' || schedType === 'everyday' || schedType === 'every day') {
        return true;
    }

    // 3. Weekly schedule check: normalize daysOfWeek to unique valid day numbers (0..6)
    const rawDays = (sched && (sched.daysOfWeek || sched.days)) || task.daysOfWeek || task.days;
    const uniqueDays = Array.isArray(rawDays)
        ? Array.from(new Set(rawDays.map(d => Number(d)).filter(d => !isNaN(d) && d >= 0 && d <= 6)))
        : null;

    if (schedType === 'weekly') {
        // If 1 to 6 specific days are selected, it is a weekly routine (not daily)
        if (uniqueDays && uniqueDays.length > 0 && uniqueDays.length < 7) {
            return false;
        }
        // If all 7 days are selected (or daysOfWeek was left empty by AI staging), treat as daily
        return true;
    }

    // 4. Custom interval schedule check (ONLY inspect interval value when schedule type is 'interval';
    // NEVER read task.value which stores Nipto chore points!)
    if (schedType === 'interval') {
        const intervalVal = Number(
            (sched && (sched.interval ?? sched.repeatEvery ?? sched.every ?? sched.intervalValue ?? sched.value)) ??
            (task.interval ?? task.repeatEvery ?? task.every ?? 1)
        );
        const unitVal = String(
            (sched && (sched.unit || sched.intervalUnit)) || task.unit || task.intervalUnit || 'days'
        ).trim().toLowerCase();

        if (['weeks', 'week', 'months', 'month', 'years', 'year'].includes(unitVal)) {
            return false;
        }
        if (!isNaN(intervalVal) && intervalVal > 1) {
            return false;
        }
        return true;
    }

    // 5. If days array is present without an explicit schedType
    if (uniqueDays) {
        if (uniqueDays.length > 0 && uniqueDays.length < 7) {
            return false;
        }
        if (uniqueDays.length >= 7) {
            return true;
        }
    }

    // 6. Check recurrence/timeOfDay strings (including 'afternoon' and 'midnight')
    const checkStringForDaily = (val) => {
        if (!val || typeof val !== 'string') return false;
        const s = val.trim().toLowerCase();
        const dailyKeywords = [
            'daily', 'every day', 'everyday', '1d', '1 day', 'day',
            '2x daily', 'twice daily', 'morning', 'afternoon', 'evening',
            'am', 'pm', 'night', 'midnight', 'noon', 'anytime'
        ];
        return dailyKeywords.some(kw => s.includes(kw));
    };

    const stringProps = [
        task.schedule, task.frequency, task.recurrence,
        task.timeOfDay, task.repeat, task.times, task.resetType,
        sched ? sched.type : null,
        sched ? sched.frequency : null,
        sched ? sched.recurrence : null,
        sched ? sched.timeOfDay : null,
        sched ? sched.resetType : null
    ];
    for (const prop of stringProps) {
        if (checkStringForDaily(prop)) {
            return true;
        }
    }

    if (/\b(daily|every day|everyday|morning|afternoon|evening|night|am|pm|twice daily|2x daily)\b/i.test(rawTitle)) {
        return true;
    }

    // 7. Default for any routine item not explicitly restricted to <7 weekly days or >1 interval
    return true;
}

// Compact assignee label for a routine card or row
export function formatRoutineAssignees(routine, compact = true) {
    const raw = Array.isArray(routine?.assignees) ? routine.assignees : [];
    const assignees = raw.map(a => (typeof a === 'string' ? a.trim() : '')).filter(Boolean);
    const lowerSet = new Set(assignees.map(a => a.toLowerCase()));
    const baseClass = "routine-assignee-pill";

    if (assignees.length === 0 || lowerSet.has('anyone') || (ALL_USERS.length > 0 && assignees.length >= ALL_USERS.length)) {
        return `<span class="${baseClass} shared-pill" title="Anyone can do">&#x1F465;</span>`;
    }

    if (assignees.length >= 3) {
        const fullNames = assignees.map(uid => {
            const u = ALL_USERS.find(user => user.uid === uid);
            return u ? u.name : 'Unknown';
        }).join(', ');
        return `<span class="${baseClass} shared-pill" title="${escapeHtml(fullNames)}">&#x1F465;</span>`;
    }

    if (routine.completionType === 'individual') {
        const myUids = state.activeUsers.filter(uid => assignees.includes(uid));
        if (myUids.length > 0) {
            return myUids.map(uid => {
                const u = ALL_USERS.find(user => user.uid === uid);
                return u ? `<span class="${baseClass}" style="color: ${u.color};">&#x1F464; ${escapeHtml(u.name)}</span>` : '';
            }).join(' ');
        }
        return `<span class="${baseClass}">&#x1F464; Individual</span>`;
    }

    const names = assignees.map(uid => {
        const u = ALL_USERS.find(user => user.uid === uid);
        return u ? escapeHtml(u.name) : 'Unknown';
    });
    return `<span class="${baseClass}">&#x1F465; ${names.join(' or ')}</span>`;
}

// ==========================================
// 3-COLUMN ROUTINE BOARD ENGINE
// ==========================================
export function setScheduleFilter(filterVal) {
    state.scheduleFilter = filterVal;
    renderRollingSchedule();
}

export function toggleHideCompletedRoutines() {
    state.hideCompletedRoutines = !state.hideCompletedRoutines;
    renderRollingSchedule();
}

// Safe date parser supporting Firestore Timestamps, YYYY-MM-DD strings (parsed as local noon),
// ISO strings, numbers, and Date objects. Returns null on invalid input.
export function parseRoutineDate(val) {
    if (!val) return null;
    if (val instanceof Date) {
        return isNaN(val.getTime()) ? null : new Date(val.getTime());
    }
    if (typeof val === 'object') {
        if (typeof val.toDate === 'function') {
            const d = val.toDate();
            return (d instanceof Date && !isNaN(d.getTime())) ? d : null;
        }
        const secs = (val.seconds !== undefined) ? val.seconds : val._seconds;
        if (secs !== undefined && secs !== null && Number.isFinite(Number(secs))) {
            const d = new Date(Number(secs) * 1000);
            return isNaN(d.getTime()) ? null : d;
        }
        return null;
    }
    if (typeof val === 'string') {
        const trimmed = val.trim();
        if (!trimmed) return null;
        if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
            const d = new Date(`${trimmed}T12:00:00`);
            return isNaN(d.getTime()) ? null : d;
        }
        const d = new Date(trimmed);
        return isNaN(d.getTime()) ? null : d;
    }
    if (typeof val === 'number' && Number.isFinite(val)) {
        const d = new Date(val);
        return isNaN(d.getTime()) ? null : d;
    }
    return null;
}

function diffCalendarDays(a, b) {
    const utcA = Date.UTC(a.getFullYear(), a.getMonth(), a.getDate());
    const utcB = Date.UTC(b.getFullYear(), b.getMonth(), b.getDate());
    return Math.round((utcA - utcB) / 86400000);
}

function getIntervalStepDays(routine) {
    const sched = (routine && typeof routine.schedule === 'object') ? routine.schedule : null;
    const rawIntervalVal = Number(
        (sched && (sched.value ?? sched.interval ?? sched.repeatEvery ?? sched.every ?? sched.intervalValue)) ??
        (routine?.interval ?? routine?.repeatEvery ?? routine?.every ?? 1)
    );
    const intervalVal = Math.max(1, Number.isFinite(rawIntervalVal) ? rawIntervalVal : 1);
    const unit = String((sched && (sched.unit || sched.intervalUnit)) || routine?.unit || routine?.intervalUnit || 'days').toLowerCase();
    let stepDays = intervalVal;
    if (unit.startsWith('week')) stepDays = intervalVal * 7;
    else if (unit.startsWith('month')) stepDays = intervalVal * 30;
    else if (unit.startsWith('year')) stepDays = intervalVal * 365;
    return stepDays;
}

function getIntervalAnchorInfo(routine) {
    let latestRealCompDate = null;
    let latestDismissDate = null;

    const considerRealDate = (d) => {
        if (!d) return;
        const key = toLocalDateKey(d);
        const norm = parseRoutineDate(key);
        if (!norm) return;
        norm.setHours(0, 0, 0, 0);
        if (!latestRealCompDate || norm > latestRealCompDate) {
            latestRealCompDate = norm;
        }
    };

    if (routine?.completionsByDate && typeof routine.completionsByDate === 'object') {
        Object.entries(routine.completionsByDate).forEach(([k, entry]) => {
            const parsed = parseRoutineDate(k);
            if (!parsed) return;
            parsed.setHours(0, 0, 0, 0);
            if (entry && entry.withoutPoints === true) {
                if (!latestDismissDate || parsed > latestDismissDate) {
                    latestDismissDate = parsed;
                }
            } else if (entry) {
                if (!latestRealCompDate || parsed > latestRealCompDate) {
                    latestRealCompDate = parsed;
                }
            }
        });
    }

    if (routine?.lastCompleted) {
        const lc = routine.lastCompleted;
        if (typeof lc === 'object' && !(lc instanceof Date) && typeof lc.toDate !== 'function' && lc.seconds === undefined && lc._seconds === undefined) {
            Object.values(lc).forEach(val => considerRealDate(parseRoutineDate(val)));
        } else {
            considerRealDate(parseRoutineDate(lc));
        }
    }

    const hasRealCompletion = Boolean(latestRealCompDate);
    let anchorDate = latestRealCompDate || parseRoutineDate(routine?.createdAt);
    if (!anchorDate) {
        anchorDate = new Date();
    }
    anchorDate = new Date(anchorDate.getTime());
    anchorDate.setHours(0, 0, 0, 0);

    return { anchorDate, hasRealCompletion, latestDismissDate };
}

function findNativeActivityForRoutine(routine, dateKey) {
    if (!routine || !routine.linkedNiptoTask || !dateKey) return null;
    const linkedTask = (state.tasks || []).find(t => t.uid === routine.linkedNiptoTask);
    if (!linkedTask || api.isGenericAssignedTask(linkedTask)) return null;

    const assignees = Array.isArray(routine.assignees) ? routine.assignees : [];
    const hasSpecificAssignees = assignees.length > 0 && assignees.length < ALL_USERS.length;

    return (state.allWeekActivities || []).find(a => {
        if (!a) return false;
        const actTaskUid = a.taskUid || a.task?.uid || '';
        if (actTaskUid !== routine.linkedNiptoTask) return false;
        const aDateKey = a.dateKey || (a.date ? toLocalDateKey(new Date(a.date)) : '');
        if (aDateKey !== dateKey) return false;
        if (hasSpecificAssignees && a.user?.uid && !assignees.includes(a.user.uid)) return false;
        return true;
    }) || null;
}

export function getRoutineCompletionForDate(routine, dateKey) {
    if (!routine || !dateKey) return { comp: null, isDone: false, isNative: false, withoutPoints: false };
    const fsComp = routine.completionsByDate ? routine.completionsByDate[dateKey] : null;
    if (fsComp) {
        return {
            comp: fsComp,
            isDone: true,
            isNative: false,
            withoutPoints: !!fsComp.withoutPoints
        };
    }

    const nativeAct = findNativeActivityForRoutine(routine, dateKey);
    if (nativeAct) {
        return {
            comp: {
                dateKey,
                completedAt: nativeAct.date,
                completedByUid: nativeAct.user?.uid || '',
                completedByName: nativeAct.user?.name || 'User',
                points: nativeAct.awardedPts || api.getRoutinePoints(routine),
                withoutPoints: false,
                niptoActivityUid: nativeAct.uid
            },
            isDone: true,
            isNative: true,
            withoutPoints: false
        };
    }

    return { comp: null, isDone: false, isNative: false, withoutPoints: false };
}

export function isRoutineCompletedOnDate(routine, dateKey) {
    return getRoutineCompletionForDate(routine, dateKey).isDone;
}

// Determines if a routine applies to a given JS Date object.
// Enforces the strict rule that daily routines ONLY apply to Today.
export function routineAppliesToDate(routine, targetDate) {
    if (!routine || !targetDate) return false;

    const todayKey = toLocalDateKey(new Date());
    const targetKey = toLocalDateKey(targetDate);

    // STRICT DAILY GUARD: Daily routines can ONLY ever apply to todayKey
    if (isDailyRoutine(routine)) {
        return targetKey === todayKey;
    }

    const sched = (routine.schedule && typeof routine.schedule === 'object') ? routine.schedule : { type: 'daily' };
    const dayOfWeek = targetDate.getDay(); // 0 = Sun, 1 = Mon ...

    if (sched.type === 'weekly') {
        const rawDays = sched.daysOfWeek || routine.daysOfWeek || [];
        const days = rawDays.map(d => Number(d)).filter(d => !isNaN(d));
        return days.includes(dayOfWeek);
    }

    if (sched.type === 'interval') {
        const stepDays = getIntervalStepDays(routine);
        if (stepDays <= 1) {
            return targetKey === todayKey;
        }

        const { anchorDate, hasRealCompletion } = getIntervalAnchorInfo(routine);
        const diffDays = diffCalendarDays(targetDate, anchorDate);
        if (hasRealCompletion) {
            return diffDays > 0 && (diffDays % stepDays === 0);
        }
        return diffDays >= 0 && (diffDays % stepDays === 0);
    }

    return targetKey === todayKey;
}

export function getMissedRoutineItems(routines, filter, activeUid, today) {
    const pastDays = [-1, -2, -3].map(offset => {
        const d = new Date(today);
        d.setDate(today.getDate() + offset);
        return {
            offset,
            dateObj: d,
            dateKey: toLocalDateKey(d),
            dayName: d.toLocaleDateString(undefined, { weekday: 'short' }),
            dateStr: `${d.getMonth() + 1}/${d.getDate()}`
        };
    });

    const missedItems = [];
    routines.forEach(r => {
        if (isDailyRoutine(r)) return;
        if (!routineMatchesFilter(r, filter, activeUid)) return;

        const sched = (r.schedule && typeof r.schedule === 'object') ? r.schedule : null;
        if (sched && sched.type === 'interval') {
            const stepDays = getIntervalStepDays(r);
            if (stepDays <= 1) return;

            const { anchorDate, latestDismissDate } = getIntervalAnchorInfo(r);
            const isSuppressedByDismissal = (checkDate) => {
                if (!latestDismissDate || diffCalendarDays(latestDismissDate, anchorDate) < 0) return false;
                return diffCalendarDays(checkDate, latestDismissDate) < stepDays;
            };

            let foundExactInPastWindow = false;
            pastDays.forEach(day => {
                if (!routineAppliesToDate(r, day.dateObj)) return;
                foundExactInPastWindow = true;
                if (getRoutineCompletionForDate(r, day.dateKey).isDone) return;
                if (isSuppressedByDismissal(day.dateObj)) return;
                missedItems.push({
                    routine: r,
                    dateKey: day.dateKey,
                    dayName: day.dayName,
                    dateStr: day.dateStr
                });
            });

            // Prevent >3-day overdue interval disappearance when no exact multiple falls inside [today-3..today]
            const diffToday = diffCalendarDays(today, anchorDate);
            if (!foundExactInPastWindow && !routineAppliesToDate(r, today) && diffToday >= stepDays) {
                const yesterday = pastDays[0];
                if (!getRoutineCompletionForDate(r, yesterday.dateKey).isDone && !isSuppressedByDismissal(yesterday.dateObj)) {
                    missedItems.push({
                        routine: r,
                        dateKey: yesterday.dateKey,
                        dayName: yesterday.dayName,
                        dateStr: yesterday.dateStr
                    });
                }
            }
            return;
        }

        pastDays.forEach(day => {
            if (!routineAppliesToDate(r, day.dateObj)) return;
            if (!getRoutineCompletionForDate(r, day.dateKey).isDone) {
                missedItems.push({
                    routine: r,
                    dateKey: day.dateKey,
                    dayName: day.dayName,
                    dateStr: day.dateStr
                });
            }
        });
    });

    missedItems.sort((a, b) => b.dateKey.localeCompare(a.dateKey));
    return missedItems;
}

// Filter matching helper (empty / null / undefined / 'anyone' / all-users = anyone can do)
function routineMatchesFilter(r, filter, activeUid) {
    if (!filter || filter === 'all') return true;
    const raw = Array.isArray(r?.assignees) ? r.assignees : [];
    const assignees = raw.map(a => (typeof a === 'string' ? a.trim() : '')).filter(Boolean);
    const isAnyone = assignees.length === 0
        || assignees.some(a => a.toLowerCase() === 'anyone')
        || (ALL_USERS.length > 0 && assignees.length >= ALL_USERS.length);
    if (isAnyone) return true;
    if (filter === 'me') {
        return Boolean(activeUid) && assignees.includes(activeUid);
    }
    return assignees.includes(filter);
}

export function renderRollingSchedule() {
    const container = document.getElementById('rollingScheduleContainer');
    if (!container) return;

    const routines = state.routines || [];
    const activeUid = state.activeUsers[0] || (ALL_USERS[0]?.uid || '');
    const activeUserObj = ALL_USERS.find(u => u.uid === activeUid);
    const activeName = activeUserObj ? activeUserObj.name : 'Active';

    if (!state.scheduleFilter) state.scheduleFilter = 'me';
    const filter = state.scheduleFilter;

    // 1. Build Filter Pills HTML
    let filterHtml = `
    <div class="routine-filter-bar">
        <span class="filter-label">Filter Routines:</span>
        <button class="filter-pill ${filter === 'me' ? 'active' : ''}" onclick="setScheduleFilter('me')">Me (${escapeHtml(activeName)})</button>
        <button class="filter-pill ${filter === 'all' ? 'active' : ''}" onclick="setScheduleFilter('all')">All</button>
    `;
    ALL_USERS.forEach(u => {
        filterHtml += `<button class="filter-pill ${filter === u.uid ? 'active' : ''}" onclick="setScheduleFilter('${u.uid}')">${escapeHtml(u.name)}</button>`;
    });
    filterHtml += `</div>`;

    // 2. Date references
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const todayKey = toLocalDateKey(today);

    // ------------------------------------------
    // COLUMN 1: Past (Missed) - Past 3 days (-1, -2, -3)
    // Daily routines are strictly excluded.
    // ------------------------------------------
    const missedItems = getMissedRoutineItems(routines, filter, activeUid, today);

    // ------------------------------------------
    // COLUMN 2: Current (Today) - Displayed ONCE
    // ------------------------------------------
    const todayItems = [];
    routines.forEach(r => {
        if (!routineMatchesFilter(r, filter, activeUid)) return;
        if (!routineAppliesToDate(r, today)) return;

        const { isDone, comp } = getRoutineCompletionForDate(r, todayKey);
        todayItems.push({
            routine: r,
            isDone,
            comp
        });
    });

    todayItems.sort((a, b) => {
        if (a.isDone !== b.isDone) return a.isDone ? 1 : -1;
        return (a.routine.name || '').localeCompare(b.routine.name || '');
    });

    const completedTodayCount = todayItems.filter(item => item.isDone).length;

    // ------------------------------------------
    // COLUMN 3: Upcoming (Next 3 Days) - (+1, +2, +3)
    // Daily routines are strictly excluded.
    // ------------------------------------------
    const upcomingDays = [1, 2, 3].map(offset => {
        const d = new Date(today);
        d.setDate(today.getDate() + offset);
        return {
            offset,
            dateObj: d,
            dateKey: toLocalDateKey(d),
            dayName: d.toLocaleDateString(undefined, { weekday: 'short' }),
            dateStr: `${d.getMonth() + 1}/${d.getDate()}`
        };
    });

    const upcomingItems = [];
    upcomingDays.forEach(day => {
        routines.forEach(r => {
            if (isDailyRoutine(r)) return;
            if (!routineMatchesFilter(r, filter, activeUid)) return;
            if (!routineAppliesToDate(r, day.dateObj)) return;

            upcomingItems.push({
                routine: r,
                dateKey: day.dateKey,
                dayName: day.dayName,
                dateStr: day.dateStr
            });
        });
    });

    upcomingItems.sort((a, b) => a.dateKey.localeCompare(b.dateKey));

    // ------------------------------------------
    // BUILD 3-COLUMN BOARD HTML
    // ------------------------------------------
    let boardHtml = `<div class="routine-board-grid">`;

    // ===== COLUMN 1: PAST (MISSED) =====
    boardHtml += `
    <div class="routine-board-col routine-col-past">
        <div class="routine-col-header">
            <div style="display: flex; align-items: center; gap: 6px;">
                <span class="routine-col-title">Past (Missed)</span>
                <span class="routine-count-badge ${missedItems.length > 0 ? 'alert' : ''}">${missedItems.length}</span>
            </div>
            ${missedItems.length > 0 ? `
                <button type="button" class="btn-clear-all-missed" onclick="clearAllMissedRoutines()" title="Dismiss all missed routines without awarding points">
                    Clear All
                </button>
            ` : ''}
        </div>
        <div class="routine-col-body">
    `;

    if (missedItems.length === 0) {
        boardHtml += `<div class="empty-col-msg">&#x2714; No missed routines in past 3 days</div>`;
    } else {
        const missedGroups = {};
        missedItems.forEach(item => {
            if (!missedGroups[item.dateKey]) {
                const d = new Date(item.dateKey + 'T12:00:00');
                const fullDateStr = d.toLocaleDateString(undefined, { weekday: 'long', month: 'short', day: 'numeric' });
                missedGroups[item.dateKey] = {
                    dateKey: item.dateKey,
                    fullDateStr: fullDateStr,
                    dayName: item.dayName,
                    items: []
                };
            }
            missedGroups[item.dateKey].items.push(item);
        });

        const sortedMissedKeys = Object.keys(missedGroups).sort((a, b) => b.localeCompare(a));
        sortedMissedKeys.forEach(dKey => {
            const grp = missedGroups[dKey];
            boardHtml += `
            <div class="routine-day-divider">
                <span class="routine-day-divider-title">${grp.fullDateStr}</span>
                <span class="routine-day-divider-count">${grp.items.length}</span>
            </div>
            `;

            grp.items.forEach(item => {
                const r = item.routine;
                const pts = api.getRoutinePoints(r);
                const assigneesLabel = formatRoutineAssignees(r, true);

                boardHtml += `
                <div class="routine-board-row">
                    <button type="button" class="item-checkbox" onclick="completeRoutineForDate('${r.uid}', '${item.dateKey}', true)" title="Mark done for ${item.dayName} (awards points)" aria-label="Mark done for ${item.dayName}"></button>
                    <div class="routine-row-info">
                        <div class="routine-row-title-line">
                            <span class="missed-day-badge">${item.dayName}</span>
                            <span class="routine-row-name" title="${escapeHtml(r.name)}">${escapeHtml(r.name)}</span>
                        </div>
                        <div class="routine-row-meta">
                            ${assigneesLabel}
                            ${pts > 0 ? `<span class="pts-badge">+${pts} pts</span>` : ''}
                        </div>
                    </div>
                    <div class="routine-row-actions">
                        <button type="button" class="chore-btn" onclick="editRoutine('${r.uid}')" title="Edit Routine" style="font-size: 13px; opacity: 0.6; padding: 2px 4px;">&#x270E;</button>
                        <button type="button" class="chore-btn delete-btn" onclick="deleteRoutine('${r.uid}')" title="Delete Routine" style="font-size: 13px; opacity: 0.6; padding: 2px 4px;">&#x1F5D1;</button>
                        <button type="button" class="btn-dismiss-missed" onclick="completeRoutineForDate('${r.uid}', '${item.dateKey}', false)" title="Dismiss without points" aria-label="Dismiss">&times;</button>
                    </div>
                </div>
                `;
            });
        });
    }
    boardHtml += `</div></div>`;

    // ===== COLUMN 2: CURRENT (TODAY) =====
    const hideCompleted = !!state.hideCompletedRoutines;
    const visibleTodayItems = hideCompleted ? todayItems.filter(item => !item.isDone) : todayItems;

    boardHtml += `
    <div class="routine-board-col routine-col-today">
        <div class="routine-col-header">
            <div style="display: flex; align-items: center; gap: 6px;">
                <span class="routine-col-title">&#x1F4C5; Current (Today)</span>
                <span class="routine-count-badge highlight">${completedTodayCount}/${todayItems.length}</span>
            </div>
            <button type="button" class="filter-pill ${hideCompleted ? 'active' : ''}" onclick="toggleHideCompletedRoutines()" style="font-size: 11px; padding: 2px 8px;">
                ${hideCompleted ? 'Show All' : 'Hide Done'}
            </button>
        </div>
        <div class="routine-col-body">
    `;

    if (todayItems.length === 0) {
        boardHtml += `<div class="empty-col-msg">No routines scheduled for today</div>`;
    } else if (visibleTodayItems.length === 0 && hideCompleted) {
        boardHtml += `<div class="empty-col-msg">&#x2714; All ${todayItems.length} routines completed!</div>`;
    } else {
        visibleTodayItems.forEach(item => {
            const r = item.routine;
            const isDone = item.isDone;
            const comp = item.comp;
            const doneByName = isDone ? (comp?.completedByName || 'Someone') : '';
            const withoutPts = isDone && comp?.withoutPoints;

            const pts = api.getRoutinePoints(r);
            const assigneesLabel = formatRoutineAssignees(r, true);

            boardHtml += `
            <div class="routine-board-row ${isDone ? 'is-completed' : ''}">
                <button type="button" class="item-checkbox ${isDone ? 'checked' : ''}" onclick="${isDone ? `undoRoutineForDate('${r.uid}', '${todayKey}')` : `completeRoutineForDate('${r.uid}', '${todayKey}', true)`}" title="${isDone ? 'Completed - click to undo' : 'Mark done today (awards points)'}" aria-label="${isDone ? 'Undo completion' : 'Mark complete'}">
                    ${isDone ? '&#x2714;' : ''}
                </button>
                <div class="routine-row-info">
                    <div class="routine-row-title-line">
                        <span class="routine-row-name ${isDone ? 'completed-text' : ''}" title="${escapeHtml(r.name)}">${escapeHtml(r.name)}</span>
                    </div>
                    <div class="routine-row-meta">
                        ${assigneesLabel}
                        ${pts > 0 ? `<span class="pts-badge">+${pts} pts</span>` : ''}
                        ${isDone ? `<span class="completed-by-tag">&#x2714; ${escapeHtml(doneByName)}${withoutPts ? ' (No pts)' : ''}</span>` : ''}
                    </div>
                </div>
                <div class="routine-row-actions">
                    <button type="button" class="chore-btn" onclick="editRoutine('${r.uid}')" title="Edit Routine" style="font-size: 13px; opacity: 0.6; padding: 2px 4px;">&#x270E;</button>
                    <button type="button" class="chore-btn delete-btn" onclick="deleteRoutine('${r.uid}')" title="Delete Routine" style="font-size: 13px; opacity: 0.6; padding: 2px 4px;">&#x1F5D1;</button>
                </div>
            </div>
            `;
        });
    }
    boardHtml += `</div></div>`;

    // ===== COLUMN 3: UPCOMING (NEXT 3 DAYS) =====
    boardHtml += `
    <div class="routine-board-col routine-col-upcoming">
        <div class="routine-col-header">
            <div style="display: flex; align-items: center; gap: 6px;">
                <span class="routine-col-title">Upcoming (Next 3 Days)</span>
                <span class="routine-count-badge">${upcomingItems.length}</span>
            </div>
            <span style="font-size: 11px; color: var(--text-muted);">Non-daily only</span>
        </div>
        <div class="routine-col-body">
    `;

    if (upcomingItems.length === 0) {
        boardHtml += `<div class="empty-col-msg">No upcoming non-daily routines</div>`;
    } else {
        const upcomingGroups = {};
        upcomingItems.forEach(item => {
            if (!upcomingGroups[item.dateKey]) {
                const d = new Date(item.dateKey + 'T12:00:00');
                const fullDateStr = d.toLocaleDateString(undefined, { weekday: 'long', month: 'short', day: 'numeric' });
                upcomingGroups[item.dateKey] = {
                    dateKey: item.dateKey,
                    fullDateStr: fullDateStr,
                    dayName: item.dayName,
                    items: []
                };
            }
            upcomingGroups[item.dateKey].items.push(item);
        });

        const sortedUpcomingKeys = Object.keys(upcomingGroups).sort((a, b) => a.localeCompare(b));
        sortedUpcomingKeys.forEach(dKey => {
            const grp = upcomingGroups[dKey];
            boardHtml += `
            <div class="routine-day-divider">
                <span class="routine-day-divider-title">${grp.fullDateStr}</span>
                <span class="routine-day-divider-count">${grp.items.length}</span>
            </div>
            `;

            grp.items.forEach(item => {
                const r = item.routine;
                const pts = api.getRoutinePoints(r);
                const assigneesLabel = formatRoutineAssignees(r, true);

                boardHtml += `
                <div class="routine-board-row is-upcoming-row">
                    <span class="upcoming-day-badge">${item.dayName}</span>
                    <div class="routine-row-info">
                        <div class="routine-row-title-line">
                            <span class="routine-row-name" title="${escapeHtml(r.name)}">${escapeHtml(r.name)}</span>
                        </div>
                        <div class="routine-row-meta">
                            ${assigneesLabel}
                            ${pts > 0 ? `<span class="pts-badge">+${pts} pts</span>` : ''}
                        </div>
                    </div>
                    <div class="routine-row-actions">
                        <button type="button" class="chore-btn" onclick="editRoutine('${r.uid}')" title="Edit Routine" style="font-size: 13px; opacity: 0.6; padding: 2px 4px;">&#x270E;</button>
                        <button type="button" class="chore-btn delete-btn" onclick="deleteRoutine('${r.uid}')" title="Delete Routine" style="font-size: 13px; opacity: 0.6; padding: 2px 4px;">&#x1F5D1;</button>
                    </div>
                </div>
                `;
            });
        });
    }
    boardHtml += `</div></div>`;
    boardHtml += `</div>`; // Close .routine-board-grid

    container.innerHTML = filterHtml + boardHtml;
}

// Clear all currently displayed missed non-daily routines without awarding points
export async function clearAllMissedRoutines() {
    const routines = state.routines || [];
    const activeUid = state.activeUsers[0] || (ALL_USERS[0]?.uid || '');
    const filter = state.scheduleFilter || 'me';

    const today = new Date();
    today.setHours(0, 0, 0, 0);

    const missedToClear = getMissedRoutineItems(routines, filter, activeUid, today).map(item => ({
        routineId: item.routine.uid,
        dateKey: item.dateKey
    }));

    if (missedToClear.length === 0) return;
    if (!window.confirm(`Dismiss all ${missedToClear.length} missed item(s) without awarding points?`)) return;

    const creditedUid = activeUid || ALL_USERS[0].uid;
    const creditedName = ALL_USERS.find(u => u.uid === creditedUid)?.name || 'Admin';

    const updatesByRoutine = {};
    missedToClear.forEach(item => {
        const r = routines.find(rt => rt.uid === item.routineId);
        if (!r) return;
        if (!updatesByRoutine[item.routineId]) {
            updatesByRoutine[item.routineId] = {
                routine: r,
                completions: { ...(r.completionsByDate || {}) }
            };
        }
        updatesByRoutine[item.routineId].completions[item.dateKey] = {
            completedAt: new Date().toISOString(),
            completedByUid: creditedUid,
            completedByName: creditedName,
            withoutPoints: true
        };
    });

    try {
        const savePromises = Object.keys(updatesByRoutine).map(rId => {
            const data = updatesByRoutine[rId];
            data.routine.completionsByDate = data.completions;
            return api.updateFirestoreDocument('routines', rId, {
                completionsByDate: data.completions
            });
        });

        await Promise.all(savePromises);
        showToast("admin_clear", `Dismissed ${missedToClear.length} missed item(s) (no points).`, 0, creditedName);
        rebuildCompletedToday();
        renderDoneTodayFeed();
        renderRollingSchedule();
        updateLeaderboardUI();
    } catch (err) {
        console.error("Error clearing missed routines:", err);
        alert("Failed to clear missed routines: " + err.message);
    }
}

function rebuildLastCompletedExcludingDate(routine, excludedDateKey, updatedCompletions) {
    const existingLc = (routine.lastCompleted && typeof routine.lastCompleted === 'object')
        ? { ...routine.lastCompleted }
        : {};
    const existingLcBy = (routine.lastCompletedBy && typeof routine.lastCompletedBy === 'object')
        ? { ...routine.lastCompletedBy }
        : {};

    const hadExcluded = Object.values(existingLc).some(val => {
        const d = parseRoutineDate(val);
        return d && toLocalDateKey(d) === excludedDateKey;
    });
    if (!hadExcluded) return null;

    let bestKey = '';
    let bestEntry = null;
    Object.entries(updatedCompletions || {}).forEach(([k, entry]) => {
        if (entry && !entry.withoutPoints && k > bestKey) {
            bestKey = k;
            bestEntry = entry;
        }
    });

    const nextLc = {};
    const nextLcBy = {};
    if (bestKey && bestEntry) {
        const fallbackIso = bestEntry.completedAt || new Date(`${bestKey}T12:00:00`).toISOString();
        if (routine.completionType === 'shared') {
            nextLc.shared = fallbackIso;
            nextLcBy.shared = bestEntry.completedByName || 'User';
        } else if (bestEntry.completedByUid) {
            nextLc[bestEntry.completedByUid] = fallbackIso;
            nextLcBy[bestEntry.completedByUid] = bestEntry.completedByName || 'User';
        }
    }
    return { lastCompleted: nextLc, lastCompletedBy: nextLcBy };
}

// Idempotent completion check-off & bidirectional Nipto point sync (or dismiss when awardPoints = false)
export async function completeRoutineForDate(routineId, dateKey, awardPoints = true, overrideDoerUid = null, cascadeMeta = null, overridePoints = null) {
    const routine = state.routines?.find(r => r.uid === routineId);
    if (!routine || !dateKey) return false;

    const opKey = `${routineId}_${dateKey}`;
    if (inFlightRoutineOps.has(opKey)) return false;

    // Rule B Anti-Double-Dip Guard
    const currentStatus = getRoutineCompletionForDate(routine, dateKey);
    if (currentStatus.isDone && (!awardPoints || !currentStatus.withoutPoints)) {
        return false;
    }

    inFlightRoutineOps.add(opKey);
    try {
        const rawOverrideList = Array.isArray(overrideDoerUid)
            ? overrideDoerUid
            : (overrideDoerUid ? [overrideDoerUid] : []);
        const resolvedOverrideUids = [];
        const seenOverride = new Set();
        rawOverrideList.forEach(entry => {
            const matched = ALL_USERS.find(u => u.uid === entry || (u.name && u.name.toLowerCase() === String(entry || '').toLowerCase()));
            const resolvedUid = matched ? matched.uid : (typeof entry === 'string' && entry.trim() ? entry.trim() : '');
            if (resolvedUid && !seenOverride.has(resolvedUid)) {
                seenOverride.add(resolvedUid);
                resolvedOverrideUids.push(resolvedUid);
            }
        });

        let creditedUids = [];
        if (resolvedOverrideUids.length > 0) {
            creditedUids = resolvedOverrideUids;
        } else if (routine.assignees && routine.assignees.length === 1) {
            creditedUids = [routine.assignees[0]];
        } else {
            creditedUids = [state.activeUsers[0] || ALL_USERS[0].uid];
        }
        const creditedUid = creditedUids[0];
        const creditedNamesList = creditedUids
            .map(uid => ALL_USERS.find(u => u.uid === uid)?.name)
            .filter(Boolean);
        const creditedName = creditedNamesList.length > 0 ? creditedNamesList.join(', ') : 'User';

        const nowIso = new Date().toISOString();
        const routinePts = (overridePoints !== null && overridePoints !== undefined && Number(overridePoints) > 0)
            ? api.clampStep5Points(overridePoints, 5)
            : api.getRoutinePoints(routine);
        const isChoreCascade = Boolean(cascadeMeta && cascadeMeta.completedByChore);

        if (isChoreCascade) {
            const effectiveCreditedName = cascadeMeta.creditedName || creditedName;
            const completions = routine.completionsByDate ? { ...routine.completionsByDate } : {};
            completions[dateKey] = {
                dateKey: dateKey,
                completedAt: cascadeMeta.completedAt || nowIso,
                completedByUid: creditedUid,
                completedByName: effectiveCreditedName,
                points: cascadeMeta.points !== undefined ? cascadeMeta.points : routinePts,
                withoutPoints: false,
                completedByChore: true,
                sourceChoreType: cascadeMeta.sourceChoreType || 'todo',
                sourceChoreId: cascadeMeta.sourceChoreId || null,
                niptoActivityUids: Array.isArray(cascadeMeta.activityUids) ? cascadeMeta.activityUids : [],
                niptoActivityUid: (Array.isArray(cascadeMeta.activityUids) && cascadeMeta.activityUids[0]) || null
            };

            const routineUpdates = {
                completionsByDate: completions,
                updatedAt: nowIso
            };

            const nextLastCompleted = { ...(routine.lastCompleted || {}) };
            const nextLastCompletedBy = { ...(routine.lastCompletedBy || {}) };
            const completionIso = parseRoutineDate(dateKey)?.toISOString() || nowIso;
            const prevKeys = Object.values(nextLastCompleted)
                .map(v => parseRoutineDate(v))
                .filter(Boolean)
                .map(d => toLocalDateKey(d));
            const maxPrevKey = prevKeys.sort().pop() || '';
            if (!maxPrevKey || dateKey >= maxPrevKey) {
                if (routine.completionType === 'shared') {
                    nextLastCompleted.shared = completionIso;
                    nextLastCompletedBy.shared = effectiveCreditedName;
                } else {
                    nextLastCompleted[creditedUid] = completionIso;
                    nextLastCompletedBy[creditedUid] = effectiveCreditedName;
                }
                routineUpdates.lastCompleted = nextLastCompleted;
                routineUpdates.lastCompletedBy = nextLastCompletedBy;
                routine.lastCompleted = nextLastCompleted;
                routine.lastCompletedBy = nextLastCompletedBy;
            }

            await api.updateFirestoreDocument('routines', routineId, routineUpdates);
            routine.completionsByDate = completions;
            renderRollingSchedule();
            return true;
        }

        let loggedActivityUids = [];

        if (awardPoints) {
            const existingNative = findNativeActivityForRoutine(routine, dateKey);
            if (existingNative) {
                loggedActivityUids = [existingNative.uid];
            } else if (state.apiToken) {
                const currentWeekBounds = getLocalWeekBounds(new Date(), 0);
                const targetLocalNoon = parseRoutineDate(dateKey) || new Date();
                const targetDateIso = targetLocalNoon.toISOString();
                const effectiveDateIso = (targetLocalNoon < currentWeekBounds.startDate)
                    ? nowIso
                    : targetDateIso;

                const linkedTask = (state.tasks || []).find(t => t.uid === routine.linkedNiptoTask);
                const canUseLinkedDirectly = Boolean(
                    linkedTask &&
                    !api.isGenericAssignedTask(linkedTask) &&
                    Number(linkedTask.value) === routinePts
                );

                const runNiptoLog = async (isoToUse) => {
                    if (canUseLinkedDirectly) {
                        const uids = await api.logActivityToNipto(routine.linkedNiptoTask, isoToUse, creditedUids, routine.name || '');
                        if (uids && uids.length > 0 && routine.name) {
                            await api.saveActivityLabels(uids, routine.name);
                        }
                        return uids || [];
                    }
                    return await api.logCustomPointsToNipto(
                        routinePts,
                        routine.name,
                        creditedUids,
                        isoToUse,
                        routine.linkedNiptoTask || null
                    );
                };

                try {
                    loggedActivityUids = await runNiptoLog(effectiveDateIso);
                } catch (backdateErr) {
                    if (effectiveDateIso !== nowIso) {
                        console.warn(`Backdated Nipto log failed for "${routine.name}" (${dateKey}), retrying with current timestamp:`, backdateErr);
                        try {
                            loggedActivityUids = await runNiptoLog(nowIso);
                        } catch (retryErr) {
                            console.warn(`Retry Nipto log failed for "${routine.name}":`, retryErr);
                        }
                    } else {
                        console.warn(`Nipto log failed for "${routine.name}":`, backdateErr);
                    }
                }
            }

            if (loggedActivityUids.length === 0 && routinePts > 0) {
                const splitPts = Math.ceil(routinePts / Math.max(1, creditedUids.length));
                for (const uid of creditedUids) {
                    await api.awardAllowancePoints(uid, splitPts);
                }
            }
        }

        const completions = routine.completionsByDate ? { ...routine.completionsByDate } : {};
        completions[dateKey] = {
            dateKey: dateKey,
            completedAt: nowIso,
            completedByUid: creditedUid,
            completedByUids: creditedUids,
            completedByName: creditedName,
            points: awardPoints ? routinePts : 0,
            withoutPoints: !awardPoints,
            completedByChore: false,
            sourceChoreType: null,
            sourceChoreId: null,
            niptoActivityUids: loggedActivityUids,
            niptoActivityUid: loggedActivityUids[0] || null
        };

        const routineUpdates = {
            completionsByDate: completions,
            updatedAt: nowIso
        };

        if (awardPoints) {
            const nextLastCompleted = { ...(routine.lastCompleted || {}) };
            const nextLastCompletedBy = { ...(routine.lastCompletedBy || {}) };
            const completionIso = parseRoutineDate(dateKey)?.toISOString() || nowIso;
            const prevKeys = Object.values(nextLastCompleted)
                .map(v => parseRoutineDate(v))
                .filter(Boolean)
                .map(d => toLocalDateKey(d));
            const maxPrevKey = prevKeys.sort().pop() || '';
            if (!maxPrevKey || dateKey >= maxPrevKey) {
                if (routine.completionType === 'shared') {
                    nextLastCompleted.shared = completionIso;
                    nextLastCompletedBy.shared = creditedName;
                } else {
                    nextLastCompleted[creditedUid] = completionIso;
                    nextLastCompletedBy[creditedUid] = creditedName;
                }
                routineUpdates.lastCompleted = nextLastCompleted;
                routineUpdates.lastCompletedBy = nextLastCompletedBy;
                routine.lastCompleted = nextLastCompleted;
                routine.lastCompletedBy = nextLastCompletedBy;
            }
        }

        await api.updateFirestoreDocument('routines', routineId, routineUpdates);
        routine.completionsByDate = completions;

        if (awardPoints) {
            showToast(routine.linkedNiptoTask || 'routine_done', routine.name, routinePts, creditedName);
        } else {
            showToast("admin_clear", `Dismissed "${routine.name}" on ${dateKey} (no points)`, 0, creditedName);
        }

        const compId = `routine_${routineId}_${dateKey}`;
        if (awardPoints) {
            await api.recordDailyCompletion({
                id: compId,
                itemId: routineId,
                sourceType: 'routine',
                title: routine.name,
                user: creditedName,
                userUid: creditedUid,
                userUids: creditedUids,
                points: routinePts,
                completedAt: nowIso,
                dateKey: dateKey,
                activityUids: loggedActivityUids,
                activityUid: loggedActivityUids[0] || null
            });
        } else {
            await api.removeDailyCompletion(compId, dateKey);
        }

        rebuildCompletedToday();
        renderDoneTodayFeed();
        renderRollingSchedule();
        updateLeaderboardUI();
        if (typeof window !== 'undefined') {
            if (window.renderTodoTasks) window.renderTodoTasks();
            if (window.renderBulkTriageList) window.renderBulkTriageList();
        }
        return true;
    } catch (err) {
        console.error("Error completing routine for date:", err);
        alert("Failed to complete routine: " + err.message);
        return false;
    } finally {
        inFlightRoutineOps.delete(opKey);
    }
}

// Reverts a specific date's completion and deletes any linked Nipto activities
export async function undoRoutineForDate(routineId, dateKey, skipChoreCascade = false) {
    const routine = state.routines?.find(r => r.uid === routineId);
    if (!routine || !dateKey) return false;

    const currentStatus = getRoutineCompletionForDate(routine, dateKey);
    if (!currentStatus.isDone) return false;

    const opKey = `${routineId}_${dateKey}`;
    if (inFlightRoutineOps.has(opKey)) return false;

    inFlightRoutineOps.add(opKey);
    try {
        const existing = routine.completionsByDate?.[dateKey] || currentStatus.comp || {};
        const uidsToDelete = [];
        if (Array.isArray(existing.niptoActivityUids)) {
            existing.niptoActivityUids.forEach(u => { if (u && !uidsToDelete.includes(u)) uidsToDelete.push(u); });
        }
        if (existing.niptoActivityUid && !uidsToDelete.includes(existing.niptoActivityUid)) {
            uidsToDelete.push(existing.niptoActivityUid);
        }
        if (Array.isArray(existing.activityUids)) {
            existing.activityUids.forEach(u => { if (u && !uidsToDelete.includes(u)) uidsToDelete.push(u); });
        }
        if (existing.activityUid && !uidsToDelete.includes(existing.activityUid)) {
            uidsToDelete.push(existing.activityUid);
        }

        const todayKeyNow = getLocalTodayKey();
        if (uidsToDelete.length > 0) {
            for (const actUid of uidsToDelete) {
                await api.deleteActivityFromNipto(actUid);
                await api.removeDailyCompletion('nipto_' + actUid, dateKey);
                if (todayKeyNow !== dateKey) {
                    await api.removeDailyCompletion('nipto_' + actUid, todayKeyNow);
                }
            }
        } else if (existing.withoutPoints === false) {
            const ptsToRevoke = existing.points || api.getRoutinePoints(routine);
            const revokeUids = (Array.isArray(existing.completedByUids) && existing.completedByUids.length > 0)
                ? existing.completedByUids.filter(Boolean)
                : (existing.completedByUid ? [existing.completedByUid] : []);
            if (ptsToRevoke > 0 && revokeUids.length > 0) {
                const splitRevokePts = Math.ceil(ptsToRevoke / Math.max(1, revokeUids.length));
                for (const uid of revokeUids) {
                    await api.revokeAllowancePoints(uid, splitRevokePts);
                }
            }
        }

        // Undo A2 Cascade (Routine was completed by a To-Do Chore)
        if (existing.completedByChore === true && existing.sourceChoreType === 'todo' && existing.sourceChoreId && !skipChoreCascade) {
            const linkedTodo = (state.todoTasksData || []).find(t => t.id === existing.sourceChoreId);
            if (linkedTodo) {
                linkedTodo.completed = false;
                linkedTodo.completedAt = null;
                linkedTodo.completedBy = [];
                linkedTodo.completedActivityUids = [];
                linkedTodo.completedActivityUid = null;
            }
            await api.updateFirestoreDocument('custom_tasks', existing.sourceChoreId, {
                completed: false,
                completedAt: null,
                completedBy: [],
                completedActivityUids: [],
                completedActivityUid: null,
                updatedAt: new Date().toISOString()
            }).catch(err => console.warn('Could not reset linked To-Do on routine undo:', err));

            await api.removeDailyCompletion('todo_' + existing.sourceChoreId, dateKey);
            if (todayKeyNow !== dateKey) {
                await api.removeDailyCompletion('todo_' + existing.sourceChoreId, todayKeyNow);
            }

            const todoCatKey = 'todo_cat_todo_' + String(linkedTodo?.category || 'General').trim().toLowerCase();
            if (state.expandedCompletedCategories) state.expandedCompletedCategories.delete(todoCatKey);
            if (state.previouslyCompletedCategories) state.previouslyCompletedCategories.delete(todoCatKey);
            if (!state.userPrefs.collapsed) state.userPrefs.collapsed = {};
            state.userPrefs.collapsed[todoCatKey] = false;
            saveCloudCollapsed(todoCatKey, false);
        }

        if (routine.completionsByDate?.[dateKey]) {
            const completions = { ...routine.completionsByDate };
            delete completions[dateKey];

            const routineUpdates = {
                completionsByDate: completions,
                updatedAt: new Date().toISOString()
            };
            const rebuiltLc = rebuildLastCompletedExcludingDate(routine, dateKey, completions);
            if (rebuiltLc) {
                routineUpdates.lastCompleted = rebuiltLc.lastCompleted;
                routineUpdates.lastCompletedBy = rebuiltLc.lastCompletedBy;
                routine.lastCompleted = rebuiltLc.lastCompleted;
                routine.lastCompletedBy = rebuiltLc.lastCompletedBy;
            }

            await api.updateFirestoreDocument('routines', routineId, routineUpdates);
            routine.completionsByDate = completions;
        }

        const compId = `routine_${routineId}_${dateKey}`;
        await api.removeDailyCompletion(compId, dateKey);

        const routineCatKey = 'todo_cat_routine_' + String(routine.category || 'Home').trim().toLowerCase();
        if (state.expandedCompletedCategories) state.expandedCompletedCategories.delete(routineCatKey);
        if (state.previouslyCompletedCategories) state.previouslyCompletedCategories.delete(routineCatKey);
        if (!state.userPrefs.collapsed) state.userPrefs.collapsed = {};
        state.userPrefs.collapsed[routineCatKey] = false;
        saveCloudCollapsed(routineCatKey, false);

        await api.loadWeeklyCompletionsFromFirestore(state.doneWeekOffset || 0);
        if ((state.doneWeekOffset || 0) !== 0) {
            await api.loadWeeklyPointsFromFirestore();
        }
        drawLeaderboard(state.currentWeekScores, false);
        rebuildCompletedToday();
        renderDoneTodayFeed();
        renderRollingSchedule();
        if (typeof window !== 'undefined') {
            if (window.renderTodoTasks) window.renderTodoTasks();
            if (window.renderBulkTriageList) window.renderBulkTriageList();
        }
        return true;
    } catch (err) {
        console.error("Error undoing routine:", err);
        alert("Failed to undo routine: " + err.message);
        return false;
    } finally {
        inFlightRoutineOps.delete(opKey);
    }
}

// Clears a cascaded Rule A (completedByChore) routine completion without re-cascading back to the chore
export async function clearCascadedRoutineCompletion(routineId, dateKey) {
    const routine = state.routines?.find(r => r.uid === routineId);
    if (!routine?.completionsByDate?.[dateKey]) return false;

    const completions = { ...routine.completionsByDate };
    delete completions[dateKey];

    const routineUpdates = {
        completionsByDate: completions,
        updatedAt: new Date().toISOString()
    };
    const rebuiltLc = rebuildLastCompletedExcludingDate(routine, dateKey, completions);
    if (rebuiltLc) {
        routineUpdates.lastCompleted = rebuiltLc.lastCompleted;
        routineUpdates.lastCompletedBy = rebuiltLc.lastCompletedBy;
        routine.lastCompleted = rebuiltLc.lastCompleted;
        routine.lastCompletedBy = rebuiltLc.lastCompletedBy;
    }

    await api.updateFirestoreDocument('routines', routineId, routineUpdates);
    routine.completionsByDate = completions;

    await api.removeDailyCompletion('routine_' + routineId + '_' + dateKey, dateKey);

    const routineCatKey = `todo_cat_routine_${String(routine.category || 'Home').trim().toLowerCase()}`;
    if (state.expandedCompletedCategories) state.expandedCompletedCategories.delete(routineCatKey);
    if (state.previouslyCompletedCategories) state.previouslyCompletedCategories.delete(routineCatKey);
    if (!state.userPrefs.collapsed) state.userPrefs.collapsed = {};
    state.userPrefs.collapsed[routineCatKey] = false;
    saveCloudCollapsed(routineCatKey, false);

    return true;
}

export function populateRoutineLinkedNiptoTaskSelect(selectedUid = '') {
    const selectEl = document.getElementById('routineLinkedNiptoTask');
    if (!selectEl) return;

    const eligible = (state.tasks || [])
        .filter(t => t && t.uid && !api.isGenericAssignedTask(t))
        .slice()
        .sort((a, b) => {
            const catCmp = String(a.category || 'General').localeCompare(String(b.category || 'General'));
            return catCmp !== 0 ? catCmp : String(a.name || '').localeCompare(String(b.name || ''));
        });

    const opts = ['<option value="">-- None (Standalone / Match by Title) --</option>'];
    for (const t of eligible) {
        const cat = escapeHtml(t.category || 'General');
        const name = escapeHtml(t.name || '');
        const pts = Number(t.value) > 0 ? ` (+${Number(t.value)} pts)` : '';
        opts.push(`<option value="${escapeHtml(t.uid)}">[${cat}] ${name}${pts}</option>`);
    }

    selectEl.innerHTML = opts.join('');
    selectEl.value = selectedUid || '';
    selectEl.onchange = () => {
        const chosenUid = selectEl.value;
        if (!chosenUid) return;
        const t = (state.tasks || []).find(item => item.uid === chosenUid);
        if (t && Number(t.value) > 0) {
            const pointsEl = document.getElementById('routinePoints');
            if (pointsEl) {
                pointsEl.value = String(api.clampStep5Points(t.value, 5));
            }
        }
    };
}

// Opens the modal for creating a new routine
export function openRoutineModal() {
    document.getElementById('routineModalTitle').innerText = "Add Routine";
    document.getElementById('routineId').value = '';
    document.getElementById('routineName').value = '';
    document.getElementById('routineType').value = 'shared';
    document.getElementById('routineFrequency').value = 'daily';
    document.getElementById('routineDailyReset').value = 'midnight';
    document.getElementById('routineSpecificTimes').value = '';
    document.querySelectorAll('.routine-day-cb').forEach(cb => { cb.checked = false; });
    document.getElementById('routineIntervalValue').value = '1';
    document.getElementById('routineIntervalUnit').value = 'days';

    const catEl = document.getElementById('routineCategory');
    if (catEl) catEl.value = 'Home';

    const activeUid = state.activeUsers[0] || (ALL_USERS[0]?.uid || '');
    const activeName = ALL_USERS.find(u => u.uid === activeUid)?.name || 'Alyssa';
    const createdByEl = document.getElementById('routineCreatedBy');
    if (createdByEl) createdByEl.value = activeName;
    const timeOfDayEl = document.getElementById('routineTimeOfDay');
    if (timeOfDayEl) timeOfDayEl.value = 'Anytime';
    const pointsEl = document.getElementById('routinePoints');
    if (pointsEl) pointsEl.value = '5';
    const btnDel = document.getElementById('btnDeleteRoutine');
    if (btnDel) btnDel.style.display = 'none';

    populateRoutineLinkedNiptoTaskSelect('');
    populateRoutineAssignees([]);
    toggleRoutineFrequencyFields();
    document.getElementById('routineModal').style.display = 'flex';
}

export function closeRoutineModal() {
    document.getElementById('routineModal').style.display = 'none';
}

export function editRoutine(routineId) {
    const routine = state.routines.find(r => r.uid === routineId);
    if (!routine) return;

    document.getElementById('routineModalTitle').innerText = "Edit Routine";
    document.getElementById('routineId').value = routine.uid;
    document.getElementById('routineName').value = routine.name;
    document.getElementById('routineType').value = routine.completionType || 'shared';

    const catEl = document.getElementById('routineCategory');
    if (catEl) catEl.value = routine.category || 'Home';

    const freq = isDailyRoutine(routine) ? 'daily' : (routine.schedule?.type || 'daily');
    document.getElementById('routineFrequency').value = freq;

    if (freq === 'daily') {
        document.getElementById('routineDailyReset').value = routine.schedule?.resetType || 'midnight';
        if (routine.schedule?.resetType === 'specific') {
            document.getElementById('routineSpecificTimes').value = (routine.schedule?.specificTimes || []).join(', ');
        }
        document.querySelectorAll('.routine-day-cb').forEach(cb => { cb.checked = false; });
    } else if (freq === 'weekly') {
        const days = (routine.schedule?.daysOfWeek || []).map(d => Number(d));
        document.querySelectorAll('.routine-day-cb').forEach(cb => {
            cb.checked = days.includes(parseInt(cb.value, 10));
        });
    } else if (freq === 'interval') {
        document.getElementById('routineIntervalValue').value = routine.schedule?.value || 1;
        document.getElementById('routineIntervalUnit').value = routine.schedule?.unit || 'days';
    }

    const timeOfDayEl = document.getElementById('routineTimeOfDay');
    if (timeOfDayEl) timeOfDayEl.value = routine.timeOfDay || routine.schedule?.timeOfDay || 'Anytime';

    const createdByEl = document.getElementById('routineCreatedBy');
    if (createdByEl) createdByEl.value = routine.createdBy || 'Alyssa';

    const pts = api.getRoutinePoints(routine);
    const pointsEl = document.getElementById('routinePoints');
    if (pointsEl) pointsEl.value = pts;

    const btnDel = document.getElementById('btnDeleteRoutine');
    if (btnDel) btnDel.style.display = 'inline-block';

    populateRoutineLinkedNiptoTaskSelect(routine.linkedNiptoTask || '');
    populateRoutineAssignees(routine.assignees || []);
    toggleRoutineFrequencyFields();
    document.getElementById('routineModal').style.display = 'flex';
}

export async function deleteRoutineFromModal() {
    const id = document.getElementById('routineId').value;
    if (!id) return;
    closeRoutineModal();
    await deleteRoutine(id);
}

export function toggleRoutineFrequencyFields() {
    const freq = document.getElementById('routineFrequency').value;
    const dailyReset = document.getElementById('routineDailyReset').value;

    document.getElementById('freqDailyFields').style.display = freq === 'daily' ? 'block' : 'none';
    document.getElementById('freqWeeklyFields').style.display = freq === 'weekly' ? 'block' : 'none';
    document.getElementById('freqIntervalFields').style.display = freq === 'interval' ? 'block' : 'none';
    document.getElementById('dailySpecificTimes').style.display = (freq === 'daily' && dailyReset === 'specific') ? 'block' : 'none';
}

function populateRoutineAssignees(selectedUids = []) {
    const container = document.getElementById('routineAssignees');
    if (!container) return;
    container.innerHTML = '';
    ALL_USERS.forEach(u => {
        const isChecked = selectedUids.includes(u.uid) ? 'checked' : '';
        container.innerHTML += `
        <label style="font-size: 13px; display: flex; align-items: center; gap: 4px; cursor: pointer;">
            <input type="checkbox" value="${u.uid}" class="routine-assignee-cb" ${isChecked}> ${escapeHtml(u.name)}
        </label>`;
    });
}

export async function saveRoutine() {
    if (isSavingRoutine) return;

    const name = document.getElementById('routineName').value.trim();
    if (!name) { alert("Routine Name is required!"); return; }

    const assignees = Array.from(document.querySelectorAll('.routine-assignee-cb:checked')).map(cb => cb.value);

    let freq = document.getElementById('routineFrequency').value;
    const timeOfDayVal = document.getElementById('routineTimeOfDay')?.value || 'Anytime';
    const pointsVal = api.clampStep5Points(parseInt(document.getElementById('routinePoints')?.value, 10), 5);
    const rawCat = document.getElementById('routineCategory')?.value.trim() || 'Home';
    const categoryVal = registerCustomCategory(rawCat) || 'Home';

    const activeUid = state.activeUsers[0] || (ALL_USERS[0]?.uid || '');
    const activeName = ALL_USERS.find(u => u.uid === activeUid)?.name || 'Alyssa';
    const createdByVal = document.getElementById('routineCreatedBy')?.value || activeName;

    let scheduleData = { type: freq, timeOfDay: timeOfDayVal };

    if (freq === 'daily') {
        const resetType = document.getElementById('routineDailyReset').value;
        scheduleData.resetType = resetType;
        if (resetType === 'specific') {
            const times = document.getElementById('routineSpecificTimes').value;
            scheduleData.specificTimes = times.split(',').map(t => t.trim()).filter(Boolean).sort();
        }
    } else if (freq === 'weekly') {
        const days = Array.from(document.querySelectorAll('.routine-day-cb:checked')).map(cb => parseInt(cb.value, 10));
        if (days.length === 0) { alert("Select at least one day of the week!"); return; }
        if (days.length === 7) {
            scheduleData.type = 'daily';
            scheduleData.resetType = 'midnight';
        } else {
            scheduleData.daysOfWeek = days;
        }
    } else if (freq === 'interval') {
        const val = parseInt(document.getElementById('routineIntervalValue').value, 10) || 1;
        const unit = document.getElementById('routineIntervalUnit').value || 'days';
        if (val === 1 && unit === 'days') {
            scheduleData.type = 'daily';
            scheduleData.resetType = 'midnight';
        } else {
            scheduleData.value = val;
            scheduleData.unit = unit;
        }
    }

    const id = document.getElementById('routineId').value;
    const linkedNiptoTaskVal = document.getElementById('routineLinkedNiptoTask')?.value || null;

    const routineData = {
        name: name,
        category: categoryVal,
        completionType: document.getElementById('routineType').value,
        assignees: assignees,
        schedule: scheduleData,
        timeOfDay: timeOfDayVal,
        points: pointsVal,
        createdBy: createdByVal,
        linkedNiptoTask: linkedNiptoTaskVal
    };

    const saveBtn = document.querySelector('#routineModal .save-mode');
    const prevSaveLabel = saveBtn ? saveBtn.textContent : 'Save Routine';
    isSavingRoutine = true;
    if (saveBtn) {
        saveBtn.disabled = true;
        saveBtn.textContent = 'Saving...';
    }

    try {
        if (id) {
            await api.updateFirestoreDocument('routines', id, routineData);
        } else {
            routineData.createdAt = new Date().toISOString();
            routineData.completionsByDate = {};
            await api.addFirestoreDocument('routines', routineData);

            const scopedKey = `todo_cat_routine_${categoryVal.trim().toLowerCase()}`;
            if (state.expandedCompletedCategories) state.expandedCompletedCategories.delete(scopedKey);
            if (state.previouslyCompletedCategories) state.previouslyCompletedCategories.delete(scopedKey);
            if (!state.userPrefs.collapsed) state.userPrefs.collapsed = {};
            if (state.userPrefs.collapsed[scopedKey]) {
                state.userPrefs.collapsed[scopedKey] = false;
                saveCloudCollapsed(scopedKey, false);
            }
        }
        closeRoutineModal();
        await api.loadRoutinesFromFirestore();
        renderRollingSchedule();
        if (window.renderTodoTasks) window.renderTodoTasks();
        if (window.renderBulkTriageList) window.renderBulkTriageList();
    } catch (error) {
        alert("Error saving routine: " + error.message);
    } finally {
        isSavingRoutine = false;
        if (saveBtn) {
            saveBtn.disabled = false;
            saveBtn.textContent = prevSaveLabel;
        }
    }
}

export async function deleteRoutine(routineId) {
    if (!confirm("Are you sure you want to delete this routine?")) return;
    try {
        await api.deleteFirestoreDocument('routines', routineId);
        await api.loadRoutinesFromFirestore();
        renderRollingSchedule();
        if (window.renderTodoTasks) window.renderTodoTasks();
        if (window.renderBulkTriageList) window.renderBulkTriageList();
    } catch (e) {
        alert("Error deleting routine: " + e.message);
    }
}

// Public aliases for backward compatibility
export function renderRoutines() {
    renderRollingSchedule();
}

export function renderSidebarRoutines() {
    renderRollingSchedule();
}

// Window bindings for inline HTML onclick handlers
if (typeof window !== 'undefined') {
    window.isDailyRoutine = isDailyRoutine;
    window.getRoutinePoints = getRoutinePoints;
    window.parseRoutineDate = parseRoutineDate;
    window.isRoutineCompletedOnDate = isRoutineCompletedOnDate;
    window.setScheduleFilter = setScheduleFilter;
    window.toggleHideCompletedRoutines = toggleHideCompletedRoutines;
    window.clearAllMissedRoutines = clearAllMissedRoutines;
    window.completeRoutineForDate = completeRoutineForDate;
    window.undoRoutineForDate = undoRoutineForDate;
    window.clearCascadedRoutineCompletion = clearCascadedRoutineCompletion;
    window.openRoutineModal = openRoutineModal;
    window.closeRoutineModal = closeRoutineModal;
    window.editRoutine = editRoutine;
    window.populateRoutineLinkedNiptoTaskSelect = populateRoutineLinkedNiptoTaskSelect;
    window.normalizeChoreTitle = normalizeChoreTitle;
    window.findMatchingRoutineForChore = findMatchingRoutineForChore;
    window.saveRoutine = saveRoutine;
    window.deleteRoutineFromModal = deleteRoutineFromModal;
    window.deleteRoutine = deleteRoutine;
    window.toggleRoutineFrequencyFields = toggleRoutineFrequencyFields;
    window.renderRollingSchedule = renderRollingSchedule;
    window.renderRoutines = renderRoutines;
}
