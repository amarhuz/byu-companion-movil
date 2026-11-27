// Envoltorio mínimo sobre chrome.storage.local. Todo el estado de la extensión vive aquí.

export const storage = {
  get: (keys) => chrome.storage.local.get(keys),
  set: (obj) => chrome.storage.local.set(obj),
  remove: (keys) => chrome.storage.local.remove(keys),
  onChanged(fn) {
    const handler = (changes, area) => {
      if (area === 'local') fn(changes);
    };
    chrome.storage.onChanged.addListener(handler);
    return () => chrome.storage.onChanged.removeListener(handler);
  }
};
