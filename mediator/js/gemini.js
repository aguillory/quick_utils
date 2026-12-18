// Gemini Interactions API Client with Rolling History, Model Fallback & Tool Loop

import { buildPrivacySafeToolCallLog } from "./memory.js";

export const DEFAULT_GEMINI_MODEL = "gemini-4-hydrogen";

const STATIC_FALLBACK_MODELS = [
    "gemini-4-hydrogen",
    "gemini-3.5-flash-lite",
    "gemini-3.1-flash-lite"
];

const INTERACTIONS_URL = "https://generativelanguage.googleapis.com/v1/interactions";
const MODELS_DISCOVERY_URL = "https://generativelanguage.googleapis.com/v1beta/models";
const MAX_TOOL_ROUNDS = 6;
const REQUEST_TIMEOUT_MS = 60000;
const CHAT_TEMPERATURE = 0.35;
const CHAT_THINKING_LEVEL = "medium";

const modelUnsupportedConfigKeys = new Map();

function modelSupportsThinkingLevel(modelId) {
    return /^gemini-(?:3(?:\.\d+)?|4)/i.test(String(modelId || "").trim());
}

function getUnsupportedConfigKeys(modelId) {
    const key = String(modelId || "").trim().toLowerCase();
    let set = modelUnsupportedConfigKeys.get(key);
    if (!set) {
        set = new Set();
        modelUnsupportedConfigKeys.set(key, set);
    }
    return set;
}

function buildChatGenerationConfig(modelId) {
    const unsupported = getUnsupportedConfigKeys(modelId);
    const config = {};
    if (!unsupported.has("temperature")) {
        config.temperature = CHAT_TEMPERATURE;
    }
    if (modelSupportsThinkingLevel(modelId) && !unsupported.has("thinking_level")) {
        config.thinking_level = CHAT_THINKING_LEVEL;
    }
    return Object.keys(config).length > 0 ? config : null;
}

function detectRejectedConfigKeys(err, sentConfig) {
    if (!sentConfig || Number(err?.status || 0) !== 400) return [];
    const msg = String(err?.message || "");
    const rejected = [];
    if ("thinking_level" in sentConfig && /thinking_level|thinkingLevel|thinking.*not supported|unsupported.*thinking|invalid.*thinking/i.test(msg)) {
        rejected.push("thinking_level");
    }
    if ("temperature" in sentConfig && /temperature/i.test(msg)) {
        rejected.push("temperature");
    }
    if (rejected.length === 0 && /generation_config|generationConfig/i.test(msg)) {
        rejected.push(...Object.keys(sentConfig));
    }
    return rejected;
}

function isDeprecatedModelName(modelId) {
    return /(1\.5|2\.0|2\.5|3\.8|argon|neon|carbon|pro|ultra|genie)/i.test(String(modelId || ""));
}

