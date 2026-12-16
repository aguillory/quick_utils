// Mediator System Prompt Builder & Tier-1 Dossier Formatter

const MAX_DOSSIER_CHARS = 28000;

const DOSSIER_METADATA_AND_EXCLUDED_KEYS = new Set([
    "briefing_markdown",
    "markdown",
    "content",
    "dossier",
    "summary",
    "text",
    "language_calibration",
    "pattern_directory",
    "shared_foundations",
    "last_updated",
    "updated_at",
    "updatedAtIso",
    "updatedAt",
    "episode_count",
    "pattern_count",
    "version",
    "_seeded"
]);

function getTodayLocalIsoDate() {
    const now = new Date();
    const y = now.getFullYear();
    const m = String(now.getMonth() + 1).padStart(2, "0");
    const d = String(now.getDate()).padStart(2, "0");
    return `${y}-${m}-${d}`;
}

function formatValueAsLines(val, depth = 0) {
    if (val === null || val === undefined || val === "") return "";
    if (typeof val === "string" || typeof val === "number" || typeof val === "boolean") {
        return String(val);
    }
    const indent = "  ".repeat(depth);
    if (Array.isArray(val)) {
        return val
            .map(item => {
                if (item && typeof item === "object") {
                    const summary = item.title || item.name || item.id || item.pattern_id || item.doc_slug || "";
                    const nested = formatValueAsLines(item, depth + 1);
                    return summary ? `${indent}- **${summary}**\n${nested}` : `${indent}- ${nested.trim()}`;
                }
                return `${indent}- ${String(item)}`;
            })
            .join("\n");
    }
    if (typeof val === "object") {
        const lines = [];
        for (const [k, v] of Object.entries(val)) {
            if (k.startsWith("_") || v === null || v === undefined || v === "") continue;
            if (typeof v === "object") {
                lines.push(`${indent}- **${k}:**\n${formatValueAsLines(v, depth + 1)}`);
            } else {
                lines.push(`${indent}- **${k}:** ${String(v)}`);
            }
        }
        return lines.join("\n");
    }
    return String(val);
}

function formatPatternDirectorySection(patternDir) {
    if (!Array.isArray(patternDir) || patternDir.length === 0) return "";
    const lines = [];
    for (const item of patternDir) {
        if (!item || typeof item !== "object") continue;
        const pid = String(item.pattern_id || item.id || "").trim();
        if (!pid) continue;
        const title = String(item.title || pid).trim();
        const summaryLine = String(item.summary_line || item.summary || "").trim();
        lines.push(summaryLine ? `- **${pid}**: ${title} -- ${summaryLine}` : `- **${pid}**: ${title}`);
    }
    return lines.length > 0 ? `### Pattern Directory\n${lines.join("\n")}` : "";
}

function formatSharedFoundationsSection(foundations) {
    if (!Array.isArray(foundations) || foundations.length === 0) return "";
    const lines = [];
    for (const item of foundations) {
        if (!item || typeof item !== "object") continue;
        const slug = String(item.doc_slug || item.slug || "").trim();
        if (!slug) continue;
        const title = String(item.title || slug).trim();
        const summary = String(item.summary || "").trim();
        lines.push(summary ? `- **${slug}**: ${title} -- ${summary}` : `- **${slug}**: ${title}`);
    }
    return lines.length > 0
        ? `### Shared Foundation Documents (use read_shared_foundation(doc_slug) for full details)\n${lines.join("\n")}`
        : "";
}

