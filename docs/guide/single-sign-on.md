---
title: Single sign-on
---

# Single sign-on

Sign in to WG Manager through your own OpenID Connect provider, such as Pocket ID, Authentik, Authelia or Keycloak. It's an extra way in: the admin password always keeps working, so a provider outage can't lock you out.

Only one account can sign in this way: the one you link in **Settings**. Anyone else with an account at the same provider is refused.

::: tip Tested with Pocket ID
WG Manager uses only the OpenID Connect standard, so any provider that follows it should work. It has been tested with Pocket ID only.
:::

## Before you start

- **A fixed address for WG Manager.** The provider sends your browser back to WG Manager after you sign in, so it needs the address you open WG Manager at, for example `https://wgmanager.example.com` or `http://192.168.1.10:7501`.
- **The container must reach the provider over HTTPS.** To check, run this on the server (it prints the start of the provider's public settings):

  ```sh
  docker exec wgmanager wget -qO- https://auth.example.com/.well-known/openid-configuration | head -c 120
  ```

  You should see text starting with `{"`. If you get an error, the container can't resolve or reach the provider; fix that first.

## 1. Create a client at the provider

Every provider names these settings a little differently. You need:

| At the provider | Set it to |
|---|---|
| Client type | **Confidential** (it has a client secret). |
| Callback / redirect URL | The address you open WG Manager at, followed by `/auth/oidc/callback`, for example `https://wgmanager.example.com/auth/oidc/callback`. Exactly this address, with no wildcard. |
| PKCE | On, if the provider has a switch for it. WG Manager always uses it. |
| Scopes | `openid` is all WG Manager asks for. |
| Who may use it | Only your own account (or a group with only you in it), if the provider can restrict a client. |

Then note the **client ID** and **client secret**.

### Example: Pocket ID

1. In Pocket ID's admin area, create an OIDC client. Name it `WG Manager`, choose **Confidential Client**, and add the callback URL from the table above.
2. In the new client's settings, under **Security**, turn on **PKCE**. Turn on **Requires Re-Authentication** too if you want to confirm with your passkey every time, even when you're already signed in to Pocket ID.
3. On the client's **Access** tab, allow only your own user or a group with only you in it.
4. Copy the **Client ID** and **Client secret** from the client's page. The **Issuer URL** shown there is your `OIDC_ISSUER`.
5. Optional: give the client the WG Manager logo. Download [`wgmanager-light.svg`](/icons/wgmanager-light.svg) (white, for dark themes) or [`wgmanager-dark.svg`](/icons/wgmanager-dark.svg) (black, for light themes) and upload it as the client's logo.

::: tip Logo for dashboards
The same two icons work anywhere you list your self-hosted apps (Homepage, Homarr and the like). They follow the [selfh.st icons](https://selfh.st/icons/) style: the mark alone, one colour, transparent background. Link to them on this site, for example `https://elmedico27.github.io/wgmanager/icons/wgmanager-light.svg`.
:::

## 2. Add the settings to `.env`

Add these lines to `.env` next to `compose.yaml`, with your own values:

```sh
OIDC_ISSUER=https://auth.example.com
OIDC_CLIENT_ID=replace_with_the_client_id
OIDC_CLIENT_SECRET=replace_with_the_client_secret
OIDC_REDIRECT_URI=https://wgmanager.example.com/auth/oidc/callback
# Optional: the button says "Sign in with Pocket ID" instead of "Sign in with SSO".
OIDC_DISPLAY_NAME=Pocket ID
```

`OIDC_ISSUER` must match the `issuer` field in the provider's discovery document (the address in the check above, without `/.well-known/openid-configuration`). `OIDC_REDIRECT_URI` must match the callback address you registered, character for character. All the settings are in the [Configuration reference](./configuration#settings).

Then apply them:

```sh
docker compose up -d
docker logs wgmanager 2>&1 | grep sso
```

The log line `wgmanager: sso on: provider ...` means the settings were accepted. If WG Manager doesn't start, the log names the setting that is wrong.

## 3. Link your account

1. Sign in to WG Manager with the admin password.
2. Open **Settings › Authentication**. Under **Single sign-on**, check that **Provider** and **Callback** show the values you set.
3. Click **Link account with …** and sign in at the provider with the account you want to use.
4. You're sent back to **Settings**, which says **Account linked**.

From now on, the sign-in page shows a **Sign in with …** button below the password field.

## Unlink or use another account

In **Settings › Authentication**, click **Unlink account…** and confirm. Every other signed-in browser is signed out; you stay signed in. To use another account, link again.

If you move to a different provider, change the `OIDC_*` settings, unlink, and link again. The old link only matches the provider it was made with.

Changing the admin password keeps the link. `reset-password` removes it along with the password.

## When it doesn't work

The message in WG Manager is kept short on purpose. The container log says what went wrong:

```sh
docker logs wgmanager 2>&1 | grep sso
```

| You see | What to do |
|---|---|
| The provider shows an error about the redirect or callback URL, and you never get back to WG Manager. | `OIDC_REDIRECT_URI` doesn't match the callback URL registered at the provider. Make them identical. |
| **The sign-in provider did not answer.** | The container can't reach the provider. Run the check under [Before you start](#before-you-start). |
| **Single sign-on did not work** and the log says `invalid_client`. | The client ID or secret in `.env` is wrong, or the client is set up as public at the provider. |
| **Single sign-on did not work** and the log mentions `exp` or `iat`. | The server's clock is off. Check that it syncs its time. |
| **Single sign-on did not work** and the log says the sign-in was started in a different browser, or mentions an unknown or expired attempt. | Finish signing in within 10 minutes, in the same browser you started in. Each attempt works once. |
| **That account is not the one linked to WG Manager.** | You signed in at the provider with a different account. Sign out there and use the linked one, or sign in with the password. |
| The **Sign in with …** button is missing. | No account is linked yet, or `OIDC_ISSUER` isn't set. Sign in with the password and check **Settings › Authentication**. |

If you can't use the provider at all, sign in with the password. If you've lost the password too, `docker exec wgmanager wgmanager reset-password` prints a new setup code; it also removes the link.

## What WG Manager stores

Only the provider's address, the linked account's id and when it was linked, in the app's data volume. No tokens, email address or name. Details are under [Security](./security#single-sign-on).
