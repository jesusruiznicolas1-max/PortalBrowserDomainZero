# Orbit dual-engine proxy

A local Node.js demo with **Scramjet (default)** and **Ultraviolet** engines and a **Libcurl (default)** / **Epoxy** transport selector. Transport preference is stored in browser localStorage.

## Install and run

Requires Node.js and npm. From this directory:

```sh
npm install
npm start
```

Open http://localhost:8080 . For access from another device, use HTTPS and configure the server bind address appropriately. The server intentionally binds to localhost by default.

## Notes

- This project retains the original Scramjet 1.x / Ultraviolet 3.x / bare-mux 2.x architecture. It pins **Libcurl 1.x** to match the older bare-mux interface; newer Libcurl 2.x uses the newer proxy-transports interface and is not a drop-in replacement.
- Epoxy 2.x is retained for the same reason. Do not upgrade these transports to newer major versions without migrating the architecture.
- The `/wisp/` WebSocket endpoint is hosted locally by wisp-js.
- Engine and transport selections are independent. Switching transport changes the connection for subsequent requests; reload the active website if needed.
- This update has been syntax checked but not end-to-end tested against installed npm dependencies; compatibility may vary by package version.
- Use only with websites and networks you are authorized to access.

## Tabs and search (1.2)
- Non-URL input searches DuckDuckGo.
- The tab bar keeps separate iframe sessions and lets you add, switch, and close tabs.
- Standard `target="_blank"` links in accessible proxied documents open a proxy tab.
- Popup permission is deliberately omitted from the iframe sandbox to prevent native-browser popups. Some sites using scripted popups, cross-origin frames, or restrictive browser policies may not open new tabs; browser restrictions can prevent interception.
- Engine changes apply to the active tab; transport is shared by all tabs.

## Interface layout

`index.html` is at the root of the project. The server serves it at `/`, while JavaScript, service workers, and the favicon remain in `public/`. The Orbit branding header is hidden when browser tabs are open. Tabs attempt to show the favicon of the loaded page (subject to proxy and site restrictions).
