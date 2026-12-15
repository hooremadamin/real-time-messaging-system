# DESIGN.md — "Night Ink Glass"

The look of **Pulse** (name, logo and voice: see [BRAND.md](BRAND.md)).

The design system for the chat app (`client/`) and the server dashboard (`server/public/dashboard.html`).
The source of truth for values is `client/src/styles.css` (`:root`). This file explains them.
A matching design system, **"Night Ink Glass"**, exists in Google Stitch (project
"Real-time LAN chat - glass design system"), for mockups only.

---

## 1. The idea in one line

**Dark frosted glass for the frame, light paper for reading.** A calm navy night with two
soft glows behind real glass panels; messages sit on light "paper" so long reading is easy.

Who it is for: four classmates and a TA, on phones over the lab Wi-Fi, often for the first
time. So: the answer first, plain words, nothing on screen that is not needed.

---

## 2. Colour tokens

| Token | Value | Used for |
|---|---|---|
| `--bg` | `#0b1220` | Page background (night navy) |
| `--bg-glow-1..4` | mint `.30`, indigo `.30`, violet `.22`, sky `.20` | The **aurora**: four soft glows that drift very slowly behind everything, so the glass has colour to blur |
| `--glass` | `rgba(12,20,36,.42)` | Smoky glass: chat list, headers, composer, login card |
| `--glass-strong` | `rgba(16,25,42,.80)` | Sheets (dialogs), over a dimmed and blurred chat |
| `--glass-edge` | `rgba(255,255,255,.18)` | 1 px lit edge on every glass panel |
| `--glass-light` | inset top highlight, white `.22` | The "lit" top edge that makes glass read as glass |
| `--paper` | `rgba(255,255,255,.90)` + faint mint / indigo / violet washes | Message thread: bright frosted paper |
| `--text` / `--text-muted` | `#eef2f8` / `#a9b4c7` | Text on glass |
| `--ink` / `--ink-muted` | `#142033` / `#46526a` | Text on paper |
| `--accent` / `--accent-ink` | mint `#4fe0a8` / `#062a1c` | Primary buttons (with a sheen and soft glow), selected tab, unread badge |
| `--own` | `#1b6a56` (gradient from `#1f7a62`) | My bubbles (white text) |
| other bubbles | white `95% → 86%` with a white edge | Other people's bubbles (ink text) |
| `--danger` / `--danger-ink` | `#c22f3b` / `#9e1f2b` | Red buttons / the words "Not sent" on paper |
| `--warn-bg` / `--warn-ink` | `#fff3d6` / `#5b3c00` | Offline banner |

### Contrast (WCAG 2.x, main text needs 4.5:1)

Each pair is measured against the **worst** background the blur can average. For glass, that's
a glow at full strength right under the panel. For paper, it's plain navy under it plus the
washes stacked.

| Pair | Worst ratio |
|---|---|
| `--text` on glass | 9.0:1 |
| `--text-muted` on glass | 4.8:1 |
| `--ink` on paper | 10.7:1 |
| `--ink-muted` on paper | 5.1:1 |
| `--danger-ink` on paper | 5.1:1 |
| `--ink-muted` on the day pill | 7.1:1 |
| `--ink-muted` placeholder in the message box | 5.4:1 |
| white on my bubbles | 5.2:1 (top of gradient) |
| ink on other bubbles | 15.8:1 |
| `--text` / `--text-muted` on a sheet | 9.4:1 / 5.1:1 |
| `--accent-ink` on `--accent` | 9.3:1 |
| white on `--danger` | 5.6:1 |

Why the message box stays frosted **white** rather than clear: a clear box with light text would
drop the placeholder to 3.6:1.

Any new colour pair must have its ratio added here **and** in the comment at the top of `styles.css`.

---

## 3. Glass recipe

```css
background: var(--glass-sheen), var(--glass);  /* sheen 8% → 0%, over a 42% smoky tint */
backdrop-filter: blur(26px) saturate(170%);    /* strong blur; saturate makes the aurora glow through */
border: 1px solid var(--glass-edge);           /* 18% white: the lit edge */
border-radius: 16px;
box-shadow: inset 0 1px 0 rgba(255,255,255,.22),  /* light catching the top edge */
            0 18px 44px rgba(0,0,0,.38);          /* panels float above the aurora */
```

