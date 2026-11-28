---
version: 1
slug: "webroot-index-html"
primary_target: "webroot/index.html"
related_targets: []
---

# Surface: Tailscaled WebUI (webroot/index.html)

Scope: the whole module WebUI (Status, Peers, Exit node, Settings plus Logs). Visitor mode: Operate.
Audience/job: a rooted-Android user checks and changes the root tailscaled from the phone in a short, one-handed session (see PRODUCT.md).
Constraints: plain HTML/CSS/JS, offline (self-hosted fonts only), every action through webui.sh (docs/webui-api.md), works in WebUI X and KernelSU WebUI, honours host insets.
Memorable moment: the boarding pass that is this phone's tailnet identity, and the peer board that reranks in place and holds changed rows lit until noticed.
Unresolved: none.

## Direction contract

THESIS: This phone holds a boarding pass for its route across the tailnet, and its peers are a live gate board. It refuses the category default of a Material settings list where state hides in a card subtitle.

OWN-WORLD: Ink #0B0D10, slate #1C2127, steel #6B7178, panel #E6E8EB, surface #FFFFFF, alert #FFD400 reserved for change and the active choice. A condensed DIN-like grotesk (Barlow Condensed) for display values, Barlow for body, condensed tabular mono for addresses and numbers. A segmented pass with perforation and a scan block drawn from the node key. Board rows on a fixed column grid. Square-ish 6-10px radii, hairline rules, no shadows except the pass lift.

STORY: Within one glance the user knows whether the daemon runs, whether this node is connected, its IP, and through which exit node and relay. They flip a preference, pick an exit node, see which peer just changed, and sign in or out without a terminal.

FIRST VIEWPORT: Top bar with the title and a live daemon chip. Below it the pass: tailnet and state badge; FROM hostname to TO exit node (or TAILNET) in large condensed type; segments IPv4 / RELAY / PEERS / UP; the scan block; under the perforation the full-width Connect/Disconnect action. Then the first quick switches. Bottom navigation: Status, Peers, Exit node, Settings.

FORM: Boarding pass and gate board, chosen from the hand (dealt challenger, catalog vernacular-ephemera-boarding-pass-and-gate-board) over assigned Airmail; seed:f87679b8450abf6c. Signature interaction: board rows rerank in place (FLIP) when a peer changes state, and the changed row stays lit in alert yellow until tapped or viewed. Motion grammar: 180-220ms ease-out state transitions only, row moves, switch settle; none under reduced motion.

FINISH: unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance
