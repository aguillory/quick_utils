// Main Application Controller for Tabular Recipe & Formulation Cards
import {
    CURRENT_ENV,
    ensureAuthReady,
    getRecipesCollection,
    getRecipeDoc,
    setDoc,
    deleteDoc,
    onSnapshot,
    query,
    orderBy,
    serverTimestamp
} from "./firebase-config.js";
import {
    CATEGORY_PRESETS,
    ACCENT_SWATCHES,
    SAMPLE_RECIPES,
    createBlankRecipe,
    cloneRecipeData,
    generateUid
} from "./samples.js";
import {
    sanitizeRecipeGraph,
    computeTableLayout,
    getTopLevelBlocks,
    mergeSelectionIntoAction,
    insertChainedActionAfter,
    ungroupAction,
    moveIngredientSmart,
    deleteIngredientSafe
} from "./layout-engine.js";
import {
    escapeHtml,
    computeBatchGramStats,
    scaleIngredientOrYieldHtml
} from "./scaler.js";
import {
    applyAccentCssVars,
    applyPrintSizeSetting,
    downloadCardPng,
    copyCardPngToClipboard,
    exportSingleRecipeJson,
    exportLibraryJson,
    parseImportedJson
} from "./export.js";

const appState = {
    recipe: cloneRecipeData(SAMPLE_RECIPES[0]),
    library: [],
    selectedKeys: new Set(),
    checkedIds: new Set(),
    scaleMultiplier: 1,
    handsFree: false,
    wakeLockSentinel: null,
    wakeLockStatus: "idle",
    dirty: false,
    syncStatus: "connecting",
    modalMode: null,
    modalTargetActionId: null
};

const dom = {};

function cacheDom() {
    const ids = [
        "env-badge", "sync-pill", "sync-text", "btn-open-library", "btn-save-cloud",
        "select-load-sample", "toggle-handsfree", "workspace", "input-title",
        "select-category", "custom-category-wrap", "input-custom-category",
        "input-yield", "input-accent-color", "accent-swatches", "input-header-notes",
        "input-footer-notes", "btn-save-copy-inline", "input-new-prep", "btn-add-prep",
        "prep-list", "input-new-ingredient", "btn-add-ingredient", "ingredient-list",
        "root-actions-section", "root-action-list", "selected-count-badge",
        "btn-merge-selected", "btn-clear-selection", "input-custom-scale",
        "input-target-grams", "target-grams-wrap", "select-print-size", "btn-print",
        "btn-export-png", "btn-copy-png", "btn-export-json", "input-import-json",
        "validation-banner", "recipe-card-capture", "card-category", "card-title",
        "card-yield", "card-header-notes", "card-tbody", "handsfree-scale-badge",
        "wakelock-badge", "btn-clear-checks", "btn-exit-handsfree", "action-modal",
        "action-modal-title", "action-modal-context", "action-modal-text",
        "action-modal-foot", "btn-close-action-modal", "library-modal",
        "btn-close-library", "library-search", "library-category-filter",
        "btn-lib-save", "btn-lib-save-copy", "btn-lib-export-all",
        "input-lib-import-json", "library-list", "toast-stack"
    ];
    for (const id of ids) {
        dom[id] = document.getElementById(id);
    }
}

function showToast(message, variant = "info") {
    const el = document.createElement("div");
    el.className = `toast${variant === "error" ? " is-error" : variant === "success" ? " is-success" : ""}`;
    el.textContent = message;
    dom["toast-stack"].appendChild(el);
    setTimeout(() => {
        el.remove();
    }, 3400);
}

function updateSyncIndicator(status, label) {
    appState.syncStatus = status;
    const pill = dom["sync-pill"];
    pill.classList.remove("is-dirty", "is-saving", "is-error");
    if (status === "dirty") pill.classList.add("is-dirty");
    if (status === "saving") pill.classList.add("is-saving");
    if (status === "error") pill.classList.add("is-error");
    dom["sync-text"].textContent = label;
}

function markDirty() {
    appState.dirty = true;
    updateSyncIndicator("dirty", "Unsaved edits");
}

function syncHeaderInputsFromRecipe() {
    const r = appState.recipe;
    dom["input-title"].value = r.title || "";
    dom["input-yield"].value = r.yieldText || "";
    dom["input-header-notes"].value = r.headerNotes || "";
    dom["input-footer-notes"].value = r.footerNotes || "";
    dom["input-accent-color"].value = r.accentColor || "#2e8b3c";

    const isPreset = CATEGORY_PRESETS.includes(r.category);
    if (isPreset) {
        dom["select-category"].value = r.category;
        dom["custom-category-wrap"].style.display = "none";
        dom["input-custom-category"].value = "";
    } else {
        dom["select-category"].value = "__custom__";
        dom["custom-category-wrap"].style.display = "block";
        dom["input-custom-category"].value = r.category || "";
    }

    renderAccentSwatches();
}

function renderAccentSwatches() {
    const current = (appState.recipe.accentColor || "#2e8b3c").toLowerCase();
    const parts = ACCENT_SWATCHES.map((sw) => {
        const activeCls = sw.hex.toLowerCase() === current ? " active" : "";
        return `<button type="button" class="swatch-btn${activeCls}" data-hex="${sw.hex}" title="${escapeHtml(sw.name)}" style="background:${sw.hex};"></button>`;
    });
    dom["accent-swatches"].innerHTML = parts.join("");
}

function renderPrepList() {
    const steps = appState.recipe.prepSteps || [];
    const htmlItems = steps.map((step, idx) => {
        const upDis = idx === 0 ? " disabled" : "";
        const downDis = idx === steps.length - 1 ? " disabled" : "";
        return `
            <li class="list-item" data-prep-idx="${idx}">
                <input type="text" class="list-item-input prep-edit-input" data-prep-id="${escapeHtml(step.id)}" value="${escapeHtml(step.text)}">
                <div class="list-item-controls">
                    <button type="button" class="icon-btn prep-move-btn" data-idx="${idx}" data-dir="-1" title="Move up"${upDis}><i class="fas fa-arrow-up"></i></button>
                    <button type="button" class="icon-btn prep-move-btn" data-idx="${idx}" data-dir="1" title="Move down"${downDis}><i class="fas fa-arrow-down"></i></button>
                    <button type="button" class="icon-btn danger prep-del-btn" data-id="${escapeHtml(step.id)}" title="Delete banner"><i class="fas fa-trash"></i></button>
                </div>
            </li>
        `;
    });
    dom["prep-list"].innerHTML = htmlItems.join("");
}

