# Never show sign-in on resume

The iOS app kept landing on the Clerk sign-in screen on resume and cold start despite a live session — the third round of this bug (a grace delay, then #408's setActive re-activation with a 5s hang fallback, still leaking). Each prior fix kept a timeout that could flip to the login screen, and any timeout is a false-positive generator on slow networks.

Decision: the sign-in screen has exactly two triggers — a client with **no session at all** (first launch, post-sign-out), or a **definitive revocation signal** (API requests returning unauthenticated while Clerk holds no recoverable session). Everything else — token refresh in flight, transient signed-out flickers, setActive retries — keeps the app rendered on cached data, indefinitely, like offline. There is no timeout that shows the login screen.

Trade-off accepted: with a genuinely dead session and no network, the user sees stale data instead of a login prompt until the 401s arrive; Settings' explicit Sign out remains the manual escape hatch.

Amendment (2026-12-13): the "3 consecutive 401s" signal was itself leaking. During the resume flicker `getToken()` returns null, so requests went out without a token, the server 401'd, and React Query's retries counted to 3 almost immediately — login screen, while Clerk still held a live session (hence "already signed in" on tapping Sign in). Now: token-less requests are never sent and never count; the streak resets on sign-in; the overlay's background recovery reloads the Clerk client before `setActive` (what a quit-and-reopen did), retries until actually signed in and on every foreground; and a `session_exists` answer to a sign-in attempt recovers that session instead of erroring.
