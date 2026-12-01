// Sign-in through an OpenID Connect provider (OIDC), standards only: OpenID
// Connect Core 1.0 and Discovery 1.0, the authorization code flow with PKCE
// (RFC 7636, S256), and the `iss` response parameter (RFC 9207) when the
// provider advertises it. Nothing here is specific to one provider. Design and
// the facts it rests on: oidc.md in the project notes.
//
// The protocol work is done by oauth4webapi (zero dependencies). As read in its
// 3.8.8 source (2026-11-30), processAuthorizationCodeResponse checks the ID
// Token's iss, aud, azp, exp, iat, sub, nonce and alg but NOT its signature
// (it relies on TLS to the token endpoint, which OIDC Core 3.1.3.7 allows), so
// the signature is checked here as well with validateApplicationLevelSignature.
//
// Fresh sign-in (OIDC_MAX_AGE): max_age is sent (with prompt=login when it is 0)
// and oauth4webapi then requires auth_time in the ID Token and refuses one older
// than allowed (30 s clock tolerance). This works with any provider, and fails
// closed if a provider ignores the request.
//
// Session length: the token response's expires_in (the access token lifetime the
// provider is set to) is returned so app.js can end the WG Manager session then.
// RFC 6749 only recommends expires_in; without it the normal limits apply.
//
// What WG Manager keeps: only the provider's issuer and the account's `sub`
// (stored in admin.json by auth.js). No tokens, no email, no name. Only the
// `openid` scope is asked for.
//
// A login in progress (state, nonce, PKCE verifier) is kept in memory for 10
// minutes, used once, and tied to the browser that started it by a short-lived
// cookie. That cookie is SameSite=Lax because the provider sends the browser
// back with a cross-site redirect, on which the Strict session cookie is not sent.

import crypto from 'node:crypto';
import * as oauth from 'oauth4webapi';

export const CALLBACK_PATH = '/auth/oidc/callback';
export const BIND_COOKIE = 'wgm_oidc';
const PENDING_MS = 10 * 60 * 1000;
const MAX_PENDING = 50;
const DISCOVERY_OK_MS = 60 * 60 * 1000; // re-read the provider's metadata hourly
const DISCOVERY_RETRY_MS = 30 * 1000; // after a failure, wait before asking again
const TIMEOUT_MS = 10 * 1000;

/** The provider's error or our own reason, as a short log line. Never includes tokens. */
function reason(e) {
  if (e instanceof oauth.AuthorizationResponseError) return `provider answered ${e.error}`;
  if (e instanceof oauth.ResponseBodyError) return `token endpoint answered ${e.error}`;
  if (e?.name === 'TimeoutError' || e?.name === 'AbortError') return 'provider did not answer in time';
  if (e instanceof oauth.OperationProcessingError) return e.message;
  if (e?.code === 'OAUTH_INVALID_ARG_VALUE' || e?.code === 'OAUTH_INVALID_ARG_TYPE') return e.message;
  return e?.cause?.code ? `could not reach the provider (${e.cause.code})` : e?.message || 'unknown error';
}

/**
 * @param cfg   cfg.oidc from config.js
 * @param opts  { now, log, insecure } insecure allows http:// provider URLs (tests only; never from the environment)
 */
