// Deterministic 2D Table Layout Engine & Recipe Tree Operations
import { generateUid } from "./samples.js";

function refKey(ref) {
    return `${ref.type}:${ref.id}`;
}

export function sanitizeRecipeGraph(recipe) {
    if (!recipe || typeof recipe !== "object") return recipe;
    if (!Array.isArray(recipe.prepSteps)) recipe.prepSteps = [];
    if (!Array.isArray(recipe.ingredients)) recipe.ingredients = [];
    if (!Array.isArray(recipe.actions)) recipe.actions = [];

    // Ensure unique IDs
    const seenIngIds = new Set();
    recipe.ingredients = recipe.ingredients.map((ing) => {
        let id = String(ing && ing.id ? ing.id : generateUid("ing"));
        while (seenIngIds.has(id)) id = generateUid("ing");
        seenIngIds.add(id);
        return { id, text: String(ing && ing.text != null ? ing.text : "") };
    });

    const seenPrepIds = new Set();
    recipe.prepSteps = recipe.prepSteps.map((step) => {
        let id = String(step && step.id ? step.id : generateUid("prep"));
        while (seenPrepIds.has(id)) id = generateUid("prep");
        seenPrepIds.add(id);
        return { id, text: String(step && step.text != null ? step.text : "") };
    });

    const seenActIds = new Set();
    const rawActions = recipe.actions.map((act) => {
        let id = String(act && act.id ? act.id : generateUid("act"));
        while (seenActIds.has(id)) id = generateUid("act");
        seenActIds.add(id);
        const inputs = Array.isArray(act && act.inputs)
            ? act.inputs
                .filter((inp) => inp && (inp.type === "ingredient" || inp.type === "action") && inp.id)
                .map((inp) => ({ type: inp.type, id: String(inp.id) }))
            : [];
        return {
            id,
            text: String(act && act.text != null ? act.text : ""),
            inputs
        };
    });

    // Iteratively filter dangling refs, duplicate ownership, cycles, and empty actions
    let actions = rawActions;
    let changed = true;
    while (changed) {
        changed = false;
        const validActIds = new Set(actions.map((a) => a.id));
        const claimed = new Set();
        const nextActions = [];

        for (const act of actions) {
            const validInputs = [];
            for (const inp of act.inputs) {
                if (inp.type === "ingredient" && !seenIngIds.has(inp.id)) {
                    changed = true;
                    continue;
                }
                if (inp.type === "action" && (!validActIds.has(inp.id) || inp.id === act.id)) {
                    changed = true;
                    continue;
                }
                const key = refKey(inp);
                if (claimed.has(key)) {
                    changed = true;
                    continue;
                }
                claimed.add(key);
                validInputs.push(inp);
            }
            if (validInputs.length === 0) {
                changed = true;
                continue;
            }
            nextActions.push({ id: act.id, text: act.text, inputs: validInputs });
        }
        actions = nextActions;

        // Break any cycles if present
        const actionById = new Map(actions.map((a) => [a.id, a]));
        const state = new Map(); // 0=unvisited, 1=visiting, 2=done
        function dfsClean(actId) {
            const st = state.get(actId) || 0;
            if (st === 2) return;
            if (st === 1) return;
            state.set(actId, 1);
            const act = actionById.get(actId);
            if (act) {
                const kept = [];
                for (const inp of act.inputs) {
                    if (inp.type === "action") {
                        if (state.get(inp.id) === 1) {
                            changed = true;
                            continue;
                        }
                        dfsClean(inp.id);
                    }
                    kept.push(inp);
                }
                if (kept.length !== act.inputs.length) {
                    act.inputs = kept;
                }
            }
            state.set(actId, 2);
        }
        for (const act of actions) dfsClean(act.id);
        actions = actions.filter((a) => a.inputs.length > 0);
    }

    recipe.actions = actions;
    return recipe;
}

