# Moving Clerk to a production instance

The code reads every Clerk value from env, so going live is config, not code.
These are the steps only you can do. Never commit a `sk_live_` key: the repo is public.

## What the code already does

- **Web keys** come from `VITE_CLERK_PUBLISHABLE_KEY` and `CLERK_SECRET_KEY`.
  There are no hardcoded keys; `.env.example` holds placeholders only.
- **Backend token checks** use `clerkMiddleware` (`web/src/start.ts`). It fetches
  the instance's JWKS with `CLERK_SECRET_KEY`, so switching keys switches the
  verifying instance. Both cookie sessions (web) and `Authorization: Bearer`
  tokens (mobile) go through it.
- **`CLERK_AUTHORIZED_PARTIES`** (optional, comma-separated origins) turns on
  our own `azp` check in `web/src/server/lib/session.ts`. Tokens from the native app
  carry no `azp`, so they pass. Don't hand this list to `clerkMiddleware`: Clerk's
  check rejects tokens with no `azp`, which locks out the iPhone app (every API call 401s).
- **`CLERK_JWT_KEY`** (optional) is read by the Clerk SDK itself. With it set,
  tokens are verified offline, without a JWKS fetch.
- **Startup guard**: the server logs `[clerk] ...` errors when the publishable
  and secret keys come from different instances, or when a Vercel production
  deploy still uses test keys. Check the Vercel runtime logs for these after deploying.
- **Mobile** reads `EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY` from the EAS environment
  (`eas.json` profiles → `production` / `development`). OAuth returns to
  `dothisnow://oauth-native-callback`.
- **`web/scripts/remap-clerk-user.ts`** moves a user's data from their dev user id
  to their new production user id (see step 7).

## Checklist

### 1. Create the production instance
- [ ] Clerk dashboard → app → **Create production instance**. Choose
      "Clone development settings" so sign-in methods, MFA (TOTP, email codes) and
      session settings carry over.
- [ ] Set the domain to the one the web app is served on:
      `dothisnow.maxlascombe.com`.

### 2. DNS
- [ ] Clerk → **Domains**: add every record it lists at your DNS provider. Copy
      the exact values from the dashboard. These are usually:
  - `clerk.dothisnow.maxlascombe.com` CNAME → `frontend-api.clerk.services`
  - `accounts.dothisnow.maxlascombe.com` CNAME → `accounts.clerk.services`
  - `clkmail.dothisnow...` CNAME and the two `..._domainkey` CNAMEs, for email
- [ ] Turn off any proxy on these records (Cloudflare: "DNS only").
- [ ] Wait for Clerk to show all records verified and SSL issued. Then click **Deploy certificates**.

### 3. OAuth providers (production can't use Clerk's shared credentials)
- [ ] **Google**: in Google Cloud Console, create an OAuth client (Web
      application). Add Clerk's **Authorized redirect URI** from Clerk → SSO
      connections → Google. Paste the client ID and secret into Clerk. Publish the
      OAuth consent screen, moving it out of "Testing".
- [ ] **Apple**: in Apple Developer, create a Services ID and a Sign in with Apple
      key (.p8). Set the Services ID return URL to the one Clerk shows. Then enter
      the Services ID, Team ID (`T9RBDYT983`), Key ID and .p8 key in Clerk → SSO
      connections → Apple. Register the `clkmail` email domain with Apple's
      private email relay, so mail reaches relay addresses.

### 4. Native app settings in Clerk
- [ ] Clerk → **Native applications**: enable the Native API.
- [ ] Add `dothisnow://oauth-native-callback` to the allowlisted redirect URLs.
      Without it, Google and Apple sign-in on iOS fail with a redirect error.
- [ ] Add the iOS app: Team ID `T9RBDYT983`, bundle ID `com.maxlascombe.dothisnow`.

### 5. Vercel (web + API)
- [ ] Back up the database first: create a Neon branch (the data step below rewrites user ids).
- [ ] Set these in Vercel → Settings → Environment Variables, **Production scope only**:
  - `VITE_CLERK_PUBLISHABLE_KEY` = `pk_live_...`
  - `CLERK_SECRET_KEY` = `sk_live_...`
- [ ] Keep the `pk_test_`/`sk_test_` keys for Preview and Development. A
      production instance only works on its own domain, so preview URLs must keep
      using the dev instance. If previews get their own Neon branch, a copy of
      production's data then shows no tasks there: see
      [preview-databases.md](./preview-databases.md#clerk-on-previews).
- [ ] Redeploy production. `VITE_` vars are inlined at build time, so a restart is not enough.
- [ ] Optional, once sign-in works: set
      `CLERK_AUTHORIZED_PARTIES=https://dothisnow.maxlascombe.com` in Production,
      redeploy, and confirm both web and mobile still load data.
- [ ] Optional: set `CLERK_JWT_KEY` to the PEM public key from Clerk → API keys,
      for offline verification.

### 6. EAS (mobile)
- [ ] Set the production publishable key for the production EAS environment:
      `eas env:update --environment production --variable-name EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY --value pk_live_...`
      Use `eas env:create` instead if the variable doesn't exist yet.
- [ ] Leave the `development` EAS environment on `pk_test_`.
- [ ] Ship it. The next merge to `main` publishes an OTA update with
      `--environment production`, or run an EAS build. Devices get the new key on
      cold start. Users signed in with dev sessions are signed out and must sign in again.

### 7. Users and their data
Dev-instance users don't carry over: each person gets a new `user_...` id in
production, and all app data is keyed by that id. For each existing user:
- [ ] Sign in to production (web or mobile) with the same email. Do this before
      creating any tasks there; the script refuses to merge two accounts that both have tasks.
- [ ] Copy the old id (dev instance → Users) and the new id (production instance → Users).
- [ ] From `web/`, with `DATABASE_URL` pointing at production:
      `npx tsx scripts/remap-clerk-user.ts <old_id> <new_id>` (a dry run that shows row counts),
      then re-run it with `--apply`.
- [ ] Refresh the app. Tasks, history, stats, settings and lock-screen devices
      now belong to the new id.

### 8. Verify
- [ ] Web: sign in with email, Google and Apple. Home loads, and there are no 401s in the network tab.
- [ ] iOS (TestFlight): sign in with email, Google and Apple, complete MFA if enabled,
      background and resume the app, and check that the lock-screen timer still works.
- [ ] Vercel runtime logs show no `[clerk]` errors.
- [ ] Keep the dev instance; local dev and preview deploys still use it.