Rules:
- Glass needs something behind it: the aurora (`body::before`) is always there. It drifts over 38 s; reduced motion stops it.
- Ghost buttons, the day pill and the message box are small frosted pieces (12 px or 10 px blur) on top.
- **No scrollbars on glass** (`scrollbar-width: none`); wheel, touch and keys still scroll.
- Sheets use `--glass-strong` (80%); the page behind is dimmed 45% and blurred 6 px, so the chat shows through but never competes.
- `prefers-reduced-transparency: reduce` → every panel becomes solid (`#142036`), no blur, and the thread becomes solid paper `#f3f6fb`.
  (On Windows this follows Settings → Personalisation → Colours → *Transparency effects*.
  If it is off, the app looks solid on purpose.)

---

## 4. Type, shape, space

| | Value |
|---|---|
| Font | System UI stack, with `Noto Sans Arabic` / `Segoe UI` for Arabic (no web fonts: the app must load fast over LAN) |
| Body | 16 px / 1.45 |
| Small (times, ticks) | 12 px minimum |
| Radius | 16 px panels, 10 px small items, 18 px bubbles, full pill for buttons and chips |
| Gap | 12 px base |
| Touch targets | 44 × 44 px minimum |
| Focus | `0 0 0 3px rgba(79,224,168,.55)` ring, always visible on keyboard focus |

---

## 5. Components

**Chat list (glass).** Avatar with initials, name, last message preview, time, unread badge
(mint, with the number — never a dot alone).

**Thread (paper).** Day pills ("Today"); bubbles with time and status.

**Message status — always icon + word, never colour alone:**

| State | Shown as |
|---|---|
| Sending | clock icon + "Sending…" |
| Sent | one tick + "Sent" |
| Delivered | two ticks + "Delivered" (groups: "Delivered to 2 of 3") |
| Failed | warning icon + "Not sent", red edge, **Retry** and **Remove** buttons |

**Connection chip.** Always visible: dot + "Online" / "Connecting…" / "Offline". When offline,
a plain banner says what happens: "You're offline. Messages you write are kept on this phone and sent when you're back."

**Composer (glass).** Rounded field "Write a message", round mint send button with a label for
screen readers. Enter sends, Shift+Enter makes a new line.

**Sheets.** Native `<dialog>`; focus moves in, Escape closes, focus returns to the opener.

**Tabs.** One Tab stop, arrow keys, Home/End; arrows flip in Arabic.

**Server dashboard.** Plain cards, one number each, with a one-line hint under anything a
newcomer would not understand ("Waiting for delivery: stored, but a recipient's phone has not
confirmed it yet"). The waiting card turns amber when above 0 — and still shows the number.

---

## 6. Motion

- Short and soft: 220 ms ease-out for sheets and new bubbles, 120 ms for button presses.
- `prefers-reduced-motion: reduce` → no movement, only instant changes.

---

## 7. Language and direction

- English and Arabic. `dir="rtl"` flips the whole layout; Arabic digits and plural forms
  (`ساعتين`, `٤ رسائل`).
- Names and message text are wrapped in `<bdi>` so English names sit correctly in Arabic and
  the other way round.
- Arabic wording still needs a native speaker's check.

---

## 8. Layout

| Width | Layout |
|---|---|
| ≤ 860 px (phones) | One pane at a time: the list, or the open chat with a back button |
| > 860 px | List on the left (300–380 px), chat on the right |

Checked at 1440 × 900, 1280 × 800 and 375 × 812.

---

## 9. Checklist for any new screen

1. Could a first-time visitor tell what it is and what to do next?
2. Is anything on screen that does not need to be?
3. Works at phone size, from the keyboard, and in Arabic?
4. Every state shown with an icon **and** words?
5. Contrast ratio written down for any new colour pair?
6. Glass has no scrollbar; reduced transparency and reduced motion still look right?
