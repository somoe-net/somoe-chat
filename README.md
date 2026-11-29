# Somoe Chat

**English** | [简体中文](./README.zh-CN.md)

A self-hosted [Matrix](https://matrix.org/) web chat client with a hand-journal washi-tape style interface, designed to work with [Tuwunel](https://github.com/matrix-construct/tuwunel) and other Matrix homeservers out of the box.

- Official website: <https://chat.somoe.net>
- Live demo: <https://chat.somoe.xyz>
- Source code: <https://github.com/somoe-net/somoe-chat>
- Changelog: [CHANGELOG.md](./CHANGELOG.md) (Chinese)

No Matrix SDK required: the client layer (login / sync / rooms / media) is a pure `fetch` implementation of the Client-Server API v3, and the build output is plain static files — clone, edit the config, build, host: four steps to a chat room of your own.

## Screenshots

**Login**

![Login](public/intro/somoe-chat-login.webp)

**Register**

![Register](public/intro/somoe-chat-register.webp)

**Home**

![Home](public/intro/somoe-chat-home.webp)

**Spaces**

![Spaces](public/intro/somoe-chat-space.webp)

**Space Info**

![Space Info](public/intro/somoe-chat-space-info.webp)

**Create Room**

![Create Room](public/intro/somoe-chat-room-create.webp)

**Settings**

![Settings](public/intro/somoe-chat-settings.webp)

**Notification Settings**

![Notification Settings](public/intro/somoe-chat-settings-notice.webp)

**Dark Mode**

![Dark Mode](public/intro/somoe-chat-dark-mode.webp)

**AMOLED Mode**

![AMOLED Mode](public/intro/somoe-chat-amoled-mode.webp)

## Highlights

- **Multiple login channels**: password login, SSO (OpenID Connect), QR-code login (MSC4108), guest access; open registration (invite code + email verification) with nickname / Matrix ID registration flows; the login page's server dropdown supports a federated-homeservers group (accounts from other servers can sign in directly)
- **Messaging**: replies and threads, message editing and redaction, text-selection quoting, emoji reactions, @mentions, Markdown rendering with code syntax highlighting, spoiler text, GFM tables, polls, forwarding, bookmarks, message action menus (right-click / hover / long-press)
- **Multimedia**: image / file / voice messages (waveform visualization), sticker packs, Lottie animations, image lightbox, link preview cards, text-to-speech
- **LX share cards**: parsing for four share protocols (music / article / status / friend-link), with card and rich-text rendering modes, globally switchable
- **Room management**: room QR-code invites, bulk invites, member panel, room notes and pinning, topics and notification settings, room statistics, room search
- **Data journal**: chat history export (Markdown / self-contained HTML, with a stats grid, 24-hour activity distribution, and top-speaker board), session and device management
- **Experience details**: light / dark / AMOLED themes with accent color palettes, UI scaling, chat width, app-lock PIN, notification history panel, festive effects, double-tap quick reactions, edge-to-edge mode

## Tech Stack

- Vue 3 + TypeScript + Vite
- Tailwind CSS 4
- Hand-rolled Matrix client layer (login / sync / rooms / media / E2EE reserved)
- Lightweight dependencies: lottie-web, qrcode, jsqr, fflate, etc.

## Documentation

- [Getting Started](./docs/快速开始.md) (Chinese) — environment, installation, development, build, deployment (with an nginx example), configuration, local storage keys
- [Architecture Overview](./docs/架构简介.md) (Chinese) — directory structure, layering, sync data flow, message rendering pipeline, state and persistence

## Local Development

```bash
pnpm install
pnpm dev     # dev server, default http://localhost:5173
pnpm build   # type check + production build, output in dist/
```

## Configuration

All configuration lives in `src/config/`; edit it before building:

- [`chat.config.ts`](./src/config/chat.config.ts) — global config: branding, default homeserver, sync parameters, UI sizes, etc.
- [`instance.ts`](./src/config/instance.ts) — site instance config: federated homeservers list, about-page links and owner card, registration contact email, auto-join rooms (clean template in [`instance.example.ts`](./src/config/instance.example.ts))

Most personalization options hide their UI automatically when left empty: an empty federation list hides the federated-homeservers sections on the login and about pages, a `null` owner card hides the owner card on the about page, and an empty contact email hides the registration contact entry.

## Deployment

The `dist/` produced by `pnpm build` is plain static files — host it with any static server or reverse proxy (see the nginx example in [Getting Started](./docs/快速开始.md)); it can also be packaged as a desktop client for distribution.

## Asset Copyright & Disclaimer

The **code** in this repository is open-sourced under the [MIT License](./LICENSE); the license does not cover assets — the built-in emoji / sticker / animation assets are copyrighted by their respective owners:

- **QQ / WeChat-related emoji assets and data**: the QQ animations in `public/sticker_library/dotlottie/` and `posters/`, the emoji data in `src/config/qqface.ts` / `qqfaceNt.ts` / `wechatEmoji.ts`, and the data provided by the `qface` and `wechat-emojis` dependencies are copyrighted by Tencent, provided for personal study and research only, and must not be used commercially. The related features are disabled by default (the corresponding lines in `src/config/packs.ts` are commented out); whether to enable them is up to the user, who bears the resulting copyright responsibility.
- **Character sticker packs** (M1 / M4 / Bai / Lan): copyrighted by the artists, for personal communication only.
- **Lottie animation assets** (`dotlottie/` / `posters/`): copyrighted by their respective owners.

### Takedown

If you believe any content in this repository infringes your legitimate rights, please contact us via [GitHub Issues](https://github.com/somoe-net/somoe-chat/issues) or the author's blog <https://somoe.xyz> with a statement of your rights; the relevant content will be removed as soon as possible after verification.

## License

[MIT](./LICENSE)
