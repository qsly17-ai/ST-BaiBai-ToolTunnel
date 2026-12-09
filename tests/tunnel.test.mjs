import test from 'node:test';
import assert from 'node:assert/strict';
import {
  TOOL_PREFIXES,
  buildTunnelRequest,
  extractToolReplyFromArgs,
  hasCompletePlanJson,
  inspectAndUnwrapResponse,
  isBaibaiImageRequest,
  isSyntheticToolName,
  restoreMiddleDotTokens,
  shouldRetryResult,
  shouldSkipModel,
  unwrapNonStreamPayload,
  unwrapTunnelResponse,
} from '../core.js';

const PRESET_MODE_BODY = {
  chat_completion_source: 'custom',
  model: 'ais-gemini-4-hydrogen',
  stream: false,
  tool_choice: 'none',
  custom_prompt_post_processing: 'strict',
  custom_include_body: JSON.stringify({ reasoning_effort: 'high' }),
  messages: [
    { role: 'system', content: 'Task: Extract structured companion-illustration metadata...' },
    { role: 'system', content: '[COMPANION ILLUSTRATION METADATA MODE | 同作品配套插画分镜模式]\n...' },
    { role: 'system', content: '<readonly_story_source>小雪站在窗边 ⟦P1⟧</readonly_story_source>' },
    { role: 'user', content: '输出配套生图 JSON' },
  ],
};

const INDEPENDENT_ILLUST_BODY = {
  chat_completion_source: 'custom',
  model: 'ais-gemini-4-hydrogen',
  stream: true,
  tool_choice: 'none',
  messages: [
    { role: 'system', content: '你是严谨的剧情画面规划与生图提示词编写员，同时负责维护角色固定外貌档案。' },
    { role: 'user', content: '目标正文 ⟦P1⟧' },
  ],
};

const INDEPENDENT_COMIC_BODY = {
  chat_completion_source: 'custom',
  model: 'ais-gemini-4-hydrogen',
  stream: false,
  tool_choice: 'none',
  messages: [
    { role: 'system', content: '你是严谨的漫画分镜师与生图提示词编写员，同时负责维护角色固定外貌档案。' },
    { role: 'user', content: '目标正文 ⟦P1⟧' },
  ],
};

test('isBaibaiImageRequest matches only BaiBai auto-tag/comic requests', () => {
  assert.equal(isBaibaiImageRequest(PRESET_MODE_BODY), true);
  assert.equal(isBaibaiImageRequest(INDEPENDENT_ILLUST_BODY), true);
  assert.equal(isBaibaiImageRequest(INDEPENDENT_COMIC_BODY), true);

  assert.equal(
    isBaibaiImageRequest({
      model: 'ais-gemini-4-argon',
      messages: [
        { role: 'system', content: '你是一个故事续写助手' },
        { role: 'user', content: '继续下一段剧情' },
      ],
    }),
    false,
  );

  assert.equal(
    isBaibaiImageRequest({
      model: 'ais-gemini-4-hydrogen',
      tool_choice: 'none',
      messages: [{ role: 'user', content: '回复"ok"两个字符即可。' }],
    }),
    false,
  );

  assert.equal(
    isBaibaiImageRequest({
      ...PRESET_MODE_BODY,
      tools: [{ type: 'function', function: { name: 'some_other_tool' } }],
    }),
    false,
  );
});

test('shouldSkipModel filters unsupported-tool models', () => {
  assert.equal(
    shouldSkipModel('gemini-4-hydrogen-单u100k防外审注入不支持工具', '不支持工具,no-tools,no_tools'),
    true,
  );
  assert.equal(shouldSkipModel('ais-gemini-4-hydrogen', '不支持工具,no-tools,no_tools'), false);
  assert.equal(shouldSkipModel('custom-no-tools-v1', '不支持工具,no-tools'), true);
});

