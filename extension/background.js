/** Let Chrome open the native side panel when the toolbar action is clicked. */
async function enableSidePanelAction() {
  try {
    await chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
  } catch (error) {
    console.error('EduPage Automator:', error.message);
  }
}

chrome.runtime.onInstalled.addListener(enableSidePanelAction);
chrome.runtime.onStartup.addListener(enableSidePanelAction);

/** Validate and normalize a proposal id received from a trusted extension sender. */
function normalizeProposalId(value) {
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  const text = String(value).trim();
  return text.length > 0 ? text : null;
}

/** Check whether a tab URL points to the dedicated executor page for a proposal. */
function isExecutorTabForProposal(tabUrl, proposalId, executorBaseUrl) {
  if (typeof tabUrl !== 'string' || !tabUrl) return false;
  try {
    const candidate = new URL(tabUrl);
    const base = new URL(executorBaseUrl);
    if (candidate.protocol !== 'chrome-extension:' || candidate.hostname !== base.hostname) return false;
    if (candidate.pathname !== base.pathname) return false;
    return candidate.searchParams.get('proposalId') === String(proposalId);
  } catch {
    return false;
  }
}

/** Focus the existing executor tab for a proposal or create a dedicated tab with context params. */
async function handleOpenExecutor(message, sender) {
  if (!sender || sender.id !== chrome.runtime.id) {
    return { ok: false, error: 'Remetente não autorizado.' };
  }

  const proposalId = normalizeProposalId(message?.proposalId);
  if (!proposalId) {
    return { ok: false, error: 'proposalId é obrigatório.' };
  }

  const executorBaseUrl = chrome.runtime.getURL('extension/executor.html');
  const tabs = await chrome.tabs.query({});
  const existing = Array.isArray(tabs)
    ? tabs.find((tab) => isExecutorTabForProposal(tab?.url, proposalId, executorBaseUrl))
    : null;

  if (existing && Number.isInteger(existing.id)) {
    await chrome.tabs.update(existing.id, { active: true });
    if (Number.isInteger(existing.windowId) && chrome.windows?.update) {
      try {
        await chrome.windows.update(existing.windowId, { focused: true });
      } catch {
        // Focusing the tab is enough when the window cannot be focused.
      }
    }
    return { ok: true, focused: true, tabId: existing.id };
  }

  const adminTabId = sender.tab?.id ?? '';
  const url = chrome.runtime.getURL(
    'extension/executor.html?proposalId=' + encodeURIComponent(proposalId)
    + '&adminTabId=' + encodeURIComponent(String(adminTabId))
  );
  const created = await chrome.tabs.create({ url });
  return { ok: true, created: true, tabId: created?.id ?? null };
}

if (chrome?.runtime?.onMessage?.addListener) {
  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (!message || message.type !== 'OPEN_EXECUTOR') return false;
    handleOpenExecutor(message, sender)
      .then((result) => {
        if (typeof sendResponse === 'function') sendResponse(result);
      })
      .catch((error) => {
        if (typeof sendResponse === 'function') {
          sendResponse({ ok: false, error: error?.message || 'Falha ao abrir a aba do executor.' });
        }
      });
    return true;
  });
}
