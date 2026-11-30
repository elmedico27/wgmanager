import { api, MOCK } from './api.js';
import { errorText } from './format.js';
import { notify } from './store.svelte.js';

/** Fetch a client's .conf and trigger a browser download. Returns true on success. */
export async function downloadConfig(name) {
  // Fetched first, so a failure shows as a notice instead of navigating away.
  const r = await api.download(name);
  if (!r.ok) {
    notify(`Could not download ${name}.conf. ${errorText(r.error)}`);
    return false;
  }
  const url = URL.createObjectURL(r.blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${name}.conf`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
  if (MOCK) notify('Download started. Some preview viewers block downloads; the real app sends the file from the server.');
  return true;
}
