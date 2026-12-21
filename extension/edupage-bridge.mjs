const editorPath = '/timetable/online.php';
const fetchTables = new Set([
  'globals', 'subjects', 'teachers', 'classes', 'groups', 'divisions', 'classrooms',
  'lessons', 'cards', 'periods', 'daysdefs', 'weeksdefs', 'termsdefs', 'cardrelationships'
]);
const writableTables = {
  add: new Set(['subjects', 'classrooms', 'lessons']),
  update: new Set(['subjects', 'teachers', 'classrooms', 'lessons', 'cards', 'cardrelationships']),
  remove: new Set(['subjects', 'classrooms', 'lessons'])
};
const staleEditor = 'O editor foi fechado ou mudou de documento. Conecte o painel novamente.';

/** Normalize an editor URL without a fragment, which does not change the timetable. */
function editorUrl(value) {
  if (typeof value !== 'string') return null;
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.port || url.username || url.password ||
        !url.hostname.endsWith('.edupage.org') || url.pathname !== editorPath) return null;
    url.hash = '';
    return url.href;
  } catch {
    return null;
  }
}

/** Whether Chrome may connect this tab to the EduPage editor. */
export function isEduPageEditor(url) {
  return editorUrl(url) !== null;
}

/**
 * Check the descriptor against the tables and operation shapes the panel uses.
 * Exported so test simulators reject exactly what the extension rejects.
 * @param {object} desc request descriptor sent to the editor
 * @throws {Error} when the operation is outside the panel's scope
 */
export function validateDescriptor(desc) {
  if (typeof desc?.op !== 'string') {
    throw new Error('Operação fora do escopo do painel do EduPage.');
  }
  if (desc.op === 'fetch') {
    const validFields = (request) => request && typeof request === 'object' && !Array.isArray(request) &&
      Object.entries(request).every(([table, fields]) => fetchTables.has(table) &&
        Array.isArray(fields) && fields.every((field) => typeof field === 'string'));
    if (validFields(desc.needed_part) && validFields(desc.needed_combos)) return;
  } else if (Object.hasOwn(writableTables, desc.op) && writableTables[desc.op].has(desc.data?.table)) {
    const entries = desc.op === 'remove' ? desc.data.ids : desc.data.rows;
    const validEntry = desc.op === 'remove'
      ? (id) => (typeof id === 'string' && id.length > 0) || Number.isSafeInteger(id)
      : (row) => row && typeof row === 'object' && !Array.isArray(row);
    if (Array.isArray(entries) && entries.length && entries.every(validEntry)) return;
  }
  throw new Error('Operação fora do escopo do painel do EduPage.');
}

/**
 * Execute entirely within the editor's main frame. Chrome serializes this function,
 * so its inputs and all helpers must be self-contained.
 * @param {string} expectedUrl canonical URL seen by the extension
 * @param {string|null} expectedTtgpid document ID bound to the panel
 * @param {object|null} desc authorized request, or null to identify the session
 */
