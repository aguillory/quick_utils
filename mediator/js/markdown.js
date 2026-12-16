// Safe Markdown Renderer & DOMPurify-style DOMParser Whitelist Sanitizer

const ALLOWED_TAGS = new Set([
    "P", "BR", "STRONG", "EM", "CODE", "PRE",
    "BLOCKQUOTE", "UL", "OL", "LI",
    "H1", "H2", "H3", "H4", "HR", "A", "SPAN"
]);

export function escapeHtml(str) {
    if (str === null || str === undefined) return "";
    return String(str)
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");
}

function isSafeHttpUrl(url) {
    const trimmed = String(url || "").trim();
    return /^https?:\/\/[^\s"'<>]+$/i.test(trimmed);
}

function renderInlineMarkdown(escapedLine) {
    const inlineCodes = [];
    let working = escapedLine.replace(/`([^`\n]+)`/g, (_m, codeBody) => {
        const token = `\x00ICODE_${inlineCodes.length}\x00`;
        inlineCodes.push(`<code>${codeBody}</code>`);
        return token;
    });

    // Safe links [label](https://...)
    working = working.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_m, label, rawUrl) => {
        const unescapedUrl = rawUrl.replace(/&amp;/g, "&");
        if (!isSafeHttpUrl(unescapedUrl)) {
            return label;
        }
        return `<a href="${escapeHtml(unescapedUrl)}" target="_blank" rel="noopener noreferrer">${label}</a>`;
    });

    // Bold and italic
    working = working.replace(/\*\*([^*\n]+)\*\*/g, "<strong>$1</strong>");
    working = working.replace(/(^|[^*])\*([^*\n]+)\*(?!\*)/g, "$1<em>$2</em>");

    // Restore inline code spans
    working = working.replace(/\x00ICODE_(\d+)\x00/g, (_m, idx) => inlineCodes[Number(idx)] || "");
    return working;
}

function sanitizeHtmlFragment(rawHtml) {
    if (typeof DOMParser === "undefined") {
        return rawHtml;
    }
    const parser = new DOMParser();
    const parsed = parser.parseFromString(`<div>${rawHtml}</div>`, "text/html");
    const root = parsed.body.firstElementChild;
    if (!root) return "";

    function cleanNode(node) {
        const children = Array.from(node.childNodes);
        for (const child of children) {
            if (child.nodeType === Node.TEXT_NODE) {
                continue;
            }
            if (child.nodeType !== Node.ELEMENT_NODE) {
                child.remove();
                continue;
            }
            const tag = child.tagName.toUpperCase();
            if (!ALLOWED_TAGS.has(tag)) {
                const textFallback = parsed.createTextNode(child.textContent || "");
                child.replaceWith(textFallback);
                continue;
            }
            // Strip all attributes except safe ones
            const attrs = Array.from(child.attributes);
            for (const attr of attrs) {
                const name = attr.name.toLowerCase();
                if (tag === "A" && (name === "href" || name === "target" || name === "rel")) {
                    continue;
                }
                if (tag === "PRE" && name === "class" && attr.value === "md-code-block") {
                    continue;
                }
                child.removeAttribute(attr.name);
            }
            if (tag === "A") {
                const href = child.getAttribute("href") || "";
                if (!isSafeHttpUrl(href)) {
                    child.replaceWith(parsed.createTextNode(child.textContent || ""));
                    continue;
                }
                child.setAttribute("target", "_blank");
                child.setAttribute("rel", "noopener noreferrer");
            }
            cleanNode(child);
        }
    }

    cleanNode(root);
    return root.innerHTML;
}

export function renderSafeMarkdown(markdownText) {
    const raw = String(markdownText || "").replace(/\r\n?/g, "\n");
    if (!raw.trim()) return "";

    // 1. Extract fenced code blocks before escaping
    const codeBlocks = [];
    const withPlaceholders = raw.replace(/```([a-zA-Z0-9_-]*)\n([\s\S]*?)```/g, (_m, _lang, body) => {
        const idx = codeBlocks.length;
        codeBlocks.push(`<pre class="md-code-block"><code>${escapeHtml(body.replace(/\n$/, ""))}</code></pre>`);
        return `\n\x00CBLOCK_${idx}\x00\n`;
    });

    // 2. Escape remaining text completely
    const escaped = escapeHtml(withPlaceholders);
    const lines = escaped.split("\n");
    const out = [];

    let i = 0;
    while (i < lines.length) {
        const line = lines[i];
        const trimmed = line.trim();

        if (!trimmed) {
            i++;
            continue;
        }

        const cbMatch = trimmed.match(/^\x00CBLOCK_(\d+)\x00$/);
        if (cbMatch) {
            out.push(codeBlocks[Number(cbMatch[1])] || "");
            i++;
            continue;
        }

        if (/^(-{3,}|\*{3,})$/.test(trimmed)) {
            out.push("<hr />");
            i++;
            continue;
        }

        const hMatch = trimmed.match(/^(#{1,4})\s+(.+)$/);
        if (hMatch) {
            const level = hMatch[1].length;
            out.push(`<h${level}>${renderInlineMarkdown(hMatch[2])}</h${level}>`);
            i++;
            continue;
        }

        if (trimmed.startsWith("&gt;")) {
            const quoteLines = [];
            while (i < lines.length && lines[i].trim().startsWith("&gt;")) {
                const qText = lines[i].trim().replace(/^&gt;\s?/, "");
                quoteLines.push(renderInlineMarkdown(qText));
                i++;
            }
            out.push(`<blockquote><p>${quoteLines.join("<br />")}</p></blockquote>`);
            continue;
        }

        if (/^[-*]\s+/.test(trimmed)) {
            const items = [];
            while (i < lines.length && /^[-*]\s+/.test(lines[i].trim())) {
                const itemText = lines[i].trim().replace(/^[-*]\s+/, "");
                items.push(`<li>${renderInlineMarkdown(itemText)}</li>`);
                i++;
            }
            out.push(`<ul>${items.join("")}</ul>`);
            continue;
        }

        if (/^\d+\.\s+/.test(trimmed)) {
            const items = [];
            while (i < lines.length && /^\d+\.\s+/.test(lines[i].trim())) {
                const itemText = lines[i].trim().replace(/^\d+\.\s+/, "");
                items.push(`<li>${renderInlineMarkdown(itemText)}</li>`);
                i++;
            }
            out.push(`<ol>${items.join("")}</ol>`);
            continue;
        }

        // Paragraph block
        const paraLines = [];
        while (i < lines.length) {
            const cur = lines[i].trim();
            if (
                !cur ||
                /^\x00CBLOCK_(\d+)\x00$/.test(cur) ||
                /^(-{3,}|\*{3,})$/.test(cur) ||
                /^(#{1,4})\s+/.test(cur) ||
                cur.startsWith("&gt;") ||
                /^[-*]\s+/.test(cur) ||
                /^\d+\.\s+/.test(cur)
            ) {
                break;
            }
            paraLines.push(renderInlineMarkdown(cur));
            i++;
        }
        if (paraLines.length > 0) {
            out.push(`<p>${paraLines.join("<br />")}</p>`);
        }
    }

    return sanitizeHtmlFragment(out.join(""));
}
