<script>
  import { copyText, COPY_FAILED } from '../lib/clipboard.js';
  import { fly, fade } from 'svelte/transition';
  import { cubicOut } from 'svelte/easing';
  import Icon from './Icon.svelte';
  import StatusMark from './StatusMark.svelte';
  import SessionMeter from './SessionMeter.svelte';
  import ConfigView from './ConfigView.svelte';
  import NoteEditor from './NoteEditor.svelte';
  import ExpiryEditor from './ExpiryEditor.svelte';
  import { app, mutate, notify, isFlagged, leavePanel } from '../lib/store.svelte.js';
  import { tick } from 'svelte';
  import { bytes, status, clientState, STATE_LABEL, ago, handshakeTime, date, errorText, unmanageableReason, isSafeName } from '../lib/format.js';

  let client = $derived(app.list?.clients.find((c) => c.name === app.selected) ?? null);
  let name = $derived(app.selected);
  let up = $derived(app.list?.interface.up ?? true);
  // Unmanageable clients read the same as on their card.
  let st = $derived(!client ? null : client.manageable ? status(client, up) : { tone: 'warn', label: 'Managed outside wgmanager' });
  let state = $derived(client ? clientState(client, up, app.now) : null);
  // Connected and idle are said by the meter below; the header says them in words for the rest.
  let stateText = $derived(!client ? null : state === 'connected' || state === 'idle' || state === 'off' ? STATE_LABEL[state] : st.label);
  // Only changes when the key does, so the editor below is not re-run by every keystroke.
  let draftKey = $derived(app.noteDraft?.key ?? null);
  let readOnly = $derived(client ? !client.manageable : false);
  let pending = $derived(name ? app.pending[name] : null);
  let confirming = $state(null); // 'disable' | 'remove'
  let bodyEl = $state(null);

  // Asking "are you sure?" can put the question below the fold: scroll the panel to
  // the bottom so the whole question and its buttons are in view.
  async function ask(what) {
    confirming = what;
    await tick();
    const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    bodyEl?.scrollTo({ top: bodyEl.scrollHeight, behavior: still ? 'auto' : 'smooth' });
  }
  let lastError = $state(null);

  // reset per client
  $effect(() => {
    name;
    confirming = null;
    lastError = null;
    if (!name) app.openConfig = null;
  });

  // Focus moves into the panel when it opens and back to where it was when it closes.
  let closeButton = $state(null);
  let returnFocus = null;
  $effect(() => {
    if (name) {
      returnFocus ??= document.activeElement;
      tick().then(() => closeButton?.focus());
    } else if (returnFocus) {
      const el = returnFocus;
      returnFocus = null;
      if (el.isConnected) el.focus();
    }
  });

  function close() {
    leavePanel(() => {
      app.openConfig = null;
      app.selected = null;
    });
  }

  function onkey(e) {
    if (e.key !== 'Escape') return;
    if (app.discard) app.discard = null; // Escape on the question means "keep editing"
    else if (app.selected) close();
  }

  // Reloading or closing the tab with an unsaved note: the browser's own prompt.
  function onbeforeunload(e) {
    if (!app.noteDirty) return;
    e.preventDefault();
    e.returnValue = ''; // older browsers need this as well
  }

  function discardAndGo() {
    const step = app.discard;
    app.discard = null;
    app.noteDirty = false;
    app.noteDraft = null;
    step?.();
  }

  // The question takes focus; answering returns it to the note.
  let keepButton = $state(null);
  let noteFocus = null;
  $effect(() => {
    if (app.discard) {
      noteFocus = document.activeElement;
      tick().then(() => keepButton?.focus());
    } else if (noteFocus) {
      const el = noteFocus;
      noteFocus = null;
      if (el.isConnected) el.focus();
    }
  });

  async function run(action) {
    const target = name;
    confirming = null;
    lastError = null;
    const r = await mutate(action, target);
    if (r.ok) {
      if (action === 'remove') {
        notify(`Deleted ${target}`);
        // The note went with the client, so there is nothing to ask about.
        if (app.selected === target) app.selected = null;
      } else if (r.data.changed === false) {
        notify(`${target} was already ${action}d`);
      } else {
        notify(`${action === 'enable' ? 'Enabled' : 'Disabled'} ${target}`);
      }
    } else if (r.error.code !== 'backend_failed' && r.error.code !== 'timeout') {
      lastError = errorText(r.error);
    }
  }

  async function copyKey() {
    notify((await copyText(client.public_key)) ? 'Public key copied' : COPY_FAILED);
  }

  let canEnable = $derived(client && client.enabled === false && up);
  let canReEnable = $derived(client && client.enabled === true && !client.live && up);
  let isEnabled = $derived(client?.enabled === true);
</script>

<svelte:window onkeydown={onkey} {onbeforeunload} />

