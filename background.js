// 단축키로 ON/OFF 토글 → storage 변경을 모든 탭의 content.js가 받아서 반영
// content.js 의 페이지 단축키와 같은 키가 동시에 들어와도 한 번만 바뀌도록 0.5초 안 중복은 무시
chrome.commands.onCommand.addListener(async (command) => {
  if (command !== 'toggle-mask') return;
  const { enabled = false, toggledAt = 0 } = await chrome.storage.local.get(['enabled', 'toggledAt']);
  if (Date.now() - toggledAt < 500) return;
  await chrome.storage.local.set({ enabled: !enabled, toggledAt: Date.now() });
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