test('restoreMiddleDotTokens losslessly restores ASCII splits without touching Chinese or syntax', () => {
  assert.equal(restoreMiddleDotTokens('1.5::p·ov c·rotch, p·enis, f·ootjob::'), '1.5::pov crotch, penis, footjob::');
  assert.equal(restoreMiddleDotTokens('p·e·n·i·s, l·a·b·i·a, n•ipples, b・reasts'), 'penis, labia, nipples, breasts');
  assert.equal(restoreMiddleDotTokens('source#f·ootjob, target#f·ootjob'), 'source#footjob, target#footjob');
  assert.equal(restoreMiddleDotTokens('柏宝绘·工具隧道 第一层·顾雪鸢'), '柏宝绘·工具隧道 第一层·顾雪鸢');
  assert.equal(
    restoreMiddleDotTokens('{"images":[{"position":"P53","tag":"p·ov, 1girl, l·abia, t·opless"}]}'),
    '{"images":[{"position":"P53","tag":"pov, 1girl, labia, topless"}]}',
  );
});

test('buildTunnelRequest builds v0.2.0 neutral tool name, 256 entropy, split & Chinese reasoning directives', () => {
  const dual = buildTunnelRequest(PRESET_MODE_BODY, {
    schemaMode: 'dual',
    entropy: true,
    middleDotBypass: true,
    conciseChineseReasoning: true,
  });
  assert.equal(dual.body.tool_choice, 'required');
  assert.equal(dual.body.custom_prompt_post_processing, 'strict_tools');
  assert.equal(dual.body.custom_include_body, PRESET_MODE_BODY.custom_include_body);
  assert.equal(dual.body.tools.length, 1);
  assert.ok(TOOL_PREFIXES.some((p) => dual.toolName.startsWith(p)), `Unexpected neutral toolName: ${dual.toolName}`);
  assert.equal(isSyntheticToolName(dual.toolName), true);
  assert.equal(isSyntheticToolName('bbi_visual_plan_1234'), true);
  assert.deepEqual(dual.body.tools[0].function.parameters.required, ['thinking', 'payload']);
  assert.ok(dual.body.tools[0].function.description.includes('<readonly_story_source>'));
  assert.equal(dual.body.messages.length, 4);
  assert.ok(dual.body.messages[3].content.includes('Simplified Chinese'));
  assert.ok(dual.body.messages[3].content.includes('p·enis'));
  const entropyNums = dual.body.messages[3].content.split('[Entropy Verification]: ')[1].trim().split(/\s+/);
  assert.equal(entropyNums.length, 256);

  const plainSingle = buildTunnelRequest(INDEPENDENT_COMIC_BODY, {
    schemaMode: 'single',
    entropy: false,
    middleDotBypass: false,
    conciseChineseReasoning: false,
  });
  assert.equal(plainSingle.planKind, 'comic');
  assert.deepEqual(plainSingle.body.tools[0].function.parameters.required, ['content']);
  assert.ok(!plainSingle.body.messages[3].content.includes('[Entropy Verification]'));
  assert.ok(!plainSingle.body.messages[3].content.includes('p·enis'));
  assert.ok(!plainSingle.body.messages[3].content.includes('Simplified Chinese'));
});

test('extractToolReplyFromArgs handles variants and restores middle-dot tokens cleanly', () => {
  const splitJson = '{"images":[{"position":"P53","tag":"p·ov, 1girl, p·enis, f·ootjob, l·abia","size":"portrait"}],"changes":[]}';
  const expectedJson = '{"images":[{"position":"P53","tag":"pov, 1girl, penis, footjob, labia","size":"portrait"}],"changes":[]}';

  const r1 = extractToolReplyFromArgs(
    JSON.stringify({ thinking: '第一层·核对：P53 含 p·enis 与 f·ootjob。', payload: splitJson }),
    'dual',
    true,
  );
  assert.equal(r1, `<thinking>\n第一层·核对：P53 含 penis 与 footjob。\n</thinking>\n${expectedJson}`);
  assert.equal(hasCompletePlanJson(r1), true);

  // Nested object payload
  const r2 = extractToolReplyFromArgs(
    JSON.stringify({ thinking: '检查完毕', payload: JSON.parse(splitJson) }),
    'dual',
    true,
  );
  assert.equal(r2, `<thinking>\n检查完毕\n</thinking>\n${expectedJson}`);

  // Single-field content
  const r3 = extractToolReplyFromArgs(
    JSON.stringify({ content: `<thinking>单字段核对</thinking>\n${splitJson}` }),
    'single',
    true,
  );
  assert.equal(r3, `<thinking>单字段核对</thinking>\n${expectedJson}`);

  // Truncated thinking-only string is NOT a complete plan
  assert.equal(hasCompletePlanJson('<thinking>\n思考一半被截断...'), false);
});

