<script>
  // "Disable on a date": a checkbox that shows a date field and presets (lib/expiry.js).
  // Used by the client panel (ExpiryEditor) and the Add client dialog.
  import { PRESETS, presetDate, ymd } from '../lib/expiry.js';

  let { on = $bindable(false), date = $bindable(''), disabled = false, id, ontoggle } = $props();
  let today = $derived(ymd(new Date()));

  function toggled() {
    if (on && !date) date = presetDate('week');
    ontoggle?.(on);
  }
</script>

<div class="flex flex-col gap-3">
  <label class="flex w-fit items-center gap-2 text-sm">
    <input type="checkbox" class="size-4 accent-[var(--accent)]" bind:checked={on} onchange={toggled} {disabled} />
    Disable on a date
  </label>
  {#if on}
    <div class="flex flex-wrap items-center gap-2">
      <input id="{id}-date" type="date" class="field h-9! w-auto! tabular text-sm" min={today} bind:value={date} {disabled} aria-label="Disable at the end of" />
      {#each PRESETS as p (p.id)}
        {@const d = presetDate(p.id)}
        <button
          type="button"
          class="rounded-full border px-2.5 py-1 text-xs disabled:opacity-45 {date === d ? 'border-accent text-accent' : 'border-edge text-ink-2 hover:border-ink-3 hover:text-ink'}"
          aria-pressed={date === d}
          onclick={() => (date = d)}
          {disabled}>{p.label}</button
        >
      {/each}
    </div>
  {/if}
</div>
