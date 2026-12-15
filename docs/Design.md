# Interface

The [mark](../web/assets/mark.svg) uses sixteen curved segments around an open center. The same geometry appears on launchers, in the header and in the architecture drawing. The web client bundles Manrope for Latin and Cyrillic. The guide uses Onest and JetBrains Mono. Native clients use platform text styles.

## Navigation

The desktop rail keeps the active space, search, product switcher and account in one column. Phones use bottom navigation. The web client remembers the last product and channel for each account and space. Product color always appears with a label or icon.

| Product | Accent | Primary action |
| --- | --- | --- |
| Spaces | Violet · `#BC9AFF` | Open chat |
| Chat | Sky · `#83CFFF` | Send a message |
| Drive | Jade · `#69E4B7` | Upload |
| Events | Rose · `#FF9DAF` | Create an event |
| Calls | Iris · `#A4AFFF` | Join by voice or video |

![Chat, attachments and one-click replies](screens/chat.jpg)

## Motion

The entrance ring tightens while held and releases on pointer up. Product focus changes its color. A new message enters once. A speaking indicator follows audio level. Background artwork pauses during a full-screen call. Reading and composing stay still.

Use the motion control to pause the ring or wave. The system’s reduced motion preference suppresses the default animations.

## Documentation

The guide keeps its table of contents beside a single reading column. Violet identifies the app. Each chapter pairs its accent with a heading and navigation icon. Diagrams label requests, storage and delivery so color is optional.

The offline guide renders a single frame of the entry ring. The message and call views illustrate local examples. The search view runs the same Rust module as the server.

## Rebuild assets

Run `node scripts/identity.mjs` with `rsvg-convert` installed to update launcher icons. Run `node scripts/architecture.mjs` for both diagram themes. Run `node scripts/room.mjs` after changing the shared call view or its language table.