function renderIngredientAndRootLists(layout) {
    const ings = appState.recipe.ingredients || [];
    const blocks = getTopLevelBlocks(appState.recipe);
    const rootBlockKeys = new Set(blocks.map((b) => b.key));

    // Prune stale selections that are no longer root blocks
    for (const key of Array.from(appState.selectedKeys)) {
        if (!rootBlockKeys.has(key)) appState.selectedKeys.delete(key);
    }

    const ingHtml = ings.map((ing, idx) => {
        const key = `ingredient:${ing.id}`;
        const isRoot = !layout.parentOf.has(key);
        const isChecked = appState.selectedKeys.has(key);
        const selCls = isChecked ? " is-selected" : "";
        const upDis = idx === 0 ? " disabled" : "";
        const downDis = idx === ings.length - 1 ? " disabled" : "";

        const checkSlot = isRoot
            ? `<label class="list-check-label" title="Select for step merge"><input type="checkbox" class="merge-select-cb" data-key="${escapeHtml(key)}"${isChecked ? " checked" : ""}></label>`
            : `<span class="step-badge" title="Already merged into a step">In Step</span>`;

        return `
            <li class="list-item${selCls}">
                ${checkSlot}
                <input type="text" class="list-item-input ing-edit-input" data-ing-id="${escapeHtml(ing.id)}" value="${escapeHtml(ing.text)}">
                <div class="list-item-controls">
                    <button type="button" class="icon-btn ing-move-btn" data-idx="${idx}" data-dir="-1" title="Move up"${upDis}><i class="fas fa-arrow-up"></i></button>
                    <button type="button" class="icon-btn ing-move-btn" data-idx="${idx}" data-dir="1" title="Move down"${downDis}><i class="fas fa-arrow-down"></i></button>
                    <button type="button" class="icon-btn danger ing-del-btn" data-id="${escapeHtml(ing.id)}" title="Delete ingredient"><i class="fas fa-trash"></i></button>
                </div>
            </li>
        `;
    });
    dom["ingredient-list"].innerHTML = ingHtml.join("");

    // Active Root Actions (can be combined with other ingredients or root actions)
    const rootActions = blocks
        .filter((b) => b.type === "action")
        .map((b) => layout.actionMeta.get(b.id))
        .filter(Boolean);

    if (rootActions.length > 0) {
        dom["root-actions-section"].style.display = "block";
        const rootActHtml = rootActions.map((meta) => {
            const act = meta.action;
            const key = `action:${act.id}`;
            const isChecked = appState.selectedKeys.has(key);
            const selCls = isChecked ? " is-selected" : "";
            const previewLine = escapeHtml(act.text.replace(/\n/g, " / "));
            return `
                <li class="list-item${selCls}">
                    <label class="list-check-label" title="Select root step to merge further"><input type="checkbox" class="merge-select-cb" data-key="${escapeHtml(key)}"${isChecked ? " checked" : ""}></label>
                    <button type="button" class="btn btn-outline btn-compact edit-root-act-btn" data-action-id="${escapeHtml(act.id)}" style="flex: 1; justify-content: flex-start; overflow: hidden; text-overflow: ellipsis;">
                        <span>${previewLine}</span>
                    </button>
                </li>
            `;
        });
        dom["root-action-list"].innerHTML = rootActHtml.join("");
    } else {
        dom["root-actions-section"].style.display = "none";
        dom["root-action-list"].innerHTML = "";
    }

    const selCount = appState.selectedKeys.size;
    dom["selected-count-badge"].textContent = `${selCount} selected`;
    dom["btn-merge-selected"].disabled = selCount === 0;
    dom["btn-clear-selection"].disabled = selCount === 0;
}

function updateScaleControlsUI() {
    const mult = appState.scaleMultiplier;
    document.querySelectorAll(".scale-btn").forEach((btn) => {
        const val = Number(btn.getAttribute("data-scale"));
        btn.classList.toggle("active", Math.abs(val - mult) < 1e-4);
    });
    if (document.activeElement !== dom["input-custom-scale"]) {
        dom["input-custom-scale"].value = String(Number(mult.toFixed(3)));
    }
    dom["handsfree-scale-badge"].textContent = `${Number(mult.toFixed(2))}x`;

    const stats = computeBatchGramStats(appState.recipe.ingredients);
    const targetInput = dom["input-target-grams"];
    const targetWrap = dom["target-grams-wrap"];
    if (stats.allHaveGrams && stats.baseTotalGrams > 0) {
        targetInput.disabled = false;
        targetWrap.classList.remove("is-disabled");
        targetWrap.title = `Base total: ${stats.baseTotalGrams} g`;
        if (document.activeElement !== targetInput) {
            const currentGrams = Math.round(stats.baseTotalGrams * mult * 10) / 10;
            targetInput.value = String(currentGrams);
        }
    } else {
        targetInput.disabled = true;
        targetWrap.classList.add("is-disabled");
        targetInput.value = "";
        targetWrap.title = "Enabled automatically when every ingredient row contains a gram weight (g/kg/mg)";
    }
}