export function createOidc(cfg, { now = () => Date.now(), log = console.log, insecure = false } = {}) {
  if (!cfg?.enabled) return { enabled: false };

  const issuer = new URL(cfg.issuer);
  const client = { client_id: cfg.clientId };
  const clientAuth = cfg.clientSecret ? oauth.ClientSecretBasic(cfg.clientSecret) : oauth.None();
  const jwks = {}; // oauth4webapi's JWKS cache (it fills this object)
  const http = () => ({ signal: AbortSignal.timeout(TIMEOUT_MS), ...(insecure ? { [oauth.allowInsecureRequests]: true } : {}) });
  const pending = new Map(); // state -> { mode, nonce, verifier, bind, linkSession, created }
  let meta = null; // { as, at }
  let lastFailure = 0;
  let inflight = null;

  async function discover() {
    if (meta && now() - meta.at < DISCOVERY_OK_MS) return meta.as;
    if (!meta && now() - lastFailure < DISCOVERY_RETRY_MS) throw new Error('provider unavailable (recent failure; retrying shortly)');
    inflight ??= (async () => {
      try {
        const as = await oauth.processDiscoveryResponse(issuer, await oauth.discoveryRequest(issuer, http()));
        if (!as.authorization_endpoint || !as.token_endpoint || !as.jwks_uri) throw new Error('provider metadata lacks an authorization, token or jwks_uri endpoint');
        if (!as.code_challenge_methods_supported?.includes('S256')) {
          // Not advertised is not the same as not supported (the field is optional);
          // PKCE is sent anyway. Logged so a provider that ignores it is noticed.
          log('wgmanager: sso: the provider does not advertise PKCE S256; sending it anyway');
        }
        meta = { as, at: now() };
        return as;
      } catch (e) {
        lastFailure = now();
        // Keep using stale metadata if we had some: a provider that is briefly
        // down should not break a sign-in that would otherwise work later.
        if (meta) return meta.as;
        throw e;
      } finally {
        inflight = null;
      }
    })();
    return inflight;
  }

  function sweep() {
    const t = now();
    for (const [k, p] of pending) if (t - p.created > PENDING_MS) pending.delete(k);
    while (pending.size >= MAX_PENDING) pending.delete(pending.keys().next().value);
  }

  /**
   * Begin a sign-in (mode 'signin') or a link from a signed-in session (mode 'link').
   * Returns { ok, url, bind } or { ok:false, reason }. `bind` goes in the BIND_COOKIE.
   */
  async function start(mode, linkSession = null) {
    let as;
    try {
      as = await discover();
    } catch (e) {
      log(`wgmanager: sso: provider metadata unavailable: ${reason(e)}`);
      return { ok: false, reason: 'unavailable' };
    }
    sweep();
    const state = oauth.generateRandomState();
    const nonce = oauth.generateRandomNonce();
    const verifier = oauth.generateRandomCodeVerifier();
    const bind = crypto.randomBytes(32).toString('base64url');
    pending.set(state, { mode, nonce, verifier, bind, linkSession, created: now() });

    const url = new URL(as.authorization_endpoint);
    url.searchParams.set('client_id', cfg.clientId);
    url.searchParams.set('redirect_uri', cfg.redirectUri);
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('scope', 'openid');
    url.searchParams.set('state', state);
    url.searchParams.set('nonce', nonce);
    url.searchParams.set('code_challenge', await oauth.calculatePKCECodeChallenge(verifier));
    url.searchParams.set('code_challenge_method', 'S256');
    if (cfg.maxAge !== null && cfg.maxAge !== undefined) {
      url.searchParams.set('max_age', String(cfg.maxAge));
      if (cfg.maxAge === 0) url.searchParams.set('prompt', 'login');
    }
    return { ok: true, url: url.href, bind };
  }

  /**
   * Finish at the callback. `params` are the callback's query parameters, `bind`
   * the BIND_COOKIE value from the request. Returns
   * { ok:true, mode, linkSession, iss, sub, expiresIn } or { ok:false, mode?, reason }.
   * expiresIn: seconds the provider's access token is valid for, or null if it did not say.
   */
  async function finish(params, bind) {
    const state = params.get('state');
    const p = state ? pending.get(state) : null;
    if (!p || now() - p.created > PENDING_MS) return { ok: false, reason: 'unknown or expired sign-in attempt' };
    pending.delete(state); // single use, whatever happens next
    const mode = p.mode;
    if (typeof bind !== 'string' || bind.length !== p.bind.length || !crypto.timingSafeEqual(Buffer.from(bind), Buffer.from(p.bind))) {
      return { ok: false, mode, reason: 'sign-in was started in a different browser' };
    }
    try {
      const as = await discover();
      const checked = oauth.validateAuthResponse(as, client, params, state);
      const response = await oauth.authorizationCodeGrantRequest(as, client, clientAuth, checked, cfg.redirectUri, p.verifier, http());
      const opts = { expectedNonce: p.nonce, requireIdToken: true };
      if (cfg.maxAge !== null && cfg.maxAge !== undefined) opts.maxAge = cfg.maxAge;
      const result = await oauth.processAuthorizationCodeResponse(as, client, response, opts);
      await oauth.validateApplicationLevelSignature(as, response, { ...http(), [oauth.jwksCache]: jwks });
      const claims = oauth.getValidatedIdTokenClaims(result);
      const expiresIn = typeof result.expires_in === 'number' && result.expires_in > 0 ? result.expires_in : null;
      return { ok: true, mode, linkSession: p.linkSession, iss: claims.iss, sub: claims.sub, expiresIn };
    } catch (e) {
      return { ok: false, mode, reason: reason(e) };
    }
  }

  return {
    enabled: true,
    label: cfg.label,
    maxAge: cfg.maxAge ?? null,
    issuer: cfg.issuer,
    redirectUri: cfg.redirectUri,
    start,
    finish,
    /** For tests: how many sign-ins are in progress. */
    pendingCount: () => pending.size,
  };
}
