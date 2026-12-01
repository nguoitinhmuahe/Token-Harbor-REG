# Token Harbor REG

Registers free accounts on [tokenharbor.ai](https://tokenharbor.ai) with a
disposable email, verifies the address, enables the free models, creates an API
key through the dashboard UI, and checks the key with a real chat request. The
verified keys are loaded into a local OpenAI-compatible **router** so many
accounts share one endpoint.

It also ships a small **web dashboard** (single-file HTML + a stdlib Python
server) to run and watch registration, scan per-key quota, enable/disable or
prune accounts, and sit a **throttle gateway** in front of the router that keeps
one IP from tripping the site's per-network rate limit.

Browser automation runs on [Camoufox](https://camoufox.com) (Firefox-based).
Email comes from a disposable-mail backend — [mail.tm](https://mail.tm) by
default, or duckmail.sbs / guerrillamail / temp-mail.io / inboxes.com / a
random pick per attempt (`MAIL_PROVIDER`). When the chosen service is
rate-limited or the mail never lands, the engine falls back through the other
providers. Each account is registered from a different ExpressVPN region.

## Requirements

- Python 3.10+
- [ExpressVPN](https://www.expressvpn.com) installed and logged in (Windows:
  `expressvpnctl` at `C:\Program Files\ExpressVPN\expressvpnctl.exe`, override
  with `EXPRESSVPNCTL`). macOS/Linux alternatives are in
  [macOS / Linux](#macos--linux); `REG_NET=direct` needs no VPN CLI at all.
- A local OpenAI-compatible router the dashboard can read and write (default
  `http://127.0.0.1:20128`)
- Windows / macOS / Linux

```bash
pip install -r requirements.txt
python -m camoufox fetch      # download the browser once
```

## macOS / Linux

```bash
./install.sh                  # venv, requirements, Camoufox, chmod +x start.sh
./start.sh
```

The `.bat`, `.vbs` and `.ps1` files are Windows-only; `start.sh` and
`install.sh` are their macOS equivalents.

VPN: Windows uses `expressvpnctl` at the default Program Files path
(`EXPRESSVPNCTL` overrides). On macOS `vpn.py` auto-detects, in order:
`expressvpnctl` on `PATH`, else the `nordvpn` CLI, else a system VPN profile via
`scutil`, else a plain connection. With none installed set `REG_NET=direct` and
registration still works. `scutil --nc list` shows the macOS VPN profiles; leave
NordVPN's killswitch on (`nordvpn set killswitch on`).

A real region change needs the VPN CLI's daemon running. With no VPN,
`REG_NET=express` falls back to your current IP.

Camoufox: `python -m camoufox fetch` once. Apple Silicon is supported with no
Rosetta, and `camoufox path` confirms discovery.

Router data lives in `~/.omniroute/storage.sqlite` (older builds:
`~/.config/9router/db/data.sqlite` or `~/Library/Application Support/9router/db/data.sqlite`);
`DATA_DIR` / `ROUTER_HOME` overrides. Provider keys in that database are stored
encrypted with `STORAGE_ENCRYPTION_KEY` from the router's `.env`; the quota scan
decrypts them directly (and falls back to `omniroute auth export`).

## CLI

Interactive (menu, prompts for count / concurrency / accounts per region):

```bash
python main.py
```

Non-interactive via environment variables:

| Var              | Meaning                                  | Default |
| ---------------- | ---------------------------------------- | ------- |
| `REG_COUNT`      | how many accounts to register            | `30`    |
| `REG_CONCURRENT` | parallel tasks                           | `5`     |
| `REG_PER_IP`     | accounts per VPN region before switching | `4`     |
| `REG_NET`        | `direct` (current VPN), `express`, `v6`, `ckey` (rotating ckey.vn proxy) or `nest` | `direct`|
| `REG_PROXY_KEYS` | ckey.vn keyproxy keys, comma or space separated (falls back to `key`/`keys` in `.ckey_proxy.json`) | unset |
| `REG_PROXY_KEY`  | ckey.vn keyproxy key (else `.ckey_proxy.json`) | unset |
| `REG_PROXY_CARRIER` | ckey.vn carrier: `random`, `viettel`, `vinaphone`, `fpt` | `random` |
| `REG_PROXY_PROVINCE` | ckey.vn province id `1`-`31`, `0` = random | `0` |
| `REG_PROXY_WHITELIST` | bind the ckey.vn proxy to this IP | unset |
| `REG_HEADLESS`   | `1` = headless, `0` = show window        | `1`     |
| `REG_WEB`        | `1` = verify / create key / chat over HTTP instead of the UI | `0` |
| `REG_ROUTER`     | `1` = auto-add each live key to the router | `1`   |
| `REG_ROUTER_PROVIDER` | provider node (name or id) to add new keys to | `a` |
| `ROUTER_URL`     | router base URL                            | `http://127.0.0.1:20128` |
| `ROUTER_TOKEN`   | bearer token for the router API (if it needs one) | unset |
| `REG_PASSWORD`   | fixed account password (else a random one per run) | random |
| `MAIL_PROVIDER`  | `mailtm`, `duckmail`, `guerrilla`, `tempmailio`, `inboxes`, `random` or `custom` | `mailtm` |
| `MAIL_DOMAIN`    | domain for `MAIL_PROVIDER=custom` (e.g. `axiph.com`) | unset |
| `MAIL_API`       | inbox API for `custom`; it is GET as `{MAIL_API}?to=<email>` | unset |
| `GATE_KEYPOOL`   | `1` = the gateway keeps its own key pool and rotates it (no router hop) | `1` in `web.bat` |
| `GATE_POOL_UP`   | upstream for pool mode                                   | `https://tokenharbor.ai` |
| `GATE_POOL_PREFIX` | only models starting with `<prefix>/` use the pool     | `a` |
| `GATE_TOKEN_FILE` | key files, `;` separated                                | `alive_tokens.txt;tokens.txt` |
| `GATE_POOL_TRIES` | keys tried for one request                              | `12` |
| `GATE_POOL_TIMEOUT` | per-try timeout in seconds (streaming-friendly)       | `300` |
| `GATE_POOL_WAIT` | when all keys are parked, wait this long for the soonest one | `60` |
| `REG_VERBOSE`    | `1` = full log instead of one status line | `0`  |
| `REG_APPEND`     | `1` = append to existing exports          | unset   |

```bash
REG_COUNT=10 REG_CONCURRENT=5 REG_PER_IP=5 REG_HEADLESS=1 python main.py
```

Set `VPN_REGIONS` in `main.py` to the regions available on your ExpressVPN plan.

## Rotating proxy (ckey.vn)

`REG_NET=ckey` runs the browser through a rotating Vietnamese proxy from
[ckey.vn](https://ckey.vn) instead of the VPN. One `getproxyxoay` call returns a
live session (`ip:port:user:pass`) with its carrier and province; the engine
gives that session to `REG_PER_IP` accounts and then asks for a new one. The
browser's locale and timezone are set from the exit IP (ipwho.is), so a
Vietnamese proxy loads the site as `vi-VN` / `Asia/Ho_Chi_Minh`.

ckey.vn hands out at most one new session per minute per key ("Con 51s moi co
the doi proxy"), so the client keeps the current session through that cooldown
and stores it in `.ckey_session.json` — a fresh `main.py` process (the dashboard
starts one per run) reuses the same exit IP instead of burning the rotation
quota. Give it several keys (`REG_PROXY_KEYS`, or `"keys": [...]` in
`.ckey_proxy.json`) and it rotates through them: a key that just served a
session or answered with a cooldown is skipped until its minute is up, so a
batch keeps getting fresh exit IPs instead of waiting.

On any failed account the batch **drops the current session, picks a new exit
IP and retries the account first** — that is what recovers from
`cf_blocked` / `network_blocked` without touching the VPN. When no key is free
the account waits rather than falling back to a direct connection from your own
IP.

The keyproxy keys come from `REG_PROXY_KEYS` / `REG_PROXY_KEY` or the
git-ignored `.ckey_proxy.json`:

```json
{"keys": ["<keyproxy>", "<keyproxy>"], "carrier": "random", "province": "0"}
```

```bash
python ckeyproxy.py --check     # prints the session + the locale it would use
```

## Web dashboard

Start it with the launcher (finds `webui.py`, opens the browser, restarts on
crash):

```bat
web.bat
```

or directly:

```bash
python webui.py            # http://127.0.0.1:8787
```

Tabs: **Overview**, **Register** (runs the CLI flow with a live log), **Keys**
(exported keys vs. keys in the router, with **Copy all** / **Print all** for the
current filter), **Usage** (per-key quota scan),
**Providers** (the router's account list — enable/disable/delete/add),
**Gateway / IP** (throttle + IP rotation). The Register tab has a **mail**
dropdown that picks the disposable-mail backend for the run, a **network**
dropdown (`express` / `direct` / `v6` / `ckey` / `nest`) and, for `ckey`, the
keyproxy key, carrier and province fields.

On first load after an update the dashboard shows a **"What's new"** notice:
the changes for the version you are running plus an invite to the community
Discord. **Don't show again** silences that version only - the next update
brings the notice back.

| Var             | Meaning                                            | Default                  |
| --------------- | -------------------------------------------------- | ------------------------ |
| `WEBUI_PORT`    | dashboard port                                     | `8787`                   |
| `WEBUI_GATE`    | `1` = start the throttle gateway with the panel    | `1`                      |
| `WEBUI_VPN`     | `1` = start the IP rotator with the panel          | `0`                      |
| `WEBUI_PREWARM` | `1` = warm the browser before the first account    | `1`                      |
| `ROUTER_URL`    | the router the panel talks to                      | `http://127.0.0.1:20128` |
| `ROUTER_TOKEN`  | bearer token for the router API (if it needs one)  | unset                    |
| `ROUTER_CLI_TOKEN` | overrides the derived CLI token for the router  | derived                  |
| `ROUTER_HOME`   | the router's data dir (its SQLite `storage.sqlite`)| per-OS default          |
| `GATE_PORT`     | throttle gateway port                              | `20130`                  |
| `GATE_RPM`      | gateway rate, requests/minute (`0` = auto)         | `0`                      |
| `GATE_UP_TIMEOUT` | seconds to wait for the upstream per attempt     | `90`                     |
| `GATE_MAXWAIT`  | total seconds a single request may keep retrying   | `300`                    |

A hung upstream used to burn the whole retry budget in one attempt (one 180s
stall → give up). Now each attempt is capped at `GATE_UP_TIMEOUT` and the total
budget (`GATE_MAXWAIT`) is large enough for all `GATE_RETRY` retries, with a
1.5s→3s→6s back-off between 5xx retries.

## Updates

Every checkout carries a `VERSION` file. The dashboard checks GitHub for a newer
version (comparing the version file and, in a git checkout, the commit sha) and
shows a banner with **Update now** / **Later** when one exists. *Update now* runs
`git pull --ff-only` in a checkout, or, for a plain download with no `.git`,
downloads the repo zip and writes it over the code (your `tokens.txt`,
`accounts.db`, `router.json`, `logs/` and `debug/` are never touched). Either way,
restart the panel after updating. Point `UPDATE_REPO` at a fork if you use one.

## Why the gateway

tokenharbor's free tier blocks by **network (IP)**, not by key. One IP firing
too fast starts answering `429 "many free accounts are sharing this network
address"`, and for the next few minutes almost every request fails. The router
does round-robin over keys but knows nothing about the IP's budget.

`gate.py` fixes that: it holds a token bucket at `GATE_RPM`, reads
`Retry-After` / `"next request in N s"` on a `429` and pauses everything, then
retries a few times before answering. Point your client at
`http://127.0.0.1:20130/v1` instead of `...:20128/v1`.

### Front door and two backends

Clients only ever talk to `:20130`. That port is the **front door**
(`gate_front.py`); the gateway itself runs twice, on `:20140` and `:20141`
(`gate.py`). The front forwards to the active backend, retries the other one when
a backend is not answering, and streams the answer back unchanged, so a backend
being restarted is invisible to a chat client.

**Editing the gateway while clients are connected** (the safe way):

```
python -m py_compile gate.py
python gate_swap.py            # --restart forces the idle backend to reload
```

`gate_swap.py` starts a fresh backend on the idle port, health-checks it (its
stats plus a real chat request), tells the front to switch to it, verifies a few
requests through the front, and only then stops the old backend. If any step
fails it aborts and the live backend keeps serving - traffic is never
interrupted. `web.bat` and the dashboard both start through `gate_boot.py`, so
the topology is set up automatically and `web.bat` no longer frees the gateway
port on launch.

### Three safety layers

1. **Front door + two backends** - editing the gateway never drops the port
   clients use (`gate_swap.py`).
2. **`gate_boot.py`** - starts only what is missing (front, backends).
3. **`guard.py`** - a detached supervisor that keeps the panel *and* the gateway
   alive on its own, so no window has to stay open. `web.bat` and the panel both
   start it; `web.bat` never kills it. Stop it with a `.guard_stop` file.

### Split Tunnel (only the gateway + reg use the VPN)

A system-wide VPN slows the whole machine down. ExpressVPN's CLI only supports a
*bypass* list, so instead we bypass the heavy apps and keep `python` / `camoufox`
tunnelled:

```
split_tunnel.bat            # double-click: runs as admin (the VPN CLI needs root)
python split_tunnel.py status
python split_tunnel.py add "C:\Program Files\Google\Chrome\Application\chrome.exe"
```

On macOS run it with `sudo` instead of the `.bat`, e.g.
`sudo python split_tunnel.py status`. App rules exist only on the ExpressVPN
backend; NordVPN has routing on/off only, and with no CLI backend the command
prints that and exits 0.

`auto` enables Split Tunnel and bypasses the browsers/IDE/chat already running,
and never bypasses `python`/`camoufox`.

## Files

| File            | Purpose                                                   |
| --------------- | --------------------------------------------------------- |
| `main.py`       | registration flow, key creation, DB, exports              |
| `chromedrv.py`  | Camoufox browser/context factory                          |
| `fastfox.py`    | Camoufox launch helpers and options                       |
| `foxserve.py`   | shared Camoufox browser server (one browser stays hot)    |
| `mailtm.py`     | mail.tm client                                            |
| `tempmail.py`   | disposable-mail backends (mail.tm / duckmail / guerrilla / temp-mail.io / inboxes) |
| `vpn.py`        | ExpressVPN CLI wrapper                                    |
| `ckeyproxy.py`  | ckey.vn rotating-proxy client (network mode `ckey`)       |
| `webui.py`      | dashboard server (stdlib HTTP) + backend jobs             |
| `webui.html`    | dashboard UI (single file, no build step)                 |
| `gate.py`       | throttle/retry gateway in front of the router             |
| `gate_front.py` | front door on `:20130` - failover + streaming passthrough |
| `gate_boot.py`  | start/ensure the front door + two gateway backends        |
| `gate_swap.py`  | swap a backend to new code without dropping traffic       |
| `handover.py`   | restart the front door itself (after editing `gate_front.py`) |
| `guard.py`      | detached supervisor: keeps the panel + gateway alive      |
| `guard.bat`     | start `guard.py` detached (survives closing the window)   |
| `split_tunnel.py` | keep the machine direct, only gateway + reg on the VPN  |
| `split_tunnel.bat`| run `split_tunnel.py auto` as admin (VPN CLI needs root) |
| `prune_scan.py` | sweep every key once and remove content-policy-flagged accounts |
| `NOTICE.json`   | what's-new text + Discord invite shown in the dashboard   |
| `restart_stack.py` | restart panel/gate with three fallback paths           |
| `stress_gate.py`   | hammer the gateway the way a chat client does          |
| `pool.py`       | key-pool strategy + weekly-quota scan                     |
| `usage_watch.py`| per-key usage probe, groups accounts, auto-disables       |
| `rotator.py`    | IP rotation loop driven by the gateway                    |
| `VERSION`       | current version (used by the dashboard update check)      |

## Notes

- Each live key is POSTed to a provider node on the router right after it is
  verified. Choose **which** router and node on the dashboard's **Register**
  tab, under *"where new keys go"*: router URL, optional API token, and the
  provider node (picked from the router's own node list). It is saved to
  `router.json` (git-ignored) and handed to the engine. Equivalent env vars:
  `ROUTER_URL`, `ROUTER_TOKEN`, `REG_ROUTER_PROVIDER` (a node name **or** id).
  Set `REG_ROUTER=0` to leave the router alone. `main.py` prints
  `[DONE] <name> | <key>` for each live account.
- If the router's admin API answers `401`: the panel derives the CLI token itself
  when the router runs on the same machine. OmniRoute/9router stores a per-install
  salt in `<data dir>/cli-token-salt.json` (else `OMNIROUTE_CLI_SALT`, else a
  built-in default) and accepts `x-omniroute-cli-token: hex(HMAC-SHA256(key =
  machine-id, message = salt))`, with the machine id read from `IOPlatformUUID`
  (macOS), `MachineGuid` (Windows) or `/etc/machine-id` (Linux) - lowercase. That
  is computed automatically and sent on every panel request, so nothing needs
  configuring. Set `ROUTER_CLI_TOKEN` to override it with a token taken from
  elsewhere; set `ROUTER_HOME` if the data dir lives off the default. For any
  other router, paste its API key in **API token** and press **Load nodes** (sent
  as `Authorization: Bearer` and `x-api-key`). The provider field is a free text
  box, so you can also just type the provider node's name or id and press
  **Save** without loading the list.
- A shared Camoufox browser server (`foxserve.py`) is started once per run, so
  every account only opens a new context instead of launching Firefox again
  (roughly 0s vs. 2-6s). `CAMOUFOX_WS` connects to an external server and
  `REG_FOX_KEEP=0` kills the one this run started.
- The site limits how many accounts one IP can register; keep `REG_PER_IP` low
  (4-5) and expect `network_blocked` when a region is exhausted.
- Signup uses a Cloudflare Turnstile token that is single-use: a failed submit
  reloads the page for a fresh token before retrying.
- The API key must be created through the dashboard UI; creating it via a raw
  `POST /api/keys` call gets rate-limited.
- Cloudflare also rate-limits signups per IP and answers with `429` plus its
  `Just a moment...` interstitial. Clicking through the interstitial clears the
  challenge but the per-IP quota stays spent, so the flow retries once on the
  same IP and then reports `cf_blocked` to make the loop switch region/IP.

## License

MIT, see [LICENSE](LICENSE).
