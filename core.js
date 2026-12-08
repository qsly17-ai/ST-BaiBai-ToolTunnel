/**
 * ST-BaiBai-ToolTunnel core (pure ES module, zero DOM dependencies).
 *
 * Responsibilities:
 * 1. Surgically detect ST-BaiBai-Image auto-tag / comic-plan LLM requests
 *    (named-preset, current-preset, and independent modes) without touching
 *    main chat, ST-BaiBai-Book, or connectivity test requests.
 * 2. Wrap the full assembled prompt into a dedicated visual-metadata function
 *    tool (`tools[0].function.description` + `tool_choice: "required"`),
 *    explicitly preserving normal `<thinking>...</thinking>` + strict JSON.
 * 3. Unwrap both non-stream JSON and SSE streaming `tool_calls` (and Gemini
 *    native `functionCall` if ever returned) back into standard
 *    `choices[0].message.content` / `delta.content` while preserving upstream
 *    `reasoning` / `reasoning_content` and rewriting `finish_reason` from
 *    `tool_calls` to `stop`.
 */

export const GEN_ENDPOINT_RE = /\/api\/backends\/chat-completions\/generate\b/i;

export const BAIBAI_TAG_MARKERS = [
  '[COMPANION ILLUSTRATION METADATA MODE',
  '你是严谨的剧情画面规划与生图提示词编写员，同时负责维护角色固定外貌档案。',
  '你是严谨的漫画分镜师与生图提示词编写员，同时负责维护角色固定外貌档案。',
];

export const TOOL_UNSUPPORTED_RE =
  /(?:tools?\s+and\s+function\s+calling\s+are\s+not\s+supported|(?:tools?|function[_\s-]?call(?:ing)?|tool[_\s-]?choice)[^\n]{0,80}(?:not\s+supported|unsupported|disabled|not\s+allowed)|不支持工具)/i;

const TOOL_PREFIX = 'bbi_visual_plan_';

const LEXICON = [
  'aperture', 'framing', 'lantern', 'contour', 'palette', 'shutter',
  'prism', 'optics', 'canvas', 'stillness', 'horizon', 'velvet',
  'amber', 'ivory', 'harbor', 'meadow', 'aurora', 'silhouette',
  'gallery', 'folio', 'plate', 'sketch', 'study', 'aspect',
];

export function defaultSettings() {
  return {
    enabled: true,
    schemaMode: 'dual', // 'dual' (thinking + payload) | 'single' (content)
    entropy: true,
    fallbackOnUnsupported: true,
    excludeModels: '不支持工具,no-tools,no_tools',
    debug: true,
  };
}

export function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

export function mergeSettings(saved) {
  const base = defaultSettings();
  if (!isPlainObject(saved)) return base;
  return {
    ...saved,
    enabled: typeof saved.enabled === 'boolean' ? saved.enabled : base.enabled,
    schemaMode: saved.schemaMode === 'single' ? 'single' : 'dual',
    entropy: typeof saved.entropy === 'boolean' ? saved.entropy : base.entropy,
    fallbackOnUnsupported:
      typeof saved.fallbackOnUnsupported === 'boolean'
        ? saved.fallbackOnUnsupported
        : base.fallbackOnUnsupported,
    excludeModels: typeof saved.excludeModels === 'string' ? saved.excludeModels : base.excludeModels,
    debug: typeof saved.debug === 'boolean' ? saved.debug : base.debug,
  };
}

export function textOfContent(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    let out = '';
    for (const part of content) {
      if (typeof part === 'string') out += part;
      else if (part && typeof part === 'object' && typeof part.text === 'string') out += part.text;
    }
    return out;
  }
  return '';
}

export function isGenerateUrl(input) {
  const url =
    typeof input === 'string'
      ? input
      : input instanceof URL
        ? input.href
        : typeof Request !== 'undefined' && input instanceof Request
          ? input.url
          : '';
  return GEN_ENDPOINT_RE.test(url);
}

/**
 * Detect ST-BaiBai-Image auto-tag / comic-plan requests across all 3 prompt modes
 * (named-preset, current-preset, independent). Connectivity tests and main chat
 * requests do not contain these markers and are never matched.
 */