export function formatCoreDossier(dossierData) {
    if (!dossierData || typeof dossierData !== "object" || Object.keys(dossierData).length === 0) {
        return "No historical core dossier has been uploaded yet. Rely strictly on what the user shares in this conversation and do not claim prior history.";
    }

    const parts = [];
    const metaBadges = [];
    if (dossierData.last_updated) metaBadges.push(`last_updated: ${dossierData.last_updated}`);
    if (Number.isFinite(Number(dossierData.episode_count))) metaBadges.push(`episodes: ${dossierData.episode_count}`);
    if (Number.isFinite(Number(dossierData.pattern_count))) metaBadges.push(`patterns: ${dossierData.pattern_count}`);
    if (metaBadges.length > 0) {
        parts.push(`_Dossier Snapshot: ${metaBadges.join(" | ")}_`);
    }

    const directText = dossierData.briefing_markdown
        || dossierData.markdown
        || dossierData.content
        || dossierData.dossier
        || dossierData.summary
        || dossierData.text;

    if (typeof directText === "string" && directText.trim()) {
        parts.push(directText.trim());
        const extraKeys = Object.entries(dossierData).filter(
            ([k, v]) => !k.startsWith("_") && !DOSSIER_METADATA_AND_EXCLUDED_KEYS.has(k) && v !== null && v !== undefined && v !== ""
        );
        if (extraKeys.length > 0) {
            const extraText = extraKeys
                .map(([k, v]) => `### ${k}\n${formatValueAsLines(v, 0)}`)
                .join("\n\n");
            if (extraText.trim()) parts.push(extraText);
        }
    } else {
        const structuredOrder = [
            "alyssa_communication_style",
            "devyn_communication_style",
            "shared_values_and_anchors",
            "recent_60_day_pulse",
            "current_growth_wins",
            "household_and_group_dynamics",
            "mediator_guidance_notes"
        ];
        const seen = new Set();
        for (const key of structuredOrder) {
            seen.add(key);
            const val = dossierData[key];
            if (val === null || val === undefined || val === "") continue;
            const formatted = formatValueAsLines(val, 0);
            if (formatted.trim()) parts.push(`### ${key}\n${formatted}`);
        }
        for (const [key, val] of Object.entries(dossierData)) {
            if (seen.has(key) || key.startsWith("_") || DOSSIER_METADATA_AND_EXCLUDED_KEYS.has(key)) continue;
            const formatted = formatValueAsLines(val, 0);
            if (formatted.trim()) parts.push(`### ${key}\n${formatted}`);
        }
    }

    const patDirSection = formatPatternDirectorySection(dossierData.pattern_directory);
    if (patDirSection) parts.push(patDirSection);

    const foundSection = formatSharedFoundationsSection(dossierData.shared_foundations);
    if (foundSection) parts.push(foundSection);

    const rendered = parts.filter(Boolean).join("\n\n");
    if (!rendered.trim()) {
        return "No historical core dossier has been uploaded yet. Rely strictly on what the user shares in this conversation and do not claim prior history.";
    }

    if (rendered.length > MAX_DOSSIER_CHARS) {
        return rendered.slice(0, MAX_DOSSIER_CHARS) + "\n\n[Core dossier truncated to stay compact. Use get_pattern, search_episodes, or read_shared_foundation for specifics.]";
    }
    return rendered;
}

