<script>
  import Logo from '../components/Logo.svelte';
  import { app, login, ssoSignIn } from '../lib/store.svelte.js';
  import { MOCK, DEMO } from '../lib/api.js';
  import { errorText } from '../lib/format.js';

  let password = $state('');
  let error = $state(null);
  let busy = $state(false);

  async function submit(e) {
    e.preventDefault();
    if (!password || busy) return;
    busy = true;
    error = null;
    const r = await login(password);
    busy = false;
    if (!r.ok) {
      error = r.error.code === 'bad_login' ? 'That password is not right.' : errorText(r.error);
      password = '';
    }
  }

  // Single sign-on: offered only once an account is linked (app.sso from /api/session).
  let ssoBusy = $state(false);
  let ssoNotice = $derived(app.ssoNotice?.where === 'login' ? app.ssoNotice : null);
  async function sso() {
    ssoBusy = true;
    error = null;
    const r = await ssoSignIn();
    // On success the browser is on its way to the provider; stay busy.
    if (!r.ok) {
      ssoBusy = false;
      error = errorText(r.error);
    }
  }
</script>

<div class="gutter grid min-h-dvh place-items-center bg-rail py-10">
  <div class="flex w-full max-w-sm flex-col gap-8">
    <div class="flex flex-col items-center gap-3 text-center">
      <Logo size={52} class="text-white" />
      <h1 class="text-xl font-semibold text-white">WG Manager</h1>
    </div>

    <form class="flex flex-col gap-4 rounded-2xl bg-surface p-6 shadow-lift" onsubmit={submit}>
      {#if ssoNotice}
        <p class="rounded-lg border border-off/40 bg-off-soft px-3 py-2.5 text-sm" role="alert">{ssoNotice.text}</p>
      {:else if app.signedOutNotice}
        <p class="rounded-lg bg-surface-2 px-3 py-2.5 text-sm text-ink-2">{app.signedOutNotice}</p>
      {/if}
      <div class="flex flex-col gap-1.5">
        <label for="login-password" class="text-sm font-medium">Admin password</label>
        <!-- svelte-ignore a11y_autofocus -->
        <input id="login-password" type="password" class="field" bind:value={password} autocomplete="current-password" autofocus />
        {#if DEMO}
          <span class="text-xs text-ink-3">Demo: any password works. Nothing here connects to a real server.</span>
        {:else if MOCK}
          <span class="text-xs text-ink-3">Preview: any password works.</span>
        {/if}
      </div>
      {#if error}<p class="text-sm text-off" role="alert">{error}</p>{/if}
      <button class="btn btn-primary h-10" disabled={!password || busy || ssoBusy}>{busy ? 'Signing in…' : 'Sign in'}</button>
      {#if app.sso}
        <div class="flex items-center gap-3 text-xs text-ink-3" aria-hidden="true">
          <span class="h-px flex-1 bg-line"></span>or<span class="h-px flex-1 bg-line"></span>
        </div>
        <button type="button" class="btn btn-ghost h-10" onclick={sso} disabled={busy || ssoBusy}>
          {ssoBusy ? 'Opening sign-in…' : `Sign in with ${app.sso.label}`}
        </button>
      {/if}
    </form>

    <p class="text-center text-xs text-rail-ink-2">
      Forgot it? On the server, run <code class="font-mono text-rail-ink">docker exec wgmanager wgmanager reset-password</code>.
      It signs everyone out and prints a new setup code.
    </p>
  </div>
</div>