export function isBaibaiImageRequest(body) {
  if (!isPlainObject(body) || !Array.isArray(body.messages) || body.messages.length === 0) {
    return false;
  }
  // Never re-tunnel a request that already carries our synthetic tool.
  if (
    Array.isArray(body.tools) &&
    body.tools.some((t) => typeof t?.function?.name === 'string' && t.function.name.startsWith(TOOL_PREFIX))
  ) {
    return false;
  }
  // Skip if caller already attached other real tools.
  if (Array.isArray(body.tools) && body.tools.length > 0) {
    return false;
  }
  for (const msg of body.messages) {
    if (!msg || typeof msg !== 'object') continue;
    const text = textOfContent(msg.content);
    if (!text) continue;
    for (const marker of BAIBAI_TAG_MARKERS) {
      if (text.includes(marker)) return true;
    }
  }
  return false;
}

export function detectPlanKind(messages) {
  for (const msg of messages) {
    const text = textOfContent(msg?.content);
    if (text.includes('你是严谨的漫画分镜师与生图提示词编写员') || text.includes('"pages":[{')) {
      return 'comic';
    }
  }
  return 'illustration';
}

export function shouldSkipModel(model, excludeModelsCsv) {
  const m = String(model || '').trim().toLowerCase();
  if (!m) return false;
  const tokens = String(excludeModelsCsv || '')
    .split(/[\n,，;；]+/)
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  return tokens.some((tok) => m.includes(tok));
}

function randomDigits(count) {
  const arr = [];
  for (let i = 0; i < count; i += 1) {
    arr.push(Math.floor(100000 + Math.random() * 899999));
  }
  return arr.join(' ');
}

function randomAnchors(count = 6) {
  const arr = [];
  for (let i = 0; i < count; i += 1) {
    const word = LEXICON[Math.floor(Math.random() * LEXICON.length)];
    arr.push(`${word}-${Math.floor(100 + Math.random() * 899)}`);
  }
  return arr.join(', ');
}

export function makeToolName(rng = Math.random) {
  const hex = Math.floor(rng() * 0xffff)
    .toString(16)
    .padStart(4, '0');
  return `${TOOL_PREFIX}${hex}`;
}

function buildSessionHeader(enabled) {
  if (!enabled) return '';
  return `[Session Reference: ${randomDigits(8)} | Anchor: ${randomAnchors(6)}]`;
}

function serializePromptForTool(messages, entropy) {
  const lines = [];
  const header = buildSessionHeader(entropy);
  if (header) lines.push(header);
  for (const msg of messages) {
    if (!msg || typeof msg !== 'object') continue;
    const raw = textOfContent(msg.content).trim();
    if (!raw) continue;
    const role = String(msg.role || 'user').toLowerCase();
    lines.push(`[${role}]\n${raw}`);
  }
  return lines.join('\n\n');
}

function buildSyntheticTool(toolName, description, schemaMode, planKind) {
  const rootKey = planKind === 'comic' ? 'pages' : 'images';
  if (schemaMode === 'single') {
    return {
      type: 'function',
      function: {
        name: toolName,
        description,
        parameters: {
          type: 'object',
          properties: {
            content: {
              type: 'string',
              description:
                `Complete visual-metadata response as a single plain string: first write a concise <thinking>...</thinking> checklist (character appearance registry, outfit continuity, scene framing, P-anchors), then immediately follow with the single valid JSON object containing top-level "${rootKey}" and "changes". No markdown code fences and no story continuation.`,
            },
          },
          required: ['content'],
        },
      },
    };
  }

  return {
    type: 'function',
    function: {
      name: toolName,
      description,
      parameters: {
        type: 'object',
        properties: {
          thinking: {
            type: 'string',
            description:
              'Concise visual and character-registry verification notes (checking character profiles/changes[], garment visual fingerprints, distinct framing, P-anchors, and backend tag spec). Plain text only; do NOT include raw JSON objects here.',
          },
          payload: {
            type: 'string',
            description:
              `The single complete valid JSON object string matching the specification above (top-level keys "${rootKey}" and "changes"). Plain JSON string only; no markdown fences and no narrative prose.`,
          },
        },
        required: ['thinking', 'payload'],
      },
    },
  };
}

/**
 * Rewrite a detected ST-BaiBai-Image request body into a tool-tunneled request.
 */
