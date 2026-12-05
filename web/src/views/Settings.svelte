<script>
  import { untrack } from 'svelte';
  import Icon from '../components/Icon.svelte';
  import InstallKey from '../components/InstallKey.svelte';
  import PasswordFields from '../components/PasswordFields.svelte';
  import { app, savePrefs, notify, connect, ssoLink, ssoUnlink } from '../lib/store.svelte.js';
  import { api, DEMO } from '../lib/api.js';
  import { passwordCode, PASSWORD_TOO_SHORT, PASSWORD_TOO_LONG, REPO_URL, DOCKER_HUB_URL, DOCS_URL, versionOlder, errorText } from '../lib/format.js';

  let current = $state('');
  let password = $state('');
  let confirm = $state('');
  let saving = $state(false);
  let pwError = $state(null);
  let canSave = $derived(current && passwordCode(password) === null && password === confirm && !saving);

  async function changePassword(e) {
    e.preventDefault();
    if (!canSave) return;
    saving = true;
    pwError = null;
    const r = await api.changePassword(current, password);
    saving = false;
    if (r.ok) {
      current = password = confirm = '';
      notify('Password changed. Other signed-in browsers were signed out.');
    } else {
      pwError = {
        bad_login: 'The current password is not right.',
        weak_password: PASSWORD_TOO_SHORT,
        password_too_long: PASSWORD_TOO_LONG,
        rate_limited: 'Too many failed attempts. Wait 15 minutes and try again.',
        network: 'The WG Manager server did not answer.',
      }[r.error.code] ?? 'Could not change the password.';
    }
  }

  let ssh = $derived(app.settings?.ssh);
  let ntfy = $derived(app.settings?.ntfy);
  let testingNtfy = $state(false);
  let ntfyResult = $state(null); // { ok: boolean, text: string } | null

  // Remembered in this browser for this NTFY_URL only; a different address shows the warning again.
  function dismissNtfyHttp() {
    app.ntfyHttpDismissed = ntfy.url;
    savePrefs();
  }

  async function sendTestNtfy() {
    testingNtfy = true;
    ntfyResult = null;
    const r = await api.testNtfy();
    testingNtfy = false;
    ntfyResult = r.ok
      ? { ok: true, text: 'Test notification sent.' }
      : { ok: false, text: `Error - ${r.error?.message || 'could not send the test notification'}.` };
  }

  // Server identity (pinned SSH host key)
  let hostKey = $state(null);
  let forgetting = $state(false);
  async function loadHostKey() {
    const r = await api.hostKey();
    if (r.ok) hostKey = r.data;
  }
  loadHostKey();
  async function forget() {
    await api.forgetHostKey();
    forgetting = false;
    await connect(); // leads to the confirm step
  }
  // Collapsible groups. Closed by default; a group the admin opens (or closes) is
  // remembered in this browser (app.settingsOpen, saved in 'wgm-ui'). A group opened
  // for them (a host problem, or a link from a banner) is not saved as their choice.
  let open = $state({ ...app.settingsOpen });
  const autoOpened = { auth: false, server: false, notifications: false };
  function autoOpen(g) {
    if (!open[g]) {
      open[g] = true;
      autoOpened[g] = true;
    }
  }
  function toggled(g, e) {
    const isOpen = e.currentTarget.open;
    open[g] = isOpen;
    if (isOpen && autoOpened[g]) return; // opened for them, not by them
    autoOpened[g] = false;
    if (app.settingsOpen[g] !== isOpen) {
      app.settingsOpen[g] = isOpen;
      savePrefs();
    }
  }
  if (app.settingsFocus) {
    autoOpen(app.settingsFocus);
    app.settingsFocus = null;
  }
  // Host problems whose fix or explanation is in the Server group open it.
  let serverProblem = $derived(['hostkey_changed', 'unreachable', 'timeout'].includes(app.hostError?.code));
  $effect(() => {
    if (serverProblem) untrack(() => autoOpen('server'));
  });

  // One-line status on each group header. tone: '' | 'warn' | 'off'
  // Single sign-on (settings.sso). Linking leaves for the provider and comes back
  // with ?sso=linked or ?sso=link_failed (app.ssoNotice, shown here).
  let sso = $derived(app.settings?.sso);
  let ssoBusy = $state(false);
  let ssoError = $state(null);
  let unlinking = $state(false);
  let ssoNotice = $derived(app.ssoNotice?.where === 'settings' ? app.ssoNotice : null);
  async function link() {
    ssoBusy = true;
    ssoError = null;
    const r = await ssoLink();
    if (!r.ok) {
      ssoBusy = false;
      ssoError = errorText(r.error);
    } else if (!r.data.url) ssoBusy = false; // mock: linked at once
  }
  async function unlink() {
    ssoBusy = true;
    ssoError = null;
    const r = await ssoUnlink();
    ssoBusy = false;
    unlinking = false;
    if (r.ok) notify('Account unlinked. Other signed-in browsers were signed out.');
    else ssoError = errorText(r.error);
  }
  const fmtDate = (iso) => new Date(iso).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
  // This browser's session (settings.session): when it ends at the latest, and why.
  let session = $derived(app.settings?.session);
  const fmtLimit = (ms) => (ms >= 48 * 3600000 ? `${Math.round(ms / 86400000)}-day` : `${Math.round((ms / 3600000) * 10) / 10} h`);
  function fmtEnd(ms) {
    const d = new Date(ms);
    const sameDay = d.toDateString() === new Date().toDateString();
    return d.toLocaleString(undefined, sameDay ? { hour: 'numeric', minute: '2-digit' } : { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  }
  let expiration = $derived(
    session
      ? `${fmtEnd(session.endsAt)} (${fmtLimit(session.limitMs)} limit${session.byProvider ? ' from the provider' : ''}), or after ${fmtLimit(session.idleMs)} without use`
      : null,
  );

  let authStatus = $derived(
    !sso?.enabled ? { tone: '', text: 'Password only' } : sso.linked ? { tone: '', text: 'Password · SSO linked' } : { tone: '', text: 'Password · SSO not linked' },
  );
  let helperOld = $derived(versionOlder(app.version?.helper_version, app.settings?.bundledHelper));
  let serverStatus = $derived.by(() => {
    const code = app.hostError?.code;
    if (code === 'hostkey_changed') return { tone: 'off', text: 'Server identity changed' };
    if (code === 'unreachable') return { tone: 'off', text: 'Cannot reach the server' };
    if (code === 'timeout') return { tone: 'off', text: 'Server not answering' };
    if (code) return { tone: 'off', text: 'The server has a problem' };
    if (helperOld) return { tone: 'warn', text: 'Helper update available' };
    return { tone: '', text: hostKey?.pinned ? 'Connected · identity confirmed' : 'Connected' };
  });
  let ntfyHttpWarn = $derived(!!ntfy?.enabled && !ntfy.secure && ntfy.auth?.type !== 'none' && app.ntfyHttpDismissed !== ntfy.url);
  let ntfyUpdateWarn = $derived(!!ntfy?.enabled && !!ntfy.on?.updates && !ntfy.updateCheck);
  let ntfyStatus = $derived.by(() => {
    if (!ntfy) return { tone: '', text: '' };
    if (!ntfy.enabled) return { tone: '', text: 'Off' };
    const n = (ntfyHttpWarn ? 1 : 0) + (ntfyUpdateWarn ? 1 : 0);
    return n ? { tone: 'warn', text: `On · ${n} warning${n > 1 ? 's' : ''}` } : { tone: '', text: 'On' };
  });

  const themes = [
    { id: 'system', label: 'Follow system', icon: 'auto' },
    { id: 'light', label: 'Light', icon: 'sun' },
    { id: 'dark', label: 'Dark', icon: 'moon' },
  ];
</script>

{#if DEMO}
  <p class="rounded-lg border border-edge bg-surface-2 px-3 py-2.5 text-sm text-ink-2">
    <span class="font-medium text-ink">Demo.</span> Not connected to a server. Your changes stay in this browser tab.
  </p>
{/if}

<header class="flex items-center justify-between gap-4">
  <h1 class="text-2xl font-semibold tracking-tight">Settings</h1>
  <div class="flex items-center gap-1">
    <a
      class="rounded-md p-1 text-ink-2 transition-colors hover:text-ink"
      href={REPO_URL}
      target="_blank"
      rel="noopener noreferrer"
      aria-label="View source on GitHub"
      title="View source on GitHub"
    >
      <!-- GitHub's Invertocat mark (official SVG supplied by the owner), filled with the text colour so it suits both themes -->
      <svg width="26" height="26" viewBox="0 0 98 96" aria-hidden="true"><path fill="currentColor" d="M41.4395 69.3848C28.8066 67.8535 19.9062 58.7617 19.9062 46.9902C19.9062 42.2051 21.6289 37.0371 24.5 33.5918C23.2559 30.4336 23.4473 23.7344 24.8828 20.959C28.7109 20.4805 33.8789 22.4902 36.9414 25.2656C40.5781 24.1172 44.4062 23.543 49.0957 23.543C53.7852 23.543 57.6133 24.1172 61.0586 25.1699C64.0254 22.4902 69.2891 20.4805 73.1172 20.959C74.457 23.543 74.6484 30.2422 73.4043 33.4961C76.4668 37.1328 78.0937 42.0137 78.0937 46.9902C78.0937 58.7617 69.1934 67.6621 56.3691 69.2891C59.623 71.3945 61.8242 75.9883 61.8242 81.252L61.8242 91.2051C61.8242 94.0762 64.2168 95.7031 67.0879 94.5547C84.4102 87.9512 98 70.6289 98 49.1914C98 22.1074 75.9883 6.69539e-07 48.9043 4.309e-07C21.8203 1.92261e-07 -1.9479e-07 22.1074 -4.3343e-07 49.1914C-6.20631e-07 70.4375 13.4941 88.0469 31.6777 94.6504C34.2617 95.6074 36.75 93.8848 36.75 91.3008L36.75 83.6445C35.4102 84.2188 33.6875 84.6016 32.1562 84.6016C25.8398 84.6016 22.1074 81.1563 19.4277 74.7441C18.375 72.1602 17.2266 70.6289 15.0254 70.3418C13.877 70.2461 13.4941 69.7676 13.4941 69.1934C13.4941 68.0449 15.4082 67.1836 17.3223 67.1836C20.0977 67.1836 22.4902 68.9063 24.9785 72.4473C26.8926 75.2227 28.9023 76.4668 31.2949 76.4668C33.6875 76.4668 35.2187 75.6055 37.4199 73.4043C39.0469 71.7773 40.291 70.3418 41.4395 69.3848Z" /></svg>
    </a>
    <a
      class="rounded-md p-1 text-ink-2 transition-colors hover:text-ink"
      href={DOCKER_HUB_URL}
      target="_blank"
      rel="noopener noreferrer"
      aria-label="View image on Docker Hub"
      title="View image on Docker Hub"
    >
      <!-- Docker's mark (official SVG supplied by the owner), filled with the text colour like the GitHub mark -->
      <svg width="32" height="26" viewBox="0 0 340 268" aria-hidden="true"><path fill="currentColor" d="M334,110.1c-8.3-5.6-30.2-8-46.1-3.7-.9-15.8-9-29.2-24-40.8l-5.5-3.7-3.7,5.6c-7.2,11-10.3,25.7-9.2,39,.8,8.2,3.7,17.4,9.2,24.1-20.7,12-39.8,9.3-124.3,9.3H0c-.4,19.1,2.7,55.8,26,85.6,2.6,3.3,5.4,6.5,8.5,9.6,19,19,47.6,32.9,90.5,33,65.4,0,121.4-35.3,155.5-120.8,11.2.2,40.8,2,55.3-26,.4-.5,3.7-7.4,3.7-7.4l-5.5-3.7h0ZM85.2,92.7h-36.7v36.7h36.7v-36.7ZM132.6,92.7h-36.7v36.7h36.7v-36.7ZM179.9,92.7h-36.7v36.7h36.7v-36.7ZM227.3,92.7h-36.7v36.7h36.7v-36.7ZM37.8,92.7H1.1v36.7h36.7v-36.7ZM85.2,46.3h-36.7v36.7h36.7v-36.7ZM132.6,46.3h-36.7v36.7h36.7v-36.7ZM179.9,46.3h-36.7v36.7h36.7v-36.7ZM179.9,0h-36.7v36.7h36.7V0Z" /></svg>
    </a>
  </div>
</header>

<section class="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 rounded-xl border border-edge bg-surface px-5 py-3.5">
  <h2 class="font-semibold">Appearance</h2>
  <div class="flex flex-wrap gap-2" role="radiogroup" aria-label="Theme">
    {#each themes as t}
      <button
        class="btn {app.theme === t.id ? 'btn-primary' : 'btn-ghost'}"
        role="radio"
        aria-checked={app.theme === t.id}
        onclick={() => { app.theme = t.id; savePrefs(); }}
      >
        <Icon name={t.icon} size={16} /> {t.label}
      </button>
    {/each}
  </div>
</section>

{#snippet groupHead(title, status)}
  <summary class="flex cursor-pointer list-none items-center gap-3 rounded-xl px-5 py-3.5 [&::-webkit-details-marker]:hidden">
    <Icon name="chevron" size={16} class="shrink-0 text-ink-3 transition-transform group-open:rotate-90 motion-reduce:transition-none" />
    <h2 class="font-semibold">{title}</h2>
    <span class="ml-auto flex min-w-0 items-center gap-1.5 text-sm text-ink-2">
      {#if status.tone === 'off'}
        <Icon name="alert" size={14} class="shrink-0 text-off" />
      {:else if status.tone === 'warn'}
        <Icon name="alert" size={14} class="shrink-0 text-warn" />
      {/if}
      <span class="truncate">{status.text}</span>
    </span>
  </summary>
{/snippet}

<details class="group rounded-xl border border-edge bg-surface" open={open.auth} ontoggle={(e) => toggled('auth', e)}>
  {@render groupHead('Authentication', authStatus)}
  <div class="flex flex-col divide-y divide-line border-t border-line">
    <section class="flex flex-col gap-4 p-5">
      <h3 class="font-medium">Admin password</h3>
    <form class="flex max-w-sm flex-col gap-4" onsubmit={changePassword}>
      <div class="flex flex-col gap-1.5">
        <label for="pw-current" class="text-sm font-medium">Current password</label>
        <input id="pw-current" type="password" class="field" bind:value={current} autocomplete="current-password" disabled={saving} />
      </div>
      <PasswordFields bind:password bind:confirm idPrefix="pw" disabled={saving} />
      {#if pwError}<p class="text-sm text-off" role="alert">{pwError}</p>{/if}
      <div><button class="btn btn-primary" disabled={!canSave}>{saving ? 'Saving…' : 'Change password'}</button></div>
    </form>
    </section>
    <section class="flex flex-col gap-4 p-5">
      <h3 class="font-medium">Single sign-on</h3>
      {#if ssoNotice}
        <p class="rounded-lg border px-3 py-2.5 text-sm {ssoNotice.tone === 'ok' ? 'border-live/40 bg-live-soft' : 'border-off/40 bg-off-soft'}" role="status">{ssoNotice.text}</p>
      {/if}
      {#if !sso?.enabled}
        <p class="text-sm text-ink-2">
          Off. To sign in through an OpenID Connect provider (such as Pocket ID, Authentik or Authelia), set the <code class="font-mono text-[13px]">OIDC_*</code> variables in <code class="font-mono text-[13px]">.env</code> and recreate the container. See <a class="text-accent underline" href="{DOCS_URL}/guide/single-sign-on" target="_blank" rel="noopener noreferrer">Single sign-on</a>.
        </p>
      {:else}
        <dl class="grid gap-x-4 gap-y-1 text-sm sm:grid-cols-[auto_1fr]">
          <dt class="text-ink-3">Provider</dt><dd class="font-mono text-[13px] break-all">{sso.issuer}</dd>
          <dt class="text-ink-3">Callback</dt><dd class="font-mono text-[13px] break-all">{sso.redirectUri}</dd>
          {#if expiration}<dt class="text-ink-3">Expiration</dt><dd>{expiration}</dd>{/if}
          <dt class="text-ink-3">Account</dt>
          <dd>{sso.linked ? `Linked ${fmtDate(sso.linked.linkedAt)}` : 'Not linked'}</dd>
        </dl>
        {#if sso.linked}
          {#if unlinking}
            <div class="flex flex-col gap-3 rounded-lg border border-edge bg-surface-2 p-3 text-sm">
              <p>Unlink this account? Other signed-in browsers are signed out; you stay signed in. Until you link an account again, sign in with the password.</p>
              <div class="flex gap-2">
                <button class="btn btn-danger" onclick={unlink} disabled={ssoBusy}>{ssoBusy ? 'Unlinking…' : 'Unlink'}</button>
                <button class="btn btn-ghost" onclick={() => (unlinking = false)} disabled={ssoBusy}>Cancel</button>
              </div>
            </div>
          {:else}
            <div><button class="btn btn-ghost" onclick={() => (unlinking = true)}>Unlink account…</button></div>
          {/if}
        {:else}
          <p class="text-sm text-ink-2">Sign in at the provider with the account you want to use. Only that account can then sign in here; the password keeps working.</p>
          <div><button class="btn btn-primary" onclick={link} disabled={ssoBusy}>{ssoBusy ? 'Opening sign-in…' : `Link account with ${sso.label}`}</button></div>
        {/if}
      {/if}
      {#if ssoError}<p class="text-sm text-off" role="alert">{ssoError}</p>{/if}
    </section>
  </div>
</details>

<details class="group rounded-xl border border-edge bg-surface" open={open.server} ontoggle={(e) => toggled('server', e)}>
  {@render groupHead('Server', serverStatus)}
  <div class="flex flex-col divide-y divide-line border-t border-line">
    <section class="flex flex-col gap-4 p-5">
      <h3 class="font-medium">SSH connection</h3>
    {#if ssh}
      <div class="overflow-x-auto">
        <table class="w-full min-w-[420px] text-left text-sm">
          <thead class="text-xs text-ink-3">
            <tr><th class="pb-2 font-medium">Setting</th><th class="pb-2 font-medium">Variable (.env)</th><th class="pb-2 font-medium">Value</th><th class="pb-2 font-medium">Default</th></tr>
          </thead>
          <tbody>
            <tr class="border-t border-line"><td class="py-2 pr-4">Server address</td><td class="pr-4 font-mono text-[13px]">SSH_HOST</td><td class="pr-4 font-mono text-[13px]">{ssh.host}</td><td class="font-mono text-[13px] text-ink-3">172.29.88.1</td></tr>
            <tr class="border-t border-line"><td class="py-2 pr-4">Port</td><td class="pr-4 font-mono text-[13px]">SSH_PORT</td><td class="pr-4 font-mono text-[13px]">{ssh.port}</td><td class="font-mono text-[13px] text-ink-3">22</td></tr>
            <tr class="border-t border-line"><td class="py-2 pr-4">Account</td><td class="pr-4 font-mono text-[13px]">SSH_USER</td><td class="pr-4 font-mono text-[13px]">{ssh.user}</td><td class="font-mono text-[13px] text-ink-3">wgweb</td></tr>
          </tbody>
        </table>
      </div>
    {/if}
    </section>
    {#if app.settings}
      <section class="flex flex-col gap-4 p-5">
        <h3 class="font-medium">Client expiry</h3>
        <div class="overflow-x-auto">
          <table class="w-full min-w-[420px] text-left text-sm">
            <thead class="text-xs text-ink-3">
              <tr><th class="pb-2 font-medium">Setting</th><th class="pb-2 font-medium">Variable (.env)</th><th class="pb-2 font-medium">Value</th><th class="pb-2 font-medium">Default</th></tr>
            </thead>
            <tbody>
              <tr class="border-t border-line"><td class="py-2 pr-4">Time zone</td><td class="pr-4 font-mono text-[13px]">TZ</td><td class="pr-4 {app.settings.timezone ? 'font-mono text-[13px]' : 'text-ink-2'}">{app.settings.timezone ?? 'Not set'}</td><td class="text-ink-3">The browser's</td></tr>
            </tbody>
          </table>
        </div>
      </section>
    {/if}
    <section class="flex flex-col gap-4 p-5">
      <h3 class="font-medium">Server identity</h3>
    {#if hostKey?.pinned}
      <div class="flex flex-col gap-1 text-sm">
        <div class="font-mono text-[13px] break-all">{hostKey.pinned.fingerprint} <span class="font-sans text-xs text-ink-3">({hostKey.pinned.type})</span></div>
        <div class="text-xs text-ink-3">Confirmed {new Date(hostKey.pinned.at).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' })}</div>
      </div>
      {#if app.hostError?.code === 'hostkey_changed'}
        <div class="rounded-lg border border-off/40 bg-off-soft px-3 py-2.5 text-sm">
          The server now presents <span class="font-mono text-[13px] break-all">{hostKey.offered.fingerprint}</span>, which is different.
        </div>
      {/if}
      {#if forgetting}
        <div class="flex flex-col gap-3 rounded-lg border border-edge bg-surface-2 p-3 text-sm">
          <p>Forget this fingerprint? You'll be asked to confirm the server again. Only do this if you rebuilt the server or regenerated its SSH keys.</p>
          <div class="flex gap-2">
            <button class="btn btn-danger" onclick={forget}>Forget and confirm again</button>
            <button class="btn btn-ghost" onclick={() => (forgetting = false)}>Cancel</button>
          </div>
        </div>
      {:else}
        <div><button class="btn btn-ghost" onclick={() => (forgetting = true)}>Confirm a new server identity…</button></div>
      {/if}
    {/if}
    </section>
    <section class="flex flex-col gap-4 p-5">
      <h3 class="font-medium">App key</h3>
    <InstallKey />
    </section>
  </div>
</details>

<details class="group rounded-xl border border-edge bg-surface" open={open.notifications} ontoggle={(e) => toggled('notifications', e)}>
  {@render groupHead('Notifications', ntfyStatus)}
  <div class="flex flex-col divide-y divide-line border-t border-line">
    <section class="flex flex-col gap-4 p-5">
      <h3 class="font-medium">ntfy</h3>
    {#if ntfy}
      {#if !ntfy.enabled}
        <p class="text-sm text-ink-2">
          Off. Set <code class="font-mono text-[13px]">NTFY_ENABLE=true</code> and the <code class="font-mono text-[13px]">NTFY_*</code> variables in your <code class="font-mono text-[13px]">.env</code> file to turn notifications on.
        </p>
      {:else}
        {@const auth = ntfy.auth?.type}
        {@const rows = [
          { label: 'Status', variable: 'NTFY_ENABLE', value: 'On', mono: true },
          { label: 'Server', variable: 'NTFY_URL', value: ntfy.url, mono: true, wrap: true },
          { label: 'Topic', variable: 'NTFY_TOPIC', value: ntfy.topic, mono: true, wrap: true },
          {
            label: 'Authentication',
            variable: auth === 'token' ? 'NTFY_TOKEN' : auth === 'basic' ? 'NTFY_USER' : '—',
            value: auth === 'token' ? 'Token (set)' : auth === 'basic' ? `${ntfy.auth.user} (password set)` : 'None',
          },
          { label: 'Errors', variable: 'NTFY_ON_ERRORS', value: ntfy.on?.errors ? 'On' : 'Off', mono: true },
          { label: 'Updates', variable: 'NTFY_ON_UPDATES', value: ntfy.on?.updates ? 'On' : 'Off', mono: true },
        ]}
        <!-- One list of rows, shown stacked on narrow screens (long URLs would clip a table) and as a table from sm up. -->
        <dl class="flex flex-col divide-y divide-line text-sm sm:hidden">
          {#each rows as row}
            <div class="flex flex-col gap-0.5 py-2 first:pt-0 last:pb-0">
              <dt class="flex items-baseline justify-between gap-2"><span>{row.label}</span><span class="font-mono text-xs text-ink-3">{row.variable}</span></dt>
              <dd class="text-[13px] {row.mono ? 'font-mono' : ''} {row.wrap ? 'break-all' : ''}">{row.value}</dd>
            </div>
          {/each}
        </dl>

        <div class="hidden overflow-x-auto sm:block">
          <table class="w-full text-left text-sm">
            <thead class="text-xs text-ink-3">
              <tr><th class="pb-2 font-medium">Setting</th><th class="pb-2 font-medium">Variable (.env)</th><th class="pb-2 font-medium">Value</th></tr>
            </thead>
            <tbody>
              {#each rows as row}
                <tr class="border-t border-line">
                  <td class="py-2 pr-4">{row.label}</td>
                  <td class="pr-4 font-mono text-[13px]">{row.variable}</td>
                  <td class="text-[13px] {row.mono ? 'font-mono' : ''} {row.wrap ? 'break-all' : ''}">{row.value}</td>
                </tr>
              {/each}
            </tbody>
          </table>
        </div>
        {#if ntfyHttpWarn}
          <div class="flex gap-2.5 rounded-lg border border-warn-line bg-warn-soft px-3 py-2.5 text-sm">
            <Icon name="alert" size={16} class="mt-0.5 shrink-0 text-warn" />
            <span class="flex-1"><code class="font-mono text-[13px]">NTFY_URL</code> uses <code class="font-mono text-[13px]">http://</code>, so the credential is sent without encryption. Acceptable on a network you trust; otherwise use <code class="font-mono text-[13px]">https://</code>.</span>
            <button class="-m-1 h-fit shrink-0 rounded p-1 text-ink-3 hover:text-ink" aria-label="Dismiss this warning for this address" title="Dismiss (this browser, this address)" onclick={dismissNtfyHttp}>
              <Icon name="x" size={16} />
            </button>
          </div>
        {/if}
        {#if ntfyUpdateWarn}
          <div class="flex gap-2.5 rounded-lg border border-warn-line bg-warn-soft px-3 py-2.5 text-sm">
            <Icon name="alert" size={16} class="mt-0.5 shrink-0 text-warn" />
            <span>App update notifications need <code class="font-mono text-[13px]">UPDATE_CHECK=1</code> in <code class="font-mono text-[13px]">.env</code>.</span>
          </div>
        {/if}
        <div class="flex flex-wrap items-center gap-3">
          <button class="btn btn-ghost" onclick={sendTestNtfy} disabled={testingNtfy}>
            {testingNtfy ? 'Sending…' : 'Send test notification'}
          </button>
          {#if ntfyResult}
            <span class="text-sm {ntfyResult.ok ? 'text-live-text' : 'text-off'}" role="status">{ntfyResult.text}</span>
          {/if}
        </div>
      {/if}
    {/if}
    </section>
  </div>
</details>
