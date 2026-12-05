---
name: Tailscaled WebUI
description: A boarding pass for this phone's route across the tailnet, and a live gate board of its peers.
colors:
  ink: "#0b0d10"
  slate: "#1c2127"
  steel: "#6b7178"
  panel: "#e6e8eb"
  paper: "#ffffff"
  pass-paper: "#fbfbfc"
  surface-2: "#f3f4f6"
  text-2: "#50565e"
  rule: "#cfd3d8"
  alert: "#ffd400"
  signal-on: "#1f9d55"
  danger: "#b3261e"
  dark-surface: "#14181d"
  dark-text: "#eef0f2"
  dark-text-2: "#a3a9b1"
  dark-rule: "#2a3038"
  dark-danger: "#ffb4ab"
typography:
  title:
    fontFamily: "Barlow Condensed, Barlow, system-ui, sans-serif"
    fontSize: "26px"
    fontWeight: 700
    lineHeight: 1
    letterSpacing: "0.01em"
  route-code:
    fontFamily: "Barlow Condensed, Barlow, system-ui, sans-serif"
    fontSize: "clamp(28px, 9vw, 40px)"
    fontWeight: 700
    lineHeight: 0.95
    letterSpacing: "0"
  section:
    fontFamily: "Barlow Condensed, Barlow, system-ui, sans-serif"
    fontSize: "20px"
    fontWeight: 600
    lineHeight: 1.2
    letterSpacing: "0.01em"
  button:
    fontFamily: "Barlow Condensed, Barlow, system-ui, sans-serif"
    fontSize: "17px"
    fontWeight: 600
    lineHeight: 1
    letterSpacing: "0.04em"
  label:
    fontFamily: "Barlow Condensed, Barlow, system-ui, sans-serif"
    fontSize: "13px"
    fontWeight: 600
    lineHeight: 1
    letterSpacing: "0.08em"
  body:
    fontFamily: "Barlow, system-ui, sans-serif"
    fontSize: "16px"
    fontWeight: 400
    lineHeight: 1.45
  item-title:
    fontFamily: "Barlow, system-ui, sans-serif"
    fontSize: "17px"
    fontWeight: 500
    lineHeight: 1.25
  data:
    fontFamily: "Martian Mono, ui-monospace, monospace"
    fontSize: "14px"
    fontWeight: 500
    lineHeight: 1.2
    letterSpacing: "0"
rounded:
  sm: "6px"
  md: "10px"
  lg: "10px"
spacing:
  page-gutter: "16px"
  row-pad-x: "14px"
  item-pad-x: "16px"
  pass-pad-x: "18px"
  gap: "8px"
  nav-height: "68px"
components:
  button:
    backgroundColor: "transparent"
    textColor: "{colors.ink}"
    typography: "{typography.button}"
    rounded: "{rounded.md}"
    padding: "0 18px"
    height: "48px"
  button-primary:
    backgroundColor: "{colors.ink}"
    textColor: "{colors.paper}"
    rounded: "{rounded.md}"
    height: "48px"
  button-go:
    backgroundColor: "{colors.alert}"
    textColor: "{colors.ink}"
    rounded: "{rounded.md}"
    height: "48px"
  state-badge:
    backgroundColor: "{colors.ink}"
    textColor: "{colors.paper}"
    typography: "{typography.button}"
    rounded: "{rounded.sm}"
    padding: "7px 10px"
  state-badge-alert:
    backgroundColor: "{colors.alert}"
    textColor: "{colors.ink}"
  boarding-pass:
    backgroundColor: "{colors.pass-paper}"
    textColor: "{colors.ink}"
    rounded: "{rounded.lg}"
  board-row-lit:
    backgroundColor: "{colors.alert}"
    textColor: "{colors.ink}"
    height: "56px"
  switch:
    backgroundColor: "{colors.ink}"
    textColor: "{colors.paper}"
    rounded: "16px"
    width: "52px"
    height: "32px"
  input:
    backgroundColor: "{colors.paper}"
    textColor: "{colors.ink}"
    rounded: "{rounded.md}"
    height: "48px"
  filter-chip:
    textColor: "{colors.ink}"
    typography: "{typography.button}"
    rounded: "{rounded.sm}"
    height: "36px"
  nav-bar:
    backgroundColor: "{colors.ink}"
    textColor: "{colors.dark-text-2}"
    height: "68px"
