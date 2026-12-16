/**
 * Same-origin content script bridge between the TrocaAula /admin page and the
 * EduPage Automator extension (executor tab / background). Injected only on
 * /admin* pages declared in the manifest.
 */
(function () {
  'use strict';

  const CHANNEL = 'trocaaula-tt-bridge';
  const VERSION = 1;
  const PROTOCOL_VERSION = 1;
  const API_TIMEOUT_MS = 15000;
  const ALLOWED_API_COMMANDS = new Set([
    'TA_API_GET_PROPOSAL',
    'TA_API_START_EXECUTION',
    'TA_API_HEARTBEAT_EXECUTION',
    'TA_API_COMPLETE_EXECUTION',
    'TA_API_FAIL_EXECUTION'
  ]);
  const pendingPageRequests = new Map();

  /** Resolve the extension runtime id without assuming test mocks provide every API. */
  function runtimeId() {
    return chrome?.runtime?.id ?? null;
  }

  /** Read the extension version announced in READY/PONG. */
  function extensionVersion() {
    try {
      return chrome?.runtime?.getManifest?.()?.version ?? null;
    } catch {
      return null;
    }
  }

  /** Generate a correlation id for page requests. */
  function generateRequestId() {
    const api = (typeof crypto !== 'undefined' && crypto) || window.crypto || null;
    if (api?.randomUUID) return api.randomUUID();
    return 'req-' + Date.now() + '-' + Math.random().toString(36).slice(2);
  }

  /** Generate a random hex nonce for anti-collision correlation. */
  function generateNonce() {
    const api = (typeof crypto !== 'undefined' && crypto) || window.crypto || null;
    if (api?.getRandomValues) {
      const bytes = new Uint8Array(16);
      api.getRandomValues(bytes);
      return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
    }
    return Math.random().toString(16).slice(2).padEnd(32, '0').slice(0, 32);
  }

  /** Schedule a timer in either the page-like window mock or the VM global. */
  function scheduleTimeout(callback, delay) {
    if (typeof window.setTimeout === 'function') return window.setTimeout(callback, delay);
    return setTimeout(callback, delay);
  }

  /** Cancel a previously scheduled timer. */
  function cancelTimeout(timerId) {
    if (typeof window.clearTimeout === 'function') return window.clearTimeout(timerId);
    return clearTimeout(timerId);
  }

  /** Post a valid same-origin bridge envelope to the /admin page. */
  function postEnvelope(type, { requestId = null, nonce = null, payload = {}, extra = {} } = {}) {
    window.postMessage({
      channel: CHANNEL,
      version: VERSION,
      type,
      requestId,
      nonce,
      payload,
      ...extra
    }, window.location.origin);
  }

  /** Emit the passive READY announcement when the content script loads at document_idle. */
  function emitReady() {
    const version = extensionVersion();
    postEnvelope('TA_TT_READY', {
      payload: { protocolVersion: PROTOCOL_VERSION, extensionVersion: version },
      extra: { protocolVersion: PROTOCOL_VERSION, extensionVersion: version }
    });
  }

  /** Validate every incoming window message against the same-origin contract. */
  function isValidPageEvent(event) {
    if (!event || event.source !== window) return false;
    if (event.origin !== window.location.origin) return false;
    const data = event.data;
    if (!data || typeof data !== 'object') return false;
    return data.channel === CHANNEL && data.version === VERSION;
  }

  /** Reply to a page PING preserving requestId/nonce correlation fields. */
  function handlePing(message) {
    const version = extensionVersion();
    postEnvelope('TA_TT_PONG', {
      requestId: message.requestId ?? null,
      nonce: message.nonce ?? null,
      payload: { protocolVersion: PROTOCOL_VERSION, extensionVersion: version },
      extra: { protocolVersion: PROTOCOL_VERSION, extensionVersion: version }
    });
  }

  /** Forward an OPEN_EXECUTOR request to the background service worker and ACK the page. */
  async function handleOpenExecutor(message) {
    const proposalId = message?.payload?.proposalId;
    let ackPayload = { ok: false };
    if (typeof proposalId === 'string' || typeof proposalId === 'number') {
      const text = String(proposalId).trim();
      if (text) {
        try {
          const response = await chrome.runtime.sendMessage({ type: 'OPEN_EXECUTOR', proposalId: text });
          ackPayload = { ok: response?.ok !== false, ...(response || {}) };
        } catch (error) {
          ackPayload = { ok: false, error: error?.message || 'Falha ao abrir a aba do executor.' };
        }
      }
    }
    postEnvelope('TA_TT_OPEN_EXECUTOR_ACK', {
      requestId: message.requestId ?? null,
      nonce: message.nonce ?? null,
      payload: ackPayload
    });
  }

  /** Normalize a page TA_API_RESPONSE into the result object returned to the caller. */
  function extractPageResponse(message) {
    if (message.payload && typeof message.payload === 'object') {
      return message.payload;
    }
    const result = {};
    for (const key of ['ok', 'status', 'data', 'errorCode', 'error', 'message']) {
      if (Object.prototype.hasOwnProperty.call(message, key)) result[key] = message[key];
    }
    return result;
  }

  /** Resolve a pending extension->page API request when its response arrives. */
  function handleApiResponse(message) {
    const pending = pendingPageRequests.get(message?.requestId);
    if (!pending) return;
    if (message.nonce !== undefined && message.nonce !== pending.nonce) return;
    cancelTimeout(pending.timer);
    pendingPageRequests.delete(message.requestId);
    pending.resolve(extractPageResponse(message));
  }

  /** Forward an allowlisted API command to the /admin page and await TA_API_RESPONSE (15 s timeout). */
  function forwardApiToPage(type, payload) {
    if (!ALLOWED_API_COMMANDS.has(type)) {
      return Promise.resolve({ ok: false, status: 400, errorCode: 'UNSUPPORTED_BRIDGE_COMMAND' });
    }
    return new Promise((resolve) => {
      const requestId = generateRequestId();
      const nonce = generateNonce();
      const timer = scheduleTimeout(() => {
        if (!pendingPageRequests.has(requestId)) return;
        pendingPageRequests.delete(requestId);
        resolve({
          ok: false,
          status: 504,
          errorCode: 'BRIDGE_TIMEOUT',
          message: 'Tempo esgotado (15 s) aguardando resposta da página /admin.'
        });
      }, API_TIMEOUT_MS);
      pendingPageRequests.set(requestId, { nonce, resolve, timer });
      postEnvelope(type, { requestId, nonce, payload: payload && typeof payload === 'object' ? payload : {} });
    });
  }

  /** Extract payload from a runtime message, supporting both { payload } and top-level fields. */
  function runtimePayload(message) {
    if (message.payload && typeof message.payload === 'object' && !Array.isArray(message.payload)) {
      return message.payload;
    }
    const payload = {};
    for (const [key, value] of Object.entries(message)) {
      if (key === 'type' || key === 'requestId' || key === 'nonce') continue;
      payload[key] = value;
    }
    return payload;
  }

  window.addEventListener('message', (event) => {
    if (!isValidPageEvent(event)) return;
    const message = event.data;
    if (message.type === 'TA_TT_PING') {
      handlePing(message);
      return;
    }
    if (message.type === 'TA_TT_OPEN_EXECUTOR') {
      void handleOpenExecutor(message);
      return;
    }
    if (message.type === 'TA_API_RESPONSE') {
      handleApiResponse(message);
    }
  });

  if (chrome?.runtime?.onMessage?.addListener) {
    chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
      if (!sender || sender.id !== runtimeId()) return false;
      if (!message || typeof message !== 'object') {
        if (typeof sendResponse === 'function') {
          sendResponse({ ok: false, status: 400, errorCode: 'UNSUPPORTED_BRIDGE_COMMAND' });
        }
        return false;
      }

      if (message.type === 'TA_TT_EXECUTION_UPDATED') {
        const payload = runtimePayload(message);
        postEnvelope('TA_TT_EXECUTION_UPDATED', {
          requestId: message.requestId ?? generateRequestId(),
          nonce: message.nonce ?? generateNonce(),
          payload
        });
        if (typeof sendResponse === 'function') sendResponse({ ok: true });
        return false;
      }

      if (!ALLOWED_API_COMMANDS.has(message.type)) {
        if (typeof sendResponse === 'function') {
          sendResponse({ ok: false, status: 400, errorCode: 'UNSUPPORTED_BRIDGE_COMMAND' });
        }
        return false;
      }

      const payload = runtimePayload(message);
      forwardApiToPage(message.type, payload).then((result) => {
        if (typeof sendResponse === 'function') sendResponse(result);
      }).catch((error) => {
        if (typeof sendResponse === 'function') {
          sendResponse({
            ok: false,
            status: 500,
            errorCode: 'BRIDGE_FORWARD_FAILED',
            message: error?.message || 'Falha ao encaminhar comando para a página /admin.'
          });
        }
      });
      return true;
    });
  }

  emitReady();
})();
