# DotBase design system (2026-12 redesign)

Source of truth for the look: `src/design.css` (loaded last). `phone.css` (iPhone DotBase) inherits it;
DB Music (SwiftUI, `ios/`) should mirror the tokens below.

## Direction
- Who: someone at home in the evening, moving between music, films, lessons, photos and the night sky.
- Feel: a quiet room at night. Dark and calm; colour appears only where a world lives.
- Signature: **the dot**, taken from the logo, "Good evening." and the splash (a big ball that shrinks to a dot).
  - world rail: active world = 6px dot on the rail edge
  - section menu: active tab = 6px dot; section title ends in a dot ("Music.")
  - eyebrow labels start with a dot
  - shuffle/repeat on = 4px dot under the icon
  - world switch = a dot of the world colour grows from the click point and fades (520ms, transform+opacity)
  - icon holders are circles (doors, rail, chips, toasts)
- Never changes: logos and icons, the 7 world colours, the Azerbaijan star for favourites (music orange), DM Sans, dark + light.

## Layout (desktop)
`64px rail | 214px section menu | content`. The home page has no rail: the doors are the navigation.
Separate apps (`--app music` etc.) and iPhone have no rail.

## Tokens
| Role | Dark | Light | Swift (dark) |
|---|---|---|---|
| night (canvas) | #0a0b0f | #f4f5f9 | Color(red: 0.039, green: 0.043, blue: 0.059) |
| night-in (inputs) | #07080b | #eceef4 | |
| hull (level 1) | #111319 | #ffffff | Color(red: 0.067, green: 0.075, blue: 0.098) |
| hull-2 (level 2) | #171a22 | #f7f8fb | |
| hull-3 (menus, modals) | #1d212b | #ffffff | |
| seam / 2 / 3 (borders) | ink at 6% / 10% / 16% | #14161e at 6 / 10 / 16% | .white.opacity(0.06 / 0.10 / 0.16) |
| ink / haze / ash / fog (text) | #ecedf2 / #9a9fb0 / #646a7b / #444a58 | #14161e / #596077 / #8b91a5 / #b4b9c7 | |

Worlds: edu #2f93d6, music #ff5b37, tv #8b4af0, media #19c0e6, star #5d67ee, link #6a2ae0, iptv #e5242f,
store #e2449a, pdev #f2b01e. A world's colour is the accent only inside that world.

Radius: 6 / 10 / 14 / 20 (circles for icon holders). Spacing unit 4px.
Depth: borders + small surface shifts; shadow (`--float`) only on menus, modals, toasts.
Motion: ease `cubic-bezier(.2,.8,.2,1)`; 120ms hover, 200ms state, 420ms reveal; respect reduced motion.
Type: DM Sans. Page title 32/800/-0.9px, greeting 46/800/-1.6px, labels 11/700 uppercase +1.3px, numbers tabular.

## Components
- **Door** (home world tile): hull surface, seam-2 border, circular icon holder at 15% world colour,
  a 2px "light under the door" in the world colour; on hover the world colour rises from the bottom
  (opacity only) and the icon holder fills solid.
- **Rail button**: 40px circle, icon at 55% world colour; hover 12% tint; active 18% tint + edge dot.
- **Tab**: 38px, radius 10; active = 11% accent tint + dot on the right.
- **Button**: 38px, radius 10, hull-2 + seam-2; primary = accent fill.
- **Focus**: 2px accent outline, offset 2px, keyboard only.
