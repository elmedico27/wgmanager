<script>
  // The client panel's Expiry section (expiring-clients.md). Saving needs the host
  // (the server checks the client in a fresh list); unticking removes a saved expiry.
  import { untrack } from 'svelte';
  import ExpiryPicker from './ExpiryPicker.svelte';
  import { app, saveExpiry, notify } from '../lib/store.svelte.js';
  import { dateLabel, expiryState, parseYmd, ymd } from '../lib/expiry.js';
  import { expiryError } from '../lib/format.js';

  let { publicKey, name } = $props();
  let saved = $derived(app.expiries[publicKey] ?? null);
  // The panel is remounted per client (keyed by public key), so these start from what
  // is saved now, read once on purpose.
  const initial = untrack(() => app.expiries[publicKey]?.date ?? null);
  let on = $state(initial !== null);
  let date = $state(initial ?? '');
  let busy = $state(false);
  let error = $state(null);

  // The timer fired, or another browser changed it: follow, unless the fields hold an edit.
  let base = initial; // the saved date the fields last matched
  $effect(() => {
    const s = saved?.date ?? null;
    if (s === base) return;
    const editing = untrack(() => (on ? date : null) !== base);
    base = s;
    if (!editing) {
      on = !!s;
      date = s ?? '';
    }
  });

  let dirty = $derived(on && date !== (saved?.date ?? ''));
  let valid = $derived(!!parseYmd(date) && date >= ymd(new Date()));
  let st = $derived(saved ? expiryState(saved, app.now * 1000) : null);

  async function save() {
    busy = true;
    error = null;
    const r = await saveExpiry(publicKey, date);
    busy = false;
    if (r.ok) notify(`${name} will be disabled at the end of ${dateLabel(date)}`);
    else error = expiryError(r.error);
  }

  async function toggled(nowOn) {
    error = null;
    if (nowOn || !saved) return;
    busy = true;
    const r = await saveExpiry(publicKey, null);
    busy = false;
    if (r.ok) notify(`Expiry removed from ${name}`);
    else {
      on = true;
      error = expiryError(r.error);
    }
  }
</script>

<section class="flex flex-col gap-3">
  <h3 class="text-sm font-semibold">Expiry</h3>
  <ExpiryPicker bind:on bind:date id="expiry-{name}" disabled={busy || !!app.hostError} ontoggle={toggled} />
  {#if on}
    <div class="flex items-center justify-between gap-3">
      <button class="btn btn-ghost" onclick={save} disabled={!dirty || !valid || busy || !!app.hostError}>Save<span class="sr-only"> expiry</span></button>
      {#if st && !dirty}
        <span class="text-right text-xs {st.overdue ? 'text-warn-text' : 'text-ink-2'}">
          {st.overdue ? 'Overdue: disabled as soon as the server answers' : `Disabled at the end of ${dateLabel(saved.date)}`}
        </span>
      {/if}
    </div>
  {/if}
  {#if error}<p class="text-sm text-off">{error}</p>{/if}
</section>
