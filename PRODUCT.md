# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

(A WebView page that runs inside Android host apps: KernelSU / APatch's module WebUI, WebUI X Portable, MMRL. It is web technically but lives entirely in an Android, Material You context: the host injects system colour tokens and window insets.)

## Stack

delegated: plain HTML/CSS/JS in `webroot/`, no build step and no dependencies. The module zip ships the files as written, so a user can audit what runs as root, and the release workflow needs no Node toolchain.

## Users

Rooted Android users who run Tailscale as a system daemon (`tailscaled` as root) instead of through the official app. Usually that's because they also run another VPN, use the phone as a subnet router or exit node, or want Tailscale SSH or ADB into the phone. They're technical and know Tailscale's vocabulary (tailnet, exit node, MagicDNS, DERP, subnet routes). The primary user (the fork owner) has the module on a Samsung S23 Ultra with SukiSU (a KernelSU fork) and WebUI X. The job: check and change the daemon's state from the phone without opening Termux and typing `su -c tailscale …`.

## Product Purpose

A control panel for the module's tailscaled. It shows whether the daemon runs and the node is connected, this device's tailnet identity (name, IPs, relay, tailnet), and the peers. It flips the common preferences (accept DNS/routes, shields up, SSH, advertise exit node), picks an exit node, handles login/logout, and shows logs. Success: every routine Tailscale task on this phone happens in the WebUI, and the terminal is only needed for unusual flags.

## Positioning

Unlike the official Tailscale app, this drives a root daemon that coexists with Android's VPN slot. Unlike a terminal, every action is one tap, with its result visible straight away. It's the only UI for this module.

## Operating Context

- Opened from the root manager's module list (KernelSU/SukiSU/APatch "WebUI" button, WebUI X, or the module's Action button) for a quick glance or a single change, then closed. Sessions are short and one-handed.
- Every action is a root shell command through the host's `ksu.exec` bridge, which has noticeable latency (100 ms to several seconds; daemon start waits about 3 s).
- The daemon may be stopped, starting, logged out, waiting for login, connected, or disconnected. All of these are normal states, not errors.
- Works against Tailscale's control plane or a self-hosted headscale.

## Capabilities and Constraints

- Backend contract: `docs/webui-api.md` (`tailscale/scripts/webui.sh`). The page never composes raw shell beyond calling that script.
- Data source: `tailscale status --json` and `tailscale debug prefs`, embedded raw in `webui.sh state`.
- Host APIs: `ksu.exec`, `ksu.toast`, `ksu.moduleInfo`. WebUI X adds `/internal/colors.css` (Material You tokens) and `/internal/insets.css`. KernelSU's own WebUI may not provide those files, so the page needs its own fallbacks.
- No network fetches from the page and no external fonts or CDNs. It runs offline on the device.
- Binaries are arm/arm64 only (releases also carry amd64 for emulators). Tailscale version comes from Kristovich/tailscale-android-cli (fork of anasfanani's, follows stable Tailscale releases daily; 1.106 at the time of writing).
- Module id `magisk-tailscaled` is fixed (in-place upgrades keep `tailscaled.state`).

## Brand Commitments

- Name: "Magisk Tailscaled". Original author anasfanani stays credited; this is Kristovich's fork.
- Not affiliated with Tailscale Inc. Don't use Tailscale's logo or wordmark as this product's identity.

## Evidence on Hand

- No screenshots, testimonials, or user research. Peer names in development come from a local headscale test tailnet (synthetic).

## Product Principles

1. State first: the first screen answers "is it up, am I connected, through what" before offering any control.
2. Every control shows its result: after a toggle, the UI re-reads real state rather than trusting the tap.
3. Root actions are honest: destructive ones (logout, stopping the daemon) say what they do and take a confirming step.
4. Terminal parity for common tasks, not for every flag.

## Accessibility & Inclusion

Follows the host's light/dark and Material You palette. Touch targets at least 48 dp. Must stay readable outdoors on an OLED phone at low brightness.