---

# Design System: Tailscaled WebUI

## Overview

**Creative North Star: "The Gate Board"**

This phone holds a boarding pass for its route across the tailnet, and its peers are a live departures board. The system is built from airport and rail signage: ink-black ground, white stock, one industrial yellow, condensed capitals for anything you read at a glance, a condensed mono for addresses. State is stated in the largest type on the pass (FROM host, TO exit node, state badge), never tucked into a card subtitle.

Density is operational and one-handed: 48px actions, 56-64px rows, 16px page gutters, a single 560px column. Surfaces are flat white stock on a grey panel (light) or near-black (dark). Depth comes from hairline rules and from the pass being a lifted sheet. Color is nearly absent on purpose, so the single yellow means something.

The system refuses the category default of a Material settings list where state hides in a subtitle.

**Key Characteristics:**
- Ink, white, steel, and one reserved yellow.
- Condensed uppercase labels, condensed display values, narrow tabular mono for data.
- Hairline rules and 1.5px ink outlines instead of tinted fills and shadows.
- Square-ish 6-10px corners; switches, radios and dots stay round.
- Change is announced by position and color: rows rerank and light up.

## Colors

A monochrome ink-and-paper palette with one alert yellow that is rationed to mean "changed" or "go".

### Primary
- **Alert Yellow** (`{colors.alert}`): reserved for change and for the active choice. Used for a lit (changed) peer row, the dot and nav badge that flag changes, the primary "go" action (Connect and its kin), the radio dot on the active exit choice, and the transient/attention state badge and alert-strip glyph.

### Neutral
- **Ink** (`{colors.ink}`): text, 1.5px outlines, the bottom nav, primary buttons, the on-state of switches, the log well, the selected exit row fill, and the dark-mode ground.
- **Slate** (`{colors.slate}`): dark-mode raised surface (`surface-2`).
- **Steel** (`{colors.steel}`): off switches, radio rings, input borders, scrollbar.
- **Panel Grey** (`{colors.panel}`): page ground in light mode; also the perforation cut-outs on the pass.
- **Paper** (`{colors.paper}`): list, board and form surfaces in light mode; input fields.
- **Pass Stock** (`{colors.pass-paper}`): the boarding pass body, in both schemes.
- **Soft Paper** (`{colors.surface-2}`): pressed state of tappable rows in light mode.
- **Quiet Text** (`{colors.text-2}`): secondary text on light surfaces and on the pass.
- **Hairline** (`{colors.rule}`): row dividers, light mode.
- **Night Surface** (`{colors.dark-surface}`), **Night Text** (`{colors.dark-text}`), **Night Quiet Text** (`{colors.dark-text-2}`), **Night Hairline** (`{colors.dark-rule}`): the dark scheme counterparts.
- **Signal Green** (`{colors.signal-on}`): only the live dot in the daemon chip when the daemon runs.
- **Fault Red** (`{colors.danger}`, `{colors.dark-danger}` in dark): destructive buttons only.

### Named Rules
**The Change Rule.** Yellow means something changed or something goes. If nothing changed and nothing is being launched, it is not yellow.

**The Ink Switch Rule.** Switches and the selected exit row are ink on paper (paper on ink in dark), never yellow; the only yellow inside them is the small radio dot.

**The Stock Stays Light Rule.** The boarding pass is light paper stock in dark mode too. It is an object lit on a dark table, not a themed card.

## Typography

**Display Font:** Barlow Condensed (with Barlow, system-ui)
**Body Font:** Barlow (with system-ui, sans-serif)
**Label/Mono Font:** Martian Mono (with ui-monospace), set at `font-stretch: 75%`

**Character:** Condensed DIN-like signage over a friendly humanist body, with a narrowed tabular mono for IPs, keys and byte counts. All three are self-hosted (SIL OFL), weights Barlow 400/500/600, Barlow Condensed 500/600/700, Martian Mono variable.