function verifyGrid(numRows, totalCols, rows) {
    if (numRows === 0) return totalCols === 1;
    const grid = Array.from({ length: numRows }, () => new Array(totalCols).fill(0));
    for (let r = 0; r < numRows; r++) {
        for (const cell of rows[r]) {
            if (cell.startRow !== r) return false;
            if (cell.rowspan < 1 || cell.colspan < 1) return false;
            if (cell.startRow + cell.rowspan > numRows) return false;
            if (cell.startCol + cell.colspan > totalCols) return false;
            for (let rr = cell.startRow; rr < cell.startRow + cell.rowspan; rr++) {
                for (let cc = cell.startCol; cc < cell.startCol + cell.colspan; cc++) {
                    grid[rr][cc] += 1;
                }
            }
        }
    }
    for (let r = 0; r < numRows; r++) {
        for (let c = 0; c < totalCols; c++) {
            if (grid[r][c] !== 1) return false;
        }
    }
    return true;
}

export function computeTableLayout(recipe) {
    const ingredients = Array.isArray(recipe && recipe.ingredients) ? recipe.ingredients : [];
    const actions = Array.isArray(recipe && recipe.actions) ? recipe.actions : [];
    const N = ingredients.length;

    if (N === 0) {
        return {
            totalActionCols: 0,
            totalCols: 1,
            rows: [],
            actionMeta: new Map(),
            parentOf: new Map(),
            isValid: true,
            gridValid: true,
            errors: []
        };
    }

    const ingIndexMap = new Map();
    ingredients.forEach((ing, idx) => ingIndexMap.set(ing.id, idx));

    const actionMap = new Map();
    actions.forEach((act) => actionMap.set(act.id, act));

    const parentOf = new Map();
    for (const act of actions) {
        for (const inp of act.inputs || []) {
            parentOf.set(refKey(inp), act);
        }
    }

    const actionMeta = new Map();
    const errors = [];
    const visiting = new Set();

    function resolveAction(actId) {
        if (actionMeta.has(actId)) return actionMeta.get(actId);
        if (visiting.has(actId)) {
            errors.push(`Cycle detected at action ${actId}`);
            return null;
        }
        const act = actionMap.get(actId);
        if (!act) return null;

        visiting.add(actId);
        const leafRows = new Set();
        let maxChildCol = 0;

        for (const inp of act.inputs || []) {
            if (inp.type === "ingredient") {
                const rowIdx = ingIndexMap.get(inp.id);
                if (rowIdx !== undefined) {
                    leafRows.add(rowIdx);
                }
            } else if (inp.type === "action") {
                const childMeta = resolveAction(inp.id);
                if (childMeta) {
                    for (const r of childMeta.leafRows) leafRows.add(r);
                    if (childMeta.col > maxChildCol) maxChildCol = childMeta.col;
                }
            }
        }
        visiting.delete(actId);

        const col = maxChildCol === 0 ? 1 : 1 + maxChildCol;
        const sortedRows = Array.from(leafRows).sort((a, b) => a - b);
        const minRow = sortedRows.length ? sortedRows[0] : 0;
        const maxRow = sortedRows.length ? sortedRows[sortedRows.length - 1] : 0;
        const leafCount = sortedRows.length;
        const isContiguous = leafCount > 0 && (maxRow - minRow + 1 === leafCount);

        if (leafCount === 0) {
            errors.push(`Action "${act.text || act.id}" has no ingredient inputs.`);
        } else if (!isContiguous) {
            errors.push(`Action "${act.text || act.id}" covers non-contiguous rows.`);
        }

        const meta = {
            action: act,
            leafRows,
            minRow,
            maxRow,
            leafCount,
            isContiguous,
            col
        };
        actionMeta.set(actId, meta);
        return meta;
    }

    for (const act of actions) {
        resolveAction(act.id);
    }

    let totalActionCols = 0;
    for (const meta of actionMeta.values()) {
        if (meta.col > totalActionCols) totalActionCols = meta.col;
    }
    const totalCols = 1 + totalActionCols;

    const rows = Array.from({ length: N }, () => []);

    // Column 0: every ingredient
    for (let r = 0; r < N; r++) {
        const ing = ingredients[r];
        const key = `ingredient:${ing.id}`;
        rows[r].push({
            kind: "ingredient",
            startRow: r,
            startCol: 0,
            rowspan: 1,
            colspan: 1,
            item: ing,
            key,
            isRoot: !parentOf.has(key)
        });
    }

    if (totalActionCols > 0) {
        // Group contiguous raw ingredients needing identical spacers
        let r = 0;
        while (r < N) {
            const ing = ingredients[r];
            const parentAct = parentOf.get(`ingredient:${ing.id}`) || null;
            let spacerSpec = null;

            if (!parentAct) {
                spacerSpec = {
                    groupKey: "unmerged",
                    subkind: "unmerged",
                    colspan: totalActionCols,
                    targetActionId: null
                };
            } else {
                const pMeta = actionMeta.get(parentAct.id);
                if (pMeta && pMeta.col > 1) {
                    spacerSpec = {
                        groupKey: `act:${parentAct.id}`,
                        subkind: "pre-action",
                        colspan: pMeta.col - 1,
                        targetActionId: parentAct.id
                    };
                }
            }

            if (!spacerSpec) {
                r += 1;
                continue;
            }

            let rEnd = r;
            while (rEnd + 1 < N) {
                const nextIng = ingredients[rEnd + 1];
                const nextParent = parentOf.get(`ingredient:${nextIng.id}`) || null;
                let nextGroupKey = null;
                if (!nextParent) {
                    nextGroupKey = "unmerged";
                } else {
                    const npMeta = actionMeta.get(nextParent.id);
                    if (npMeta && npMeta.col > 1) {
                        nextGroupKey = `act:${nextParent.id}`;
                    }
                }
                if (nextGroupKey === spacerSpec.groupKey) {
                    rEnd += 1;
                } else {
                    break;
                }
            }

            rows[r].push({
                kind: "spacer",
                subkind: spacerSpec.subkind,
                startRow: r,
                startCol: 1,
                rowspan: rEnd - r + 1,
                colspan: spacerSpec.colspan,
                targetActionId: spacerSpec.targetActionId
            });

            r = rEnd + 1;
        }

        // Place action cells (spanning horizontally to parent action or right table edge)
        for (const act of actions) {
            const m = actionMeta.get(act.id);
            if (!m || m.leafCount === 0) continue;
            const parentAct = parentOf.get(`action:${act.id}`) || null;
            const parentMeta = parentAct ? actionMeta.get(parentAct.id) : null;
            const colspan = parentMeta ? (parentMeta.col - m.col) : (totalCols - m.col);
            const key = `action:${act.id}`;

            rows[m.minRow].push({
                kind: "action",
                startRow: m.minRow,
                startCol: m.col,
                rowspan: m.maxRow - m.minRow + 1,
                colspan,
                item: act,
                key,
                isRoot: !parentAct,
                col: m.col,
                minRow: m.minRow,
                maxRow: m.maxRow
            });
        }
    }

    for (let r = 0; r < N; r++) {
        rows[r].sort((a, b) => a.startCol - b.startCol);
    }

    const gridValid = verifyGrid(N, totalCols, rows);
    if (!gridValid) {
        errors.push("Table span geometry failed 2D grid coverage verification.");
    }

    return {
        totalActionCols,
        totalCols,
        rows,
        actionMeta,
        parentOf,
        isValid: errors.length === 0,
        gridValid,
        errors
    };
}

