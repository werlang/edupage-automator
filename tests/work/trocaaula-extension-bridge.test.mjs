/** Fictional fixtures for the TrocaAula content-script bridge, background tab routing and extension build. */
import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const rootPath = path.resolve(fileURLToPath(new URL('../..', import.meta.url)));
const bridgeSource = await fs.readFile(new URL('../../extension/trocaaula-bridge.js', import.meta.url), 'utf8');
const backgroundSource = await fs.readFile(new URL('../../extension/background.js', import.meta.url), 'utf8');

const CHANNEL = 'trocaaula-tt-bridge';
const VERSION = 1;
const PAGE_ORIGIN = 'https://trocaaula.example.test';
const EXTENSION_ID = 'ext-id-test';
const EXTENSION_VERSION = '1.33.0';
const API_COMMANDS = [
  'TA_API_GET_PROPOSAL',
  'TA_API_START_EXECUTION',
  'TA_API_HEARTBEAT_EXECUTION',
  'TA_API_COMPLETE_EXECUTION',
  'TA_API_FAIL_EXECUTION'
];

/** Converts VM-realm plain values into the test realm for strict deep assertions. */
function plain(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

/**
 * Loads extension/trocaaula-bridge.js in a VM content-script-like environment.
 *
 * @param {{ timerCalls?: object[], backgroundResponse?: object }} [options={}] Harness options.
 * @returns {object} Harness API.
 */
function loadContentBridge({ timerCalls = null, backgroundResponse = { ok: true } } = {}) {
  const posted = [];
  const pageListeners = [];
  const runtimeListeners = [];
  const backgroundMessages = [];
  const timers = timerCalls || [];
  let nextTimerId = 1;

  const setTimeoutImpl = (fn, ms) => {
    if (!timerCalls) return globalThis.setTimeout(fn, ms);
    const id = nextTimerId++;
    timers.push({ id, fn, ms, cleared: false });
    return id;
  };
  const clearTimeoutImpl = (id) => {
    if (!timerCalls) return globalThis.clearTimeout(id);
    const timer = timers.find(entry => entry.id === id);
    if (timer) timer.cleared = true;
    return undefined;
  };

  const chrome = {
    runtime: {
      id: EXTENSION_ID,
      getManifest: () => ({ version: EXTENSION_VERSION }),
      onMessage: { addListener: (listener) => runtimeListeners.push(listener) },
      sendMessage: async (message) => {
        backgroundMessages.push(plain(message));
        return backgroundResponse;
      }
    }
  };

  const sandbox = {
    console,
    URL,
    URLSearchParams,
    crypto: globalThis.crypto,
    chrome,
    setTimeout: setTimeoutImpl,
    clearTimeout: clearTimeoutImpl,
    location: { origin: PAGE_ORIGIN, href: PAGE_ORIGIN + '/admin' },
    pageMessageListeners: pageListeners,
    addEventListener: (type, listener) => {
      if (type === 'message') pageListeners.push(listener);
    },
    removeEventListener: () => undefined,
    postMessage: (message, targetOrigin) => {
      posted.push({ message: plain(message), targetOrigin });
    }
  };
  const context = vm.createContext(sandbox);
  sandbox.window = context;
  vm.runInContext(bridgeSource, context, { filename: 'trocaaula-bridge.js' });

  const dispatchPage = vm.runInContext(`(function dispatchPageMessage(data, eventOrigin, sourceIsWindow) {
    const event = { data, origin: eventOrigin, source: sourceIsWindow ? window : {} };
    for (const listener of (window.pageMessageListeners || [])) listener(event);
  })`, context);

  const callRuntime = (message, sender = { id: EXTENSION_ID, tab: { id: 7 } }) => {
    let resolveResponse;
    const responsePromise = new Promise((resolve) => { resolveResponse = resolve; });
    const returnValue = runtimeListeners[0](message, sender, (response) => resolveResponse(plain(response)));
    return { responsePromise, returnValue };
  };

  return {
    posted,
    pageListeners,
    runtimeListeners,
    backgroundMessages,
    timers,
    dispatchPage: (data, { origin = PAGE_ORIGIN, sourceIsWindow = true } = {}) => {
      dispatchPage(data, origin, sourceIsWindow);
    },
    callRuntime
  };
}

/**
 * Waits for queued microtasks/setImmediate work in content-script handlers.
 *
 * @returns {Promise<void>} Resolves after one event loop turn.
 */
function flush() {
  return new Promise(resolve => setImmediate(resolve));
}

/**
 * Builds a valid bridge envelope.
 *
 * @param {string} type Message type.
 * @param {object} [payload={}] Payload object.
 * @param {object} [overrides={}] Envelope overrides.
 * @returns {object} Envelope.
 */
function envelope(type, payload = {}, overrides = {}) {
  return {
    channel: CHANNEL,
    version: VERSION,
    type,
    requestId: 'req-page-1',
    nonce: 'nonce-page-1',
    payload,
    ...overrides
  };
}

/**
 * Loads extension/background.js in a VM with a mock Chrome API.
 *
 * @param {{ tabs?: object[], createdTabId?: number }} [options={}] Background harness options.
 * @returns {object} Background harness API.
 */
function loadBackground({ tabs = [], createdTabId = 88 } = {}) {
  const installedListeners = [];
  const startupListeners = [];
  const messageListeners = [];
  const calls = { sidePanel: [], query: [], update: [], create: [], windowUpdate: [] };
  let currentTabs = tabs;

  const chrome = {
    runtime: {
      id: EXTENSION_ID,
      onInstalled: { addListener: (listener) => installedListeners.push(listener) },
      onStartup: { addListener: (listener) => startupListeners.push(listener) },
      onMessage: { addListener: (listener) => messageListeners.push(listener) },
      getURL: (value) => `chrome-extension://${EXTENSION_ID}/${value}`
    },
    sidePanel: {
      setPanelBehavior: async (value) => { calls.sidePanel.push(plain(value)); }
    },
    tabs: {
      query: async (query) => {
        calls.query.push(plain(query));
        return currentTabs;
      },
      update: async (...args) => {
        calls.update.push(plain(args));
        return {};
      },
      create: async (options) => {
        calls.create.push(plain(options));
        return { id: createdTabId };
      }
    },
    windows: {
      update: async (...args) => {
        calls.windowUpdate.push(plain(args));
        return {};
      }
    }
  };

  const context = vm.createContext({ chrome, console, URL, encodeURIComponent });
  vm.runInContext(backgroundSource, context, { filename: 'background.js' });

  return {
    installedListeners,
    startupListeners,
    messageListeners,
    calls,
    setTabs: (nextTabs) => { currentTabs = nextTabs; },
    sendMessage: (message, sender = { id: EXTENSION_ID, tab: { id: 7 } }) => new Promise((resolve) => {
      const returnValue = messageListeners[0](message, sender, (response) => resolve(plain(response)));
      if (returnValue !== true) resolve(undefined);
    })
  };
}

test('emits TA_TT_READY on load with protocol version and extension version', () => {
  const harness = loadContentBridge();
  assert.equal(harness.posted.length, 1);
  const { message, targetOrigin } = harness.posted[0];
  assert.equal(targetOrigin, PAGE_ORIGIN);
  assert.deepEqual(message, {
    channel: CHANNEL,
    version: VERSION,
    type: 'TA_TT_READY',
    requestId: null,
    nonce: null,
    payload: { protocolVersion: 1, extensionVersion: EXTENSION_VERSION },
    protocolVersion: 1,
    extensionVersion: EXTENSION_VERSION
  });
});

test('responds TA_TT_PING with correlated TA_TT_PONG preserving requestId and nonce', () => {
  const harness = loadContentBridge();
  harness.dispatchPage(envelope('TA_TT_PING', {}, { requestId: 'req-ping', nonce: 'nonce-ping' }));

  const pong = harness.posted.at(-1);
  assert.equal(pong.targetOrigin, PAGE_ORIGIN);
  assert.equal(pong.message.channel, CHANNEL);
  assert.equal(pong.message.version, VERSION);
  assert.equal(pong.message.type, 'TA_TT_PONG');
  assert.equal(pong.message.requestId, 'req-ping');
  assert.equal(pong.message.nonce, 'nonce-ping');
  assert.deepEqual(pong.message.payload, {
    protocolVersion: 1,
    extensionVersion: EXTENSION_VERSION
  });
});

test('ignores page messages with wrong source, origin, channel or version', () => {
  const harness = loadContentBridge();
  const before = harness.posted.length;
  harness.dispatchPage(envelope('TA_TT_PING'), { origin: 'https://evil.example' });
  harness.dispatchPage(envelope('TA_TT_PING'), { sourceIsWindow: false });
  harness.dispatchPage(envelope('TA_TT_PING', {}, { channel: 'other-channel' }));
  harness.dispatchPage(envelope('TA_TT_PING', {}, { version: 2 }));
  assert.equal(harness.posted.length, before);
});

test('forwards TA_TT_OPEN_EXECUTOR to background and ACKs the page with requestId/nonce', async () => {
  const harness = loadContentBridge();
  harness.dispatchPage(envelope('TA_TT_OPEN_EXECUTOR', { proposalId: 'PropFict1' }, {
    requestId: 'req-open',
    nonce: 'nonce-open'
  }));
  await flush();

  assert.deepEqual(harness.backgroundMessages, [{ type: 'OPEN_EXECUTOR', proposalId: 'PropFict1' }]);
  const ack = harness.posted.at(-1);
  assert.equal(ack.targetOrigin, PAGE_ORIGIN);
  assert.equal(ack.message.type, 'TA_TT_OPEN_EXECUTOR_ACK');
  assert.equal(ack.message.requestId, 'req-open');
  assert.equal(ack.message.nonce, 'nonce-open');
});

test('forwards all 5 allowlisted TA_API_* commands to the page and returns TA_API_RESPONSE results', async () => {
  const harness = loadContentBridge();
  for (const [index, command] of API_COMMANDS.entries()) {
    const payload = { proposalId: 'PropFict1', commandIndex: index };
    const { responsePromise, returnValue } = harness.callRuntime({ type: command, payload });
    assert.equal(returnValue, true);

    const outbound = harness.posted.at(-1);
    assert.equal(outbound.targetOrigin, PAGE_ORIGIN);
    assert.equal(outbound.message.channel, CHANNEL);
    assert.equal(outbound.message.version, VERSION);
    assert.equal(outbound.message.type, command);
    assert.equal(typeof outbound.message.requestId, 'string');
    assert.equal(typeof outbound.message.nonce, 'string');
    assert.deepEqual(outbound.message.payload, payload);

    const pageResult = { ok: true, status: 200, data: { command, payload } };
    harness.dispatchPage(envelope('TA_API_RESPONSE', pageResult, {
      requestId: outbound.message.requestId,
      nonce: outbound.message.nonce
    }));

    assert.deepEqual(await responsePromise, pageResult);
  }
});

test('rejects runtime commands outside the allowlist and unauthorized senders', () => {
  const harness = loadContentBridge();
  const before = harness.posted.length;

  const unsupported = harness.callRuntime({ type: 'TA_API_DELETE_PROPOSAL', payload: {} });
  assert.equal(unsupported.returnValue, false);

  const unauthorized = harness.callRuntime(
    { type: 'TA_API_GET_PROPOSAL', payload: { proposalId: 'PropFict1' } },
    { id: 'other-extension', tab: { id: 7 } }
  );
  assert.equal(unauthorized.returnValue, false);
  assert.equal(harness.posted.length, before);

  return unsupported.responsePromise.then((response) => {
    assert.deepEqual(response, {
      ok: false,
      status: 400,
      errorCode: 'UNSUPPORTED_BRIDGE_COMMAND'
    });
  });
});

test('TA_API_* forwarding times out after 15 s without a page response', async () => {
  const timerCalls = [];
  const harness = loadContentBridge({ timerCalls });
  const { responsePromise, returnValue } = harness.callRuntime({
    type: 'TA_API_GET_PROPOSAL',
    payload: { proposalId: 'PropFict1' }
  });

  assert.equal(returnValue, true);
  assert.equal(timerCalls.length, 1);
  assert.equal(timerCalls[0].ms, 15000);

  timerCalls[0].fn();
  const response = await responsePromise;
  assert.equal(response.ok, false);
  assert.equal(response.status, 504);
  assert.equal(response.errorCode, 'BRIDGE_TIMEOUT');
});

test('forwards TA_TT_EXECUTION_UPDATED from the extension to the /admin page', async () => {
  const harness = loadContentBridge();
  const { responsePromise, returnValue } = harness.callRuntime({
    type: 'TA_TT_EXECUTION_UPDATED',
    payload: { proposalId: 'PropFict1', status: 'executed' }
  });
  assert.equal(returnValue, false);
  assert.deepEqual(await responsePromise, { ok: true });

  const forwarded = harness.posted.at(-1);
  assert.equal(forwarded.targetOrigin, PAGE_ORIGIN);
  assert.equal(forwarded.message.channel, CHANNEL);
  assert.equal(forwarded.message.version, VERSION);
  assert.equal(forwarded.message.type, 'TA_TT_EXECUTION_UPDATED');
  assert.deepEqual(forwarded.message.payload, { proposalId: 'PropFict1', status: 'executed' });
});

test('background keeps side panel action listener and focuses existing executor tab for same proposal', async () => {
  const bg = loadBackground({
    tabs: [
      {
        id: 55,
        windowId: 3,
        url: `chrome-extension://${EXTENSION_ID}/extension/executor.html?proposalId=PropFict1&adminTabId=7`
      },
      {
        id: 56,
        windowId: 3,
        url: `chrome-extension://${EXTENSION_ID}/extension/executor.html?proposalId=OtherProposal&adminTabId=7`
      }
    ]
  });
  assert.equal(bg.installedListeners.length, 1);
  assert.equal(bg.startupListeners.length, 1);
  await bg.installedListeners[0]();
  assert.deepEqual(bg.calls.sidePanel, [{ openPanelOnActionClick: true }]);

  const response = await bg.sendMessage({
    type: 'OPEN_EXECUTOR',
    proposalId: 'PropFict1'
  }, { id: EXTENSION_ID, tab: { id: 7 } });

  assert.equal(response.ok, true);
  assert.equal(response.focused, true);
  assert.equal(response.tabId, 55);
  assert.deepEqual(bg.calls.update, [[55, { active: true }]]);
  assert.equal(bg.calls.create.length, 0);
});

test('background opens a new executor tab with proposalId and adminTabId when none exists', async () => {
  const bg = loadBackground({
    tabs: [
      {
        id: 56,
        windowId: 3,
        url: `chrome-extension://${EXTENSION_ID}/extension/executor.html?proposalId=AnotherProposal&adminTabId=9`
      }
    ],
    createdTabId: 91
  });

  const response = await bg.sendMessage({
    type: 'OPEN_EXECUTOR',
    proposalId: 'Prop Fict 1'
  }, { id: EXTENSION_ID, tab: { id: 17 } });

  assert.equal(response.ok, true);
  assert.equal(response.created, true);
  assert.equal(response.tabId, 91);
  assert.equal(bg.calls.update.length, 0);
  assert.deepEqual(bg.calls.create, [{
    url: `chrome-extension://${EXTENSION_ID}/extension/executor.html?proposalId=Prop%20Fict%201&adminTabId=17`
  }]);
});

test('background rejects unauthorized sender and empty proposalId without opening tabs', async () => {
  const bg = loadBackground({ tabs: [] });

  const unauthorized = await bg.sendMessage(
    { type: 'OPEN_EXECUTOR', proposalId: 'PropFict1' },
    { id: 'other-extension', tab: { id: 7 } }
  );
  assert.equal(unauthorized.ok, false);
  assert.equal(bg.calls.create.length, 0);

  const empty = await bg.sendMessage(
    { type: 'OPEN_EXECUTOR', proposalId: '   ' },
    { id: EXTENSION_ID, tab: { id: 7 } }
  );
  assert.equal(empty.ok, false);
  assert.equal(bg.calls.create.length, 0);
});

test('build script packages the new allowlist and applies --dev and --trocaaula-origin manifest additions', async () => {
  const customOrigin = 'https://trocaaula.example.test';
  await execFileAsync(process.execPath, [
    'tools/build-chrome-extension.mjs',
    '--dev',
    '--trocaaula-origin=' + customOrigin
  ], { cwd: rootPath });

  const buildRoot = path.join(rootPath, 'build', 'chrome-extension');
  const manifest = JSON.parse(await fs.readFile(path.join(buildRoot, 'manifest.json'), 'utf8'));
  assert.deepEqual(manifest.permissions, ['sidePanel', 'scripting', 'storage']);
  for (const expected of [
    'https://*.edupage.org/*',
    'https://*.ifsul.edu.br/*',
    'http://localhost/*',
    'http://127.0.0.1/*',
    customOrigin + '/*'
  ]) {
    assert.ok(manifest.host_permissions.includes(expected), expected);
  }

  assert.equal(manifest.content_scripts.length, 1);
  const contentScript = manifest.content_scripts[0];
  assert.deepEqual(contentScript.js, ['extension/trocaaula-bridge.js']);
  assert.equal(contentScript.run_at, 'document_idle');
  for (const expected of [
    'https://*.ifsul.edu.br/admin*',
    'http://localhost/admin*',
    'http://127.0.0.1/admin*',
    customOrigin + '/admin*'
  ]) {
    assert.ok(contentScript.matches.includes(expected), expected);
  }

  for (const file of [
    'LICENSE',
    'extension/background.js',
    'extension/edupage-bridge.mjs',
    'extension/sidepanel.css',
    'extension/sidepanel.html',
    'extension/sidepanel.mjs',
    'extension/trocaaula-bridge.js',
    'extension/executor.html',
    'extension/executor.mjs',
    'extension/executor.css',
    'src/edupage-tools.browser.js',
    'src/proposal/normalizer.mjs',
    'src/proposal/resolver.mjs',
    'src/proposal/executor.mjs'
  ]) {
    await fs.access(path.join(buildRoot, file));
  }

  const sourceManifest = JSON.parse(await fs.readFile(path.join(rootPath, 'extension', 'manifest.json'), 'utf8'));
  assert.deepEqual(sourceManifest.permissions, ['sidePanel', 'scripting', 'storage']);
  assert.deepEqual(sourceManifest.host_permissions, ['https://*.edupage.org/*', 'https://*.ifsul.edu.br/*']);
  assert.deepEqual(sourceManifest.content_scripts[0].matches, ['https://*.ifsul.edu.br/admin*']);
});
