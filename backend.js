import { change, dayView, emptyTracker, localDay, progress, readBackup } from "./tracker.js";

export const browserStorage = true;
const databaseName = `daily-tracker:${new URL(".", import.meta.url).pathname}`;
let connection;

function openDatabase() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(databaseName, 1);
    request.onupgradeneeded = () => request.result.createObjectStore("snapshots");
    request.onerror = () => reject(new Error("Cannot open tracker data. Allow site storage and reopen the tracker.",
      { cause: request.error }));
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => {
        db.close();
        connection = undefined;
      };
      resolve(db);
    };
  });
}

function read(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function write(db, path, input, today) {
  const restored = path === "restore" ? readBackup(input, today) : null;
  return new Promise((resolve, reject) => {
    // Read, modify and back up in one transaction, including writes from other tabs.
    const transaction = db.transaction("snapshots", "readwrite");
    const store = transaction.objectStore("snapshots");
    transaction.oncomplete = () => resolve();
    transaction.onabort = () => reject(transaction.error?.name === "QuotaExceededError"
      ? new Error("Not enough browser storage. Export your data before freeing up space.")
      : transaction.error ?? new Error("The tracker could not save your changes."));
    const request = store.get("current");
    request.onsuccess = () => {
      try {
        const current = request.result ?? emptyTracker();
        if (restored) store.put(current, "before-restore");
        else change(current, path, input, today);
        store.put(restored ?? current, "current");
        store.put(restored ?? current, today);
        const days = store.getAllKeys(IDBKeyRange.bound("0001-01-01", "9999-12-31"));
        days.onsuccess = () => {
          for (const day of days.result.slice(0, -30)) store.delete(day);
        };
      } catch (error) {
        transaction.abort();
        reject(error);
      }
    };
  });
}

export async function api(path, input) {
  const db = await (connection ??= openDatabase());
  const today = localDay();
  if (input !== undefined) return write(db, path, input, today);

  const store = db.transaction("snapshots").objectStore("snapshots");
  if (path === "backups") {
    return (await read(store.getAllKeys())).filter(key => key !== "current").reverse();
  }
  if (path.startsWith("backups/")) {
    const copy = await read(store.get(path.slice("backups/".length)));
    if (!copy) throw new Error("This recovery copy is no longer available. Refresh the page.");
    return copy;
  }
  const data = await read(store.get("current")) ?? emptyTracker();
  const [resource, query] = path.split("?");
  const params = new URLSearchParams(query);
  if (resource === "export") return data;
  if (resource === "day") return dayView(data, params.get("day") ?? today, today);
  if (resource === "progress") return progress(data, params.get("period") ?? "30", today);
  throw new Error("Unknown tracker request.");
}
