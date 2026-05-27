# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

A Chrome extension (Manifest V3) that adds bulk-delete to Notion AI chats and ChatGPT conversations. It is **working and stable**. Do not refactor, restructure, or "improve" it without an explicit request to do so.

## Loading the extension

No build step. Load unpacked at `chrome://extensions` → Developer mode → Load unpacked → select this folder. After any file change: click the refresh icon on the extension card, then hard-reload (`Ctrl+Shift+R`) the target site.

## How it works

`content.js` is one self-contained IIFE injected into both sites. Platform is detected at runtime:

```js
const PLATFORM = window.location.hostname.includes('notion.so') ? 'notion' : 'chatgpt';
```

The two platform objects (`notion`, `chatgpt`) implement the same two-method interface:
- `getAllRows()` — returns DOM elements representing individual chats
- `deleteRow(row)` — deletes one chat, resolves when the row is gone

Everything else (toolbar, checkboxes, MutationObserver, `Alt+N` shortcut, bulk delete loop) is shared and platform-agnostic.

## Deletion strategies — do not change without good reason

**ChatGPT**: calls `PATCH /backend-api/conversation/{id}` with `{ is_visible: false }` and a Bearer token fetched from `/api/auth/session`. This is intentionally a direct API call — no UI navigation. Changing it back to click-through UI will make it dramatically slower.

**Notion**: tries `row.focus()` first (80ms wait) to reveal the hover-only dots button. Falls back to clicking the row to navigate to it (300ms wait), which makes it the active row and causes Notion's React to render the action buttons. The dots button (`[aria-label="Delete, rename, and more…"]`) only exists in the DOM for the currently active/hovered row — it is not hidden by CSS, it is not rendered at all for inactive rows.

## Critical selectors

| Platform | Purpose | Selector |
|---|---|---|
| Notion | Chat rows | `.notion-sidebar-chat-item` |
| Notion | Dots button | `[aria-label="Delete, rename, and more…"]` |
| Notion | Delete menu item | `[role="menuitem"]` containing `.trash` or `[class*="trash"]`, excluding `.notion-sidebar-chat-item` |
| Notion | Confirm button | `.notion-dialog-renderer-accept-item` |
| ChatGPT | Chat rows | `nav li` containing `a[href*="/c/"]` |
| ChatGPT | Conversation ID | extracted from `a[href]` via `/c/([a-zA-Z0-9-]+)` |

## MutationObserver loop prevention

The observer disconnects before any DOM mutation we cause, then reconnects after. It also filters out mutations whose only added nodes are `.nlcd-checkbox` or `#nlcd-toolbar`. Removing either guard will cause an infinite loop that crashes the tab.

## `background.js`

Present but unused. Do not delete it; ignore it.
