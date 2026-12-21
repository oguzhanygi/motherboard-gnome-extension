# Motherboard

Clipboard manager and emoji/emoticon/symbol picker for **GNOME Shell 51**.

![Motherboard Clipboard (Dark)](docs/clipboard-dark.png)

![Motherboard Clipboard (Light, Bottom Dock)](docs/clipboard-light.png)

## Features

- **Docking & Floating**: Dock to any of the four screen edges with configurable **Edge Margin**, or open as a floating window at the mouse cursor (drag any edge or corner to resize, or drag the header to move).
- **Clipboard**:
  - Captures text, code, links, emails, phone numbers, inline SVGs (with vector preview), colors (with **HEX / RGB / HSL** format conversion), emojis, images, files and file paths.
  - Quick-paste slots `1`–`9`.
  - Card context menu with all actions for that item.
  - Smart card actions: open links in your browser, compose emails (`mailto:`), and call phone numbers (`tel:`).
  - Alternate text action: **Paste Without Formatting** (default), or **Paste Trimmed**.
  - Configurable default file action: **Paste as Path** or **Paste as File**.
  - Live search & filters.
  - Pinning.
- **Copy Color**: Native GNOME eyedropper to pick any color from the screen and copy it to the clipboard in `HEX`, `RGB`, or `HSL`.
- **Emoji Picker**: Catalog with 9 categories and a skin tone selector.
- **Emoticons**: Western ASCII emoticons and Japanese kaomoji with 9 categories.
- **Symbols**: Unicode symbols (Math, Arrows & Keys, Currency, Punctuation, Greek, Fractions & Powers, Misc & Legal).
- **Privacy & Behavior**:
  - Incognito mode with timer (off / 5m / 15m / 30m / 1h).
  - Auto-expire for unpinned clipboard items (never / 1h / 6h / 24h / 7d).
  - App exclusion list (pre-populated with common password managers, disabled by default).
  - Paste on Selection, configurable history limits, and optional disk persistence (`~/.local/share/motherboard`).
- **Top Bar Icon**: Left-click toggles Motherboard, right-click opens Preferences, middle-click toggles Incognito.
- **Theme & Blur**: Automatically follows GNOME's Light/Dark system style (`color-scheme`) and accent color, and integrates natively with **Blur my Shell** with a built-in blur fallback (`Follow Blur my Shell`, `Always On`, or `Off`).
- **Languages (15)**: English (`en`), Turkish (`tr`), German (`de`), French (`fr`), Spanish (`es`), Japanese (`ja`), Brazilian Portuguese (`pt_BR`), Simplified Chinese (`zh_CN`), Russian (`ru`), Italian (`it`), Korean (`ko`), Polish (`pl`), Ukrainian (`uk`), Dutch (`nl`), and Arabic (`ar`).

## Shortcuts

Global shortcuts are configurable in **Preferences → Shortcuts**.

![Motherboard Shortcuts](docs/shortcuts.png)

## Install

```bash
make install
```

Log out and back in on Wayland (`gnome-session-quit --logout`), then enable:

```bash
gnome-extensions enable motherboard@oguzhanygi.github.io
gnome-extensions prefs motherboard@oguzhanygi.github.io
```

---

Full disclosure: it was built with AI assistance.
