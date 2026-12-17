import { connectEduPage, isEduPageEditor, sendEduPage } from './edupage-bridge.mjs';
import { normalizeTrocaAulaProposal } from '../src/proposal/normalizer.mjs';
import { REQUIRED_FETCH_DESCRIPTOR, resolveProposal } from '../src/proposal/resolver.mjs';
import { buildFinalReceipt, executeProposalOperations } from '../src/proposal/executor.mjs';

const CHECKPOINT_PREFIX = 'tt_exec:';
const HEARTBEAT_INTERVAL_MS = 300000;

const root = document.getElementById('app');
const query = new URLSearchParams(window.location.search);
const proposalId = String(query.get('proposalId') || '').trim();
const initialAdminTabId = parseTabId(query.get('adminTabId'));

const state = {
  stage: 'loading',
  proposalId,
  adminTabId: initialAdminTabId,
  adminOrigin: null,
  proposal: null,
  eligibleTabs: [],
  connection: null,
  normalized: null,
  resolved: null,
  busy: false,
  error: null,
  statusMessage: 'Carregando proposta e conexão com o TrocaAula…',
  executionId: null,
  idempotencyKey: null,
  proposalHash: null,
  ttgpid: null,
  targetOrigin: null,
  targetTitle: '',
  resultConnection: null,
  result: null,
  operations: [],
  tables: null,
  checkpoint: null,
  finalReceipt: null,
  completionError: null,
  completionResult: null,
  heartbeatTimer: null,
  lastFailure: null,
};

class BridgeError extends Error {
  /**
   * @param {number} status HTTP/proxy status when available.
   * @param {string} code Stable error code.
   * @param {string} message Operator-facing message.
   * @param {*} [data] Optional response payload.
   */
  constructor(status, code, message, data = null) {
    super(message);
    this.name = 'BridgeError';
    this.status = status;
    this.code = code;
    this.data = data;
  }
}

/**
 * Parses a numeric tab id from the query string.
 *
 * @param {string|null} value Raw query value.
 * @returns {number|null} Tab id or null.
 */
function parseTabId(value) {
  if (value === null || value === undefined || !/^\d+$/.test(String(value).trim())) return null;
  const number = Number(value);
  return Number.isSafeInteger(number) && number >= 0 ? number : null;
}

/**
 * Creates a DOM element using only safe textContent assignments.
 *
 * @param {string} tag HTML tag name.
 * @param {{ className?: string, text?: string, attrs?: Record<string, string>, children?: Node[] }} [options={}] Element options.
 * @returns {HTMLElement} Created element.
 */
function el(tag, { className = '', text = '', attrs = {}, children = [] } = {}) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== '') node.textContent = String(text);
  for (const [name, value] of Object.entries(attrs)) {
    if (value === undefined || value === null) continue;
    node.setAttribute(name, String(value));
  }
  for (const child of children) {
    if (child) node.appendChild(child);
  }
  return node;
}

/**
 * Clears a DOM node using removeChild only.
 *
 * @param {HTMLElement} node Node to clear.
 * @returns {void}
 */
function clearNode(node) {
  while (node.firstChild) node.removeChild(node.firstChild);
}

/**
 * Appends headings/content to the current root and returns a section element.
 *
 * @param {string} title Section title.
 * @param {string} [subtitle=''] Optional subtitle.
 * @returns {HTMLElement} Section container.
 */
function createViewShell(title, subtitle = '') {
  clearNode(root);
  const header = el('header', { className: 'executor-header' });
  header.appendChild(el('h1', { className: 'executor-title', text: title }));
  if (subtitle) header.appendChild(el('p', { className: 'executor-subtitle', text: subtitle }));
  root.appendChild(header);
  return root;
}

/**
 * Creates a status/alert box.
 *
 * @param {string} text Message text.
 * @param {'info'|'error'|'success'|'warning'} [tone='info'] Tone name.
 * @returns {HTMLElement} Status box.
 */
function statusBox(text, tone = 'info') {
  const className = tone === 'info'
    ? 'executor-status'
    : `executor-status executor-status--${tone}`;
  return el('div', { className, attrs: { role: tone === 'error' ? 'alert' : 'status' }, text });
}

/**
 * Creates a card section.
 *
 * @param {string} title Card title.
 * @param {Node[]} [children=[]] Card children.
 * @returns {HTMLElement} Card element.
 */
function card(title, children = []) {
  const section = el('section', { className: 'executor-card' });
  if (title) section.appendChild(el('h2', { text: title }));
  for (const child of children) {
    if (child) section.appendChild(child);
  }
  return section;
}

/**
 * Formats a value for compact diff display without injecting HTML.
 *
 * @param {*} value Raw value.
 * @returns {string} Display text.
 */