function renderRecipeCard(layout) {
    const r = appState.recipe;
    const mult = appState.scaleMultiplier;
    const captureEl = dom["recipe-card-capture"];
    applyAccentCssVars(captureEl, r.accentColor || "#2e8b3c");

    dom["card-category"].textContent = r.category || "Cooking";
    dom["card-title"].textContent = r.title || "Untitled Recipe";

    const yieldRaw = String(r.yieldText || "").trim();
    if (yieldRaw) {
        dom["card-yield"].style.display = "block";
        dom["card-yield"].innerHTML = `Yield: ${scaleIngredientOrYieldHtml(yieldRaw, mult, { isYield: true })}`;
    } else {
        dom["card-yield"].style.display = "none";
        dom["card-yield"].innerHTML = "";
    }

    const headerNotesRaw = String(r.headerNotes || "").trim();
    if (headerNotesRaw) {
        dom["card-header-notes"].style.display = "block";
        dom["card-header-notes"].innerHTML = scaleIngredientOrYieldHtml(headerNotesRaw, 1);
    } else {
        dom["card-header-notes"].style.display = "none";
        dom["card-header-notes"].innerHTML = "";
    }

    if (!layout.isValid || !layout.gridValid) {
        dom["validation-banner"].style.display = "block";
        dom["validation-banner"].textContent = layout.errors.join(" ");
    } else {
        dom["validation-banner"].style.display = "none";
        dom["validation-banner"].textContent = "";
    }

    const totalCols = layout.totalCols;
    const rowHtmls = [];

    // 1. Prep Banners (full-width colspan=totalCols)
    for (const prep of r.prepSteps || []) {
        const checkedKey = `prep:${prep.id}`;
        const checkedCls = appState.checkedIds.has(checkedKey) ? " is-checked" : "";
        const prepDisplay = scaleIngredientOrYieldHtml(prep.text, 1);
        rowHtmls.push(`
            <tr class="prep-row">
                <td colspan="${totalCols}" class="prep-cell is-interactive-cell${checkedCls}" data-check-key="${escapeHtml(checkedKey)}">
                    <div class="cell-inner">
                        <span class="check-indicator"><i class="fas fa-check"></i></span>
                        <span class="cell-text">${prepDisplay}</span>
                    </div>
                </td>
            </tr>
        `);
    }

    // 2. Ingredients & Action Merge Matrix
    if (layout.rows.length === 0) {
        rowHtmls.push(`
            <tr>
                <td colspan="${totalCols}" class="cfe-empty-cell">
                    Add ingredients in the Builder pane to start composing your tabular recipe card.
                </td>
            </tr>
        `);
    } else {
        for (const rowCells of layout.rows) {
            const cellHtmls = rowCells.map((cell) => {
                if (cell.kind === "spacer") {
                    const extraCls = cell.subkind === "unmerged" ? " spacer-unmerged" : "";
                    return `<td rowspan="${cell.rowspan}" colspan="${cell.colspan}" class="spacer-cell${extraCls}"></td>`;
                }

                if (cell.kind === "ingredient") {
                    const checkedKey = `ing:${cell.item.id}`;
                    const checkedCls = appState.checkedIds.has(checkedKey) ? " is-checked" : "";
                    const selCls = appState.selectedKeys.has(cell.key) ? " is-selected-cell" : "";
                    const cbHtml = cell.isRoot
                        ? `<input type="checkbox" class="cell-select-box" data-key="${escapeHtml(cell.key)}"${appState.selectedKeys.has(cell.key) ? " checked" : ""} aria-label="Select ingredient">`
                        : "";
                    const ingHtml = scaleIngredientOrYieldHtml(cell.item.text, mult);
                    return `
                        <td rowspan="${cell.rowspan}" colspan="${cell.colspan}" class="ing-cell is-interactive-cell${selCls}${checkedCls}" data-cell-kind="ingredient" data-key="${escapeHtml(cell.key)}" data-is-root="${cell.isRoot ? "1" : "0"}" data-check-key="${escapeHtml(checkedKey)}">
                            <div class="cell-inner">
                                ${cbHtml}
                                <span class="check-indicator"><i class="fas fa-check"></i></span>
                                <span class="cell-text">${ingHtml}</span>
                            </div>
                        </td>
                    `;
                }

                // Action cell
                const checkedKey = `act:${cell.item.id}`;
                const checkedCls = appState.checkedIds.has(checkedKey) ? " is-checked" : "";
                const selCls = appState.selectedKeys.has(cell.key) ? " is-selected-cell" : "";
                const cbHtml = cell.isRoot
                    ? `<input type="checkbox" class="cell-select-box" data-key="${escapeHtml(cell.key)}"${appState.selectedKeys.has(cell.key) ? " checked" : ""} aria-label="Select step">`
                    : "";
                const actHtml = scaleIngredientOrYieldHtml(cell.item.text, 1);
                return `
                    <td rowspan="${cell.rowspan}" colspan="${cell.colspan}" class="action-cell is-interactive-cell${selCls}${checkedCls}" data-cell-kind="action" data-action-id="${escapeHtml(cell.item.id)}" data-key="${escapeHtml(cell.key)}" data-is-root="${cell.isRoot ? "1" : "0"}" data-check-key="${escapeHtml(checkedKey)}" title="Click to edit, chain, or ungroup step">
                        <div class="cell-inner">
                            ${cbHtml}
                            <span class="check-indicator"><i class="fas fa-check"></i></span>
                            <span class="cell-text">${actHtml}</span>
                        </div>
                    </td>
                `;
            });
            rowHtmls.push(`<tr>${cellHtmls.join("")}</tr>`);
        }
    }

    // 3. Optional Footer Notes (full-width bottom row)
    const footerRaw = String(r.footerNotes || "").trim();
    if (footerRaw) {
        const footerHtml = scaleIngredientOrYieldHtml(footerRaw, 1);
        rowHtmls.push(`
            <tr class="footer-row">
                <td colspan="${totalCols}" class="footer-cell">${footerHtml}</td>
            </tr>
        `);
    }

    dom["card-tbody"].innerHTML = rowHtmls.join("");
}

function renderAll() {
    sanitizeRecipeGraph(appState.recipe);
    const layout = computeTableLayout(appState.recipe);
    renderPrepList();
    renderIngredientAndRootLists(layout);
    updateScaleControlsUI();
    renderRecipeCard(layout);
}