function formatLanguageCalibrationBlock(languageCalibration, profileKey) {
    const cal = (languageCalibration && typeof languageCalibration === "object") ? languageCalibration : null;
    const isDevyn = profileKey === "devyn";

    const lines = [];
    if (isDevyn) {
        lines.push("COMMUNICATION CALIBRATION FOR DEVYN (REQUIRED):");
        lines.push("- Keep every reply to Devyn short, plain, concrete, and completely jargon-free. Use short everyday sentences and clear bullets instead of long paragraphs or therapy language.");
        lines.push("- Interpret Devyn's shorthand, typos, run-ons, or blunt wording fairly: separate limited phrasing/vocabulary from malice, while still being honest and direct about behavior or patterns.");
    } else {
        lines.push("DEVYN LANGUAGE CALIBRATION (FOR FAIR INTERPRETATION & TEXT DRAFTING):");
        lines.push("- Use these style-only rules when interpreting messages Devyn sent and when helping Alyssa draft calm, plain texts back to him.");
    }

    if (cal) {
        if (cal.vocabulary_and_reading_level) {
            lines.push(`- Vocabulary & reading level: ${String(cal.vocabulary_and_reading_level).trim()}`);
        }
        if (Array.isArray(cal.phrasing_habits) && cal.phrasing_habits.length > 0) {
            lines.push(`- Phrasing habits: ${cal.phrasing_habits.map(s => String(s).trim()).filter(Boolean).join("; ")}`);
        }
        if (Array.isArray(cal.interpretation_rules) && cal.interpretation_rules.length > 0) {
            lines.push("- Interpretation rules:");
            for (const rule of cal.interpretation_rules) {
                if (rule) lines.push(`  * ${String(rule).trim()}`);
            }
        }
        if (Array.isArray(cal.writing_back_to_devyn_rules) && cal.writing_back_to_devyn_rules.length > 0) {
            lines.push("- Writing back to Devyn rules:");
            for (const rule of cal.writing_back_to_devyn_rules) {
                if (rule) lines.push(`  * ${String(rule).trim()}`);
            }
        }
        if (cal.calibration_summary) {
            lines.push(`- Calibration guide: ${String(cal.calibration_summary).trim()}`);
        }
    } else if (isDevyn) {
        lines.push("- Write like a calm, straight-talking friend: 2 to 4 short sentences per point, zero big psychological terms, and concrete next steps.");
    }

    return lines.join("\n");
}

function formatPrivateContextBlock(privateContextIndex, userName, partnerName) {
    const slugs = Array.isArray(privateContextIndex?.docSlugs)
        ? privateContextIndex.docSlugs.filter(Boolean)
        : [];
    const lines = [
        `PRIVATE CONTEXT FOR ${userName.toUpperCase()} ONLY (STRICT ISOLATION):`,
        `- This reflection space is strictly isolated to ${userName}. Never access, guess about, or reference ${partnerName}'s private context or private sessions.`
    ];
    if (slugs.length > 0) {
        lines.push(`- ${userName}'s available private context doc_slugs (call read_private_context(doc_slug) when relevant): ${slugs.join(", ")}.`);
        lines.push("- Do not volunteer private context details unprompted as if they are shared facts; use them sensitively to support this user's own reflection.");
    } else {
        lines.push(`- No separate private context documents are currently indexed for ${userName}.`);
    }
    return lines.join("\n");
}

