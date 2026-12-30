# Interface

Pearl combines a pale silver (`#E5E9F4`) with slate (`#929DB5`) on an ink background (`#09090E`). The [mark](../web/assets/mark.svg) uses sixteen curved segments around an open center. The same geometry appears on launchers, in the header and in the architecture drawing. The web client bundles Manrope for Latin and Cyrillic. The guide uses Onest and JetBrains Mono. Native clients use platform text styles.

## Navigation

On desktop, the sidebar groups the space switcher, search, navigation and account. Phones use bottom navigation. The web client remembers the last product and channel for each account and space. Product color always appears with a label or icon.

| Product | Accent | Primary action |
| --- | --- | --- |
| Spaces | Pearl · `#E5E9F4` | Open chat |
| Chat | Sky · `#83CFFF` | Send a message |
| Drive | Jade · `#69E4B7` | Upload |
| Events | Rose · `#FF9DAF` | Create an event |
| Calls | Iris · `#A4AFFF` | Join by voice and turn on the camera when ready |

![Chat with a shared photo, an event and a voice message with its transcript](screens/chat.jpg)

The [Pearl design system](../DESIGN.md) defines colors, typography, spacing and interaction across the web, desktop and mobile clients. Open the [interactive catalog](../kit/index.html) locally to try the controls without a server.

## Motion

The entrance ring tightens while held and releases on pointer up. A new message enters from the send button once, even if the server response arrives late. A swipe turns the message slightly toward the reply action. Adding a reaction gives a short burst of light. Removing it stays quiet.

Voice messages use one line. An audio file keeps its title above a full-width timeline. Video controls sit along the bottom of the frame. A transcript opens below the recording, with a single scroll area for the entire conversation. Long transcripts reveal words in groups so the animation stays brief.

In calls the microphone button tracks your voice. The large ring follows the other person. You can drag the camera preview to a new corner, even while it moves. Background artwork pauses during a full-screen call.

The system’s reduced motion setting stills the artwork. Hold the ring, the logo or the download button on the website to change their color together. The resting color returns on release. Two small waves follow the edge of the download button from the contact point.

Sound starts off. The welcome screen and website generate slow chords and a soft stereo texture on the device. A hold slows the transitions and brings in the bass. Drag left or right to move the sound and up or down to change its tone. A brief swell on release restores the original pace. With the logo or Download focused, hold **Space** for the same effect. **Enter** activates the link. Scrolling past the artwork, hiding the page or entering the workspace silences it.

## Documentation

The guide keeps its table of contents beside a single reading column. Pearl identifies the app. Each chapter pairs its accent with a heading and navigation icon. Diagrams label requests, storage and delivery so color is optional.

The offline guide renders a single frame of the entry ring. The message and call views illustrate local examples. The search view runs the same Rust module as the server.

## Rebuild assets

Run `node scripts/identity.mjs` with `rsvg-convert` installed to update launcher icons. Run `node scripts/architecture.mjs` for both diagram themes. Run `node scripts/room.mjs` after changing the shared call view or its language table.