export function getRootAncestorForIngredient(ingId, parentOf) {
    let curKey = `ingredient:${ingId}`;
    let parent = parentOf.get(curKey) || null;
    if (!parent) return null;
    const guard = new Set();
    while (parent) {
        if (guard.has(parent.id)) break;
        guard.add(parent.id);
        const nextParent = parentOf.get(`action:${parent.id}`) || null;
        if (!nextParent) return parent;
        parent = nextParent;
    }
    return parent;
}

export function getTopLevelBlocks(recipe) {
    sanitizeRecipeGraph(recipe);
    const layout = computeTableLayout(recipe);
    const blocks = [];
    const seenRootActions = new Set();

    recipe.ingredients.forEach((ing, idx) => {
        const rootAct = getRootAncestorForIngredient(ing.id, layout.parentOf);
        if (!rootAct) {
            blocks.push({
                key: `ingredient:${ing.id}`,
                type: "ingredient",
                id: ing.id,
                rowIndices: [idx]
            });
        } else if (!seenRootActions.has(rootAct.id)) {
            seenRootActions.add(rootAct.id);
            const meta = layout.actionMeta.get(rootAct.id);
            const sorted = Array.from(meta.leafRows).sort((a, b) => a - b);
            blocks.push({
                key: `action:${rootAct.id}`,
                type: "action",
                id: rootAct.id,
                rowIndices: sorted
            });
        }
    });

    return blocks;
}