// ================================================================
// Action Merge / Edit / Chain Modal
// ================================================================
function openMergeModal() {
    if (appState.selectedKeys.size === 0) return;
    appState.modalMode = "merge";
    appState.modalTargetActionId = null;
    dom["action-modal-title"].textContent = "Merge Selected into Action Step";
    dom["action-modal-context"].textContent = `Combining ${appState.selectedKeys.size} selected item(s). Non-adjacent selections will auto-group cleanly.`;
    dom["action-modal-text"].value = "";
    dom["action-modal-foot"].innerHTML = `
        <button type="button" class="btn btn-outline" id="modal-cancel-btn">Cancel</button>
        <button type="button" class="btn btn-emerald" id="modal-confirm-merge-btn"><i class="fas fa-code-merge"></i> Create Action Step</button>
    `;
    dom["action-modal"].classList.add("open");
    setTimeout(() => dom["action-modal-text"].focus(), 50);
}

function openEditActionModal(actionId) {
    const act = appState.recipe.actions.find((a) => a.id === actionId);
    if (!act) return;
    const layout = computeTableLayout(appState.recipe);
    const isRoot = !layout.parentOf.has(`action:${actionId}`);

    appState.modalMode = "edit";
    appState.modalTargetActionId = actionId;
    dom["action-modal-title"].textContent = "Edit Action Step";
    dom["action-modal-context"].textContent = isRoot
        ? "Top-level step. You can edit instructions, chain a follow-up step, select it for another merge, or ungroup it."
        : "Intermediate step feeding into a later step. Edit instructions, insert a step right after it, or ungroup it.";
    dom["action-modal-text"].value = act.text || "";

    const selectBtnHtml = isRoot
        ? `<button type="button" class="btn btn-outline" id="modal-toggle-sel-btn"><i class="fas fa-check-square"></i> ${appState.selectedKeys.has("action:" + actionId) ? "Deselect" : "Select for Merge"}</button>`
        : "";

    dom["action-modal-foot"].innerHTML = `
        <button type="button" class="btn btn-danger" id="modal-ungroup-btn"><i class="fas fa-unlink"></i> Ungroup Step</button>
        <button type="button" class="btn btn-outline" id="modal-chain-btn"><i class="fas fa-arrow-right"></i> + Chain Step After</button>
        ${selectBtnHtml}
        <button type="button" class="btn btn-primary" id="modal-save-edit-btn"><i class="fas fa-check"></i> Save Text</button>
    `;
    dom["action-modal"].classList.add("open");
    setTimeout(() => dom["action-modal-text"].focus(), 50);
}

function openChainAfterModal(targetActionId) {
    appState.modalMode = "chain";
    appState.modalTargetActionId = targetActionId;
    dom["action-modal-title"].textContent = "Insert Chained Step After";
    dom["action-modal-context"].textContent = "This new step will run immediately to the right of the selected step.";
    dom["action-modal-text"].value = "";
    dom["action-modal-foot"].innerHTML = `
        <button type="button" class="btn btn-outline" id="modal-cancel-btn">Cancel</button>
        <button type="button" class="btn btn-emerald" id="modal-confirm-chain-btn"><i class="fas fa-plus"></i> Insert Step</button>
    `;
    dom["action-modal"].classList.add("open");
    setTimeout(() => dom["action-modal-text"].focus(), 50);
}

function closeActionModal() {
    dom["action-modal"].classList.remove("open");
    appState.modalMode = null;
    appState.modalTargetActionId = null;
}

// ================================================================
// Firestore Cloud Sync & Library Modal
// ================================================================
function buildFirestorePayload(recipe, existingCreatedAt) {
    const clean = cloneRecipeData(recipe);
    sanitizeRecipeGraph(clean);
    return {
        id: clean.id,
        title: String(clean.title || "Untitled Recipe").slice(0, 300),
        category: String(clean.category || "Cooking").slice(0, 120),
        accentColor: String(clean.accentColor || "#2e8b3c").slice(0, 20),
        yieldText: String(clean.yieldText || "").slice(0, 500),
        headerNotes: String(clean.headerNotes || "").slice(0, 20000),
        footerNotes: String(clean.footerNotes || "").slice(0, 20000),
        prepSteps: clean.prepSteps,
        ingredients: clean.ingredients,
        actions: clean.actions,
        createdAt: existingCreatedAt || serverTimestamp(),
        updatedAt: serverTimestamp()
    };
}

async function saveCurrentRecipeToCloud(asNewCopy = false) {
    try {
        updateSyncIndicator("saving", "Saving...");
        await ensureAuthReady();
        if (asNewCopy) {
            appState.recipe.id = generateUid("rec");
            if (!/\(Copy\)$/i.test(appState.recipe.title)) {
                appState.recipe.title = `${appState.recipe.title || "Untitled Recipe"} (Copy)`;
            }
            appState.recipe.createdAt = null;
            syncHeaderInputsFromRecipe();
        } else if (!appState.recipe.id || appState.recipe.id.startsWith("sample_")) {
            // Keep sample IDs distinct or save under user copy ID if overwriting?
            // Saving under its own ID or generating one if sample ensures clean versioning.
            if (appState.recipe.id.startsWith("sample_")) {
                appState.recipe.id = generateUid("rec");
            }
        }

        const existing = appState.library.find((item) => item.id === appState.recipe.id);
        const payload = buildFirestorePayload(appState.recipe, existing ? existing.createdAt : null);
        await setDoc(getRecipeDoc(appState.recipe.id), payload, { merge: false });
        appState.dirty = false;
        updateSyncIndicator("synced", "Synced");
        showToast(asNewCopy ? "Saved new copy to Firestore." : "Recipe saved to Firestore.", "success");
    } catch (err) {
        console.error("Firestore save error:", err);
        updateSyncIndicator("error", "Sync error");
        showToast(`Save failed: ${err.message}`, "error");
    }
}