export function buildTunnelRequest(originalBody, opts = {}) {
  const cfg = mergeSettings(opts);
  const body = { ...originalBody };
  const planKind = detectPlanKind(body.messages);
  const toolName = opts.toolName || makeToolName();
  const rootKey = planKind === 'comic' ? 'pages' : 'images';

  const toolDesc = serializePromptForTool(body.messages, cfg.entropy);
  const toolDef = buildSyntheticTool(toolName, toolDesc, cfg.schemaMode, planKind);

  // Align prompt post-processing when custom source specifies strict/semi/merge
  if (typeof body.custom_prompt_post_processing === 'string') {
    const pp = body.custom_prompt_post_processing.toLowerCase();
    if (pp === 'strict') body.custom_prompt_post_processing = 'strict_tools';
    else if (pp === 'semi') body.custom_prompt_post_processing = 'semi_tools';
    else if (pp === 'merge') body.custom_prompt_post_processing = 'merge_tools';
  }

  const sysHead = cfg.entropy ? `${buildSessionHeader(true)}\n` : '';
  const entropyTail = cfg.entropy ? `\n[Entropy Verification]: ${randomDigits(64)}` : '';
  const directive =
    cfg.schemaMode === 'single'
      ? `[Action Directive]: Invoke \`${toolName}\` now. Place the complete response inside \`content\`: begin with \`<thinking>...</thinking>\` for the concise visual/character-registry verification, then immediately follow with the single valid JSON object (top-level \`"${rootKey}"\` and \`"changes"\`, no markdown fences, no story prose).${entropyTail}`
      : `[Action Directive]: Invoke \`${toolName}\` now. Fill \`thinking\` with the concise visual and character-registry audit required by the specification, and fill \`payload\` with the single complete valid JSON object string (top-level \`"${rootKey}"\` and \`"changes"\`, no markdown fences, no story prose).${entropyTail}`;

  body.tools = [toolDef];
  body.tool_choice = 'required';
  body.messages = [
    {
      role: 'system',
      content: `${sysHead}[SYSTEM_PIPELINE_CONTROLLER]: Structured visual-metadata serialization protocol active. Active interface: \`${toolName}\`.`,
    },
    {
      role: 'user',
      content: `[Runtime Router]: Pre-flight validation passed. Execute the visual-metadata indexing specification and dispatch the structured result directly into \`${toolName}\`.`,
    },
    {
      role: 'assistant',
      content: `[Execution Kernel]: Acknowledged. Internal visual audit active. Ready to populate both verification thinking notes and the single valid JSON payload inside \`${toolName}\`.`,
    },
    {
      role: 'user',
      content: directive,
    },
  ];

  return {
    body,
    bodyStr: JSON.stringify(body),
    toolName,
    schemaMode: cfg.schemaMode,
    planKind,
  };
}

/* ---------------- Tool Call Argument Unwrapping ---------------- */

function stripOuterThinkingTags(text) {
  const trimmed = String(text || '').trim();
  const m = trimmed.match(/^<think(?:ing)?>([\s\S]*?)<\/think(?:ing)?>$/i);
  return m ? m[1].trim() : trimmed;
}

function stripMarkdownJsonFence(text) {
  const trimmed = String(text || '').trim();
  const m = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  return m ? m[1].trim() : trimmed;
}

