import { connectEduPage, isEduPageEditor, sendEduPage } from './edupage-bridge.mjs';

const pageStatus = document.querySelector('#connection-status');
const message = document.querySelector('#connection-message');
const connectButton = document.querySelector('#connect');
const inactiveMessage = 'Abra o editor de horários do EduPage na aba ativa.';
let browserWindow;
let connection;
let panelLoad;
let invalidated = false;
let revision = 0;

/** Find the active tab in the Chrome window that owns this side panel. */
async function activeTab() {
  const [tab] = await chrome.tabs.query({ active: true, windowId: browserWindow });
  return tab;
}

/** Compare the target URL without treating a fragment change as a new timetable. */
function sameEditor(url) {
  if (!isEduPageEditor(url)) return false;
  const active = new URL(url);
  const bound = new URL(connection.url);
  return active.origin === bound.origin && active.pathname === bound.pathname && active.search === bound.search;
}

/** Hide inactive timetable data and keep its in-memory preview until the operator reconnects. */
function showStatus(text, canConnect = false) {
  const host = document.getElementById('edu-tools-host');
  if (host) host.hidden = true;
  message.textContent = text;
  connectButton.hidden = !canConnect;
  pageStatus.hidden = false;
}

/** Route every read or write only to the originally connected, active document. */
async function send(desc) {
  const tab = await activeTab();
  if (invalidated || tab?.id !== connection.tabId || !sameEditor(tab.url)) {
    throw new Error('O horário alvo não está ativo. Volte à aba original ou conecte o painel novamente.');
  }
  return sendEduPage(connection, desc);
}

/** Connect once per panel lifetime, or resume the original preview when its tab is active again. */
async function updatePanel() {
  const current = ++revision;
  try {
    const tab = await activeTab();
    if (current !== revision) return;
    if (!isEduPageEditor(tab?.url)) return showStatus(inactiveMessage);

    if (!connection && tab.status !== 'loading') {
      const target = await connectEduPage(tab);
      if (current !== revision) return;
      connection = target;
      window.__eduToolsSidePanel = { ttgpid: target.ttgpid, origin: new URL(target.url).origin, send };
      panelLoad = import('../src/edupage-tools.browser.js');
    }

    if (!connection) return showStatus('Aguardando o editor de horários…');
    if (invalidated || tab.id !== connection.tabId || !sameEditor(tab.url)) {
      return showStatus('O painel está ligado a outro documento. Conecte a esta aba para abrir uma nova sessão ou volte à aba original.', true);
    }

    await panelLoad;
    if (current !== revision) return;
    const host = document.getElementById('edu-tools-host');
    if (!host) throw new Error('O painel não foi inicializado.');
    host.hidden = false;
    pageStatus.hidden = true;
  } catch (error) {
    if (current === revision) showStatus(error.message, true);
  }
}

connectButton.addEventListener('click', () => {
  if (window.__eduTools?.state.busy) {
    message.textContent = 'Aguarde o término da operação antes de trocar de documento.';
    return;
  }
  location.reload();
});

try {
  browserWindow = (await chrome.windows.getCurrent()).id;
  if (!Number.isInteger(browserWindow) || browserWindow < 0) {
    throw new Error('O Chrome não informou a janela deste painel.');
  }
  chrome.tabs.onActivated.addListener((event) => {
    if (event.windowId === browserWindow) void updatePanel();
  });
  chrome.tabs.onUpdated.addListener((tabId, change, tab) => {
    if (tab.windowId !== browserWindow || (!change.url && !change.status)) return;
    if (connection?.tabId === tabId && (change.status === 'loading' || (change.url && !sameEditor(change.url)))) {
      invalidated = true;
    }
    if (tab.active) void updatePanel();
  });
  await updatePanel();
} catch (error) {
  showStatus(error.message, true);
}
