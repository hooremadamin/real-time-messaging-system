# BRAND.md — Pulse

<p align="center"><img src="docs/brand/pulse-logo-dark.svg" alt="Pulse — You just got a Pulse!" width="320"></p>

**Pulse** is the project's name: a real-time chat for phones on the same Wi-Fi, served by one laptop.
For colours, glass, type and components see [DESIGN.md](DESIGN.md); this file covers the name,
logo, voice and where the brand appears.

---

## 1. Name and signature

| | English | Arabic |
|---|---|---|
| Name | **Pulse** | **نبض** (Nabd, "pulse") |
| Signature line | **You just got a Pulse!** | **وصلتك نبضة!** ("A pulse reached you!") |
| One-line description | Chat with your classmates on this Wi-Fi. | تواصل مع زملائك على شبكة الواي فاي نفسها. |

**Why "Pulse"** (useful for the presentation):
- **The heartbeat is real.** The server pings every phone every 4 seconds and drops one that
  stops answering. That heartbeat (ping/pong) is a pulse.
- **Every message is a beat.** It goes out, the server answers with an ack, and the other phone
  sends back a "delivered" receipt.
- **Short and clear in both languages.** "Pulse" and "نبض" mean the same thing.

**Writing it:**
- Always "Pulse", with a capital P. Never "PULSE", "pulse" or "Pulse App".
- "a Pulse" means a message: "You just got a Pulse!", "Send Alice a Pulse".
- Arabic: "نبض" is the name; "نبضة" (one beat) is a message.

---

## 2. Logo

| File | Use |
|---|---|
| [`docs/brand/pulse-logo-dark.svg`](docs/brand/pulse-logo-dark.svg) | Mark, name and signature on navy: slides, README, the dashboard |
| [`docs/brand/pulse-logo-light.svg`](docs/brand/pulse-logo-light.svg) | Same on white: **the PDF report** and printed pages |
| [`docs/brand/pulse-mark.svg`](docs/brand/pulse-mark.svg) | The mark alone, no background |
| [`docs/brand/pulse-icon.svg`](docs/brand/pulse-icon.svg) | App icon (same as `client/public/icon.svg`): browser tab, phone home screen |

**The mark:** a chat bubble (a message) with a heartbeat line through it (the connection is alive).
On dark backgrounds the bubble is mint `#4fe0a8` with a navy line. On white it's deep teal
`#1b6a56` with a white line, because mint on white is too faint (1.7:1).

**Rules:**
- **Clear space:** at least the bubble's tail height on every side.
- **Minimum size:** 16 px for the mark alone, 120 px wide for the full logo.
- **Don't:**
  - recolour it outside these two versions;
  - stretch it, add shadows or outlines, or rotate it;
  - put the mint version on a light background.
- **Font in the logo files:** the wordmark uses the system font (Segoe UI on Windows). For the
  PDF, export from a Windows browser, or convert the text to outlines, so it looks the same
  everywhere.

---

## 3. Colours (from DESIGN.md)

| Role | Colour |
|---|---|
| Pulse mint (brand accent) | `#4fe0a8` |
| Night navy (background) | `#0b1220`; `#0d1524` for the icon |
| Deep teal (my messages; logo on white) | `#1b6a56` |
| Text on dark | `#eef2f8` |
| Ink on light | `#142033` |

---

## 4. Voice

Pulse talks like a helpful classmate: short, plain and calm, saying what happens next.

| Do | Don't |
|---|---|
| "You're offline. Messages you write are kept on this phone and sent when you're back." | "Network error: socket closed (1006)." |
| "Not sent. Tap Retry." | "Delivery failure." |
| "You just got a Pulse!" (only when it's true: there's an unread message) | Using the signature as decoration everywhere |

The signature line is used **only when a message has actually arrived**, so it stays meaningful.

---

## 5. Where the brand appears

| Place | What it shows |
|---|---|
| Login screen | The mark (its heartbeat line draws itself once; no animation with reduced motion), "Pulse", the one-line description |
| Browser tab | "Pulse"; **"(3) You just got a Pulse!"** while messages are unread (logic in `client/src/lib/brand.ts`, with tests) |
| Tab icon / phone home screen | `icon.svg` |
| Server dashboard | Mark + "Pulse · Server dashboard" |
| Server console | "Pulse server is running" |
| README | Logo at the top |
| Report and slides | `pulse-logo-light.svg` (report), `pulse-logo-dark.svg` (slides) |

---

## 6. For the presentation

**One-sentence pitch:**
> Pulse is a real-time chat for phones on the same Wi-Fi. Every message is acknowledged, survives
> airplane mode, and arrives exactly once, in JSON or our own binary protocol.

**Opening line:** "Let's send a Pulse." Send a message from one phone; the other phone's tab
says "You just got a Pulse!"

Still to do: a native Arabic speaker should check "وصلتك نبضة!" and the Arabic wording.