function formatValue(value) {
  if (value === undefined || value === null || value === '') return '—';
  if (Array.isArray(value) || typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

/**
 * Reads the extension manifest version.
 *
 * @returns {string|null} Extension version.
 */
function extensionVersion() {
  try {
    return chrome.runtime.getManifest().version ?? null;
  } catch {
    return null;
  }
}

/**
 * Generates a fresh idempotency key for one execution attempt.
 *
 * @returns {string} Idempotency key.
 */
function generateIdempotencyKey() {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  return `exec-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

/**
 * Checks whether a tab URL is an /admin page of TrocaAula, optionally restricted to an origin.
 *
 * @param {string} url Tab URL.
 * @param {string|null} [origin=null] Required origin when known.
 * @returns {boolean} True for admin page URLs.
 */
function isAdminPageUrl(url, origin = null) {
  if (typeof url !== 'string' || !url) return false;
  try {
    const parsed = new URL(url);
    if (!['http:', 'https:'].includes(parsed.protocol)) return false;
    if (!parsed.pathname.startsWith('/admin')) return false;
    if (origin && parsed.origin !== origin) return false;
    return true;
  } catch {
    return false;
  }
}

/**
 * Returns the origin of a URL or null.
 *
 * @param {string} url URL value.
 * @returns {string|null} Origin.
 */
function urlOrigin(url) {
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
}

/**
 * Compares an editor URL with the connected document URL, ignoring fragments.
 *
 * @param {string} url Candidate URL.
 * @param {string} boundUrl Connected URL.
 * @returns {boolean} True when same editor document.
 */
function sameEditorDocument(url, boundUrl) {
  if (!isEduPageEditor(url) || !isEduPageEditor(boundUrl)) return false;
  try {
    const active = new URL(url);
    const bound = new URL(boundUrl);
    return active.origin === bound.origin
      && active.pathname === bound.pathname
      && active.search === bound.search;
  } catch {
    return false;
  }
}

/**
 * Lists all open tabs safely.
 *
 * @returns {Promise<object[]>} Tabs.
 */
async function queryTabs() {
  try {
    const tabs = await chrome.tabs.query({});
    return Array.isArray(tabs) ? tabs : [];
  } catch {
    return [];
  }
}

/**
 * Finds or rediscovers the TrocaAula /admin tab bound to this executor page.
 *
 * @returns {Promise<object|null>} Admin tab or null.
 */
async function ensureAdminTab() {
  if (state.adminTabId !== null) {
    try {
      const tab = await chrome.tabs.get(state.adminTabId);
      if (tab && isAdminPageUrl(tab.url, state.adminOrigin)) {
        state.adminOrigin = urlOrigin(tab.url);
        return tab;
      }
    } catch {
      // Tab was closed; fall through to rediscovery.
    }
    state.adminTabId = null;
  }

  const tabs = await queryTabs();
  const adminTabs = tabs.filter(tab => isAdminPageUrl(tab?.url, null));
  const chosen = state.adminOrigin
    ? adminTabs.find(tab => urlOrigin(tab.url) === state.adminOrigin)
    : adminTabs[0];
  if (!chosen) return null;

  state.adminTabId = chosen.id;
  state.adminOrigin = urlOrigin(chosen.url);
  return chosen;
}

/**
 * Sends an allowlisted API command to the content script in the /admin tab.
 *
 * @param {string} type Bridge command type.
 * @param {Record<string, unknown>} payload Command payload.
 * @returns {Promise<object>} Response data payload.
 */
async function sendAdminCommand(type, payload = {}) {
  let tab = await ensureAdminTab();
  if (!tab) {
    throw new BridgeError(0, 'ADMIN_TAB_UNAVAILABLE', 'Abra a página /admin do TrocaAula e clique em Reconectar.');
  }

  const sendToTab = async (targetTab) => chrome.tabs.sendMessage(targetTab.id, { type, payload });
  let response;
  try {
    response = await sendToTab(tab);
  } catch {
    state.adminTabId = null;
    const replacement = await ensureAdminTab();
    if (!replacement) {
      throw new BridgeError(0, 'ADMIN_TAB_UNAVAILABLE', 'A aba /admin do TrocaAula não está respondendo. Abra ou recarregue /admin e clique em Reconectar.');
    }
    tab = replacement;
    try {
      response = await sendToTab(tab);
    } catch {
      throw new BridgeError(0, 'ADMIN_TAB_UNAVAILABLE', 'A página /admin do TrocaAula não respondeu. Recarregue a aba /admin e clique em Reconectar.');
    }
  }

  if (!response) {
    throw new BridgeError(0, 'ADMIN_TAB_UNAVAILABLE', 'Sem resposta da página /admin do TrocaAula. Clique em Reconectar.');
  }
  if (response.ok === false || (Number.isInteger(response.status) && response.status >= 400)) {
    throw new BridgeError(
      Number.isInteger(response.status) ? response.status : 500,
      response.errorCode || 'BRIDGE_COMMAND_FAILED',
      response.message || response.error || 'Falha na comunicação com o TrocaAula.',
      response.data ?? null
    );
  }
  return response.data ?? response;
}

/**
 * Notifies the /admin page that execution state changed.
 *
 * @param {Record<string, unknown>} payload Update payload.
 * @returns {Promise<void>} Resolves after best-effort notification.
 */
async function notifyExecutionUpdated(payload) {
  try {
    const tab = await ensureAdminTab();
    if (!tab) return;
    await chrome.tabs.sendMessage(tab.id, { type: 'TA_TT_EXECUTION_UPDATED', payload });
  } catch {
    // Best effort: the admin page also refreshes on focus.
  }
}

/**
 * Reads the checkpoint for this proposal from chrome.storage.session.
 *
 * @returns {Promise<object|null>} Checkpoint object or null.
 */
async function readCheckpoint() {
  if (!proposalId || !chrome?.storage?.session?.get) return null;
  try {
    const stored = await chrome.storage.session.get(CHECKPOINT_PREFIX + proposalId);
    const checkpoint = stored?.[CHECKPOINT_PREFIX + proposalId] ?? null;
    return checkpoint && typeof checkpoint === 'object' ? checkpoint : null;
  } catch {
    return null;
  }
}

/**
 * Persists the awaiting-confirmation checkpoint with backup and receipt fields.
 *
 * @param {Record<string, unknown>} [extra={}] Extra fields to merge.
 * @returns {Promise<void>} Resolves after saving.
 */
async function persistCurrentCheckpoint(extra = {}) {
  if (!proposalId || !chrome?.storage?.session?.set) return;
  const connection = state.resultConnection || state.connection || {};
  const payload = {
    schemaVersion: 1,
    proposalId,
    stage: 'awaiting_confirmation',
    idempotencyKey: state.idempotencyKey,
    executionId: state.executionId,
    proposalHash: state.proposalHash,
    ttgpid: state.ttgpid,
    targetOrigin: state.targetOrigin,
    extensionVersion: extensionVersion(),
    connection: {
      tabId: connection.tabId ?? null,
      url: connection.url ?? null,
      ttgpid: connection.ttgpid ?? state.ttgpid ?? null,
      documentId: connection.documentId ?? null,
      title: state.targetTitle || connection.title || '',
    },
    operations: state.operations,
    backup: state.result?.backup ?? null,
    verification: state.result?.verification ?? null,
    preliminaryReceipt: state.result?.preliminaryReceipt ?? null,
    log: state.result?.log ?? [],
    ...(state.finalReceipt ? { finalReceipt: state.finalReceipt } : {}),
    ...extra,
  };
  await chrome.storage.session.set({ [CHECKPOINT_PREFIX + proposalId]: payload });
  state.checkpoint = payload;
}

/**
 * Clears the stored checkpoint for this proposal.
 *
 * @returns {Promise<void>} Resolves after clearing.
 */
async function clearCheckpoint() {
  if (!proposalId || !chrome?.storage?.session) return;
  try {
    if (typeof chrome.storage.session.remove === 'function') {
      await chrome.storage.session.remove(CHECKPOINT_PREFIX + proposalId);
    } else if (typeof chrome.storage.session.set === 'function') {
      await chrome.storage.session.set({ [CHECKPOINT_PREFIX + proposalId]: null });
    }
  } catch {
    // Keep going; the server idempotency key still protects duplicate submission.
  }
}

/**
 * Restores an awaiting_confirmation checkpoint directly into Gate 2 without any EduPage write/re-read.
 *
 * @param {object} checkpoint Stored checkpoint.
 * @returns {boolean} True when restored.
 */
function restoreCheckpoint(checkpoint) {
  if (!checkpoint || checkpoint.stage !== 'awaiting_confirmation') return false;
  state.checkpoint = checkpoint;
  state.executionId = checkpoint.executionId ?? null;
  state.idempotencyKey = checkpoint.idempotencyKey ?? null;
  state.proposalHash = checkpoint.proposalHash ?? null;
  state.ttgpid = checkpoint.ttgpid ?? null;
  state.targetOrigin = checkpoint.targetOrigin ?? null;
  state.operations = Array.isArray(checkpoint.operations) ? checkpoint.operations : [];
  state.resultConnection = checkpoint.connection ?? null;
  state.connection = checkpoint.connection ?? null;
  state.targetTitle = checkpoint.connection?.title || '';
  state.finalReceipt = checkpoint.finalReceipt ?? null;
  state.result = {
    backup: checkpoint.backup ?? null,
    verification: checkpoint.verification ?? { allVerified: false, checkedFieldsCount: 0 },
    preliminaryReceipt: checkpoint.preliminaryReceipt ?? null,
    log: Array.isArray(checkpoint.log) ? checkpoint.log : [],
  };
  state.stage = 'gate2';
  state.busy = false;
  state.error = null;
  return true;
}

/**
 * Converts a fetch accessor response into a keyed tables map.
 *
 * @param {object|null} json Accessor response.
 * @returns {Record<string, object[]>} Keyed tables.
 */
function tablesFromAccessorResponse(json) {
  if (json?.e) {
    throw new BridgeError(0, 'EDUPAGE_API_ERROR', `EduPage retornou erro: ${json.e}`);
  }
  const tables = {};
  const source = json?.r?.tables ?? json?.tables ?? [];
  if (Array.isArray(source)) {
    for (const table of source) {
      if (!table?.id) continue;
      tables[table.id] = Array.isArray(table.data_rows) ? table.data_rows : [];
    }
  } else if (source && typeof source === 'object') {
    for (const [id, rows] of Object.entries(source)) {
      if (Array.isArray(rows)) tables[id] = rows;
    }
  }
  return tables;
}

/**
 * Refreshes the list of EduPage editor tabs eligible for connection.
 *
 * @returns {Promise<void>} Resolves after state update.
 */
async function refreshEligibleTabs() {
  const tabs = await queryTabs();
  state.eligibleTabs = tabs.filter(tab => isEduPageEditor(tab?.url));
}

/**
 * Invalidates the active EduPage connection when the tab closes or changes document.
 *
 * @param {string} message Operator-facing error message.
 * @returns {void}
 */
function invalidateConnection(message) {
  if (!state.connection) return;
  state.connection = null;
  if (state.stage === 'gate1' || state.stage === 'executing' || state.stage === 'setup') {
    state.resolved = null;
    state.normalized = null;
    state.stage = state.proposal ? 'setup' : 'admin_reconnect';
    state.error = message;
    state.busy = false;
    render();
  } else if (state.stage === 'gate2' || state.stage === 'completed' || state.stage === 'failed') {
    state.error = message;
    render();
  }
}

/**
 * Loads the proposal through the admin content script and lists EduPage tabs.
 *
 * @returns {Promise<void>} Resolves after render.
 */
async function loadProposalFlow() {
  state.busy = true;
  state.error = null;
  state.stage = 'loading';
  state.statusMessage = 'Carregando proposta do TrocaAula…';
  render();
  try {
    if (!proposalId) {
      throw new BridgeError(400, 'INVALID_PROPOSAL_ID', 'proposalId ausente na URL do executor.');
    }
    const data = await sendAdminCommand('TA_API_GET_PROPOSAL', { proposalId });
    const proposal = data?.proposal || data;
    if (!proposal) {
      throw new BridgeError(404, 'PROPOSAL_NOT_FOUND', 'Proposta não encontrada no TrocaAula.');
    }
    state.proposal = proposal;
    await refreshEligibleTabs();
    state.stage = 'setup';
  } catch (error) {
    state.error = error?.message || String(error);
    state.stage = error?.code === 'ADMIN_TAB_UNAVAILABLE' || error?.status === 401
      ? 'admin_reconnect'
      : 'error';
  } finally {
    state.busy = false;
    render();
  }
}

/**
 * Connects to a selected EduPage tab, fetches fresh tables and resolves the proposal.
 *
 * @param {object} tab Selected EduPage editor tab.
 * @returns {Promise<void>} Resolves after render.
 */
async function connectAndAnalyze(tab) {
  state.busy = true;
  state.error = null;
  state.stage = 'setup';
  state.statusMessage = 'Conectando ao editor do EduPage e buscando os dados frescos…';
  render();
  try {
    const connection = await connectEduPage(tab);
    state.connection = connection;
    state.targetTitle = tab.title || '';
    const json = await sendEduPage(connection, REQUIRED_FETCH_DESCRIPTOR);
    const tables = tablesFromAccessorResponse(json);
    state.tables = tables;
    state.normalized = normalizeTrocaAulaProposal(state.proposal);
    state.resolved = resolveProposal(state.normalized, tables);
    state.stage = 'gate1';
  } catch (error) {
    state.connection = null;
    state.tables = null;
    state.resolved = null;
    state.normalized = null;
    state.error = error?.message || String(error);
    state.stage = 'setup';
  } finally {
    state.busy = false;
    render();
  }
}

/**
 * Starts the lease heartbeat (every 5 minutes) while an execution is in_progress.
 *
 * @returns {void}
 */
function startHeartbeat() {
  stopHeartbeat();
  state.heartbeatTimer = setInterval(async () => {
    if (!state.executionId || !state.idempotencyKey) return;
    try {
      await sendAdminCommand('TA_API_HEARTBEAT_EXECUTION', {
        proposalId,
        executionId: state.executionId,
        idempotencyKey: state.idempotencyKey,
      });
    } catch {
      // Heartbeat failure is retried on the next interval; execution verification still governs confirmation.
    }
  }, HEARTBEAT_INTERVAL_MS);
}

/**
 * Stops the active lease heartbeat timer.
 *
 * @returns {void}
 */
function stopHeartbeat() {
  if (state.heartbeatTimer !== null) {
    clearInterval(state.heartbeatTimer);
    state.heartbeatTimer = null;
  }
}

/**
 * Reports an execution failure to TrocaAula without triggering the admin email.
 *
 * @param {object} failure Failure details.
 * @returns {Promise<void>} Resolves after best-effort API call.
 */
async function reportExecutionFailure(failure) {
  try {
    await sendAdminCommand('TA_API_FAIL_EXECUTION', {
      proposalId,
      executionId: failure.executionId,
      idempotencyKey: failure.idempotencyKey,
      stage: failure.stage || 'execution',
      errorCode: failure.errorCode || 'EXECUTION_FAILED',
      errorSummary: failure.errorSummary || 'Falha na execução no EduPage.',
      partialWriteOccurred: failure.partialWriteOccurred === true,
      backupAvailable: failure.backupAvailable === true,
    });
  } catch (error) {
    console.error('Falha ao registrar falha no TrocaAula:', error?.message || error);
  }
}

/**
 * Gate 1 apply handler: starts execution under idempotency key, runs verified operations,
 * and moves to Gate 2 or reports failure.
 *
 * @returns {Promise<void>} Resolves after state transition.
 */
async function applyChanges() {
  if (state.busy || !state.connection || !state.resolved?.canExecute) return;
  const connection = state.connection;
  const targetOrigin = urlOrigin(connection.url);
  const version = extensionVersion();
  const idempotencyKey = generateIdempotencyKey();
  const operations = state.resolved.operations;

  state.busy = true;
  state.error = null;
  state.stage = 'executing';
  state.statusMessage = 'Iniciando execução e gravando em lotes limitados…';
  state.operations = operations;
  render();

  let executionId = null;
  try {
    const startData = await sendAdminCommand('TA_API_START_EXECUTION', {
      proposalId,
      idempotencyKey,
      ttgpid: connection.ttgpid,
      targetOrigin,
      extensionVersion: version,
    });
    executionId = startData?.executionId ?? startData?.execution?.id ?? null;
    const proposalHash = startData?.proposalHash ?? state.proposal?.proposalHash ?? null;
    if (!executionId) {
      throw new BridgeError(502, 'INVALID_START_RESPONSE', 'O TrocaAula não retornou o identificador da tentativa de execução.');
    }

    state.executionId = executionId;
    state.idempotencyKey = idempotencyKey;
    state.proposalHash = proposalHash;
    state.ttgpid = connection.ttgpid;
    state.targetOrigin = targetOrigin;
    state.resultConnection = { ...connection, title: state.targetTitle || '' };
    startHeartbeat();

    const executionResult = await executeProposalOperations({
      operations,
      send: (desc) => {
        if (state.connection !== connection) {
          return Promise.reject(new Error('Conexão com o EduPage invalidada. Reconecte antes de continuar.'));
        }
        return sendEduPage(connection, desc);
      },
      ttgpid: connection.ttgpid,
      targetOrigin,
      proposalId,
      proposalHash,
      extensionVersion: version,
      chunkSize: 20,
    });

    if (!executionResult.ok) {
      stopHeartbeat();
      state.result = executionResult;
      state.stage = 'failed';
      state.busy = false;
      state.lastFailure = executionResult;
      await reportExecutionFailure({
        executionId,
        idempotencyKey,
        stage: executionResult.stage,
        errorCode: executionResult.errorCode,
        errorSummary: executionResult.errorSummary,
        partialWriteOccurred: executionResult.partialWriteOccurred,
        backupAvailable: Boolean(executionResult.backup),
      });
      render();
      void notifyExecutionUpdated({
        proposalId,
        executionId,
        status: 'failed',
        stage: executionResult.stage,
        errorCode: executionResult.errorCode,
      });
      return;
    }

    // Successful verified write: persist checkpoint + backup and stop at Gate 2 (never auto-complete).
    state.result = executionResult;
    state.stage = 'gate2';
    state.busy = false;
    await persistCurrentCheckpoint();
    render();
  } catch (error) {
    stopHeartbeat();
    if (executionId) {
      const failure = {
        stage: 'execution',
        errorCode: error?.code || 'EXECUTION_ERROR',
        errorSummary: error?.message || String(error),
        partialWriteOccurred: false,
        backupAvailable: Boolean(state.result?.backup),
      };
      await reportExecutionFailure({ executionId, idempotencyKey, ...failure });
      state.result = state.result || { backup: null, verification: { allVerified: false, checkedFieldsCount: 0 }, log: [] };
      state.lastFailure = failure;
      state.stage = 'failed';
      void notifyExecutionUpdated({ proposalId, executionId, status: 'failed', ...failure });
    } else {
      state.stage = state.resolved ? 'gate1' : 'error';
    }
    state.error = error?.message || String(error);
    state.busy = false;
    render();
  }
}

/**
 * Sends the final receipt to /complete using the existing idempotencyKey, never re-writing in EduPage.
 *
 * @param {boolean} retry True when resending an already-built final receipt.
 * @returns {Promise<void>} Resolves after state transition.
 */
async function confirmExecution(retry = false) {
  if (state.busy) return;
  const verification = state.result?.verification;
  if (!state.result?.preliminaryReceipt) return;

  if (!retry) {
    if (verification?.allVerified !== true) return;
    state.finalReceipt = buildFinalReceipt(state.result.preliminaryReceipt, {
      operatorConfirmedAt: new Date().toISOString(),
      operatorSavedInTT: true,
    });
    await persistCurrentCheckpoint();
  } else if (!state.finalReceipt) {
    return;
  }

  state.busy = true;
  state.completionError = null;
  state.statusMessage = 'Enviando confirmação da execução ao TrocaAula…';
  render();

  try {
    const data = await sendAdminCommand('TA_API_COMPLETE_EXECUTION', {
      proposalId,
      executionId: state.executionId,
      idempotencyKey: state.idempotencyKey,
      receipt: state.finalReceipt,
    });
    stopHeartbeat();
    await clearCheckpoint();
    state.checkpoint = null;
    state.completionResult = data || {};
    state.stage = 'completed';
    state.busy = false;
    render();
    void notifyExecutionUpdated({
      proposalId,
      executionId: state.executionId,
      status: 'executed',
      emailStatus: data?.emailStatus ?? null,
    });
  } catch (error) {
    state.busy = false;
    state.completionError = error;
    state.statusMessage = '';
    await persistCurrentCheckpoint();
    render();
  }
}

/**
 * Renders the current stage of the executor page.
 *
 * @returns {void}
 */
function render() {
  switch (state.stage) {
    case 'loading':
      renderLoading();
      break;
    case 'admin_reconnect':
      renderAdminReconnect();
      break;
    case 'setup':
      renderSetup();
      break;
    case 'gate1':
      renderGate1();
      break;
    case 'executing':
      renderExecuting();
      break;
    case 'gate2':
      renderGate2();
      break;
    case 'completed':
      renderCompleted();
      break;
    case 'failed':
      renderFailed();
      break;
    default:
      renderError();
  }
}

function renderLoading() {
  createViewShell('Execução de Proposta no EduPage', `Proposta #${proposalId || '—'}`);
  const cardNode = card('Carregando', [
    statusBox(state.statusMessage || 'Carregando…'),
  ]);
  root.appendChild(cardNode);
}

function renderAdminReconnect() {
  createViewShell('Execução de Proposta no EduPage', `Proposta #${proposalId || '—'}`);
  root.appendChild(card('Conexão com o TrocaAula', [
    statusBox(state.error || 'A aba /admin do TrocaAula não está aberta ou não respondeu. Abra a página /admin e clique em Reconectar.', 'error'),
    el('div', {
      className: 'executor-actions',
      children: [actionButton('Reconectar', 'primary', () => { void loadProposalFlow(); }, 'reconnect-admin-btn')],
    }),
  ]));
}

function renderError() {
  createViewShell('Execução de Proposta no EduPage', `Proposta #${proposalId || '—'}`);
  root.appendChild(card('Não foi possível carregar a proposta', [
    statusBox(state.error || 'Erro desconhecido.', 'error'),
    el('div', {
      className: 'executor-actions',
      children: [actionButton('Reconectar', 'primary', () => { void loadProposalFlow(); }, 'reconnect-error-btn')],
    }),
  ]));
}

/**
 * Creates a safe button element.
 *
 * @param {string} text Button label.
 * @param {'primary'|'default'} variant Visual variant.
 * @param {Function} onClick Click handler.
 * @param {string} [id] Optional id.
 * @returns {HTMLButtonElement} Button.
 */
function actionButton(text, variant, onClick, id = '') {
  const button = el('button', {
    className: variant === 'primary' ? 'executor-button executor-button--primary' : 'executor-button',
    text,
    attrs: { type: 'button', ...(id ? { id } : {}) },
  });
  button.addEventListener('click', onClick);
  return button;
}

function renderSetup() {
  createViewShell('Execução de Proposta no EduPage', `Proposta #${proposalId || '—'}`);
  if (state.error) {
    root.appendChild(statusBox(state.error, 'error'));
  }
  if (state.proposal) {
    const proposal = state.proposal;
    root.appendChild(card('Proposta carregada', [
      el('div', {
        className: 'executor-meta-grid',
        children: [
          metaItem('ID da proposta', proposal.id || proposalId),
          metaItem('Fluxo de revisão', proposal.reviewFlow || '—'),
          metaItem('Status', proposal.status || (proposal.fullyAccepted ? 'accepted' : '—')),
          metaItem('Hash canônico', proposal.proposalHash || 'será confirmado ao iniciar'),
        ],
      }),
    ]));
  }

  const tabList = el('div', { className: 'executor-tabs' });
  if (state.eligibleTabs.length === 0) {
    tabList.appendChild(el('p', {
      className: 'executor-muted',
      text: 'Nenhuma aba do editor de horários do EduPage encontrada. Abra o editor do EduPage nesta janela e clique em Atualizar abas.',
    }));
  } else {
    for (const tab of state.eligibleTabs) {
      const row = el('div', { className: 'executor-tab-row' });
      const info = el('div', {
        children: [
          el('span', { className: 'executor-tab-title', text: tab.title || 'EduPage' }),
          el('span', { className: 'executor-tab-url', text: tab.url || '' }),
        ],
      });
      const selectButton = actionButton('Conectar', 'primary', () => {
        if (state.busy) return;
        void connectAndAnalyze(tab);
      });
      selectButton.disabled = state.busy;
      row.appendChild(info);
      row.appendChild(selectButton);
      tabList.appendChild(row);
    }
  }

  root.appendChild(card('Selecionar documento alvo no EduPage', [
    el('p', {
      className: 'executor-muted',
      text: 'Escolha a aba aberta do editor do EduPage onde a proposta será revisada e aplicada. Uma nova análise fresca será feita ao conectar.',
    }),
    tabList,
    el('div', {
      className: 'executor-actions',
      children: [
        actionButton('Atualizar abas', 'default', () => {
          void (async () => {
            await refreshEligibleTabs();
            render();
          })();
        }),
      ],
    }),
  ]));
}

function metaItem(label, value) {
  return el('div', {
    className: 'executor-meta-item',
    children: [
      el('span', { className: 'executor-meta-label', text: label }),
      el('span', { className: 'executor-meta-value', text: formatValue(value) }),
    ],
  });
}

/**
 * Creates a table from headers and cell text rows.
 *
 * @param {string[]} headers Column headers.
 * @param {Array<string[]>} rows Cell texts.
 * @returns {HTMLElement} Table wrapper.
 */
function dataTable(headers, rows) {
  const table = el('table', { className: 'executor-table' });
  const thead = el('thead');
  const headRow = el('tr');
  for (const header of headers) headRow.appendChild(el('th', { text: header }));
  thead.appendChild(headRow);
  table.appendChild(thead);
  const tbody = el('tbody');
  for (const cells of rows) {
    const tr = el('tr');
    for (const cell of cells) tr.appendChild(el('td', { text: cell }));
    tbody.appendChild(tr);
  }
  table.appendChild(tbody);
  return el('div', { className: 'executor-table-wrap', children: [table] });
}

const DAY_NAMES = ['Segunda', 'Terça', 'Quarta', 'Quinta', 'Sexta'];
const DIFF_FIELD_LABELS = {
  'lessons.teacherids': 'Professores (aula)',
  'lessons.metaclassroomidss': 'Pool de salas (aula)',
  'lessons.durationperiods': 'Duração do bloco (aula)',
  'lessons.count': 'Qtd. de cartões (aula)',
  'cards.period': 'Período (cartão)',
  'cards.days': 'Dia (cartão)',
  'cards.classroomids': 'Salas (cartão)',
};

/**
 * Indexes EduPage tables by id for human-readable diff rendering.
 *
 * @param {object|null} tables Fetched EduPage tables.
 * @returns {object} Lookup maps.
 */
function buildLookupMaps(tables) {
  const indexById = (rows) => {
    const map = new Map();
    for (const row of Array.isArray(rows) ? rows : []) {
      if (row?.id !== undefined && row?.id !== null) map.set(String(row.id), row);
    }
    return map;
  };
  const periods = new Map();
  for (const row of Array.isArray(tables?.periods) ? tables.periods : []) {
    if (row?.period !== undefined && row?.period !== null) periods.set(String(row.period), row);
    if (row?.id !== undefined && row?.id !== null) periods.set(String(row.id), row);
  }
  return {
    teachers: indexById(tables?.teachers),
    classrooms: indexById(tables?.classrooms),
    subjects: indexById(tables?.subjects),
    classes: indexById(tables?.classes),
    groups: indexById(tables?.groups),
    lessons: indexById(tables?.lessons),
    periods,
  };
}

/**
 * Formats a human-readable label for an operation's lesson.
 *
 * @param {object} operation Resolver operation.
 * @param {object} maps Lookup maps.
 * @param {object|null} normalized Normalized proposal.
 * @returns {string} Lesson label including id.
 */
function formatLessonLabel(operation, maps, normalized) {
  const lessonId = String(operation.lessonId || '—');
  const entry = normalized?.entries?.[operation.entryIndex];
  if (entry) {
    const parts = [entry.subject, entry.class, entry.group].filter(Boolean);
    if (parts.length) return `${parts.join(' · ')} (${lessonId})`;
  }
  const lesson = maps.lessons.get(lessonId);
  if (lesson) {
    const subject = maps.subjects.get(String(lesson.subjectid));
    const classNames = (Array.isArray(lesson.classids) ? lesson.classids : [])
      .map(id => maps.classes.get(String(id))?.short || maps.classes.get(String(id))?.name)
      .filter(Boolean);
    const parts = [subject?.short || subject?.name, classNames.join('/')].filter(Boolean);
    if (parts.length) return `${parts.join(' · ')} (${lessonId})`;
  }
  return lessonId;
}

/**
 * Formats a single room/teacher id with its human-readable name when available.
 *
 * @param {string} id Raw EduPage id or token.
 * @param {Map<string, object>} map Lookup map.
 * @returns {string} Formatted item.
 */
function formatNamedId(id, map) {
  const text = String(id ?? '');
  if (!text) return '(vazio)';
  const row = map.get(text);
  if (!row) return text;
  const label = row.short || row.name;
  return label ? `${label} (${text})` : text;
}

/**
 * Formats a diff field value into human-readable text while keeping raw IDs visible.
 *
 * @param {string} field Field name.
 * @param {*} value Field value.
 * @param {object} maps Lookup maps.
 * @returns {string} Human-readable value.
 */
function formatDiffValue(field, value, maps) {
  if (field === 'days') {
    const mask = String(value ?? '');
    if (/^[01]{5}$/.test(mask)) {
      const names = DAY_NAMES.filter((_, idx) => mask[idx] === '1');
      if (names.length) return `${names.join(', ')} (${mask})`;
    }
    return formatValue(value);
  }
  if (field === 'period') {
    const key = String(value ?? '');
    const row = maps.periods.get(key);
    if (row?.starttime && row?.endtime) return `P${key} (${row.starttime}–${row.endtime})`;
    if (row?.short || row?.name) return `${row.short || row.name} (${key})`;
    return formatValue(value);
  }
  if (field === 'teacherids') {
    const list = Array.isArray(value) ? value : [];
    return list.length ? list.map(id => formatNamedId(id, maps.teachers)).join(', ') : '—';
  }
  if (field === 'classroomids') {
    const list = Array.isArray(value) ? value : [];
    return list.length ? list.map(id => formatNamedId(id, maps.classrooms)).join(', ') : '—';
  }
  if (field === 'durationperiods') {
    return value === undefined || value === null ? '—' : `${value}p`;
  }
  if (field === 'metaclassroomidss') {
    const slots = Array.isArray(value) ? value : [];
    if (!slots.length) return '[]';
    return slots
      .map((slot, idx) => {
        const items = (Array.isArray(slot) ? slot : [slot]).map(id => formatNamedId(id, maps.classrooms));
        return `Slot ${idx + 1}: [${items.join(', ')}]`;
      })
      .join(' | ');
  }
  return formatValue(value);
}

/**
 * Builds human-readable diff rows for operations across lessons and cards.
 *
 * @param {object[]} operations Resolver operations.
 * @param {object|null} [tables=null] Fresh EduPage tables for name/time lookups.
 * @param {object|null} [normalized=null] Normalized proposal entries.
 * @returns {Array<string[]>} Table rows.
 */
function buildDiffRows(operations, tables = null, normalized = null) {
  const maps = buildLookupMaps(tables);
  const rows = [];
  for (const operation of operations || []) {
    const lessonLabel = formatLessonLabel(operation, maps, normalized);
    if (operation.kind === 'add-lesson' && operation.addLesson) {
      const place = operation.placeCard || {};
      const summary = [
        `${operation.addLesson.durationperiods}p`,
        formatDiffValue('days', place.days, maps),
        formatDiffValue('period', place.period, maps),
        place.classroomids?.length ? formatDiffValue('classroomids', place.classroomids, maps) : null,
      ].filter(Boolean).join(' · ');
      rows.push([
        `#${operation.entryIndex}`,
        lessonLabel,
        '(novo)',
        'Novo bloco (add aula)',
        '—',
        summary,
      ]);
      continue;
    }
    if (operation.kind === 'remove-lesson') {
      const before = operation.lessonPatch?.before || {};
      rows.push([
        `#${operation.entryIndex}`,
        lessonLabel,
        (operation.cardIds || []).join(', ') || '—',
        'Remover aula (junção)',
        `${before.durationperiods ?? '?'}p (${before.count ?? 1} cartão)`,
        '(removida)',
      ]);
      continue;
    }
    if (operation.kind === 'detach-card') {
      const before = operation.lessonPatch?.before || {};
      const after = operation.lessonPatch?.after || {};
      rows.push([
        `#${operation.entryIndex}`,
        lessonLabel,
        (operation.unplaceCardIds || operation.cardIds || []).join(', ') || '—',
        'Destacar cartão (aula)',
        `count ${before.count ?? '?'}`,
        `count ${after.count ?? '?'}`,
      ]);
      continue;
    }
    const lessonBefore = operation.lessonPatch?.before || {};
    const lessonAfter = operation.lessonPatch?.after || {};
    for (const field of ['teacherids', 'metaclassroomidss', 'durationperiods', 'count']) {
      if (formatValue(lessonBefore[field]) !== formatValue(lessonAfter[field])) {
        rows.push([
          `#${operation.entryIndex}`,
          lessonLabel,
          '—',
          DIFF_FIELD_LABELS[`lessons.${field}`] || `lessons.${field}`,
          formatDiffValue(field, lessonBefore[field], maps),
          formatDiffValue(field, lessonAfter[field], maps),
        ]);
      }
    }
    for (const patch of operation.cardPatches || []) {
      const beforePatch = patch.before || {};
      const afterPatch = patch.after || {};
      for (const field of ['period', 'days', 'classroomids']) {
        if (formatValue(beforePatch[field]) !== formatValue(afterPatch[field])) {
          rows.push([
            `#${operation.entryIndex}`,
            lessonLabel,
            String(patch.cardId || '—'),
            DIFF_FIELD_LABELS[`cards.${field}`] || `cards.${field}`,
            formatDiffValue(field, beforePatch[field], maps),
            formatDiffValue(field, afterPatch[field], maps),
          ]);
        }
      }
    }
  }
  return rows.length ? rows : [['—', '—', '—', 'sem alterações', '—', '—']];
}

function renderGate1() {
  const resolved = state.resolved;
  const connection = state.connection;
  if (!resolved || !connection) {
    state.stage = 'setup';
    render();
    return;
  }

  createViewShell('Proposta pronta para revisão (Portão 1)', `Proposta #${proposalId} • ${connection.ttgpid}`);
  root.appendChild(statusBox(
    'Atenção: esta mudança altera o horário regular semanal (todas as semanas).',
    'warning'
  ));
  if (state.error) root.appendChild(statusBox(state.error, 'error'));

  root.appendChild(card('Documento alvo e proposta', [
    el('div', {
      className: 'executor-meta-grid',
      children: [
        metaItem('ID da proposta', proposalId),
        metaItem('Fluxo de revisão', state.proposal?.reviewFlow || '—'),
        metaItem('TTGPID', connection.ttgpid),
        metaItem('Documento da aba', state.targetTitle || '—'),
        metaItem('URL do editor', connection.url),
        metaItem('Operações resolvidas', String(resolved.operations.length)),
      ],
    }),
  ]));

  const diffRows = buildDiffRows(resolved.operations, state.tables, state.normalized);
  root.appendChild(card('Diff antes → depois', [
    dataTable(['Entrada', 'Aula', 'Cartão', 'Campo', 'Antes', 'Depois'], diffRows),
  ]));

  if (resolved.warnings?.length) {
    const warningList = el('ul', { className: 'executor-list executor-list--warnings' });
    for (const warning of resolved.warnings) {
      warningList.appendChild(el('li', { text: warning.message || JSON.stringify(warning) }));
    }
    root.appendChild(card(`Colisões no destino (${resolved.warnings.length})`, [warningList]));
  }

  if (resolved.blockers?.length) {
    const blockerList = el('ul', { className: 'executor-list executor-list--blockers' });
    for (const blocker of resolved.blockers) {
      blockerList.appendChild(el('li', { text: `[${blocker.code}] ${blocker.message || ''}` }));
    }
    root.appendChild(card(`Bloqueadores (${resolved.blockers.length})`, [
      statusBox('Execução bloqueada: aplique estes casos manualmente no TT.', 'error'),
      blockerList,
    ]));
  }

  const checkboxId = 'gate1-confirm-checkbox';
  const checkbox = el('input', {
    attrs: { type: 'checkbox', id: checkboxId },
  });
  const checkboxLabel = el('label', {
    className: 'executor-checkbox',
    attrs: { for: checkboxId },
    children: [
      checkbox,
      el('span', {
        text: `Confirmo que o documento alvo é ${state.targetTitle || connection.url} (ttgpid ${connection.ttgpid}) e revisei o diff e os avisos.`,
      }),
    ],
  });

  const applyButton = actionButton('Aplicar alterações no EduPage', 'primary', () => {
    if (!checkbox.checked || !resolved.canExecute || state.busy) return;
    void applyChanges();
  }, 'apply-changes-btn');
  applyButton.disabled = !resolved.canExecute || state.busy;
  checkbox.addEventListener('change', () => {
    applyButton.disabled = !checkbox.checked || !resolved.canExecute || state.busy;
  });

  root.appendChild(card('Confirmação do documento alvo', [
    checkboxLabel,
    el('div', { className: 'executor-actions', children: [applyButton] }),
  ]));
}

function renderExecuting() {
  createViewShell('Executando alterações no EduPage', `Proposta #${proposalId}`);
  root.appendChild(card('Execução em andamento', [
    statusBox(state.statusMessage || 'Gravando em lotes limitados e verificando campos…'),
    el('p', {
      className: 'executor-muted',
      text: 'Não feche a aba do EduPage durante a gravação. Se houver erro, a execução para no primeiro lote e nenhum e-mail é enviado.',
    }),
  ]));
}

/**
 * Creates a local backup download button using a Blob URL.
 *
 * @param {object} backup Backup payload.
 * @returns {HTMLElement|null} Button element or null when backup is absent.
 */
function backupDownloadButton(backup) {
  if (!backup) return null;
  return actionButton('Baixar backup JSON', 'default', () => {
    const blob = new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `backup-${proposalId || 'proposta'}-${Date.now()}.json`;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }, 'download-backup-btn');
}

function renderLogList(logEntries) {
  const box = el('div', { className: 'executor-log' });
  const lines = (Array.isArray(logEntries) ? logEntries : []).map((entry) => {
    if (typeof entry === 'string') return entry;
    const ids = Array.isArray(entry.ids) ? entry.ids.join(', ') : '';
    const status = entry.ok === false ? `ERRO: ${entry.error || 'falha'}` : 'OK';
    return `${entry.op || 'update'} ${entry.table || ''} lote ${entry.chunk ?? '-'} [${ids}] → ${status}`;
  });
  box.textContent = lines.length ? lines.join('\n') : 'Sem eventos de escrita registrados.';
  return box;
}

function renderGate2() {
  const result = state.result || {};
  const verification = result.verification || { allVerified: false, checkedFieldsCount: 0 };
  const connection = state.resultConnection || state.connection;
  const operations = state.operations || [];

  createViewShell('Confirmação manual no EduPage (Portão 2)', `Proposta #${proposalId}`);
  root.appendChild(statusBox(
    'A gravação foi verificada campo a campo. Confira no editor do EduPage e Salvar/Publicar manualmente no TT antes de confirmar.',
    'warning'
  ));
  if (state.error) root.appendChild(statusBox(state.error, 'warning'));

  root.appendChild(card('Resumo do documento', [
    el('div', {
      className: 'executor-meta-grid',
      children: [
        metaItem('ID da proposta', proposalId),
        metaItem('TTGPID', state.ttgpid || connection?.ttgpid || '—'),
        metaItem('Documento', connection?.title || '—'),
        metaItem('URL do editor', connection?.url || '—'),
      ],
    }),
  ]));

  root.appendChild(card('Log antes → depois', [
    dataTable(['Entrada', 'Aula', 'Cartão', 'Campo', 'Antes', 'Depois'], buildDiffRows(operations)),
    el('h3', { text: 'Eventos da execução' }),
    renderLogList(result.log || []),
  ]));

  const verificationChildren = [
    statusBox(
      verification.allVerified === true
        ? `Verificação campo a campo concluída: ${verification.checkedFieldsCount ?? 0} campo(s) conferido(s), todos verificados.`
        : `Verificação campo a campo incompleta: ${verification.checkedFieldsCount ?? 0} campo(s) conferido(s). A confirmação está bloqueada.`,
      verification.allVerified === true ? 'success' : 'error'
    ),
  ];
  if (Array.isArray(verification.mismatches) && verification.mismatches.length > 0) {
    const mismatchList = el('ul', { className: 'executor-list executor-list--blockers' });
    for (const mismatch of verification.mismatches) {
      mismatchList.appendChild(el('li', {
        text: `${mismatch.table || ''} ${mismatch.id || ''}.${mismatch.field || ''}: esperado ${formatValue(mismatch.expected)}, encontrado ${formatValue(mismatch.actual)}`,
      }));
    }
    verificationChildren.push(mismatchList);
  }
  root.appendChild(card('Verificação campo a campo', verificationChildren));

  const backupButton = backupDownloadButton(result.backup);
  const tabId = connection?.tabId ?? state.connection?.tabId ?? state.checkpoint?.connection?.tabId ?? null;
  const goToEduPage = actionButton('Ir para a aba do EduPage', 'default', () => {
    if (!Number.isInteger(tabId)) {
      state.error = 'A aba do EduPage não está mais disponível.';
      render();
      return;
    }
    void (async () => {
      try {
        await chrome.tabs.update(tabId, { active: true });
        if (chrome.windows?.update) {
          try {
            const tab = await chrome.tabs.get(tabId);
            if (Number.isInteger(tab?.windowId)) await chrome.windows.update(tab.windowId, { focused: true });
          } catch {
            // Ignore window focus failure.
          }
        }
      } catch (error) {
        state.error = error?.message || 'Não foi possível focar a aba do EduPage.';
        render();
      }
    })();
  }, 'go-to-edupage-btn');
  goToEduPage.disabled = !Number.isInteger(tabId);

  root.appendChild(card('Inspeção e salvamento manual no TT', [
    el('p', {
      text: 'Abra a aba do EduPage, confira visualmente o horário e clique em Salvar/Publicar manualmente no TT. Só depois marque a confirmação abaixo.',
    }),
    el('div', {
      className: 'executor-actions',
      children: [goToEduPage, backupButton].filter(Boolean),
    }),
  ]));

  const checkboxId = 'gate2-save-checkbox';
  const checkbox = el('input', { attrs: { type: 'checkbox', id: checkboxId } });
  const checkboxLabel = el('label', {
    className: 'executor-checkbox',
    attrs: { for: checkboxId },
    children: [
      checkbox,
      el('span', { text: 'Conferi o log de alterações e salvei/publiquei o horário no EduPage' }),
    ],
  });

  const confirmButton = actionButton('Confirmar execução e notificar TrocaAula', 'primary', () => {
    if (!checkbox.checked || verification.allVerified !== true || state.busy) return;
    void confirmExecution(false);
  }, 'confirm-execution-btn');
  confirmButton.disabled = !(checkbox.checked && verification.allVerified === true && state.busy === false);
  checkbox.addEventListener('change', () => {
    confirmButton.disabled = !(checkbox.checked && verification.allVerified === true && state.busy === false);
  });

  const confirmChildren = [checkboxLabel];
  if (state.busy) {
    confirmChildren.push(statusBox(state.statusMessage || 'Enviando confirmação…'));
  }
  if (state.completionError || state.finalReceipt) {
    const error = state.completionError;
    const retryBox = el('div', { className: 'executor-retry-box' });
    retryBox.appendChild(statusBox(
      error
        ? `A confirmação não foi concluída (${error.status || error.code || 'erro'}): ${error.message || error}`
        : 'A confirmação anterior ainda está pendente. Reconecte à aba /admin e reenvie o mesmo recibo sem reexecutar no TT.',
      'error'
    ));
    if (state.finalReceipt) {
      const retryButton = actionButton('Reconectar e reenviar confirmação', 'primary', () => {
        if (state.busy) return;
        void confirmExecution(true);
      }, 'retry-confirm-btn');
      retryButton.disabled = state.busy;
      retryBox.appendChild(el('div', { className: 'executor-actions', children: [retryButton] }));
    }
    confirmChildren.push(retryBox);
  }
  confirmChildren.push(el('div', { className: 'executor-actions', children: [confirmButton] }));

  root.appendChild(card('Confirmação obrigatória (Portão 2)', confirmChildren));
}

function renderCompleted() {
  const result = state.completionResult || {};
  createViewShell('Execução confirmada no TrocaAula', `Proposta #${proposalId}`);
  root.appendChild(statusBox('Execução registrada como concluída no TT e TrocaAula notificado.', 'success'));
  if (result.emailStatus === 'failed') {
    root.appendChild(statusBox(
      'A execução foi concluída, mas o e-mail de resumo ao administrador falhou (ADMIN_EMAIL_SEND_FAILED). Use o botão "Reenviar e-mail de resumo" no /admin para tentar novamente.',
      'warning'
    ));
  } else if (result.emailStatus === 'sent') {
    root.appendChild(statusBox('E-mail de resumo ao administrador enviado.', 'success'));
  }
  root.appendChild(card('Detalhes', [
    el('div', {
      className: 'executor-meta-grid',
      children: [
        metaItem('Proposta', proposalId),
        metaItem('Tentativa de execução', state.executionId || '—'),
        metaItem('Status do e-mail de resumo', result.emailStatus || '—'),
        metaItem('Repetição idempotente', result.replayed === true ? 'sim' : 'não'),
      ],
    }),
  ]));
}

function renderFailed() {
  const result = state.result || {};
  const failure = state.lastFailure || {};
  createViewShell('Execução falhou no EduPage', `Proposta #${proposalId}`);
  root.appendChild(statusBox(
    'A execução foi interrompida. Nenhum e-mail de resumo foi enviado ao administrador.',
    'error'
  ));
  if (state.error) root.appendChild(statusBox(state.error, 'error'));
  root.appendChild(card('Detalhes da falha', [
    el('div', {
      className: 'executor-meta-grid',
      children: [
        metaItem('Etapa', failure.stage || result.stage || '—'),
        metaItem('Código do erro', failure.errorCode || result.errorCode || '—'),
        metaItem('Resumo', failure.errorSummary || result.errorSummary || '—'),
        metaItem('Escrita parcial no TT', (failure.partialWriteOccurred ?? result.partialWriteOccurred) === true ? 'sim' : 'não'),
      ],
    }),
    el('h3', { text: 'Eventos da execução' }),
    renderLogList(result.log || []),
    el('div', {
      className: 'executor-actions',
      children: [backupDownloadButton(result.backup)].filter(Boolean),
    }),
  ]));
}

/**
 * Registers tab lifecycle listeners used to invalidate stale EduPage connections.
 *
 * @returns {void}
 */
function registerTabListeners() {
  if (chrome?.tabs?.onRemoved?.addListener) {
    chrome.tabs.onRemoved.addListener((tabId) => {
      if (state.connection?.tabId === tabId) {
        invalidateConnection('A aba do EduPage foi fechada. Conecte novamente para revisar a proposta.');
      }
    });
  }
  if (chrome?.tabs?.onUpdated?.addListener) {
    chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
      if (state.connection?.tabId !== tabId) return;
      const urlChanged = Boolean(changeInfo?.url && !sameEditorDocument(changeInfo.url, state.connection.url));
      if (changeInfo?.status === 'loading' || urlChanged) {
        invalidateConnection('O documento do EduPage mudou ou foi recarregado. Conecte novamente para revisar a proposta.');
      }
    });
  }
}

/**
 * Initializes the executor page: restores a verified-write checkpoint to Gate 2
 * before doing any new network/EduPage operation, otherwise loads proposal/tabs.
 *
 * @returns {Promise<void>} Resolves after initial render.
 */
async function init() {
  registerTabListeners();
  render();
  if (!proposalId) {
    state.stage = 'error';
    state.error = 'proposalId ausente na URL do executor. Abra o executor pelo botão no /admin.';
    render();
    return;
  }
  const checkpoint = await readCheckpoint();
  if (restoreCheckpoint(checkpoint)) {
    render();
    return;
  }
  await loadProposalFlow();
}

window.addEventListener('beforeunload', () => {
  stopHeartbeat();
});

void init();