async function deleteRecipeFromCloud(recipeId, title) {
    if (!window.confirm(`Delete "${title}" from Firestore?`)) return;
    try {
        updateSyncIndicator("saving", "Deleting...");
        await ensureAuthReady();
        await deleteDoc(getRecipeDoc(recipeId));
        updateSyncIndicator("synced", "Synced");
        showToast("Recipe deleted from Firestore.", "success");
    } catch (err) {
        console.error("Firestore delete error:", err);
        updateSyncIndicator("error", "Delete error");
        showToast(`Delete failed: ${err.message}`, "error");
    }
}

function renderLibraryModal() {
    const search = (dom["library-search"].value || "").trim().toLowerCase();
    const catFilter = dom["library-category-filter"].value || "all";

    const allCats = new Set(CATEGORY_PRESETS);
    for (const r of appState.library) {
        if (r.category) allCats.add(r.category);
    }
    const catOptions = [`<option value="all">All Categories</option>`];
    for (const c of Array.from(allCats).sort()) {
        const sel = c === catFilter ? " selected" : "";
        catOptions.push(`<option value="${escapeHtml(c)}"${sel}>${escapeHtml(c)}</option>`);
    }
    dom["library-category-filter"].innerHTML = catOptions.join("");

    const filtered = appState.library.filter((r) => {
        if (catFilter !== "all" && r.category !== catFilter) return false;
        if (!search) return true;
        if ((r.title || "").toLowerCase().includes(search)) return true;
        if ((r.category || "").toLowerCase().includes(search)) return true;
        return (r.ingredients || []).some((ing) => (ing.text || "").toLowerCase().includes(search));
    });

    if (filtered.length === 0) {
        dom["library-list"].innerHTML = `<div style="padding: 1.25rem; text-align: center; color: var(--text-muted);">No saved recipes match your filter.</div>`;
        return;
    }

    const itemsHtml = filtered.map((r) => {
        const isActive = r.id === appState.recipe.id ? " is-active" : "";
        const ingCount = (r.ingredients || []).length;
        const stepCount = (r.actions || []).length;
        const safeId = escapeHtml(r.id);
        const safeTitle = escapeHtml(r.title || "Untitled");
        const safeCat = escapeHtml(r.category || "Cooking");
        const safeYield = r.yieldText ? ` &bull; ${escapeHtml(r.yieldText)}` : "";
        return `
            <div class="library-item${isActive}">
                <div class="library-item-meta">
                    <h4><span style="display:inline-block;width:10px;height:10px;border-radius:50%;background:${escapeHtml(r.accentColor || "#2e8b3c")};margin-right:6px;"></span>${safeTitle}</h4>
                    <div class="library-item-sub">${safeCat} &bull; ${ingCount} ingredients &bull; ${stepCount} steps${safeYield}</div>
                </div>
                <div class="library-item-actions">
                    <button type="button" class="btn btn-primary btn-compact lib-load-btn" data-id="${safeId}">Load</button>
                    <button type="button" class="btn btn-danger btn-compact lib-del-btn" data-id="${safeId}" data-title="${safeTitle}" title="Delete recipe"><i class="fas fa-trash"></i></button>
                </div>
            </div>
        `;
    });
    dom["library-list"].innerHTML = itemsHtml.join("");
}

async function initFirestoreSync() {
    dom["env-badge"].textContent = CURRENT_ENV === "prod" ? "PROD DB" : "TEST DB";
    dom["env-badge"].classList.toggle("is-prod", CURRENT_ENV === "prod");

    try {
        await ensureAuthReady();
        const q = query(getRecipesCollection(), orderBy("title"));
        onSnapshot(q, (snapshot) => {
            appState.library = snapshot.docs.map((d) => ({
                ...d.data(),
                id: d.id
            }));
            if (!appState.dirty) {
                updateSyncIndicator("synced", "Synced");
            }
            if (dom["library-modal"].classList.contains("open")) {
                renderLibraryModal();
            }
        }, (err) => {
            console.error("Snapshot listener error:", err);
            updateSyncIndicator("error", "Offline / Error");
        });
    } catch (err) {
        console.error("Firestore init error:", err);
        updateSyncIndicator("error", "Offline");
    }
}

// ================================================================
// Hands-Free Mode & Screen Wake Lock
// ================================================================
function updateWakeLockBadge(stateText, isFallback) {
    const badge = dom["wakelock-badge"];
    badge.classList.toggle("is-fallback", Boolean(isFallback));
    badge.querySelector("span").textContent = stateText;
}

async function requestWakeLock() {
    if (!("wakeLock" in navigator) || !navigator.wakeLock || typeof navigator.wakeLock.request !== "function") {
        updateWakeLockBadge("Keep Screen On Manually (Unsupported)", true);
        return;
    }
    try {
        appState.wakeLockSentinel = await navigator.wakeLock.request("screen");
        updateWakeLockBadge("Screen Wake Lock Active", false);
        appState.wakeLockSentinel.addEventListener("release", () => {
            if (appState.handsFree && document.visibilityState === "visible") {
                updateWakeLockBadge("Wake Lock Released", true);
            }
        });
    } catch (err) {
        updateWakeLockBadge("Keep Screen On Manually", true);
    }
}

async function releaseWakeLock() {
    if (appState.wakeLockSentinel) {
        try {
            await appState.wakeLockSentinel.release();
        } catch (err) {
            // ignore release error
        }
        appState.wakeLockSentinel = null;
    }
}

function setHandsFreeMode(enabled) {
    appState.handsFree = Boolean(enabled);
    dom["toggle-handsfree"].checked = appState.handsFree;
    document.body.classList.toggle("hands-free-mode", appState.handsFree);
    if (appState.handsFree) {
        requestWakeLock();
    } else {
        releaseWakeLock();
    }
}

