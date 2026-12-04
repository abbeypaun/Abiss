// Tiny in-memory TTL cache used to avoid repeat upstream calls.
const store = new Map();

function get(key) {
  return getRecord(key)?.value;
}

function getRecord(key) {
  const hit = store.get(key);
  if (!hit) return undefined;
  if (Date.now() > hit.expires) {
    store.delete(key);
    return undefined;
  }
  return { value: hit.value, storedAt: hit.storedAt, expires: hit.expires };
}

function set(key, value, ttlMs) {
  const storedAt = Date.now();
  store.set(key, { value, storedAt, expires: storedAt + ttlMs });
  return value;
}

module.exports = { get, getRecord, set };