export function sanitizeModelName(preferredModel) {
    const clean = String(preferredModel || DEFAULT_GEMINI_MODEL).trim().replace(/^models\//, "");
    if (!clean || isDeprecatedModelName(clean)) {
        return DEFAULT_GEMINI_MODEL;
    }
    return clean;
}

export async function discoverFallbackModels(apiKey) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    try {
        const res = await fetch(MODELS_DISCOVERY_URL, {
            method: "GET",
            signal: controller.signal,
            headers: {
                "x-goog-api-key": apiKey
            }
        });
        clearTimeout(timer);
        if (!res.ok) {
            return STATIC_FALLBACK_MODELS.slice();
        }
        const data = await res.json();
        const rawModels = Array.isArray(data.models) ? data.models : [];
        const excludedRe = /(tts|image|imagen|banana|omni|veo|lyria|genie|embed|transcribe|decision|robotics|computer-use|learnlm|1\.5|2\.0|2\.5|3\.8|argon|neon|carbon|pro|ultra)/i;

        const eligible = rawModels
            .filter(m => {
                const id = String(m.name || "").replace(/^models\//, "").toLowerCase();
                const methods = Array.isArray(m.supportedGenerationMethods) ? m.supportedGenerationMethods : [];
                return id.startsWith("gemini-") && !excludedRe.test(id) && methods.includes("generateContent");
            })
            .map(m => String(m.name || "").replace(/^models\//, ""));

        const merged = [];
        for (const m of STATIC_FALLBACK_MODELS) {
            if (eligible.includes(m) || m === DEFAULT_GEMINI_MODEL) merged.push(m);
        }
        for (const m of eligible) {
            if (!merged.includes(m)) merged.push(m);
        }
        return merged.length > 0 ? merged : STATIC_FALLBACK_MODELS.slice();
    } catch (_err) {
        clearTimeout(timer);
        return STATIC_FALLBACK_MODELS.slice();
    }
}

export function buildRollingHistorySteps(priorMessages, currentUserText, maxTurns = 30) {
    const maxMsgs = maxTurns * 2;
    const cleanMsgs = (Array.isArray(priorMessages) ? priorMessages : [])
        .filter(m => m && (m.role === "user" || m.role === "assistant") && typeof m.content === "string" && m.content.trim());

    let trimmed = false;
    let slice = cleanMsgs;
    if (cleanMsgs.length > maxMsgs) {
        slice = cleanMsgs.slice(-maxMsgs);
        trimmed = true;
    }

    // Ensure conversation steps begin on a user_input step
    while (slice.length > 0 && slice[0].role !== "user") {
        slice = slice.slice(1);
        trimmed = true;
    }

    const steps = slice.map((m, idx) => {
        const text = (trimmed && idx === 0 && m.role === "user")
            ? `[Note: Earlier messages in this session were trimmed to keep the ${maxTurns}-turn rolling window compact.]\n\n${m.content}`
            : m.content;
        return {
            type: m.role === "user" ? "user_input" : "model_output",
            content: [{ type: "text", text }]
        };
    });

    steps.push({
        type: "user_input",
        content: [{ type: "text", text: String(currentUserText || "").trim() }]
    });

    return steps;
}

async function callInteractionsSingle({ apiKey, model, systemInstruction, tools, inputSteps, generationConfig = null }) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
        const body = {
            model,
            store: false,
            system_instruction: systemInstruction,
            input: inputSteps
        };
        if (generationConfig && Object.keys(generationConfig).length > 0) {
            body.generation_config = generationConfig;
        }
        if (Array.isArray(tools) && tools.length > 0) {
            body.tools = tools;
        }

        const res = await fetch(INTERACTIONS_URL, {
            method: "POST",
            signal: controller.signal,
            headers: {
                "Content-Type": "application/json",
                "x-goog-api-key": apiKey
            },
            body: JSON.stringify(body)
        });
        clearTimeout(timer);

        if (!res.ok) {
            const errJson = await res.json().catch(() => ({}));
            const msg = errJson.error?.message || `Gemini API HTTP ${res.status}`;
            const err = new Error(msg);
            err.status = res.status;
            err.code = errJson.error?.code;
            err.apiStatus = errJson.error?.status;
            throw err;
        }

        return await res.json();
    } catch (err) {
        clearTimeout(timer);
        if (err.name === "AbortError") {
            const timeoutErr = new Error("Gemini request timed out. Please try again.");
            timeoutErr.status = 504;
            throw timeoutErr;
        }
        throw err;
    }
}

async function callInteractionsWithConfigFallback({ apiKey, model, systemInstruction, tools, inputSteps }) {
    const unsupported = getUnsupportedConfigKeys(model);
    for (let attempt = 0; attempt < 3; attempt++) {
        const generationConfig = buildChatGenerationConfig(model);
        try {
            return await callInteractionsSingle({
                apiKey,
                model,
                systemInstruction,
                tools,
                inputSteps,
                generationConfig
            });
        } catch (err) {
            const rejectedKeys = detectRejectedConfigKeys(err, generationConfig);
            if (rejectedKeys.length === 0) {
                throw err;
            }
            for (const key of rejectedKeys) {
                unsupported.add(key);
            }
        }
    }
    return await callInteractionsSingle({
        apiKey,
        model,
        systemInstruction,
        tools,
        inputSteps,
        generationConfig: null
    });
}

function isRecoverableModelError(err) {
    const status = Number(err?.status || 0);
    const msg = String(err?.message || "");
    if (status === 404 || status === 429 || status === 503) return true;
    if (status === 400 && /model|not found|unsupported|deprecated|invalid model/i.test(msg)) return true;
    return /not found|no longer available|deprecated|quota|rate limit|resource_exhausted|overloaded/i.test(msg);
}

async function callWithModelFallback({ apiKey, activeModel, systemInstruction, tools, inputSteps, onStatus }) {
    try {
        const data = await callInteractionsWithConfigFallback({
            apiKey,
            model: activeModel,
            systemInstruction,
            tools,
            inputSteps
        });
        return { data, modelUsed: activeModel, fallbackUsed: false };
    } catch (firstErr) {
        if (!isRecoverableModelError(firstErr)) {
            throw firstErr;
        }
        if (onStatus) {
            onStatus({
                type: "info",
                label: `Model ${activeModel} unavailable (${firstErr.status || "error"}). Checking fallback models...`
            });
        }

        const discovered = await discoverFallbackModels(apiKey);
        const queue = discovered.filter(m => m !== activeModel);
        let lastErr = firstErr;

        for (const candidate of queue) {
            try {
                if (onStatus) {
                    onStatus({ type: "info", label: `Retrying with ${candidate}...` });
                }
                const data = await callInteractionsWithConfigFallback({
                    apiKey,
                    model: candidate,
                    systemInstruction,
                    tools,
                    inputSteps
                });
                return { data, modelUsed: candidate, fallbackUsed: true };
            } catch (candErr) {
                lastErr = candErr;
                if (!isRecoverableModelError(candErr)) {
                    throw candErr;
                }
            }
        }
        throw lastErr;
    }
}

function extractUsageTokens(data) {
    const u = (data && typeof data === "object" && data.usage && typeof data.usage === "object")
        ? data.usage
        : {};
    const rawIn = Number(u.total_input_tokens ?? u.input_tokens ?? u.prompt_token_count ?? u.promptTokenCount ?? 0);
    const rawOut = Number(u.total_output_tokens ?? u.output_tokens ?? u.candidates_token_count ?? u.candidatesTokenCount ?? 0);
    return {
        input: Number.isFinite(rawIn) && rawIn > 0 ? Math.round(rawIn) : 0,
        output: Number.isFinite(rawOut) && rawOut > 0 ? Math.round(rawOut) : 0
    };
}

function extractOutputText(steps) {
    if (!Array.isArray(steps)) return "";
    return steps
        .filter(s => s && s.type === "model_output")
        .flatMap(s => Array.isArray(s.content) ? s.content : [])
        .filter(c => c && c.type === "text" && typeof c.text === "string")
        .map(c => c.text)
        .join("");
}

export async function runMediatorTurn({
    apiKey,
    preferredModel,
    systemInstruction,
    priorMessages,
    userText,
    tools,
    executeTool,
    onStatus
}) {
    const turnStartMs = Date.now();
    const initialModel = sanitizeModelName(preferredModel);
    let activeModel = initialModel;
    let fallbackUsed = false;
    let totalInputTokens = 0;
    let totalOutputTokens = 0;
    const workingSteps = buildRollingHistorySteps(priorMessages, userText, 30);
    const toolCalls = [];

    const makeTelemetry = () => ({
        model_used: activeModel,
        fallback_used: fallbackUsed,
        tool_call_count: toolCalls.length,
        tool_calls: toolCalls.slice(0, 50),
        excessive_tools: toolCalls.length >= 4,
        input_tokens: totalInputTokens,
        output_tokens: totalOutputTokens,
        total_latency_ms: Math.max(0, Date.now() - turnStartMs)
    });

    try {
        for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
            const { data, modelUsed, fallbackUsed: roundFallback } = await callWithModelFallback({
                apiKey,
                activeModel,
                systemInstruction,
                tools,
                inputSteps: workingSteps,
                onStatus
            });
            activeModel = modelUsed;
            fallbackUsed = fallbackUsed || roundFallback || (modelUsed !== initialModel);

            const usage = extractUsageTokens(data);
            totalInputTokens += usage.input;
            totalOutputTokens += usage.output;

            const returnedSteps = Array.isArray(data?.steps) ? data.steps : [];
            // Preserve all returned steps verbatim (including thought + signature)
            workingSteps.push(...returnedSteps);

            const functionCalls = returnedSteps.filter(s => s && s.type === "function_call");
            if (functionCalls.length === 0) {
                const finalText = extractOutputText(returnedSteps).trim();
                if (!finalText) {
                    throw new Error("Gemini returned an empty response.");
                }
                return {
                    text: finalText,
                    modelUsed: activeModel,
                    telemetry: makeTelemetry()
                };
            }

            for (const fc of functionCalls) {
                const tcStart = Date.now();
                let result = null;
                let threw = false;
                try {
                    result = await executeTool(fc.name, fc.arguments || {});
                } catch (toolErr) {
                    threw = true;
                    result = { output: { error: toolErr?.message || "Tool execution failed." } };
                }
                const durationMs = Math.max(0, Date.now() - tcStart);
                toolCalls.push(buildPrivacySafeToolCallLog(fc.name, fc.arguments || {}, result, durationMs, threw));

                workingSteps.push({
                    type: "function_result",
                    name: fc.name,
                    call_id: fc.id,
                    result: [{ type: "text", text: JSON.stringify(result?.output ?? {}) }]
                });
            }
        }

        // Safety synthesis pass if tool rounds hit MAX_TOOL_ROUNDS
        const { data: finalData, modelUsed: finalModel, fallbackUsed: finalFallback } = await callWithModelFallback({
            apiKey,
            activeModel,
            systemInstruction,
            tools: [],
            inputSteps: workingSteps,
            onStatus
        });
        activeModel = finalModel;
        fallbackUsed = fallbackUsed || finalFallback || (finalModel !== initialModel);
        const finalUsage = extractUsageTokens(finalData);
        totalInputTokens += finalUsage.input;
        totalOutputTokens += finalUsage.output;

        const finalText = extractOutputText(finalData?.steps).trim();
        if (!finalText) {
            throw new Error("Gemini finished tool calls without generating a final reply.");
        }
        return {
            text: finalText,
            modelUsed: finalModel,
            telemetry: makeTelemetry()
        };
    } catch (err) {
        if (err && typeof err === "object") {
            err.telemetry = makeTelemetry();
        }
        throw err;
    }
}
