import { emptyFilters, readFilters, type Filters } from './pick-facets.ts';

// Both the page and its dedicated scoring worker can access IndexedDB.
function openPreferences(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('pustak-pick-preferences', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('preferences');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export async function savedFilters(): Promise<Filters> {
  try {
    const db = await openPreferences();
    try {
      return await new Promise<Filters>((resolve, reject) => {
        const request = db.transaction('preferences').objectStore('preferences').get('filters');
        request.onsuccess = () => resolve(readFilters(request.result));
        request.onerror = () => reject(request.error);
      });
    } finally { db.close(); }
  } catch { return emptyFilters(); }
}

export async function saveFilters(filters: Filters | null) {
  const db = await openPreferences();
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = db.transaction('preferences', 'readwrite');
      transaction.oncomplete = () => resolve();
      transaction.onabort = () => reject(transaction.error);
      const store = transaction.objectStore('preferences');
      if (filters) store.put(filters, 'filters');
      else store.delete('filters');
    });
  } finally { db.close(); }
}