{#if name}
  <div class="fixed inset-0 z-40 bg-[var(--scrim)]" transition:fade={{ duration: 160 }} onclick={close} aria-hidden="true"></div>
  <div
    class="fixed inset-y-0 right-0 z-50 flex w-full flex-col bg-bg shadow-lift sm:w-[440px] sm:border-l sm:border-line"
    style="padding-top: env(safe-area-inset-top, 0px); padding-bottom: env(safe-area-inset-bottom, 0px); padding-right: env(safe-area-inset-right, 0px)"
    transition:fly={{ x: 460, duration: 260, easing: cubicOut }}
    role="dialog"
    aria-modal="true"
    aria-label="Client {name}"
  >
    <header class="flex items-start gap-3 border-b border-line px-5 pt-5 pb-4" inert={!!app.discard}>
      {#if state}<div class="pt-2"><StatusMark {state} label={stateText} quiet /></div>{/if}
      <div class="min-w-0 flex-1">
        <h2 class="truncate text-lg font-semibold">{name}</h2>
        <div class="text-sm text-ink-2">{stateText ?? 'No longer on the host'}</div>
      </div>
      <button bind:this={closeButton} class="grid size-9 place-items-center rounded-lg text-ink-2 hover:bg-sunken" onclick={close} aria-label="Close"><Icon name="x" /></button>
    </header>

    <div bind:this={bodyEl} class="flex flex-1 flex-col gap-6 overflow-y-auto px-5 py-5" inert={!!app.discard}>
      {#if !app.list}
        <p class="text-sm text-ink-3">Loading…</p>
      {:else if !client}
        <p class="text-sm text-ink-2">This client is not in the latest list from the host.</p>
        <!-- Keep an unsaved note on screen (and askable) instead of dropping it. -->
        {#if draftKey}{#key draftKey}<NoteEditor publicKey={draftKey} {name} />{/key}{/if}
      {:else}
        {#if readOnly}
          <!-- Read-only (owner, 2026-11-06): details and notes, no config, disabled actions. -->
          <div class="flex gap-2.5 rounded-lg border border-warn-line bg-warn-soft px-3 py-2.5 text-sm">
            <Icon name="lock" size={16} class="mt-0.5 shrink-0 text-warn" />
            <span>WG Manager can't manage this client. {unmanageableReason(client, isSafeName)}</span>
          </div>
        {:else if isFlagged(name)}
          <div class="rounded-lg border border-warn-line bg-warn-soft px-3 py-2.5 text-sm">
            The last change to this client may be incomplete. See the warning at the top of the page.
          </div>
        {/if}

        {#if client.live}
          <section class="rounded-xl border border-edge bg-surface p-4">
            <SessionMeter {client} now={app.now} />
            <dl class="tabular mt-4 grid grid-cols-2 gap-3 text-sm">
              <div>
                <dt class="text-xs text-ink-3">Downloaded</dt>
                <dd class="font-medium">{bytes(client.transfer_tx)}</dd>
              </div>
              <div>
                <dt class="text-xs text-ink-3">Uploaded</dt>
                <dd class="font-medium">{bytes(client.transfer_rx)}</dd>
              </div>
            </dl>
            <p class="mt-3 text-xs text-ink-3">Totals since the interface last started.</p>
          </section>
        {/if}

        {#if !readOnly}
          <section class="flex flex-col gap-3">
            <h3 class="text-sm font-semibold">Connect a device</h3>
            {#key name}<ConfigView {name} open={app.openConfig} />{/key}
          </section>
        {/if}

        <section class="flex flex-col gap-3">
          <h3 class="text-sm font-semibold">Details</h3>
          <dl class="flex flex-col divide-y divide-line rounded-xl border border-edge bg-surface text-sm">
            <div class="flex justify-between gap-4 px-4 py-2.5">
              <dt class="text-ink-2">Address</dt>
              <dd class="font-mono text-[13px]">{client.address}</dd>
            </div>
            <div class="flex justify-between gap-4 px-4 py-2.5">
              <dt class="text-ink-2">Last seen from</dt>
              <dd class="min-w-0 truncate font-mono text-[13px]">{client.endpoint ?? '—'}</dd>
            </div>
            <div class="flex justify-between gap-4 px-4 py-2.5">
              <dt class="text-ink-2">Last seen</dt>
              <dd class="tabular" title={handshakeTime(client.latest_handshake)}>{client.latest_handshake ? ago(client.latest_handshake, app.now) : client.live ? 'Not seen since the interface started' : '—'}</dd>
            </div>
            <div class="flex justify-between gap-4 px-4 py-2.5">
              <dt class="text-ink-2">Created</dt>
              <dd>{date(client.created_at)}</dd>
            </div>
            <div class="flex flex-col gap-1 px-4 py-2.5">
              <dt class="flex items-center justify-between text-ink-2">
                Public key
                <button class="link-btn" onclick={copyKey}>Copy</button>
              </dt>
              <dd class="font-mono text-[13px] break-all select-all">{client.public_key}</dd>
            </div>
          </dl>
        </section>

        {#key client.public_key}<NoteEditor publicKey={client.public_key} {name} />{/key}

        <!-- Only an enabled client can get an expiry; disabling ends it. -->
        {#if !readOnly && isEnabled}
          {#key client.public_key}<ExpiryEditor publicKey={client.public_key} {name} />{/key}
        {/if}

        <section class="flex flex-col gap-3">
          <h3 class="text-sm font-semibold">Manage</h3>

          {#if readOnly}
            <div class="flex flex-wrap gap-2">
              {#if isEnabled}
                <button class="btn btn-ghost" disabled><Icon name="power" size={16} /> Disable</button>
              {:else}
                <button class="btn btn-ghost" disabled><Icon name="power" size={16} /> Enable</button>
              {/if}
              <button class="btn btn-danger-ghost" disabled><Icon name="trash" size={16} /> Delete</button>
            </div>
          {:else if app.hostError && !pending}
            <p class="rounded-xl border border-edge bg-surface px-4 py-3 text-sm text-ink-2">
              Changes are paused until WG Manager can reach and trust the server again. See the message on the
              Clients page.
            </p>
          {:else if pending}
            <div class="flex items-center gap-3 rounded-xl border border-edge bg-surface px-4 py-3 text-sm">
              <span class="size-4 animate-spin rounded-full border-2 border-accent border-t-transparent"></span>
              <span>
                {pending === 'remove' ? 'Deleting' : pending === 'enable' ? 'Enabling' : 'Disabling'} {name}. This can take up to a minute.
              </span>
            </div>
          {:else if confirming === 'disable'}
            <div class="flex flex-col gap-3 rounded-xl border border-edge bg-surface p-4 text-sm">
              <p>Disable {name}? {client.endpoint && client.live ? 'Its current session ends right away. ' : ''}You can enable it again later; its keys and config are kept.</p>
              <div class="flex gap-2">
                <button class="btn btn-primary" onclick={() => run('disable')}>Disable</button>
                <button class="btn btn-ghost" onclick={() => (confirming = null)}>Cancel</button>
              </div>
            </div>
          {:else if confirming === 'remove'}
            <div class="flex flex-col gap-3 rounded-xl border border-off/40 bg-off-soft p-4 text-sm">
              <p>Delete {name}? This removes its keys and config from the server. Any device using it stops connecting, and the config cannot be downloaded again.</p>
              <div class="flex gap-2">
                <button class="btn btn-danger" onclick={() => run('remove')}>Delete {name}</button>
                <button class="btn btn-ghost" onclick={() => (confirming = null)}>Cancel</button>
              </div>
            </div>
          {:else}
            <div class="flex flex-wrap gap-2">
              {#if isEnabled}
                <button class="btn btn-ghost" onclick={() => ask('disable')}><Icon name="power" size={16} /> Disable</button>
                {#if canReEnable}
                  <button class="btn btn-ghost" onclick={() => run('enable')} title="Runs pivpn on again, which reloads WireGuard"><Icon name="refresh" size={16} /> Enable again</button>
                {/if}
              {:else}
                <button class="btn btn-ghost" disabled={!canEnable} onclick={() => run('enable')}><Icon name="power" size={16} /> Enable</button>
              {/if}
              <button class="btn btn-danger-ghost" onclick={() => ask('remove')}><Icon name="trash" size={16} /> Delete</button>
            </div>
            {#if !up && !isEnabled}
              <p class="text-xs text-ink-3">Enable is off while the interface is down.</p>
            {/if}
            {#if client.enabled === null}
              <p class="text-xs text-ink-3">The server config has no entry for this client, so there is nothing to enable or disable. Fix it with pivpn on the server.</p>
            {/if}
          {/if}

          {#if lastError}
            <p class="text-sm text-off">{lastError}</p>
          {/if}
        </section>
      {/if}
    </div>

    {#if app.discard}
      <div class="absolute inset-0 z-10 grid place-items-center bg-[var(--scrim)] p-5" transition:fade={{ duration: 120 }}>
        <div class="flex w-full max-w-sm flex-col gap-4 rounded-xl border border-line bg-bg p-5 shadow-lift" role="alertdialog" aria-modal="true" aria-labelledby="discard-title" aria-describedby="discard-text">
          <div class="flex flex-col gap-1">
            <h3 id="discard-title" class="font-semibold">Discard unsaved note?</h3>
            <p id="discard-text" class="text-sm text-ink-2">Your changes to the note for {name} have not been saved.</p>
          </div>
          <div class="flex flex-wrap gap-2">
            <button class="btn btn-danger" onclick={discardAndGo}>Discard</button>
            <button bind:this={keepButton} class="btn btn-ghost" onclick={() => (app.discard = null)}>Keep editing</button>
          </div>
        </div>
      </div>
    {/if}
  </div>
{/if}
