<script>
  // Timer icon after a client's name while it has an expiry (lib/expiry.js):
  // grey, amber in the last few days and once overdue. Hover text and label say when.
  import Icon from './Icon.svelte';
  import { expiryState } from '../lib/expiry.js';

  let { expiry, nowMs } = $props();
  let st = $derived(expiryState(expiry, nowMs));
</script>

<span class="shrink-0 {st.soon ? 'text-warn' : 'text-ink-3'}" title={st.label} role="img" aria-label={st.label}><Icon name="timer" size={14} /></span>