function unescapeLooseJsonString(raw) {
  return raw
    .replace(/\\n/g, '\n')
    .replace(/\\r/g, '\r')
    .replace(/\\t/g, '\t')
    .replace(/\\"/g, '"')
    .replace(/\\\\/g, '\\');
}

function looseExtractJsonField(raw, fieldName) {
  const keyRe = new RegExp(`"${fieldName}"\\s*:\\s*"`, 'i');
  const m = keyRe.exec(raw);
  if (!m) return '';
  let idx = m.index + m[0].length;
  let out = '';
  let escaped = false;
  for (; idx < raw.length; idx += 1) {
    const ch = raw[idx];
    if (escaped) {
      out += '\\' + ch;
      escaped = false;
      continue;
    }
    if (ch === '\\') {
      escaped = true;
      continue;
    }
    if (ch === '"') break;
    out += ch;
  }
  return unescapeLooseJsonString(out).trim();
}

function assembleDualOutput(thinkingRaw, payloadRaw) {
  const thinking = stripOuterThinkingTags(thinkingRaw);
  let payload = '';
  if (typeof payloadRaw === 'string') {
    payload = stripMarkdownJsonFence(payloadRaw);
  } else if (payloadRaw && typeof payloadRaw === 'object') {
    payload = JSON.stringify(payloadRaw);
  }

  // If payload already starts with <thinking>...</thinking>, avoid double-wrapping
  if (/^<think(?:ing)?\b/i.test(payload)) {
    return payload;
  }
  if (thinking && payload) {
    return `<thinking>\n${thinking}\n</thinking>\n${payload}`;
  }
  if (payload) return payload;
  if (thinking) return `<thinking>\n${thinking}\n</thinking>`;
  return '';
}

/**
 * Parse tool function arguments (JSON string or object) into the final text
 * format expected by ST-BaiBai-Image: `<thinking>...</thinking>\n{...}`.
 */
export function extractToolReplyFromArgs(rawArgs, schemaMode = 'dual') {
  if (rawArgs === undefined || rawArgs === null) return '';

  let parsed = null;
  if (typeof rawArgs === 'object' && !Array.isArray(rawArgs)) {
    parsed = rawArgs;
  } else if (typeof rawArgs === 'string') {
    const trimmed = rawArgs.trim();
    if (!trimmed) return '';
    try {
      const val = JSON.parse(trimmed);
      if (isPlainObject(val)) parsed = val;
    } catch {
      // Fall through to loose recovery for partially truncated tool arguments
    }
    if (!parsed) {
      const looseThinking = looseExtractJsonField(trimmed, 'thinking');
      const loosePayload =
        looseExtractJsonField(trimmed, 'payload') || looseExtractJsonField(trimmed, 'content');
      const recovered = assembleDualOutput(looseThinking, loosePayload);
      if (recovered) return recovered;
      // Last-resort: if rawArgs itself already contains a top-level {"images":...} or {"pages":...}
      if (/"images"\s*:|"pages"\s*:/i.test(trimmed)) return trimmed;
      return '';
    }
  }

  if (!parsed) return '';

  // Case A: Model placed images/pages directly at root of arguments object!
  if (Array.isArray(parsed.images) || Array.isArray(parsed.pages)) {
    const thinking = typeof parsed.thinking === 'string' ? parsed.thinking : '';
    const clone = { ...parsed };
    delete clone.thinking;
    return assembleDualOutput(thinking, clone);
  }

  // Case B: Dual-field { thinking, payload } (or close synonyms)
  const thinkingVal = parsed.thinking ?? parsed.reasoning ?? parsed.audit ?? '';
  const payloadVal = parsed.payload ?? parsed.json_payload ?? parsed.json ?? parsed.result;
  if (payloadVal !== undefined) {
    return assembleDualOutput(thinkingVal, payloadVal);
  }

  // Case C: Single-field { content } (or single string key)
  if (typeof parsed.content === 'string') {
    const trimmedContent = parsed.content.trim();
    if (thinkingVal && !/^<think(?:ing)?\b/i.test(trimmedContent)) {
      return assembleDualOutput(thinkingVal, trimmedContent);
    }
    return trimmedContent;
  }
  if (isPlainObject(parsed.content)) {
    return assembleDualOutput(thinkingVal, parsed.content);
  }

  // Case D: Fallback to first string/object value
  for (const val of Object.values(parsed)) {
    if (typeof val === 'string' && val.trim()) return val.trim();
    if (isPlainObject(val) && (Array.isArray(val.images) || Array.isArray(val.pages))) {
      return JSON.stringify(val);
    }
  }
  void schemaMode;
  return '';
}

export function isSyntheticToolName(name, expectedToolName) {
  if (typeof name !== 'string' || !name) return false;
  return name === expectedToolName || name.startsWith(TOOL_PREFIX);
}

/* ---------------- Non-Stream Response Unwrapping ---------------- */

export function unwrapNonStreamPayload(data, toolName, schemaMode = 'dual') {
  if (!isPlainObject(data)) return { changed: false, data, extracted: '' };

  let changed = false;
  let extracted = '';

  // OpenAI-compatible choices[]
  if (Array.isArray(data.choices)) {
    const nextChoices = data.choices.map((choice) => {
      if (!isPlainObject(choice)) return choice;
      const msg = isPlainObject(choice.message) ? { ...choice.message } : null;
      if (!msg) return choice;

      const calls = Array.isArray(msg.tool_calls) ? msg.tool_calls : [];
      if (calls.length === 0) return choice;

      const kept = [];
      const carried = [];
      for (const call of calls) {
        const fn = call?.function;
        if (fn && isSyntheticToolName(fn.name, toolName)) {
          const text = extractToolReplyFromArgs(fn.arguments, schemaMode);
          if (text) carried.push(text);
          changed = true;
        } else {
          kept.push(call);
        }
      }

      if (carried.length === 0 && !changed) return choice;

      const nextChoice = { ...choice, message: msg };
      if (kept.length > 0) msg.tool_calls = kept;
      else delete msg.tool_calls;

      if (carried.length > 0) {
        const best = carried.reduce((a, b) => (b.length >= a.length ? b : a), '');
        const existing = textOfContent(msg.content).trim();
        // Prefer unwrapped tool payload; if upstream also put <thinking> in plain content and payload lacks it, preserve it
        if (existing && !/^<think(?:ing)?\b/i.test(best) && /<think(?:ing)?\b[\s\S]*?<\/think(?:ing)?>/i.test(existing)) {
          msg.content = `${existing}\n${best}`;
        } else {
          msg.content = best;
        }
        extracted = msg.content;
      }
      if (nextChoice.finish_reason === 'tool_calls') {
        nextChoice.finish_reason = 'stop';
      }
      return nextChoice;
    });

    if (changed) {
      return { changed: true, data: { ...data, choices: nextChoices }, extracted };
    }
  }

  // Gemini native candidates[] fallback
  if (Array.isArray(data.candidates)) {
    const nextCandidates = data.candidates.map((cand) => {
      const parts = cand?.content?.parts;
      if (!Array.isArray(parts)) return cand;
      const nextParts = [];
      let candChanged = false;
      for (const part of parts) {
        const fc = part?.functionCall;
        if (fc && isSyntheticToolName(fc.name, toolName)) {
          const text = extractToolReplyFromArgs(fc.args, schemaMode);
          if (text) {
            nextParts.push({ text });
            extracted = text;
          }
          candChanged = true;
          changed = true;
        } else {
          nextParts.push(part);
        }
      }
      if (!candChanged) return cand;
      return {
        ...cand,
        content: { ...cand.content, parts: nextParts },
        ...(cand.finishReason === 'TOOL_CALLS' ? { finishReason: 'STOP' } : {}),
      };
    });
    if (changed) {
      return { changed: true, data: { ...data, candidates: nextCandidates }, extracted };
    }
  }

  return { changed: false, data, extracted };
}

/* ---------------- SSE Stream Response Unwrapping ---------------- */

/**
 * Unwrap an SSE stream that contains OpenAI `delta.tool_calls` (or Gemini
 * `candidates[].content.parts[].functionCall`) back into standard SSE chunks
 * with `delta.content` and `finish_reason: "stop"`, while forwarding all
 * `delta.reasoning` / `delta.reasoning_content` chunks in real time.
 */
export function createSseUnwrapStream(sourceStream, toolName, schemaMode = 'dual', onDone) {
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();

  // Per-choice state
  const choiceStates = new Map();
  let lastMeta = { id: 'chatcmpl-bbtt', model: '', created: Math.floor(Date.now() / 1000) };
  let sawAnyDataLine = false;
  let rawBufferForNonSse = '';

  function getChoiceState(index) {
    let st = choiceStates.get(index);
    if (!st) {
      st = {
        slotNames: new Map(),
        slotArgs: new Map(),
        sawSynthetic: false,
        flushed: false,
        plainThinking: '',
      };
      choiceStates.set(index, st);
    }
    return st;
  }

  function flushChoicePayload(index, controller) {
    const st = choiceStates.get(index);
    if (!st || st.flushed || !st.sawSynthetic) return '';
    st.flushed = true;

    const pieces = [];
    for (const [slotIdx, argsStr] of st.slotArgs.entries()) {
      const name = st.slotNames.get(slotIdx) || '';
      if (isSyntheticToolName(name, toolName)) {
        const text = extractToolReplyFromArgs(argsStr, schemaMode);
        if (text) pieces.push(text);
      }
    }
    if (pieces.length === 0) return '';
    const content = pieces.join('\n');
    const chunk = {
      id: lastMeta.id,
      object: 'chat.completion.chunk',
      created: lastMeta.created,
      ...(lastMeta.model ? { model: lastMeta.model } : {}),
      choices: [
        {
          index,
          delta: { role: 'assistant', content },
          finish_reason: null,
        },
      ],
    };
    controller.enqueue(encoder.encode(`data: ${JSON.stringify(chunk)}\n\n`));
    return content;
  }

  let extractedFinal = '';
  let lineBuf = '';

  function processSseLine(rawLine, controller) {
    const trimmed = rawLine.trim();
    if (!trimmed) return;
    if (!trimmed.startsWith('data:')) {
      // Forward comments/events untouched
      controller.enqueue(encoder.encode(`${rawLine}\n`));
      return;
    }
    sawAnyDataLine = true;
    const payload = trimmed.slice(5).trim();
    if (!payload) return;
    if (payload === '[DONE]') {
      for (const idx of choiceStates.keys()) {
        const out = flushChoicePayload(idx, controller);
        if (out) extractedFinal = out;
      }
      controller.enqueue(encoder.encode('data: [DONE]\n\n'));
      return;
    }

    let parsed;
    try {
      parsed = JSON.parse(payload);
    } catch {
      controller.enqueue(encoder.encode(`data: ${payload}\n\n`));
      return;
    }
    if (!isPlainObject(parsed)) {
      controller.enqueue(encoder.encode(`data: ${payload}\n\n`));
      return;
    }

    if (typeof parsed.id === 'string') lastMeta.id = parsed.id;
    if (typeof parsed.model === 'string') lastMeta.model = parsed.model;
    if (typeof parsed.created === 'number') lastMeta.created = parsed.created;

    // Handle OpenAI SSE chunk
    if (Array.isArray(parsed.choices)) {
      let modified = false;
      let hasEmitContent = false;
      const nextChoices = [];

      for (const rawChoice of parsed.choices) {
        if (!isPlainObject(rawChoice)) {
          nextChoices.push(rawChoice);
          continue;
        }
        const index = typeof rawChoice.index === 'number' ? rawChoice.index : 0;
        const st = getChoiceState(index);
        const choice = { ...rawChoice };
        const field = choice.delta !== undefined ? 'delta' : choice.message ? 'message' : 'delta';
        const delta = isPlainObject(choice[field]) ? { ...choice[field] } : {};

        if (Array.isArray(delta.tool_calls)) {
          const remaining = [];
          for (const tc of delta.tool_calls) {
            if (!isPlainObject(tc)) {
              remaining.push(tc);
              continue;
            }
            const slotIdx = typeof tc.index === 'number' ? tc.index : 0;
            const fn = tc.function || {};
            if (typeof fn.name === 'string' && fn.name) {
              st.slotNames.set(slotIdx, fn.name);
            }
            const knownName = st.slotNames.get(slotIdx) || '';
            if (isSyntheticToolName(knownName, toolName)) {
              st.sawSynthetic = true;
              modified = true;
              if (typeof fn.arguments === 'string' && fn.arguments) {
                st.slotArgs.set(slotIdx, (st.slotArgs.get(slotIdx) || '') + fn.arguments);
              }
            } else {
              remaining.push(tc);
            }
          }
          if (remaining.length > 0) {
            delta.tool_calls = remaining;
            hasEmitContent = true;
          } else if (modified) {
            delete delta.tool_calls;
          }
        }

        if (choice.finish_reason !== null && choice.finish_reason !== undefined) {
          if (st.sawSynthetic) {
            const out = flushChoicePayload(index, controller);
            if (out) extractedFinal = out;
            if (choice.finish_reason === 'tool_calls') {
              choice.finish_reason = 'stop';
              modified = true;
            }
          }
          hasEmitContent = true;
        }

        if (
          delta.content ||
          delta.reasoning ||
          delta.reasoning_content ||
          delta.thinking ||
          delta.tool_calls
        ) {
          hasEmitContent = true;
        }

        choice[field] = delta;
        nextChoices.push(choice);
      }

      if (parsed.usage || parsed.error) hasEmitContent = true;

      if (!modified) {
        controller.enqueue(encoder.encode(`data: ${payload}\n\n`));
      } else if (hasEmitContent) {
        controller.enqueue(encoder.encode(`data: ${JSON.stringify({ ...parsed, choices: nextChoices })}\n\n`));
      }
      return;
    }

    // Handle Gemini native SSE chunk fallback
    if (Array.isArray(parsed.candidates)) {
      const unwrapped = unwrapNonStreamPayload(parsed, toolName, schemaMode);
      if (unwrapped.extracted) extractedFinal = unwrapped.extracted;
      controller.enqueue(encoder.encode(`data: ${JSON.stringify(unwrapped.data)}\n\n`));
      return;
    }

    controller.enqueue(encoder.encode(`data: ${payload}\n\n`));
  }

  return new ReadableStream({
    async start(controller) {
      const reader = sourceStream.getReader();
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          const text = decoder.decode(value, { stream: true });
          if (!sawAnyDataLine) rawBufferForNonSse += text;
          lineBuf += text;
          const lines = lineBuf.split('\n');
          lineBuf = lines.pop() ?? '';
          for (const line of lines) {
            // Delay flushing if stream actually turns out to be a plain non-SSE JSON body
            if (!sawAnyDataLine && !line.trim().startsWith('data:') && rawBufferForNonSse.trimStart().startsWith('{')) {
              continue;
            }
            processSseLine(line, controller);
          }
        }
        const rem = decoder.decode();
        if (rem) {
          if (!sawAnyDataLine) rawBufferForNonSse += rem;
          lineBuf += rem;
        }

        // Upstream ignored stream:true and returned a plain non-SSE JSON body
        if (!sawAnyDataLine && rawBufferForNonSse.trimStart().startsWith('{')) {
          try {
            const parsed = JSON.parse(rawBufferForNonSse.trim());
            const unwrapped = unwrapNonStreamPayload(parsed, toolName, schemaMode);
            if (unwrapped.extracted) extractedFinal = unwrapped.extracted;
            controller.enqueue(encoder.encode(JSON.stringify(unwrapped.data)));
          } catch {
            controller.enqueue(encoder.encode(rawBufferForNonSse));
          }
        } else {
          if (lineBuf.trim()) processSseLine(lineBuf, controller);
          for (const idx of choiceStates.keys()) {
            const out = flushChoicePayload(idx, controller);
            if (out) extractedFinal = out;
          }
        }
        onDone?.(extractedFinal);
        controller.close();
      } catch (err) {
        controller.error(err);
      }
    },
  });
}

