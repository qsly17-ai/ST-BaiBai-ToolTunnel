import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildTunnelRequest,
  extractToolReplyFromArgs,
  isBaibaiImageRequest,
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

  // Main chat RP request must NOT match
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

  // Connectivity test must NOT match
  assert.equal(
    isBaibaiImageRequest({
      model: 'ais-gemini-4-hydrogen',
      tool_choice: 'none',
      messages: [{ role: 'user', content: '回复"ok"两个字符即可。' }],
    }),
    false,
  );

  // Request already carrying tools must NOT match
  assert.equal(
    isBaibaiImageRequest({
      ...PRESET_MODE_BODY,
      tools: [{ type: 'function', function: { name: 'some_other_tool' } }],
    }),
    false,
  );
});

test('shouldSkipModel filters unsupported-tool models like odyfree', () => {
  assert.equal(
    shouldSkipModel('gemini-4-hydrogen-单u100k防外审注入不支持工具', '不支持工具,no-tools,no_tools'),
    true,
  );
  assert.equal(shouldSkipModel('ais-gemini-4-hydrogen', '不支持工具,no-tools,no_tools'), false);
  assert.equal(shouldSkipModel('custom-no-tools-v1', '不支持工具,no-tools'), true);
});

test('buildTunnelRequest builds dual and single schemas and preserves reasoning_effort', () => {
  const dual = buildTunnelRequest(PRESET_MODE_BODY, { schemaMode: 'dual', entropy: true });
  assert.equal(dual.body.tool_choice, 'required');
  assert.equal(dual.body.custom_prompt_post_processing, 'strict_tools');
  assert.equal(dual.body.custom_include_body, PRESET_MODE_BODY.custom_include_body);
  assert.equal(dual.body.tools.length, 1);
  assert.match(dual.toolName, /^bbi_visual_plan_[0-9a-f]{4}$/);
  assert.deepEqual(dual.body.tools[0].function.parameters.required, ['thinking', 'payload']);
  assert.ok(dual.body.tools[0].function.description.includes('<readonly_story_source>'));
  assert.equal(dual.body.messages.length, 4);
  assert.equal(dual.body.messages[3].role, 'user');
  assert.ok(dual.body.messages[3].content.includes('[Entropy Verification]'));

  const comic = buildTunnelRequest(INDEPENDENT_COMIC_BODY, { schemaMode: 'single', entropy: false });
  assert.equal(comic.planKind, 'comic');
  assert.deepEqual(comic.body.tools[0].function.parameters.required, ['content']);
  assert.ok(comic.body.tools[0].function.parameters.properties.content.description.includes('"pages"'));
  assert.ok(!comic.body.messages[3].content.includes('[Entropy Verification]'));
});

test('extractToolReplyFromArgs handles all output variants cleanly', () => {
  const jsonStr = '{"images":[{"position":"P1","tag":"1girl, window","size":"portrait"}],"changes":[]}';

  // 1. Standard dual-field strings
  const r1 = extractToolReplyFromArgs(
    JSON.stringify({ thinking: '角色小雪在 P1 窗边，竖构图。', payload: jsonStr }),
    'dual',
  );
  assert.equal(r1, `<thinking>\n角色小雪在 P1 窗边，竖构图。\n</thinking>\n${jsonStr}`);

  // 2. Dual-field where model emitted nested object in payload
  const r2 = extractToolReplyFromArgs(
    JSON.stringify({ thinking: '检查完毕', payload: JSON.parse(jsonStr) }),
    'dual',
  );
  assert.equal(r2, `<thinking>\n检查完毕\n</thinking>\n${jsonStr}`);

  // 3. Dual-field where thinking already had <thinking> tags & payload had ```json fence
  const r3 = extractToolReplyFromArgs(
    JSON.stringify({ thinking: '<thinking>内部核对</thinking>', payload: '```json\n' + jsonStr + '\n```' }),
    'dual',
  );
  assert.equal(r3, `<thinking>\n内部核对\n</thinking>\n${jsonStr}`);

  // 4. Single-field content
  const r4 = extractToolReplyFromArgs(
    JSON.stringify({ content: `<thinking>单字段核对</thinking>\n${jsonStr}` }),
    'single',
  );
  assert.equal(r4, `<thinking>单字段核对</thinking>\n${jsonStr}`);

  // 5. Root-level images object
  const r5 = extractToolReplyFromArgs(
    JSON.stringify({ thinking: '直出根对象', images: [{ position: 'P1', tag: '1girl' }], changes: [] }),
    'dual',
  );
  assert.ok(r5.startsWith('<thinking>\n直出根对象\n</thinking>\n{'));
  assert.ok(r5.includes('"images"'));
});