test('unwrapNonStreamPayload unwraps OpenAI tool_calls and Gemini functionCall while keeping reasoning', () => {
  const toolName = 'render_document_chunk_1234';
  const openaiResp = {
    id: 'cmpl-1',
    object: 'chat.completion',
    choices: [
      {
        index: 0,
        message: {
          role: 'assistant',
          content: null,
          reasoning_content: '简洁中文内部思考',
          tool_calls: [
            {
              id: 'call_1',
              type: 'function',
              function: {
                name: toolName,
                arguments: JSON.stringify({
                  thinking: '核对顾雪鸢外貌与 t·opless 穿搭',
                  payload: '{"images":[{"position":"P35","tag":"1girl, t·opless, l·abia"}],"changes":[]}',
                }),
              },
            },
          ],
        },
        finish_reason: 'tool_calls',
      },
    ],
    usage: { prompt_tokens: 100, completion_tokens: 50 },
  };

  const out = unwrapNonStreamPayload(openaiResp, toolName, 'dual', true);
  assert.equal(out.changed, true);
  assert.equal(out.data.choices[0].finish_reason, 'stop');
  assert.equal(out.data.choices[0].message.tool_calls, undefined);
  assert.equal(out.data.choices[0].message.reasoning_content, '简洁中文内部思考');
  assert.equal(
    out.data.choices[0].message.content,
    '<thinking>\n核对顾雪鸢外貌与 topless 穿搭\n</thinking>\n{"images":[{"position":"P35","tag":"1girl, topless, labia"}],"changes":[]}',
  );

  // Gemini native fallback
  const geminiResp = {
    candidates: [
      {
        content: {
          role: 'model',
          parts: [
            {
              functionCall: {
                name: toolName,
                args: { thinking: 'Gemini原生核对', payload: '{"images":[],"changes":[]}' },
              },
            },
          ],
        },
        finishReason: 'TOOL_CALLS',
      },
    ],
  };
  const gOut = unwrapNonStreamPayload(geminiResp, toolName, 'dual', true);
  assert.equal(gOut.changed, true);
  assert.equal(gOut.data.candidates[0].finishReason, 'STOP');
  assert.equal(
    gOut.data.candidates[0].content.parts[0].text,
    '<thinking>\nGemini原生核对\n</thinking>\n{"images":[],"changes":[]}',
  );
});

test('inspectAndUnwrapResponse detects SSE content_filter for retry and unwraps restored SSE cleanly', async () => {
  const toolName = 'dispatch_stream_payload_abcd';

  // 1. SSE truncated by content_filter (exact shape of real user log)
  const filteredSse = [
    `data: ${JSON.stringify({ id: 'r1', model: 'ais-gemini-4-hydrogen', choices: [{ index: 0, delta: { role: 'assistant', reasoning_content: '思考结束准备输出...' }, finish_reason: null }] })}\n\n`,
    `data: ${JSON.stringify({ id: 'r1', model: 'ais-gemini-4-hydrogen', choices: [{ index: 0, delta: {}, finish_reason: 'content_filter' }] })}\n\n`,
    'data: [DONE]\n\n',
  ].join('');
  const filteredOutcome = await inspectAndUnwrapResponse(
    new Response(filteredSse, { status: 200, headers: { 'content-type': 'text/event-stream' } }),
    toolName,
    'dual',
    true,
  );
  assert.equal(filteredOutcome.extracted, '');
  assert.deepEqual(filteredOutcome.finishReasons, ['content_filter']);
  assert.equal(shouldRetryResult(filteredOutcome), true);

  // 2. Fragmented SSE tool_calls with middle-dot tokens
  const argsStr = JSON.stringify({
    thinking: '步骤1建档；步骤2选P53含p·enis与f·ootjob',
    payload: '{"images":[{"position":"P53","tag":"p·ov, 1girl, p·enis, f·ootjob"}],"changes":[]}',
  });
  const half = Math.floor(argsStr.length / 2);
  const okSse = [
    `data: ${JSON.stringify({ id: 'c1', model: 'ais-gemini-4-hydrogen', choices: [{ index: 0, delta: { role: 'assistant', reasoning_content: '思考段A' }, finish_reason: null }] })}\n\n`,
    `data: ${JSON.stringify({ id: 'c1', model: 'ais-gemini-4-hydrogen', choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: 'tc1', type: 'function', function: { name: toolName, arguments: argsStr.slice(0, half) } }] }, finish_reason: null }] })}\n\n`,
    `data: ${JSON.stringify({ id: 'c1', model: 'ais-gemini-4-hydrogen', choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: argsStr.slice(half) } }] }, finish_reason: 'tool_calls' }] })}\n\n`,
    'data: [DONE]\n\n',
  ].join('');

  let callbackText = '';
  const unwrapped = await unwrapTunnelResponse(
    new Response(okSse, { status: 200, headers: { 'content-type': 'text/event-stream; charset=utf-8' } }),
    toolName,
    'dual',
    (t) => {
      callbackText = t;
    },
    true,
  );
  const outText = await unwrapped.text();
  assert.ok(outText.includes('思考段A'));
  assert.ok(outText.includes('"finish_reason":"stop"'));
  assert.ok(!outText.includes('"tool_calls"'));
  assert.ok(outText.includes('data: [DONE]'));
  assert.equal(
    callbackText,
    '<thinking>\n步骤1建档；步骤2选P53含penis与footjob\n</thinking>\n{"images":[{"position":"P53","tag":"pov, 1girl, penis, footjob"}],"changes":[]}',
  );
});