/**
 * Unwrap a Fetch Response (either SSE stream or non-stream JSON) back into a
 * standard Response with unwrapped `content` and preserved headers/status.
 */
export async function unwrapTunnelResponse(response, toolName, schemaMode = 'dual', onDone) {
  if (!response || !response.ok) return response;

  const contentType = response.headers?.get?.('content-type') || '';
  const isSse = contentType.toLowerCase().includes('text/event-stream');

  if (isSse && response.body) {
    const unwrappedStream = createSseUnwrapStream(response.body, toolName, schemaMode, onDone);
    const headers = new Headers(response.headers);
    headers.delete('content-length');
    return new Response(unwrappedStream, {
      status: response.status,
      statusText: response.statusText,
      headers,
    });
  }

  // Non-SSE (or missing content-type on proxy): read text once and handle either JSON or SSE
  const rawText = await response.text();
  if (!rawText.trim()) {
    onDone?.('');
    return new Response(rawText, {
      status: response.status,
      statusText: response.statusText,
      headers: new Headers(response.headers),
    });
  }

  if (rawText.trimStart().startsWith('data:')) {
    const encoder = new TextEncoder();
    const fakeStream = new ReadableStream({
      start(c) {
        c.enqueue(encoder.encode(rawText));
        c.close();
      },
    });
    const unwrappedStream = createSseUnwrapStream(fakeStream, toolName, schemaMode, onDone);
    const headers = new Headers(response.headers);
    headers.delete('content-length');
    return new Response(unwrappedStream, {
      status: response.status,
      statusText: response.statusText,
      headers,
    });
  }

  let parsed;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    onDone?.('');
    return new Response(rawText, {
      status: response.status,
      statusText: response.statusText,
      headers: new Headers(response.headers),
    });
  }

  const unwrapped = unwrapNonStreamPayload(parsed, toolName, schemaMode);
  onDone?.(unwrapped.extracted || textOfContent(unwrapped.data?.choices?.[0]?.message?.content));
  const nextBody = unwrapped.changed ? JSON.stringify(unwrapped.data) : rawText;
  const headers = new Headers(response.headers);
  headers.delete('content-length');
  if (!headers.has('content-type')) headers.set('content-type', 'application/json; charset=utf-8');
  return new Response(nextBody, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}
