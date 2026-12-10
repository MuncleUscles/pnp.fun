# ethpq brand guidelines

The look of ethpq.org from the December 2026 redesign, written so the site, social cards, slides and video can share it. The site's own code for it is in `public/open/style.css`, `public/open/assets/ethpq-design.js` and `public/open/assets/ethpq-nav.js`.

## In one line

Dark ink ground, cream type, one blue accent. A lowercase italic wordmark. A serif for the few things you read big, a sans for everything else, all in sentence case. The ink-drawn lab-coat monkey, pnp.fun's own character, pointing at you. A thin reticle of hairlines holds the page together. Square corners everywhere.

## Colour

| Token | Hex | Use |
|---|---|---|
| Ink | `#0f0e0d` | The ground of every section |
| Deep | `#090908` | The closing band only, one step darker |
| Sheet | `#181714` | A raised panel (cards, the open menu on desktop) |
| Cream | `#dcd5c6` | All type, and the monkey's light parts |
| Quiet | `#958e7f` | Secondary text, labels, captions |
| Line | `#35322b` | Every hairline: the reticle, dividers, button outlines |
| Edge | `#554e40` | A hairline that has to show more (hover) |
| Blue | `#5f73d1` | The accent: the main button, the line under the hero, links that matter |
| Logo blue | `#7488e2` | The "pq" of the wordmark on Ink (`#4f63c6` on Cream) |
| Gold | `#d9a84a` | Gas records only (numbers and charts of gas saved) |

One accent per screen, and it is the blue. Gold only for gas data. No gradients, no glow, no other colours.

## Type: two families, one scale, sentence case

**Geist Serif** for the hero line, section titles and big numbers. **Geist** for everything else: text, menu, buttons, labels. **Geist Mono** only inside code. Nothing in capitals except the small "New" tag. No italics outside the wordmark. All three are by Vercel under the SIL Open Font License; the files and licence are in `public/open/assets/fonts/`.

| Role | Face | Size (web, 1,440 px) | Weight | Line height | Tracking |
|---|---|---|---|---|---|
| Hero line ("I want your agent.") | Geist Serif | fitted to its column, max 120 px | 400 | 1.0 | -0.021em |
| Line under the hero | Geist | 18–22 px | 500, in Blue | 1.35 | 0 |
| Section title | Geist Serif | 32–48 px | 400 | 1.1 | -0.015em |
| Group title | Geist Serif | 24 px | 400 | 1.2 | -0.009em |
| Name of a thing (a point, a track) | Geist | 18 px | 600 | 1.3 | -0.01em |
| Lede | Geist | 17–20 px | 400 | 1.45 | 0 |
| Body | Geist | 15–16 px | 400, in Quiet | 1.5 | 0 |
| Menu, buttons, tabs | Geist | 14 px (phone menu 30 px) | 500 | 1 | 0 |
| Label (under a number, a hint) | Geist | 13 px | 500, in Quiet | 1.35 | 0 |
| Big number | Geist Serif | 36–48 px, tabular figures | 400 | 1.0 | -0.02em |
| Small number (records, bytes) | Geist Serif | 32 px | 400 | 1.1 | -0.01em |

For video at 1920×1080, scale the web sizes by about 1.5 and keep the ratios.

`tokens.css` in this folder has the colours and the type roles as CSS custom properties.

## Name and logo

- The name is written **ethpq**, lowercase. Said aloud it is "eth-P-Q": "eth" as one syllable, then the two letters. Never "E-T-H-P-Q".
- The logo is the wordmark alone: lowercase "ethpq" in a bold italic serif, "eth" in Cream and "pq" in the logo blue `#7488e2` (on Cream: "eth" in Ink, "pq" in `#4f63c6`). No symbol beside it.
- The italic is the wordmark's own; nothing else on the page is set in italics.
- `logo/ethpq-wordmark-on-ink.svg`: Cream and blue, for Ink grounds.
- `logo/ethpq-wordmark-on-cream.svg`: Ink and the darker blue, for Cream grounds.
- `logo/ethpq-wordmark-cream.svg`: all Cream, for one-colour use.
- `logo/ethpq-monogram-pq.svg`: "pq" alone, p in Cream and q in blue, for favicons and avatars (the favicon is `public/open/assets/ethpq-pq.png`).
- Leave clear space around the wordmark of at least the height of its "e" on every side. Do not stretch it, outline it, or recolour "eth" and "pq" the same blue.

