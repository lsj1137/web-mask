const enabledBox = document.getElementById('enabled');
const readerBox = document.getElementById('reader');
const themeRadios = document.querySelectorAll('input[name="theme"]');

chrome.storage.local.get({ enabled: false, theme: 'excel', reader: true }, ({ enabled, theme, reader }) => {
  enabledBox.checked = enabled;
  readerBox.checked = reader;
  themeRadios.forEach((radio) => { radio.checked = radio.value === theme; });
});

enabledBox.addEventListener('change', () => {
  chrome.storage.local.set({ enabled: enabledBox.checked });
});

readerBox.addEventListener('change', () => {
  chrome.storage.local.set({ reader: readerBox.checked });
});

themeRadios.forEach((radio) => {
  radio.addEventListener('change', () => {
    if (radio.checked) chrome.storage.local.set({ theme: radio.value });
  });
});