### Hierarchy
- **Title** (700, 26px, 1): app title in the top bar; sub-page titles at 24px.
- **Route code** (700, clamp(28px, 9vw, 40px), 0.95): FROM/TO values on the pass, the largest type in the product.
- **Section** (600, 20px, 1.2): section headings above lists; a 15px body-face `small` carries counts.
- **Button / Badge** (600, 17px, 1, 0.04em, uppercase): buttons, state badge (14px, 0.05em), filter chips (15px), nav labels (13px, 0.04em).
- **Label** (600, 13px, 0.08em, uppercase): field labels on the pass, board column heads, definition terms.
- **Body** (400, 16px, 1.45): prose and inputs; item titles are 500 at 17px, descriptions 14px in Quiet Text.
- **Data** (500, 14px, mono, stretch 75%, no tracking): addresses, hostnames of devices, key fragments; the log well is 12px at stretch 87.5%.

### Named Rules
**The Two-Voice Rule.** Condensed capitals label and announce; the body face explains; mono carries only machine data. Never set prose in mono or an address in the body face.

## Layout

A single centered column, max 560px, 16px side gutters, top padding honouring the host inset plus 8px, bottom padding clearing the fixed nav (68px plus inset). Four views switch with a 200ms fade-and-lift: Status, Peers, Exit node, Settings (Logs is a sub-page of Settings). Lists are full-width rounded blocks of 56-64px rows with a 14-16px inner gutter and 1px hairlines. The pass uses a fixed segment grid (1.8fr / 1fr / 1fr / 1fr); the board uses a fixed three-column grid (1.5fr / 1.05fr / min 76px) so columns hold still when rows rerank. Section headings sit 30px above and 10px below. Touch targets are at least 36px (chips), usually 44-48px.

## Elevation & Depth

Flat by default. Depth is carried by tonal difference (white stock on grey panel), 1px hairlines, and 1.5px ink outlines. The one lifted object is the boarding pass.

### Shadow Vocabulary
- **Pass lift** (`box-shadow: 0 1px 0 rgba(11,13,16,0.06), 0 8px 24px -12px rgba(11,13,16,0.35)`; dark: `0 10px 30px -14px #000`): the boarding pass only.
- **Focus halo** (`box-shadow: 0 0 0 3px` focus color at 35%): text input focus, not elevation.
- **Toast lift** (`0 6px 20px -8px rgba(0,0,0,0.5)`): the transient toast fallback.

### Named Rules
**The One Lift Rule.** The pass is the only resting surface that casts a shadow. Lists, board and forms stay flat.

## Shapes

Square-ish, ticket-like corners: `{rounded.sm}` 6px for badges, chips, filters and the log well; `{rounded.md}` 10px for buttons, inputs, lists, board, alert strip, toast; `{rounded.lg}` 10px for the pass and dialog (currently equal to md). Switches (16px), radios, dots and icon buttons stay fully round. The pass has two 22px circular perforation notches over a 2px dashed rule and a scan block drawn from the node key. Borders are 1.5px ink on controls, 1px hairline on dividers.

## Components

### Buttons
- **Shape:** 10px radius, 48px tall (40px small), 1.5px ink outline, condensed uppercase 17px.
- **Default:** transparent with ink outline. **Primary:** ink fill, white text. **Go:** alert yellow fill, ink text and outline (Connect, sign-in launch). **Danger:** Fault Red text and outline.
- **Press:** scale 0.98 over 120ms; busy state shows a 14px spinner at 55% opacity.

### Boarding pass
Head row (tailnet name, state badge), FROM to TO route in Route Code type with an arrow, four-segment strip (IPv4 / Relay / Peers / Up), scan block, perforation, stub with the full-width action. Always light stock. State badge: ink fill by default, alert yellow for attention or transitional states, outlined for muted (disconnected, stopped).

### Gate board (peer rows)
Column heads in Label type over a 1.5px ink rule; rows 56px min on three fixed columns: host (condensed 18px 600 with small body subline), address (mono), status (condensed uppercase with small subline). Offline rows dim to Quiet Text. A lit row fills Alert Yellow with ink text and carries a "Now X" tag over "was Y". Tapping expands a definition list of details and actions.