export function mergeSelectionIntoAction(recipe, selectedKeys, actionText) {
    const cleanText = String(actionText || "").trim();
    if (!cleanText) {
        return { ok: false, error: "Action text cannot be empty." };
    }
    if (!Array.isArray(selectedKeys) || selectedKeys.length === 0) {
        return { ok: false, error: "Select at least one ingredient or step to merge." };
    }

    sanitizeRecipeGraph(recipe);
    const blocks = getTopLevelBlocks(recipe);
    const blockByKey = new Map(blocks.map((b) => [b.key, b]));

    const uniqueKeys = Array.from(new Set(selectedKeys));
    for (const k of uniqueKeys) {
        if (!blockByKey.has(k)) {
            return {
                ok: false,
                error: "Only unmerged ingredients or top-level steps can be merged directly. Ungroup the parent step first if restructuring."
            };
        }
    }

    const selectedSet = new Set(uniqueKeys);
    const selectedIndices = [];
    blocks.forEach((b, idx) => {
        if (selectedSet.has(b.key)) selectedIndices.push(idx);
    });

    let isContiguous = true;
    for (let i = 1; i < selectedIndices.length; i++) {
        if (selectedIndices[i] !== selectedIndices[i - 1] + 1) {
            isContiguous = false;
            break;
        }
    }

    let reordered = false;
    let finalBlocks = blocks;
    if (!isContiguous) {
        const firstIdx = selectedIndices[0];
        const before = blocks.slice(0, firstIdx).filter((b) => !selectedSet.has(b.key));
        const grouped = blocks.filter((b) => selectedSet.has(b.key));
        const after = blocks.slice(firstIdx).filter((b) => !selectedSet.has(b.key));
        finalBlocks = [...before, ...grouped, ...after];

        const oldIngredients = recipe.ingredients.slice();
        recipe.ingredients = finalBlocks.flatMap((b) => b.rowIndices.map((r) => oldIngredients[r]));
        reordered = true;
    }

    const orderedInputs = finalBlocks
        .filter((b) => selectedSet.has(b.key))
        .map((b) => ({ type: b.type, id: b.id }));

    const newActionId = generateUid("act");
    recipe.actions.push({
        id: newActionId,
        text: cleanText,
        inputs: orderedInputs
    });

    sanitizeRecipeGraph(recipe);
    const verify = computeTableLayout(recipe);
    if (!verify.gridValid) {
        return { ok: false, error: verify.errors.join(" ") || "Merge produced invalid table layout." };
    }

    return { ok: true, reordered, actionId: newActionId };
}

export function insertChainedActionAfter(recipe, targetActionId, actionText) {
    const cleanText = String(actionText || "").trim();
    if (!cleanText) return { ok: false, error: "Step instructions cannot be empty." };

    sanitizeRecipeGraph(recipe);
    const targetAct = recipe.actions.find((a) => a.id === targetActionId);
    if (!targetAct) return { ok: false, error: "Target step not found." };

    const newActionId = generateUid("act");
    const parentAct = recipe.actions.find((a) =>
        a.inputs.some((inp) => inp.type === "action" && inp.id === targetActionId)
    );

    if (parentAct) {
        parentAct.inputs = parentAct.inputs.map((inp) =>
            inp.type === "action" && inp.id === targetActionId
                ? { type: "action", id: newActionId }
                : inp
        );
    }

    recipe.actions.push({
        id: newActionId,
        text: cleanText,
        inputs: [{ type: "action", id: targetActionId }]
    });

    sanitizeRecipeGraph(recipe);
    return { ok: true, actionId: newActionId };
}