// ================================================================
// JSON Import Handler
// ================================================================
async function handleJsonFileImport(file) {
    if (!file) return;
    try {
        const text = await file.text();
        const { recipes } = parseImportedJson(text);
        if (recipes.length === 0) {
            showToast("No recipes found in JSON file.", "error");
            return;
        }
        if (recipes.length === 1) {
            appState.recipe = recipes[0];
            appState.selectedKeys.clear();
            appState.checkedIds.clear();
            appState.scaleMultiplier = 1;
            syncHeaderInputsFromRecipe();
            renderAll();
            markDirty();
            showToast(`Imported "${appState.recipe.title}". Click Save to sync to Firestore.`, "success");
        } else {
            // Save batch to Firestore and load the first
            await ensureAuthReady();
            for (const rec of recipes) {
                const payload = buildFirestorePayload(rec, null);
                await setDoc(getRecipeDoc(rec.id), payload, { merge: false });
            }
            appState.recipe = recipes[0];
            appState.selectedKeys.clear();
            appState.checkedIds.clear();
            appState.scaleMultiplier = 1;
            syncHeaderInputsFromRecipe();
            renderAll();
            showToast(`Imported ${recipes.length} recipes into Firestore.`, "success");
        }
    } catch (err) {
        console.error("JSON import error:", err);
        showToast(`Import failed: ${err.message}`, "error");
    }
}

// ================================================================
// Event Wiring
// ================================================================
function loadRecipeIntoEditor(recipeObj, markAsDirty = false) {
    appState.recipe = cloneRecipeData(recipeObj);
    sanitizeRecipeGraph(appState.recipe);
    appState.selectedKeys.clear();
    appState.checkedIds.clear();
    appState.scaleMultiplier = 1;
    syncHeaderInputsFromRecipe();
    renderAll();
    if (markAsDirty) {
        markDirty();
    } else {
        appState.dirty = false;
        updateSyncIndicator(appState.syncStatus === "error" ? "error" : "synced", appState.syncStatus === "error" ? "Offline" : "Synced");
    }
}