async function inEditor(expectedUrl, expectedTtgpid, desc) {
  const current = new URL(window.location.href);
  current.hash = '';
  const changed = 'O editor foi fechado ou mudou de documento. Conecte o painel novamente.';
  if (current.href !== expectedUrl) return { error: changed };

  const ttgpid = String(current.searchParams.get('ttgpid') ||
    window.EduPage?.ttgpid || window.EduPage?.documentId || '');
  if (!/^\d+$/.test(ttgpid) || !Number.isSafeInteger(Number(ttgpid)) || Number(ttgpid) === 0) {
    return { error: 'Abra um horário no editor do EduPage.' };
  }
  if (expectedTtgpid !== null && ttgpid !== expectedTtgpid) return { error: changed };

  // Keep the same lookup order as the standalone panel. The hash stays in the page.
  const isHash = (value) => typeof value === 'string' && /^[a-f0-9]{6,32}$/i.test(value.trim());
  let hash;
  for (const namespace of [window.EduPage, window.edupage, window.ASC, window.asc, window.ttdoc, window.g_data, window._tt]) {
    if (!namespace || typeof namespace !== 'object') continue;
    hash = ['gsh', 'gsechash', '__gsh', 'gshash'].map((key) => namespace[key]).find(isHash);
    if (hash) break;
  }
  if (!hash) {
    for (const script of document.scripts) {
      hash = (script.textContent || '').match(/(?:__)?gsh["']?\s*[:=]\s*["']([a-f0-9]{6,32})["']/i)?.[1];
      if (hash) break;
    }
  }
  if (!hash) {
    try {
      const stored = sessionStorage.getItem('edupage_gsh');
      if (isHash(stored)) hash = stored;
    } catch {
      // Some page policies block session storage.
    }
  }
  if (!hash) return { error: 'Sessão do EduPage indisponível. Entre novamente no editor e reconecte o painel.' };
  if (desc === null) return { ttgpid };

  let timeoutId = null;
  const controller = new AbortController();
  try {
    const endpoint = new URL('/timetable/app/server/ttdoc.js?__func=ttuidocDBIAccessor', current.origin);
    timeoutId = setTimeout(() => controller.abort(), 20000);
    const response = await window.fetch(endpoint.href, {
      method: 'POST',
      credentials: 'same-origin',
      redirect: 'error',
      headers: { 'Content-Type': 'application/json; charset=UTF-8' },
      body: JSON.stringify({ __args: [null, Number(ttgpid), desc], __gsh: hash.trim() }),
      signal: controller.signal
    });
    if (!response.ok) return { error: 'EduPage respondeu com HTTP ' + response.status + '.' };
    const json = await response.json();
    return { json };
  } catch (error) {
    if (error?.name === 'AbortError') {
      return { error: 'Tempo esgotado (20 s) aguardando resposta do EduPage. Confira a sessão e o horário antes de tentar novamente.' };
    }
    return { error: 'Falha na comunicação com o EduPage. Confira a sessão e o horário antes de tentar novamente.' };
  } finally {
    if (timeoutId !== null) clearTimeout(timeoutId);
  }
}

/** Run a single injection and report only operator-facing errors. */
async function inject(target, args) {
  let results;
  try {
    results = await chrome.scripting.executeScript({ target, world: 'MAIN', func: inEditor, args });
  } catch {
    throw new Error(staleEditor);
  }
  const frame = results?.[0];
  if (results?.length !== 1 || frame?.frameId !== 0 || !frame?.documentId || !frame.result) {
    throw new Error(staleEditor);
  }
  if (frame.result.error) throw new Error(frame.result.error);
  return frame;
}

/** Bind to the current top-level editor document, returning no session credentials. */
export async function connectEduPage(tab) {
  const url = editorUrl(tab?.url);
  if (!url || !Number.isInteger(tab?.id) || tab.id < 0) {
    throw new Error('Abra o editor de horários do EduPage nesta janela.');
  }
  const frame = await inject({ tabId: tab.id, frameIds: [0] }, [url, null, null]);
  return { tabId: tab.id, url, ttgpid: frame.result.ttgpid, documentId: frame.documentId };
}

/** Send the panel's request only to the document that was selected when it connected. */
export async function sendEduPage(connection, desc) {
  validateDescriptor(desc);
  const { tabId, url, ttgpid, documentId } = connection || {};
  if (!isEduPageEditor(url) || typeof documentId !== 'string' || !documentId ||
      typeof ttgpid !== 'string' || !/^\d+$/.test(ttgpid) || !Number.isInteger(tabId) || tabId < 0) {
    throw new Error(staleEditor);
  }
  const frame = await inject({ tabId, documentIds: [documentId] }, [url, ttgpid, desc]);
  if (frame.documentId !== documentId) throw new Error(staleEditor);
  return frame.result.json;
}