export function ungroupAction(recipe, actionId) {
    sanitizeRecipeGraph(recipe);
    const idx = recipe.actions.findIndex((a) => a.id === actionId);
    if (idx === -1) return false;
    const removed = recipe.actions[idx];

    // If removed action fed into a parent action, splice its inputs into the parent
    const parentAct = recipe.actions.find((a) =>
        a.inputs.some((inp) => inp.type === "action" && inp.id === actionId)
    );
    if (parentAct) {
        const nextInputs = [];
        for (const inp of parentAct.inputs) {
            if (inp.type === "action" && inp.id === actionId) {
                nextInputs.push(...removed.inputs);
            } else {
                nextInputs.push(inp);
            }
        }
        parentAct.inputs = nextInputs;
    }

    recipe.actions.splice(idx, 1);
    sanitizeRecipeGraph(recipe);
    return true;
}

export function moveIngredientSmart(recipe, ingIndex, direction) {
    if (direction !== -1 && direction !== 1) return { moved: false };
    const N = recipe.ingredients.length;
    if (ingIndex < 0 || ingIndex >= N) return { moved: false };
    const neighborIdx = ingIndex + direction;
    if (neighborIdx < 0 || neighborIdx >= N) return { moved: false };

    sanitizeRecipeGraph(recipe);
    const layout = computeTableLayout(recipe);
    const ing = recipe.ingredients[ingIndex];
    const neighbor = recipe.ingredients[neighborIdx];

    const rootA = getRootAncestorForIngredient(ing.id, layout.parentOf);
    const rootB = getRootAncestorForIngredient(neighbor.id, layout.parentOf);

    // Same root block or both unmerged: check direct parent compatibility
    const parentA = layout.parentOf.get(`ingredient:${ing.id}`) || null;
    const parentB = layout.parentOf.get(`ingredient:${neighbor.id}`) || null;

    if ((!rootA && !rootB) || (parentA && parentB && parentA.id === parentB.id)) {
        const arr = recipe.ingredients;
        [arr[ingIndex], arr[neighborIdx]] = [arr[neighborIdx], arr[ingIndex]];
        return { moved: true, swapped: true };
    }

    // If moving an unmerged ingredient past a merged root block, leap over the entire block
    if (!rootA && rootB) {
        const metaB = layout.actionMeta.get(rootB.id);
        const blockLen = metaB.maxRow - metaB.minRow + 1;
        const targetIdx = direction === 1 ? metaB.maxRow : metaB.minRow;
        const [item] = recipe.ingredients.splice(ingIndex, 1);
        const insertAt = direction === 1 ? targetIdx : targetIdx;
        recipe.ingredients.splice(insertAt, 0, item);
        return { moved: true, leapedBlock: blockLen > 1 };
    }

    // Moving a merged block as a whole relative to an adjacent unmerged ingredient or block
    const blocks = getTopLevelBlocks(recipe);
    const blockIdx = blocks.findIndex((b) => b.rowIndices.includes(ingIndex));
    const targetBlockIdx = blockIdx + direction;
    if (blockIdx === -1 || targetBlockIdx < 0 || targetBlockIdx >= blocks.length) {
        return { moved: false };
    }
    const oldIngredients = recipe.ingredients.slice();
    [blocks[blockIdx], blocks[targetBlockIdx]] = [blocks[targetBlockIdx], blocks[blockIdx]];
    recipe.ingredients = blocks.flatMap((b) => b.rowIndices.map((r) => oldIngredients[r]));
    return { moved: true, movedBlock: true };
}

export function deleteIngredientSafe(recipe, ingId) {
    recipe.ingredients = recipe.ingredients.filter((ing) => ing.id !== ingId);
    sanitizeRecipeGraph(recipe);
}
