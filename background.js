// 단축키로 ON/OFF 토글 → storage 변경을 모든 탭의 content.js가 받아서 반영
chrome.commands.onCommand.addListener(async (command) => {
  if (command !== 'toggle-mask') return;
  const { enabled = false } = await chrome.storage.local.get('enabled');
  await chrome.storage.local.set({ enabled: !enabled });
});

function updateBadge(enabled) {
  chrome.action.setBadgeText({ text: enabled ? 'ON' : '' });
  chrome.action.setBadgeBackgroundColor({ color: '#217346' });
}

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes.enabled) updateBadge(changes.enabled.newValue);
});

chrome.runtime.onStartup.addListener(async () => {
  const { enabled = false } = await chrome.storage.local.get('enabled');
  updateBadge(enabled);
});