test('unwrapNonStreamPayload unwraps OpenAI tool_calls and Gemini functionCall while keeping reasoning', () => {
  const toolName = 'bbi_visual_plan_1234';
  const openaiResp = {
    id: 'cmpl-1',
    object: 'chat.completion',
    choices: [
      {
        index: 0,
        message: {
          role: 'assistant',
          content: null,
          reasoning_content: 'High-effort internal thought trace.',
          tool_calls: [
            {
              id: 'call_1',
              type: 'function',
              function: {
                name: toolName,
                arguments: JSON.stringify({
                  thinking: '核对小雪外貌和服装指纹',
                  payload: '{"images":[{"position":"P1","tag":"1girl"}],"changes":[]}',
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

  const out = unwrapNonStreamPayload(openaiResp, toolName, 'dual');
  assert.equal(out.changed, true);
  assert.equal(out.data.choices[0].finish_reason, 'stop');
  assert.equal(out.data.choices[0].message.tool_calls, undefined);
  assert.equal(out.data.choices[0].message.reasoning_content, 'High-effort internal thought trace.');
  assert.equal(
    out.data.choices[0].message.content,
    '<thinking>\n核对小雪外貌和服装指纹\n</thinking>\n{"images":[{"position":"P1","tag":"1girl"}],"changes":[]}',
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
  const gOut = unwrapNonStreamPayload(geminiResp, toolName, 'dual');
  assert.equal(gOut.changed, true);
  assert.equal(gOut.data.candidates[0].finishReason, 'STOP');
  assert.equal(
    gOut.data.candidates[0].content.parts[0].text,
    '<thinking>\nGemini原生核对\n</thinking>\n{"images":[],"changes":[]}',
  );
});

test('unwrapTunnelResponse unwraps fragmented SSE tool_calls and forwards reasoning live', async () => {
  const toolName = 'bbi_visual_plan_abcd';
  const argsStr = JSON.stringify({
    thinking: '步骤1建档小雪；步骤2选P2窗边',
    payload: '{"images":[{"position":"P2","tag":"1girl, window"}],"changes":[]}',
  });
  const half = Math.floor(argsStr.length / 2);

  const sseChunks = [
    `data: ${JSON.stringify({ id: 'c1', model: 'ais-gemini-4-hydrogen', choices: [{ index: 0, delta: { role: 'assistant', reasoning_content: '思考段A' }, finish_reason: null }] })}\n\n`,
    `data: ${JSON.stringify({ id: 'c1', model: 'ais-gemini-4-hydrogen', choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: 'tc1', type: 'function', function: { name: toolName, arguments: argsStr.slice(0, half) } }] }, finish_reason: null }] })}\n\n`,
    `data: ${JSON.stringify({ id: 'c1', model: 'ais-gemini-4-hydrogen', choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: argsStr.slice(half) } }] }, finish_reason: 'tool_calls' }] })}\n\n`,
    'data: [DONE]\n\n',
  ];

  const enc = new TextEncoder();
  const stream = new ReadableStream({
    start(c) {
      for (const s of sseChunks) c.enqueue(enc.encode(s));
      c.close();
    },
  });
  const fakeResp = new Response(stream, {
    status: 200,
    headers: { 'content-type': 'text/event-stream; charset=utf-8' },
  });

  let callbackText = '';
  const unwrapped = await unwrapTunnelResponse(fakeResp, toolName, 'dual', (t) => {
    callbackText = t;
  });
  const outText = await unwrapped.text();
  assert.ok(outText.includes('思考段A'));
  assert.ok(outText.includes('"finish_reason":"stop"'));
  assert.ok(!outText.includes('"tool_calls"'));
  assert.ok(outText.includes('data: [DONE]'));
  assert.equal(
    callbackText,
    '<thinking>\n步骤1建档小雪；步骤2选P2窗边\n</thinking>\n{"images":[{"position":"P2","tag":"1girl, window"}],"changes":[]}',
  );
});

test('index.js runtime: fallback on unsupported tools, Ny coexistence in both orders, and clean teardown', async () => {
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
  let mode = 'success';
  const baseFetch = async (url, init) => {
    const body = JSON.parse(init.body);
    callLog.push({ url, hasTools: Array.isArray(body.tools) && body.tools.length > 0, toolChoice: body.tool_choice });
    if (mode === 'unsupported-400' && body.tools) {
      return new Response(JSON.stringify({ error: { message: 'Tools and function calling are not supported' } }), {
        status: 400,
        headers: { 'content-type': 'application/json' },
      });
    }
    if (body.tools) {
      const toolName = body.tools[0].function.name;
      return new Response(
        JSON.stringify({
          id: 'cmpl-ok',
          choices: [
            {
              index: 0,
              message: {
                role: 'assistant',
                content: null,
                tool_calls: [
                  {
                    id: 'call_ok',
                    type: 'function',
                    function: {
                      name: toolName,
                      arguments: JSON.stringify({
                        thinking: '思维链正常返回',
                        payload: '{"images":[{"position":"P1","tag":"1girl"}],"changes":[]}',
                      }),
                    },
                  },
                ],
              },
              finish_reason: 'tool_calls',
            },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }
    return new Response(
      JSON.stringify({
        id: 'cmpl-fallback',
        choices: [{ index: 0, message: { role: 'assistant', content: '{"images":[],"changes":[]}' }, finish_reason: 'stop' }],
      }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );
  };

  // Simulate Ny-Gemini-小白x wrapper UNDER our extension (checks choice==='none' || choice==='required' -> bypass)
  let nyInterceptedCount = 0;
  const nyLikeFetch = async (url, init) => {
    const body = JSON.parse(init.body);
    if (body.tool_choice !== 'none' && body.tool_choice !== 'required') {
      nyInterceptedCount += 1;
    }
    return baseFetch(url, init);
  };

  globalThis.fetch = nyLikeFetch;
  const mod = await import(`../index.js?t=${Date.now()}`);

  try {
    // 1. Normal tunneled call (ToolTunnel outside Ny -> Ny sees tool_choice:'required' and skips)
    const res1 = await globalThis.fetch('/api/backends/chat-completions/generate', {
      method: 'POST',
      body: JSON.stringify(PRESET_MODE_BODY),
    });
    const json1 = await res1.json();
    assert.equal(nyInterceptedCount, 0, 'Ny wrapper must not hijack tunneled request');
    assert.equal(callLog[0].hasTools, true);
    assert.equal(callLog[0].toolChoice, 'required');
    assert.equal(json1.choices[0].finish_reason, 'stop');
    assert.ok(json1.choices[0].message.content.startsWith('<thinking>\n思维链正常返回\n</thinking>'));

    // 2. Simulate Ny wrapping OUTSIDE ToolTunnel (Ny sees tool_choice:'none' and skips -> ToolTunnel tunnels!)
    const tunnelFetch = globalThis.fetch;
    const nyOuterFetch = async (url, init) => {
      const body = JSON.parse(init.body);
      if (body.tool_choice !== 'none' && body.tool_choice !== 'required') {
        nyInterceptedCount += 1;
      }
      return tunnelFetch(url, init);
    };
    const res2 = await nyOuterFetch('/api/backends/chat-completions/generate', {
      method: 'POST',
      body: JSON.stringify(PRESET_MODE_BODY),
    });
    const json2 = await res2.json();
    assert.equal(nyInterceptedCount, 0, 'Outer Ny wrapper must skip tool_choice:none');
    assert.ok(json2.choices[0].message.content.includes('思维链正常返回'));

    // 3. Unsupported tools HTTP 400 -> auto-fallback to original unmodified request
    callLog = [];
    mode = 'unsupported-400';
    const res3 = await globalThis.fetch('/api/backends/chat-completions/generate', {
      method: 'POST',
      body: JSON.stringify(PRESET_MODE_BODY),
    });
    const json3 = await res3.json();
    assert.equal(callLog.length, 2);
    assert.equal(callLog[0].hasTools, true);
    assert.equal(callLog[1].hasTools, false);
    assert.equal(callLog[1].toolChoice, 'none');
    assert.equal(json3.choices[0].message.content, '{"images":[],"changes":[]}');

    // 4. onClean restores fetch cleanly
    mod.onClean();
    assert.equal(globalThis.fetch, nyLikeFetch);
    assert.equal(globalThis.__ST_BAIBAI_TOOL_TUNNEL__, undefined);
  } finally {
    globalThis.fetch = prevFetch;
    globalThis.SillyTavern = prevST;
  }
});
