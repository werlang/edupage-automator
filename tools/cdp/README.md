# Chrome connection

Run the existing commands as usual (Node ≥ 22, no dependencies):

```sh
node tools/cdp/cdp.mjs --list
node tools/cdp/cdp.mjs --expr 'location.href'
node tools/cdp/cdp.mjs --status
node tools/cdp/cdp.mjs --stop
```

The first browser command starts a detached local relay and opens one Chrome
WebSocket connection. Approve Chrome's **Allow remote debugging?** dialog once.
Later commands reuse that connection, including concurrent commands. Exiting a
command detaches its target sessions while leaving the browser connection open.
No Chrome flags, profile changes, or additional sign-in are needed.

`--status` reports whether the relay is running and connected, without starting it
or contacting Chrome. `--stop` releases the connection. Approval lasts until
30 minutes pass without an active command, Chrome disconnects, Chrome restarts,
the relay exits, or you run `--stop`. The next
browser command then starts a new connection and Chrome may prompt again.
The idle countdown starts when the last running command exits. Long-running
commands suspend it; `--status` does not reset it. Status includes `idleExpiresAt`
(epoch milliseconds, or null while a command is running).
A command timeout does **not** stop the relay, so approving a pending prompt and
running a new read-only command can use the same connection.

Endpoint discovery remains `CDP_WS` → `CDP_PORT` (default 9222) HTTP discovery →
Chrome's `DevToolsActivePort`. Relay identity includes the checkout location and
these environment overrides. Use the same overrides for `--status` / `--stop` as
for browser commands; changing them selects a different relay. Each command still
fetches current targets rather than caching the page or timetable document.

The relay uses a Unix socket in an owner-only `0700` temporary directory; the
socket has `0600` permissions. It exposes no HTTP or TCP listener and keeps no
page-output logs. Same-user processes can use this connection. It requires a
Unix platform (macOS/Linux) and permission to create local sockets and connect to
Chrome; a restricted agent sandbox may require an approved shell invocation.

On a browser/transport failure, commands fail without automatically reconnecting
or replaying page expressions. If a write was in flight, its outcome may be
unknown: re-fetch before deciding what to do. Existing EduPage approval rules
still apply to every data mutation.

Work probes use a local fake Chrome WebSocket, never the operator's browser:

```sh
node --test tests/work/cdp-connection.test.mjs
```

Relay startup is serialized. If an interrupted starter leaves a `.starting`
directory, setup fails with its path after five seconds. Remove that empty
directory only after confirming no helper is still starting, then retry a read.