## The monkey

- `public/open/assets/ethpq-hero.webp` (1,200×1,381, transparent): the ink-drawn monkey researcher in goggles and a lab coat, pointing at you. He is the same character as on pnp.fun, so he is the only mascot, everywhere.
- Bold brush line, dry-brush fur, flat colour underneath: golden-ochre fur, cream coat with pale blue shadows, red goggles, pens in the breast pocket, curled tail.
- Keep him roughly centred in his space, never stuck to the top or bottom edge, and never cropped at the waist.

## Layout: the reticle

- Two vertical hairlines (Line, 1 px) run down both sides of the content, set in from it by half the side margin.
- Every section starts with a hairline across the full width, and a 13 px cross in Quiet marks where it meets each rail.
- Numbers, track cards and the menu sit in cells of this grid and share its lines; no boxes with fills of their own.
- Square corners everywhere.
- On wide screens the hero is split in two halves: words on the left, the monkey centred on the right.
- The footer closes on the wordmark drawn across the full width.

## Menu

- From 700 px: one compact bar that floats 12 px under the top of the window, only as wide as its contents: the name, the links, the blue button.
- Under 700 px: the bar runs between the rails with the name and a "Menu" button. The open menu fills the screen: links in Geist 500 30 px with a hairline under each and their icon in Blue, the two buttons pinned at the bottom, blue first.
- Icons are Central Icons (square outlined, 1.5 stroke), licensed for use inside the site.

## Buttons

- Main: Blue fill, Cream text, Geist 500 14 px, 44 px tall, square.
- Secondary: no fill, a 1 px Line outline, Cream text.
- In a pair the main one sits on the right; stacked on a phone it comes first.

## Motion

- Things enter once and stay. No scroll hijacking, no parallax.
- Strong ease-outs, `cubic-bezier(.32,.72,0,1)`, 150–300 ms.
- Everything that moves has a reduced-motion path.

## Share cards

`public/open/assets/ethpq-poster-8-wide.jpg` (1200×630) is the link card on every ethpq page, for both `og:image` and `twitter:image`. The monkey fills the height of the centre square on a flat blue disc, and "I WANT YOUR AGENT." lies over its coat in two lines, with "your" in the logo blue. The wordmark is top left and "For a post-quantum Ethereum." top right. An app that crops the card to a square keeps the monkey and the headline and loses only the two corners. The headline ends above the bottom 80 px, where X lays the page title over the picture. `ethpq-poster-8.jpg` (1200×1200) is the centre square on its own, with the second line under the headline, for posts.

The card is a poster, and it is the one place that breaks three rules of this guide, on purpose (Edgars, 10 Dec 2026): the coat fades to Ink under the words, so the words and the monkey are one picture; the headline is in capitals; and it is set in a bold italic serif, the wordmark's voice (Georgia, since Geist Serif has one weight and no italic). None of this carries over to the site.

The source is `cards/share-card.html`: open it in a 1200×630 window (or `?shape=square` in a 1200×1200 one) on a machine that has Georgia, capture the window and save as JPEG. A changed card gets a new file name, because chat apps cache cards by address. `ethpq-poster-7-wide.jpg` is the card before this one; it stays for a while for links that were shared with it.

## Rules for anything public

- ethpq is not affiliated with the Ethereum Foundation. No Ethereum Foundation logos.
- pnp.fun is not an official product of GenLayer Labs or the GenLayer Foundation. GenLayer appears only as "powered by GenLayer" or "judged by GenLayer".
- ethpq's look is separate from GenLayer's.
- There is no token. Credit is nontransferable research points. No bounty or prize figures.
- Live numbers change every hour: read them from ethpq.org on the day and note the time.
