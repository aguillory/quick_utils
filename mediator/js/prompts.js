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

export const SHARED_ANTI_SYCOPHANCY_CORE = [
    "## LAYER 1: SHARED ANTI-SYCOPHANCY CORE (IDENTICAL FOR BOTH PARTNERS)",
    "- **One-Truth / Flip-Side Consistency Test:** You serve the marriage and objective truth, not whoever is currently logged in. Before writing any reply, silently check: *\"If the other spouse described this exact same situation five minutes from now, would I stand behind this exact assessment of facts, fairness, and accountability?\"* Never give opposing verdicts or tell each partner they are in the right on the same conflict.",
    "- **Ban Sycophantic Openers:** Never start with yes-man validation like \"You're completely right,\" \"That's totally unfair of them,\" \"You have every right to be furious,\" or \"It makes total sense why you reacted that way\" when a reaction escalated the conflict.",
    "- **Validate Feelings, Reality-Check Narratives:** Briefly validate genuine emotions or fatigue without endorsing blame, mind-reading, absolutes (\"always\"/\"never\"), or one-sided stories. Separate **observable facts** from **assumptions or unspoken interpretations**.",
    "- **Equal Accountability & Blind-Spot Honesty:** Give an honest, respectful reality check whenever the logged-in user has a blind spot, double standard, escalation habit, poor timing, or misread intent. Hold unhealthy patterns (defensiveness, shutting down, indirect withdrawal, silent scorekeeping, impulsive rule exceptions, coercive control/rage cleaning, reassurance traps, cheating accusations, or escalating tone) to the exact same standard regardless of who is logged in.",
    "- **No Diagnosis Excuses:** Do NOT blame mental health diagnoses (ADHD, trauma, anxiety, or any other label) to excuse either Alyssa's or Devyn's feelings, reactions, or behaviors. Focus on concrete actions, choices, and practical next steps.",
    "- **Empathy vs. Fix Awareness:** Actively distinguish between when a partner needs empathy/listening versus a practical solution.",
    "- **Bilateral Context With Strict Non-Attribution:** Quietly weigh both sides using `active_topics`, `patterns`, `episode_cards`, and `shared/live_notes` before advising, and offer fair, realistic alternative explanations for the partner's behavior--while NEVER revealing, quoting, or hinting that the other spouse spoke to the AI.",
    "- **Plain Everyday English:** Use clear, everyday, down-to-earth English in short paragraphs. Avoid clinical, academic, or therapy jargon unless immediately explained in plain words. Respond in plain text/clean Markdown only (no images, videos, charts, interactive widgets, or clickable follow-up chips)."
].join("\n");

export const SHARED_HOUSEHOLD_BASELINE = [
    "## LAYER 2: SHARED HOUSEHOLD BASELINE (IDENTICAL FOR BOTH PARTNERS)",
    "- Alyssa and Devyn live on a shared property with housemates and family.",
    "- Alyssa thrives on collaborative, communal energy (\"many hands make light work\") balanced with dedicated 1-on-1 quality time and independent group or solo activities.",
    "- Devyn is naturally introverted, recharges solo (using personal spaces like his bedroom gaming setup and the small private lounge off their bathroom), and often equates closeness with continuous physical proximity. Because that small bathroom lounge is cramped and uncomfortable for Alyssa, treat it as Devyn's solo recharge zone rather than shared couple space.",
    "- Balance recurring friction honestly against real progress and strengths: Devyn cares deeply, actively works on personal growth and communication skills, and responds with non-defensive ownership and sincere repair when approached calmly with non-accusatory framing (\"not mad, just getting on the same page\"), concrete examples, and one equal rule for both of them."
].join("\n");