test('index.js v0.2.0 runtime: 2x SSE content_filter auto-retry salvage, Ny coexistence, fallback, abort, teardown', async () => {
  const prevFetch = globalThis.fetch;
  const prevST = globalThis.SillyTavern;

  const mockSettings = {};
  globalThis.SillyTavern = {
    getContext: () => ({
      extensionSettings: mockSettings,
      saveSettingsDebounced: () => {},
      eventSource: { on: () => {}, removeListener: () => {} },
      eventTypes: { APP_READY: 'app_ready' },
    }),
  };

  let callLog = [];
  let scenario = 'retry-then-succeed';
  let attemptCount = 0;

  const baseFetch = async (url, init) => {
    const body = JSON.parse(init.body);
    const toolName = body.tools?.[0]?.function?.name || '';
    callLog.push({
      url,
      hasTools: Array.isArray(body.tools) && body.tools.length > 0,
      toolChoice: body.tool_choice,
      toolName,
      stream: Boolean(body.stream),
    });

    if (scenario === 'unsupported-400' && body.tools) {
      return new Response(JSON.stringify({ error: { message: 'Tools and function calling are not supported' } }), {
        status: 400,
        headers: { 'content-type': 'application/json' },
      });
    }

    if (scenario === 'retry-then-succeed' && body.stream) {
      attemptCount += 1;
      if (attemptCount <= 2) {
        // First 2 attempts get killed by content_filter
        const sseFail = [
          `data: ${JSON.stringify({ id: `f${attemptCount}`, model: body.model, choices: [{ index: 0, delta: { reasoning_content: `第${attemptCount}次思考被过滤` }, finish_reason: null }] })}\n\n`,
          `data: ${JSON.stringify({ id: `f${attemptCount}`, model: body.model, choices: [{ index: 0, delta: {}, finish_reason: 'content_filter' }] })}\n\n`,
          'data: [DONE]\n\n',
        ].join('');
        return new Response(sseFail, { status: 200, headers: { 'content-type': 'text/event-stream' } });
      }
      // 3rd attempt succeeds with middle-dot split tokens!
      const args = JSON.stringify({
        thinking: '第3次换熵成功：核对 P53 含 p·enis 与 l·abia',
        payload: '{"images":[{"position":"P53","tag":"p·ov, 1girl, p·enis, l·abia, f·ootjob"}],"changes":[]}',
      });
      const sseOk = [
        `data: ${JSON.stringify({ id: 'ok3', model: body.model, choices: [{ index: 0, delta: { reasoning_content: '中文简短思考完成' }, finish_reason: null }] })}\n\n`,
        `data: ${JSON.stringify({ id: 'ok3', model: body.model, choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: 'c3', type: 'function', function: { name: toolName, arguments: args } }] }, finish_reason: 'tool_calls' }] })}\n\n`,
        'data: [DONE]\n\n',
      ].join('');
      return new Response(sseOk, { status: 200, headers: { 'content-type': 'text/event-stream' } });
    }

    if (scenario === 'all-fail-filter') {
      const sseFail = [
        `data: ${JSON.stringify({ id: 'ff', model: body.model, choices: [{ index: 0, delta: { reasoning_content: '保留诊断思考' }, finish_reason: null }] })}\n\n`,
        `data: ${JSON.stringify({ id: 'ff', model: body.model, choices: [{ index: 0, delta: {}, finish_reason: 'content_filter' }] })}\n\n`,
        'data: [DONE]\n\n',
      ].join('');
      return new Response(sseFail, { status: 200, headers: { 'content-type': 'text/event-stream' } });
    }

    return new Response(
      JSON.stringify({
        id: 'cmpl-fallback',
        choices: [{ index: 0, message: { role: 'assistant', content: '{"images":[],"changes":[]}' }, finish_reason: 'stop' }],
      }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );
  };

  let nyInterceptedCount = 0;
  const nyLikeFetch = async (url, init) => {
    const body = JSON.parse(init.body);
    if (body.tool_choice !== 'none' && body.tool_choice !== 'required') nyInterceptedCount += 1;
    return baseFetch(url, init);
  };

  globalThis.fetch = nyLikeFetch;
  const mod = await import(`../index.js?t=${Date.now()}`);

  try {
    // 1. 2x SSE content_filter -> 3rd attempt salvaged transparently with restored middle-dot tags!
    const res1 = await globalThis.fetch('/api/backends/chat-completions/generate', {
      method: 'POST',
      body: JSON.stringify({ ...PRESET_MODE_BODY, stream: true }),
    });
    const text1 = await res1.text();
    assert.equal(nyInterceptedCount, 0);
    assert.equal(callLog.length, 3, 'Should have retried twice and succeeded on 3rd attempt');
    assert.equal(new Set(callLog.map((c) => c.toolName)).size, 3, 'Each retry must use a fresh random toolName');
    assert.ok(text1.includes('"finish_reason":"stop"'));
    assert.ok(!text1.includes('content_filter'));
    assert.ok(text1.includes('pov, 1girl, penis, labia, footjob'), 'Middle-dot split tokens must be losslessly restored');
    assert.equal(globalThis.__ST_BAIBAI_TOOL_TUNNEL__.stats.salvaged, 1);

    // 2. All 3 attempts hit content_filter -> returns last diagnostic SSE preserving reasoning & content_filter
    callLog = [];
    scenario = 'all-fail-filter';
    const res2 = await globalThis.fetch('/api/backends/chat-completions/generate', {
      method: 'POST',
      body: JSON.stringify({ ...PRESET_MODE_BODY, stream: true }),
    });
    const text2 = await res2.text();
    assert.equal(callLog.length, 3);
    assert.ok(text2.includes('保留诊断思考'));
    assert.ok(text2.includes('content_filter'));

    // 3. AbortSignal stops immediately without sending any call
    callLog = [];
    const ac = new AbortController();
    ac.abort();
    await assert.rejects(
      globalThis.fetch('/api/backends/chat-completions/generate', {
        method: 'POST',
        signal: ac.signal,
        body: JSON.stringify({ ...PRESET_MODE_BODY, stream: true }),
      }),
      (err) => err?.name === 'AbortError',
    );
    assert.equal(callLog.length, 0);

    // 4. Unsupported tools HTTP 400 -> immediate 1-shot fallback without wasting retries
    callLog = [];
    scenario = 'unsupported-400';
    const res4 = await globalThis.fetch('/api/backends/chat-completions/generate', {
      method: 'POST',
      body: JSON.stringify(PRESET_MODE_BODY),
    });
    const json4 = await res4.json();
    assert.equal(callLog.length, 2);
    assert.equal(callLog[0].hasTools, true);
    assert.equal(callLog[1].hasTools, false);
    assert.equal(json4.choices[0].message.content, '{"images":[],"changes":[]}');

    // 5. Clean teardown
    mod.onClean();
    assert.equal(globalThis.fetch, nyLikeFetch);
    assert.equal(globalThis.__ST_BAIBAI_TOOL_TUNNEL__, undefined);
  } finally {
    globalThis.fetch = prevFetch;
    globalThis.SillyTavern = prevST;
  }
});