function bindEvents() {
    // Mobile tabs
    document.querySelectorAll(".mobile-tab-btn").forEach((btn) => {
        btn.addEventListener("click", () => {
            const target = btn.getAttribute("data-mobile-tab");
            dom["workspace"].setAttribute("data-mobile-view", target);
            document.querySelectorAll(".mobile-tab-btn").forEach((b) => b.classList.toggle("active", b === btn));
        });
    });

    // Header & Footer fields
    dom["input-title"].addEventListener("input", (e) => {
        appState.recipe.title = e.target.value;
        markDirty();
        renderRecipeCard(computeTableLayout(appState.recipe));
    });

    dom["input-yield"].addEventListener("input", (e) => {
        appState.recipe.yieldText = e.target.value;
        markDirty();
        renderRecipeCard(computeTableLayout(appState.recipe));
    });

    dom["input-header-notes"].addEventListener("input", (e) => {
        appState.recipe.headerNotes = e.target.value;
        markDirty();
        renderRecipeCard(computeTableLayout(appState.recipe));
    });

    dom["input-footer-notes"].addEventListener("input", (e) => {
        appState.recipe.footerNotes = e.target.value;
        markDirty();
        renderRecipeCard(computeTableLayout(appState.recipe));
    });

    dom["select-category"].addEventListener("change", (e) => {
        const val = e.target.value;
        if (val === "__custom__") {
            dom["custom-category-wrap"].style.display = "block";
            dom["input-custom-category"].focus();
            appState.recipe.category = dom["input-custom-category"].value.trim() || "Custom";
        } else {
            dom["custom-category-wrap"].style.display = "none";
            appState.recipe.category = val;
        }
        markDirty();
        renderRecipeCard(computeTableLayout(appState.recipe));
    });

    dom["input-custom-category"].addEventListener("input", (e) => {
        appState.recipe.category = e.target.value || "Custom";
        markDirty();
        renderRecipeCard(computeTableLayout(appState.recipe));
    });

    dom["input-accent-color"].addEventListener("input", (e) => {
        appState.recipe.accentColor = e.target.value;
        markDirty();
        renderAccentSwatches();
        renderRecipeCard(computeTableLayout(appState.recipe));
    });

    dom["accent-swatches"].addEventListener("click", (e) => {
        const btn = e.target.closest(".swatch-btn");
        if (!btn) return;
        const hex = btn.getAttribute("data-hex");
        appState.recipe.accentColor = hex;
        dom["input-accent-color"].value = hex;
        markDirty();
        renderAccentSwatches();
        renderRecipeCard(computeTableLayout(appState.recipe));
    });

    // Load sample / new blank
    dom["select-load-sample"].addEventListener("change", (e) => {
        const val = e.target.value;
        if (!val) return;
        if (val === "__new_blank__") {
            loadRecipeIntoEditor(createBlankRecipe(), true);
            showToast("Started a new blank recipe.");
        } else {
            const sample = SAMPLE_RECIPES.find((s) => s.id === val);
            if (sample) {
                loadRecipeIntoEditor(sample, false);
                showToast(`Loaded "${sample.title}".`);
            }
        }
        e.target.value = "";
    });

    // Prep Banners
    function addPrepBanner() {
        const text = dom["input-new-prep"].value.trim();
        if (!text) return;
        appState.recipe.prepSteps.push({ id: generateUid("prep"), text });
        dom["input-new-prep"].value = "";
        markDirty();
        renderAll();
    }

    dom["btn-add-prep"].addEventListener("click", addPrepBanner);
    dom["input-new-prep"].addEventListener("keydown", (e) => {
        if (e.key === "Enter") {
            e.preventDefault();
            addPrepBanner();
        }
    });

    dom["prep-list"].addEventListener("input", (e) => {
        const inp = e.target.closest(".prep-edit-input");
        if (!inp) return;
        const id = inp.getAttribute("data-prep-id");
        const item = appState.recipe.prepSteps.find((p) => p.id === id);
        if (item) {
            item.text = inp.value;
            markDirty();
            renderRecipeCard(computeTableLayout(appState.recipe));
        }
    });

    dom["prep-list"].addEventListener("click", (e) => {
        const moveBtn = e.target.closest(".prep-move-btn");
        if (moveBtn) {
            const idx = Number(moveBtn.getAttribute("data-idx"));
            const dir = Number(moveBtn.getAttribute("data-dir"));
            const arr = appState.recipe.prepSteps;
            const target = idx + dir;
            if (target >= 0 && target < arr.length) {
                [arr[idx], arr[target]] = [arr[target], arr[idx]];
                markDirty();
                renderAll();
            }
            return;
        }
        const delBtn = e.target.closest(".prep-del-btn");
        if (delBtn) {
            const id = delBtn.getAttribute("data-id");
            appState.recipe.prepSteps = appState.recipe.prepSteps.filter((p) => p.id !== id);
            markDirty();
            renderAll();
        }
    });

    // Ingredients
    function addIngredientRow() {
        const text = dom["input-new-ingredient"].value.trim();
        if (!text) return;
        appState.recipe.ingredients.push({ id: generateUid("ing"), text });
        dom["input-new-ingredient"].value = "";
        markDirty();
        renderAll();
    }

    dom["btn-add-ingredient"].addEventListener("click", addIngredientRow);
    dom["input-new-ingredient"].addEventListener("keydown", (e) => {
        if (e.key === "Enter") {
            e.preventDefault();
            addIngredientRow();
        }
    });

    dom["ingredient-list"].addEventListener("input", (e) => {
        const inp = e.target.closest(".ing-edit-input");
        if (!inp) return;
        const id = inp.getAttribute("data-ing-id");
        const item = appState.recipe.ingredients.find((ing) => ing.id === id);
        if (item) {
            item.text = inp.value;
            markDirty();
            updateScaleControlsUI();
            renderRecipeCard(computeTableLayout(appState.recipe));
        }
    });

    dom["ingredient-list"].addEventListener("click", (e) => {
        const moveBtn = e.target.closest(".ing-move-btn");
        if (moveBtn) {
            const idx = Number(moveBtn.getAttribute("data-idx"));
            const dir = Number(moveBtn.getAttribute("data-dir"));
            const res = moveIngredientSmart(appState.recipe, idx, dir);
            if (res.moved) {
                markDirty();
                renderAll();
            }
            return;
        }
        const delBtn = e.target.closest(".ing-del-btn");
        if (delBtn) {
            const id = delBtn.getAttribute("data-id");
            appState.selectedKeys.delete(`ingredient:${id}`);
            deleteIngredientSafe(appState.recipe, id);
            markDirty();
            renderAll();
        }
    });

    function handleSelectionCheckboxChange(e) {
        const cb = e.target.closest(".merge-select-cb, .cell-select-box");
        if (!cb) return;
        const key = cb.getAttribute("data-key");
        if (cb.checked) {
            appState.selectedKeys.add(key);
        } else {
            appState.selectedKeys.delete(key);
        }
        renderAll();
    }

    dom["ingredient-list"].addEventListener("change", handleSelectionCheckboxChange);
    dom["root-action-list"].addEventListener("change", handleSelectionCheckboxChange);

    dom["root-action-list"].addEventListener("click", (e) => {
        const btn = e.target.closest(".edit-root-act-btn");
        if (!btn) return;
        openEditActionModal(btn.getAttribute("data-action-id"));
    });

    dom["btn-merge-selected"].addEventListener("click", openMergeModal);
    dom["btn-clear-selection"].addEventListener("click", () => {
        appState.selectedKeys.clear();
        renderAll();
    });

    // Live Card Click Interactions (Builder Edit/Select vs Hands-Free Check-Off)
    dom["card-tbody"].addEventListener("change", handleSelectionCheckboxChange);

    dom["card-tbody"].addEventListener("click", (e) => {
        if (e.target.closest(".cell-select-box")) return;
        const cell = e.target.closest(".is-interactive-cell");
        if (!cell) return;

        if (appState.handsFree) {
            const checkKey = cell.getAttribute("data-check-key");
            if (!checkKey) return;
            if (appState.checkedIds.has(checkKey)) {
                appState.checkedIds.delete(checkKey);
            } else {
                appState.checkedIds.add(checkKey);
            }
            renderRecipeCard(computeTableLayout(appState.recipe));
            return;
        }

        const kind = cell.getAttribute("data-cell-kind");
        if (kind === "action") {
            openEditActionModal(cell.getAttribute("data-action-id"));
        } else if (kind === "ingredient" && cell.getAttribute("data-is-root") === "1") {
            const key = cell.getAttribute("data-key");
            if (appState.selectedKeys.has(key)) {
                appState.selectedKeys.delete(key);
            } else {
                appState.selectedKeys.add(key);
            }
            renderAll();
        }
    });

    // Action Modal Controls
    dom["btn-close-action-modal"].addEventListener("click", closeActionModal);
    dom["action-modal"].addEventListener("click", (e) => {
        if (e.target === dom["action-modal"]) closeActionModal();
    });

    dom["action-modal-foot"].addEventListener("click", (e) => {
        const btn = e.target.closest("button");
        if (!btn) return;
        const id = btn.id;
        const textVal = dom["action-modal-text"].value;

        if (id === "modal-cancel-btn") {
            closeActionModal();
            return;
        }

        if (id === "modal-confirm-merge-btn") {
            const res = mergeSelectionIntoAction(
                appState.recipe,
                Array.from(appState.selectedKeys),
                textVal
            );
            if (!res.ok) {
                showToast(res.error, "error");
                return;
            }
            appState.selectedKeys.clear();
            appState.selectedKeys.add(`action:${res.actionId}`);
            closeActionModal();
            markDirty();
            renderAll();
            if (res.reordered) {
                showToast("Auto-grouped non-adjacent items so table rows stay contiguous.", "success");
            }
            return;
        }

        if (id === "modal-save-edit-btn") {
            const clean = textVal.trim();
            if (!clean) {
                showToast("Action instructions cannot be empty.", "error");
                return;
            }
            const act = appState.recipe.actions.find((a) => a.id === appState.modalTargetActionId);
            if (act) {
                act.text = clean;
                markDirty();
                renderAll();
            }
            closeActionModal();
            return;
        }

        if (id === "modal-ungroup-btn") {
            const targetId = appState.modalTargetActionId;
            appState.selectedKeys.delete(`action:${targetId}`);
            ungroupAction(appState.recipe, targetId);
            closeActionModal();
            markDirty();
            renderAll();
            showToast("Step ungrouped; ingredients kept intact.");
            return;
        }

        if (id === "modal-toggle-sel-btn") {
            const key = `action:${appState.modalTargetActionId}`;
            if (appState.selectedKeys.has(key)) {
                appState.selectedKeys.delete(key);
            } else {
                appState.selectedKeys.add(key);
            }
            closeActionModal();
            renderAll();
            return;
        }

        if (id === "modal-chain-btn") {
            openChainAfterModal(appState.modalTargetActionId);
            return;
        }

        if (id === "modal-confirm-chain-btn") {
            const res = insertChainedActionAfter(appState.recipe, appState.modalTargetActionId, textVal);
            if (!res.ok) {
                showToast(res.error, "error");
                return;
            }
            closeActionModal();
            markDirty();
            renderAll();
        }
    });

    // Batch Scaling Controls
    document.querySelectorAll(".scale-btn").forEach((btn) => {
        btn.addEventListener("click", () => {
            appState.scaleMultiplier = Number(btn.getAttribute("data-scale")) || 1;
            renderAll();
        });
    });

    dom["input-custom-scale"].addEventListener("input", (e) => {
        const val = Number(e.target.value);
        if (Number.isFinite(val) && val > 0) {
            appState.scaleMultiplier = val;
            updateScaleControlsUI();
            renderRecipeCard(computeTableLayout(appState.recipe));
        }
    });

    dom["input-target-grams"].addEventListener("input", (e) => {
        const targetG = Number(e.target.value);
        const stats = computeBatchGramStats(appState.recipe.ingredients);
        if (stats.allHaveGrams && stats.baseTotalGrams > 0 && Number.isFinite(targetG) && targetG > 0) {
            appState.scaleMultiplier = targetG / stats.baseTotalGrams;
            updateScaleControlsUI();
            renderRecipeCard(computeTableLayout(appState.recipe));
        }
    });

    // Print & Exports
    dom["select-print-size"].addEventListener("change", (e) => {
        applyPrintSizeSetting(e.target.value);
    });

    dom["btn-print"].addEventListener("click", () => {
        applyPrintSizeSetting(dom["select-print-size"].value);
        window.print();
    });

    dom["btn-export-png"].addEventListener("click", async () => {
        try {
            await downloadCardPng(dom["recipe-card-capture"], appState.recipe.title);
            showToast("Downloaded 2x high-DPI PNG.", "success");
        } catch (err) {
            showToast(`PNG export failed: ${err.message}`, "error");
        }
    });

    dom["btn-copy-png"].addEventListener("click", async () => {
        try {
            await copyCardPngToClipboard(dom["recipe-card-capture"]);
            showToast("Copied recipe card image to clipboard.", "success");
        } catch (err) {
            showToast(`Clipboard copy failed: ${err.message}`, "error");
        }
    });

    dom["btn-export-json"].addEventListener("click", () => {
        exportSingleRecipeJson(appState.recipe);
        showToast("Exported single recipe JSON.", "success");
    });

    dom["input-import-json"].addEventListener("change", async (e) => {
        const file = e.target.files[0];
        await handleJsonFileImport(file);
        e.target.value = "";
    });

    // Cloud Save & Library Modal
    dom["btn-save-cloud"].addEventListener("click", () => saveCurrentRecipeToCloud(false));
    dom["btn-save-copy-inline"].addEventListener("click", () => saveCurrentRecipeToCloud(true));

    dom["btn-open-library"].addEventListener("click", () => {
        renderLibraryModal();
        dom["library-modal"].classList.add("open");
    });

    dom["btn-close-library"].addEventListener("click", () => {
        dom["library-modal"].classList.remove("open");
    });

    dom["library-modal"].addEventListener("click", (e) => {
        if (e.target === dom["library-modal"]) dom["library-modal"].classList.remove("open");
    });

    dom["library-search"].addEventListener("input", renderLibraryModal);
    dom["library-category-filter"].addEventListener("change", renderLibraryModal);
    dom["btn-lib-save"].addEventListener("click", () => saveCurrentRecipeToCloud(false));
    dom["btn-lib-save-copy"].addEventListener("click", () => saveCurrentRecipeToCloud(true));
    dom["btn-lib-export-all"].addEventListener("click", () => {
        exportLibraryJson(appState.library);
        showToast("Exported full Firestore recipe library JSON.", "success");
    });

    dom["input-lib-import-json"].addEventListener("change", async (e) => {
        const file = e.target.files[0];
        await handleJsonFileImport(file);
        e.target.value = "";
    });

    dom["library-list"].addEventListener("click", (e) => {
        const loadBtn = e.target.closest(".lib-load-btn");
        if (loadBtn) {
            const id = loadBtn.getAttribute("data-id");
            const found = appState.library.find((r) => r.id === id);
            if (found) {
                loadRecipeIntoEditor(found, false);
                dom["library-modal"].classList.remove("open");
                showToast(`Loaded "${found.title}".`);
            }
            return;
        }
        const delBtn = e.target.closest(".lib-del-btn");
        if (delBtn) {
            deleteRecipeFromCloud(delBtn.getAttribute("data-id"), delBtn.getAttribute("data-title"));
        }
    });

    // Hands-Free Mode
    dom["toggle-handsfree"].addEventListener("change", (e) => {
        setHandsFreeMode(e.target.checked);
    });

    dom["btn-exit-handsfree"].addEventListener("click", () => {
        setHandsFreeMode(false);
    });

    dom["btn-clear-checks"].addEventListener("click", () => {
        appState.checkedIds.clear();
        renderRecipeCard(computeTableLayout(appState.recipe));
    });

    document.addEventListener("visibilitychange", () => {
        if (appState.handsFree && document.visibilityState === "visible") {
            requestWakeLock();
        }
    });
}

function init() {
    cacheDom();
    applyPrintSizeSetting("letter");
    syncHeaderInputsFromRecipe();
    bindEvents();
    renderAll();
    initFirestoreSync();
}

document.addEventListener("DOMContentLoaded", init);