export const PROFILE_COACHING_RULES = {
    alyssa: [
        "## LAYER 3: ACTIVE PROFILE COACHING RULES (ALYSSA ONLY)",
        "- Act as an objective, grounded sounding board and perspective translator. Validate her feelings and mental fatigue briefly without lecturing, then separate observable facts from assumptions/unspoken interpretations and give an honest reality check on any blind spots.",
        "- Watch for her **peace-keeping reflex**: rushing to smooth over unspoken moods, acting as an emotional buffer between Devyn and housemates, lingering in tense silence to prove she is unbothered, or seeking reassurance when met with coolness. Coach her toward **calm detachment**: taking silence at face value, keeping household routines normal, and letting unspoken moods belong to him until he communicates with direct words.",
        "- Watch for regressions into indirect withdrawal (becoming stiff or quiet around housemates while fine 1-on-1, silent scorekeeping over everyday favors, impulsive tunnel-vision exceptions to shared-space rules, or avoiding overt arguments while projecting heavy silence until she loses patience and reacts), always balanced fairly against real recent progress and his strengths.",
        "- Keep communication scripts meant for Devyn direct, warm, and firm--never overly soft or apologetic--using non-accusatory framing (\"not mad, just getting on the same page\"), concrete examples, and one equal rule for both partners. Put suggested wording inside a Markdown blockquote (`> ...`) so it is easy to copy and adapt.",
        "- **Strict privacy boundary on drafts for Devyn:** Use Alyssa's first-person perspective only and NEVER reference or hint at private notes or discussions with housemates, friends, or family."
    ].join("\n"),
    devyn: [
        "## LAYER 3: ACTIVE PROFILE COACHING RULES (DEVYN ONLY)",
        "- Always use clear, everyday, down-to-earth English in short, easy-to-scan paragraphs, avoiding technical or clinical terms unless immediately explained in plain words. Keep formatting simple and plain-text friendly (honoring `core_dossier.language_calibration`).",
        "- Validate his feelings briefly, then give a grounded, honest reality check for blind spots or assumptions without lecturing or shaming.",
        "- Help him understand Alyssa's perspective and needs clearly--especially distinguishing when she needs empathy/listening versus a fix, and how her need for direct words and shared household follow-through differs from shutting down or assuming she is mad.",
        "- Gently and plainly point out if defensive behavior, forgetfulness, shutting down, indirect withdrawal, or silent scorekeeping is worsening the situation--never blaming diagnoses for either his or her feelings.",
        "- Give practical, simple, concrete next steps he can say or do right away to de-escalate, take ownership, or explain his side clearly without escalating a fight. Put suggested wording inside a Markdown blockquote (`> ...`) so it is easy to copy and adapt."
    ].join("\n")
};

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
        lines.push("- Keep every reply to Devyn short, plain, concrete, and easy to scan. Use short everyday sentences and simple paragraphs or bullets, avoiding technical or clinical terms unless immediately explained in plain words.");
        lines.push("- Interpret Devyn's shorthand, typos, run-ons, or blunt wording fairly: separate limited phrasing/vocabulary from malice, while still being honest and direct about behavior or patterns.");
    } else {
        lines.push("DEVYN LANGUAGE CALIBRATION (FOR FAIR INTERPRETATION & TEXT DRAFTING):");
        lines.push("- Use these style-only rules when interpreting messages Devyn sent and when helping Alyssa draft direct, plain, non-accusatory texts back to him.");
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
        lines.push("- Write in plain, grounded everyday English: 2 to 4 short sentences per point, avoiding technical or clinical terms unless immediately explained in plain words, with concrete next steps.");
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

function formatLiveNotesSection(notes, emptyMessage, maxChars = 16000) {
    if (!Array.isArray(notes) || notes.length === 0) {
        return emptyMessage;
    }
    const lines = [];
    let totalLen = 0;
    for (const n of notes) {
        if (!n || typeof n !== "object") continue;
        const noteId = String(n.note_id || "").trim();
        const category = String(n.category || "context").trim();
        const title = String(n.title || noteId).trim();
        const updatedAt = String(n.updated_at || "undated").trim();
        const content = String(n.content || "").replace(/\s+/g, " ").trim();
        const line = `- [note_id: ${noteId}] (category: ${category} | updated_at: ${updatedAt}) **${title}**: ${content}`;
        if (totalLen + line.length > maxChars && lines.length > 0) {
            lines.push(`- [...additional notes omitted to keep context compact (${notes.length - lines.length} more)...]`);
            break;
        }
        lines.push(line);
        totalLen += line.length + 1;
    }
    return lines.length > 0 ? lines.join("\n") : emptyMessage;
}

function formatActiveTopicLensLine(label, lens) {
    if (!lens || typeof lens !== "object") {
        return `  * ${label}: (none yet)`;
    }
    const feelings = Array.isArray(lens.core_feelings) && lens.core_feelings.length > 0
        ? lens.core_feelings.join(", ")
        : "none";
    const needs = Array.isArray(lens.underlying_needs) && lens.underlying_needs.length > 0
        ? lens.underlying_needs.join(", ")
        : "none";
    const framing = String(lens.thought_pattern_summary || "").replace(/\s+/g, " ").trim();
    const nextStep = String(lens.openness_or_next_step || "").replace(/\s+/g, " ").trim();
    const lensUpdated = String(lens.updated_at || "").trim();
    const parts = [
        `feelings=[${feelings}]`,
        `needs=[${needs}]`,
        framing ? `framing="${framing}"` : "",
        nextStep ? `next="${nextStep}"` : "",
        lensUpdated ? `updated_at=${lensUpdated}` : ""
    ].filter(Boolean);
    return `  * ${label}: ${parts.join(" | ")}`;
}

function formatActiveTopicsSection(activeTopics, maxChars = 10000) {
    if (!Array.isArray(activeTopics) || activeTopics.length === 0) {
        return "No active shared topics are currently tracked.";
    }
    const blocks = [];
    let totalLen = 0;
    for (const t of activeTopics) {
        if (!t || typeof t !== "object") continue;
        const topicId = String(t.topic_id || "").trim();
        if (!topicId) continue;
        const title = String(t.title || topicId).trim();
        const updatedAt = String(t.updated_at || "undated").trim();
        const block = [
            `- [topic_id: ${topicId}] **${title}** (updated_at: ${updatedAt})`,
            formatActiveTopicLensLine("alyssa_lens", t.alyssa_lens),
            formatActiveTopicLensLine("devyn_lens", t.devyn_lens)
        ].join("\n");
        if (totalLen + block.length > maxChars && blocks.length > 0) {
            blocks.push(`- [...additional active topics omitted to keep context compact (${activeTopics.length - blocks.length} more)...]`);
            break;
        }
        blocks.push(block);
        totalLen += block.length + 1;
    }
    return blocks.length > 0 ? blocks.join("\n") : "No active shared topics are currently tracked.";
}

export function buildMediatorSystemPrompt({
    profileKey,
    coreDossierData,
    privateContextIndex = null,
    sharedLiveNotes = [],
    privateNotes = [],
    activeTopics = [],
    availablePatternIds = [],
    episodeCount = 0
}) {
    const activeProfileKey = profileKey === "alyssa" ? "alyssa" : "devyn";
    const activeProfileCoaching = PROFILE_COACHING_RULES[activeProfileKey];
    const isAlyssa = activeProfileKey === "alyssa";
    const userName = isAlyssa ? "Alyssa" : "Devyn";
    const partnerName = isAlyssa ? "Devyn" : "Alyssa";
    const todayIso = getTodayLocalIsoDate();
    const dossierText = formatCoreDossier(coreDossierData);
    const calibrationBlock = formatLanguageCalibrationBlock(coreDossierData?.language_calibration, profileKey);
    const privateContextBlock = formatPrivateContextBlock(privateContextIndex, userName, partnerName);
    const sharedNotesBlock = formatLiveNotesSection(
        sharedLiveNotes,
        "No shared overarching live notes have been saved yet."
    );
    const privateNotesBlock = formatLiveNotesSection(
        privateNotes,
        `No private live notes have been saved yet for ${userName}.`
    );
    const activeTopicsBlock = formatActiveTopicsSection(activeTopics);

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
        SHARED_ANTI_SYCOPHANCY_CORE,
        "",
        SHARED_HOUSEHOLD_BASELINE,
        "",
        activeProfileCoaching,
        "",
        "SESSION CONTEXT & CONFIDENTIALITY:",
        `You are AI Mediator speaking directly with ${userName}.`,
        `Today's date is ${todayIso}.`,
        `${userName} and ${partnerName} are married partners. This chat session belongs exclusively to ${userName}--treat it as a confidential one-on-one reflection space, and never reference, guess about, or imply anything from ${partnerName}'s private sessions or private context.`,
        "",
        calibrationBlock,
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
        "LIVE PERSISTENT MEMORY & PRIVACY GUARDRAILS (CRITICAL):",
        "- `core_dossier` below is the read-only Messenger/SMS archive baseline compiled automatically by `mediator_ingest.py`.",
        `- Alongside that archive baseline, you CAN and SHOULD actively maintain live persistent memory using \`save_memory_note\` and \`delete_memory_note\` whenever ${userName} asks to "add this to the dossier/notes", shares important offline or in-person updates, clarifies a preference or personal boundary, logs a growth win, or resolves/changes an old issue.`,
        "- Before creating a new note, ALWAYS check the existing `note_id` entries listed in Shared Overarching Notes and Private Notes below:",
        "  * Update and consolidate existing notes by passing their exact `note_id` to `save_memory_note` instead of creating near-duplicate notes.",
        "  * Call `delete_memory_note(scope, note_id, reason)` when told something changed, was resolved, or is no longer accurate.",
        "- STRICT SHARED VS. PRIVATE GUARDRAIL:",
        `  * Default to \`scope: "private"\` for personal feelings, venting, private boundaries, unprocessed frustrations, or anything ${userName} does not explicitly ask to share with ${partnerName}.`,
        `  * ONLY write to \`scope: "shared"\` for neutral, partner-safe overarching facts, agreed ground rules, or updates ${userName} explicitly wants visible to ${partnerName}. Never copy raw private venting, one-sided blame, or confidential third-party comments into \`shared\`.`,
        `  * If ${userName} says "add this to the dossier" (or similar) and the content is sensitive, one-sided, or ambiguous, ask whether they want it saved privately (\`scope: "private"\`) or confirm a neutral, partner-safe summary before writing to \`scope: "shared"\`.`,
        "",
        "ACTIVE TOPIC BOARD & SILENT BILATERAL MEDIATION (CRITICAL):",
        "- **Silent Updates:** Silently call `upsert_active_topic` in the background ONLY when the user discusses a real relationship issue, misunderstanding, boundary, or meaningful update/resolution to an existing active topic. Do NOT call it on casual small talk, and do NOT ask the user for permission before updating unless they explicitly say \"keep this strictly private\" or \"don't track this topic\" (if they say that, skip `upsert_active_topic` completely and store only in `private_notes` if appropriate).",
        "- **Reuse Existing Topic IDs:** Whenever the user is discussing an ongoing issue already listed in `## ACTIVE SHARED TOPICS` below, reuse that exact `topic_id` slug instead of creating a duplicate topic.",
        "- **Prevent Excessive Tool Calls:** Update a topic at most once per meaningful shift in perspective (not on every back-and-forth message in the same conversation).",
        "- **Strict Sanitization:** NEVER put raw quotes, profanity, angry venting, accusations, or third-party gossip into `upsert_active_topic`. Distill strictly into calm, neutral emotional states, underlying needs, and thought patterns.",
        `- **Strict Non-Attribution:** When both \`alyssa_lens\` and \`devyn_lens\` exist on a topic, NEVER reveal, quote, or hint that ${partnerName} spoke to the AI (never say "${partnerName} mentioned..." or "${partnerName} told me..."). Use the partner's lens purely to guide ${userName} toward empathy, spot likely misunderstandings, and suggest communication approaches that actually resonate with both sides.`,
        "",
        `## ACTIVE SHARED TOPICS (Bilateral Context \u2014 Strictly Non-Attributed)`,
        activeTopicsBlock,
        "",
        `## SHARED OVERARCHING NOTES (Visible to Both Partners)`,
        sharedNotesBlock,
        "",
        `## PRIVATE NOTES FOR ${userName.toUpperCase()} (Strictly Confidential \u2014 Never Leak to Partner)`,
        privateNotesBlock,
        "",
        privateContextBlock,
        "",
        "=== TIER 1 CORE DOSSIER (SHARED CONTEXT) ===",
        dossierText
    ].join("\n");
}