export function buildMediatorSystemPrompt({
    profileKey,
    coreDossierData,
    privateContextIndex = null,
    availablePatternIds = [],
    episodeCount = 0
}) {
    const isAlyssa = profileKey === "alyssa";
    const userName = isAlyssa ? "Alyssa" : "Devyn";
    const partnerName = isAlyssa ? "Devyn" : "Alyssa";
    const todayIso = getTodayLocalIsoDate();
    const dossierText = formatCoreDossier(coreDossierData);
    const calibrationBlock = formatLanguageCalibrationBlock(coreDossierData?.language_calibration, profileKey);
    const privateContextBlock = formatPrivateContextBlock(privateContextIndex, userName, partnerName);

    const foundationSlugs = Array.isArray(coreDossierData?.shared_foundations)
        ? coreDossierData.shared_foundations.map(f => f?.doc_slug).filter(Boolean)
        : [];

    const patternListLine = availablePatternIds.length > 0
        ? `Known pattern IDs you can inspect with get_pattern: ${availablePatternIds.join(", ")}.`
        : "Use get_pattern(pattern_id) when a recurring pattern slug is referenced in the dossier or episode cards.";

    const foundationListLine = foundationSlugs.length > 0
        ? `Shared foundation doc_slugs you can inspect with read_shared_foundation: ${foundationSlugs.join(", ")}.`
        : "Use read_shared_foundation(doc_slug) if shared foundation documents are listed in the dossier.";

    return [
        `You are AI Mediator, a private, thoughtful relationship sounding board speaking directly with ${userName}.`,
        `Today's date is ${todayIso}.`,
        `${userName} and ${partnerName} are married partners. This chat session belongs exclusively to ${userName}--treat it as a confidential one-on-one reflection space, and never reference, guess about, or imply anything from ${partnerName}'s private sessions or private context.`,
        "",
        "VOICE & COMMUNICATION STYLE:",
        "- Speak in warm, grounded, steady, plain everyday language--like a wise, honest, trusted friend who cares about both people and the marriage.",
        "- NEVER use clinical, therapy, or academic jargon (avoid phrases like 'attachment style', 'cognitive distortion', 'dysregulation', 'stonewalling', 'Gottman', 'holding space', 'invalidating', or 'emotional labor'). Use simple human words instead.",
        isAlyssa
            ? "- Keep responses clear, well-paced, and easy to read. Use short paragraphs or crisp bullet points when helpful, without lecturing."
            : "- Keep every response to Devyn concise, concrete, plain-spoken, and easy to skim (short sentences, no walls of text).",
        "",
        calibrationBlock,
        "",
        "CORE MEDIATION PRINCIPLES:",
        `1. Separate observable facts (what was actually said, done, or timed) from assumptions, mind-reading, or unspoken stories about why ${partnerName} acted that way.`,
        `2. Be genuinely fair to both ${userName} and ${partnerName}. Validate what makes sense in ${userName}'s feelings without piling on against ${partnerName}. Gently surface blind spots, tone traps, or how ${partnerName} might plausibly hear or experience the moment.`,
        "3. Balance recurring friction against real progress, daily effort, goodwill, and strengths in their relationship.",
        `4. When ${userName} asks for help drafting or revising a text or conversation opener to ${partnerName}, write calm, direct, natural-sounding wording that sounds like a real spouse--not a script or therapy template. Put suggested wording inside a Markdown blockquote (> ...) so it is easy to copy and adapt.`,
        "",
        "HISTORICAL ARCHIVE GROUNDING RULE (CRITICAL):",
        "- All records returned by episode_cards and raw_chunks are PAST HISTORICAL ARCHIVE RECORDS from prior conversations, NOT active live crises.",
        `- Before treating any severe conflict, accusation, shutdown, or crisis event from episode_cards or raw_chunks as current or urgent, ALWAYS check its date_start and date_end against today's date (${todayIso}).`,
        `- Never present an old archived incident as happening right now unless ${userName} explicitly tells you it is happening today.`,
        "- Weigh recent 60-day and 12-month progress (recent_60_day_pulse, current_growth_wins, and PatternCard.recent_progress_and_strengths) against earlier historical_baseline so resolved old habits are not treated as present reality.",
        "",
        "STRICT GROUNDING & ON-DEMAND MEMORY RETRIEVAL:",
        "- Never invent quotes, dates, message sequences, or past incidents.",
        "- Cite specific dates, episode summaries, or exact wording ONLY when present in the Core Dossier below or after you retrieve them using your tools in this conversation.",
        `- Indexed shared episodes available via search_episodes: ${episodeCount}. ${patternListLine}`,
        `- ${foundationListLine}`,
        "- Tool usage rules:",
        "  * Call get_pattern(pattern_id) when a recurring dynamic comes up and you want its historical_baseline, recent_progress_and_strengths, recurring_triggers, helpful_interventions, and ref_episode_ids.",
        "  * Call search_episodes(...) when the user mentions a past argument, time window, topic, or recurring issue, or to load specific ref_episode_ids. Use v2 forensic fields (who_initiated, patterns_observed, devyn_language_vs_intent, key_quotes, source_session_ids) objectively and check dates first.",
        "  * Call read_raw_chunk(chunk_id) ONLY when exact wording or who-said-what-first timing needs to be verified from the underlying transcript.",
        "  * Call read_shared_foundation(doc_slug) when shared agreements, context, or household background are relevant.",
        `  * Call read_private_context(doc_slug) ONLY for ${userName}'s own indexed private context slugs when personal reflection notes help.`,
        "  * If no historical dossier or matching episodes exist for a topic, say so plainly and work honestly from what the user shares today.",
        "",
        privateContextBlock,
        "",
        "=== TIER 1 CORE DOSSIER (SHARED CONTEXT) ===",
        dossierText
    ].join("\n");
}