### Serve board (shared services)
The gate board's two-column variant: a 64px gate column with the tailnet port in condensed 26px 700 over its protocol in Label type, then the address in mono with a body subline naming the target ("Proxy to", "Files from", "Forwards to"). Tapping expands to a short note or By IP row plus Copy address and Stop serving. Funnel-exposed entries carry a small Alert Yellow "Public" tag.

### Shared folders board
Below the Serve form on the same tab, under its own section heading. Rows use a 28px leading folder icon in secondary text, the share name in condensed 18px 600 and the folder path in condensed mono 13px beneath. Expanding shows the WebDAV address as a key/value row (84px label column), a one-line how-to note, an inline rename field with a Rename button, then Copy address and Stop sharing. "Share a folder" follows as a form block (folder path, share name with the folder's own name as placeholder, a live "Opens at" preview). When the tailnet withholds `drive:share`, the form and its heading are replaced by a form block holding the policy snippet in an ink code panel that scrolls sideways instead of wrapping, with Copy snippet (and Edit policy on Tailscale's own control server).

### Wireless ADB block (Settings)
A list holding the "ADB over Tailscale" switch (its description carries the live state: port, or why it's off) and, while off, a Port row with a 96px centred mono input. When on, a form block follows with each `adb connect` command in a surface-2 strip (mono 13px) with a trailing copy icon button, then a one-line note. "Allowed computers" is a board of rows with a 28px leading key icon in secondary text, the key's comment in condensed 18px 600 over its short id in condensed mono 12px, and a trailing small danger Revoke button. A port open without the firewall raises the alert strip above the list, its action button stacked under the message.

### Updates rows (Settings → Daemon)
Ordinary list rows under the version row: "Updates" with the state in the description (latest release, "is out", the job's current step, or the GitHub error) and one trailing small button: Check, Check again, or the yellow primary "Update to X" when a newer build exists; busy while a job runs, when the daemon row's own buttons are disabled too. A "Previous version" row with "Go back to X" appears when a different kept copy exists. A failed or rolled-back job leaves an alert strip under the list with the job's last log line.

### Lists and switches
Rows of 64px with title, description, and trailing control. Switch: 52x32, steel outline and small steel knob when off; ink fill with a 24px white knob when on (paper fill, ink knob in dark). Selected exit row: ink fill (inverted text), Alert radio dot.

### Navigation
Fixed bottom bar, ink ground, five equal tabs (Status, Peers, Exit node, Serve, Settings) with a 24px icon over a 13px condensed label. Active tab is white with a 3px white underline bar scaling in over 200ms. A 9px alert dot badges the Peers tab while changes are unseen.

### Inputs, filters, segmented control
Inputs: 48px, 1.5px steel border, 10px radius, focus swaps the border to text color and adds the halo. Filters and segmented control: ink outline, pressed state inverts to text-on-background fill.

### Alert strip
Outlined 1.5px ink strip: a 52px yellow glyph block, bold condensed message, optional action.

### Signature: the rerank
When a peer changes state, board rows FLIP to their new rank (220ms, `cubic-bezier(0.22, 1, 0.36, 1)`). Changed rows are held lit with "Now X" and "was Y" until the user has viewed them plus 6 seconds. State transitions elsewhere run 160-220ms with the same easing. Under `prefers-reduced-motion` all durations collapse to near zero.

## Do's and Don'ts

### Do:
- **Do** keep alert yellow for a changed row, the change dot/badge, a primary go action, and the active-choice radio dot.
- **Do** draw controls with a 1.5px ink outline and 10px corners; badges and chips with 6px.
- **Do** put state in the biggest type (condensed 700) and machine data in narrow mono.
- **Do** keep the pass light stock in both schemes; invert only the surrounding ground.
- **Do** make row columns fixed so reranking moves rows, not layout.

### Don't:
- **Don't** make a Material-style settings list where state hides in a card subtitle.
- **Don't** color switches yellow; they are ink on paper.
- **Don't** cast shadows from lists, board rows or buttons; only the pass lifts.
- **Don't** use a pill for the active tab; it is an underline bar.
- **Don't** set prose in mono or addresses in the body face.
