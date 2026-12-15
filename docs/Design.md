# Corona design

![Corona host on macOS](screens/mac.png)

## Visual identity

The solar ring is the common visual cue. Its threads contract while held and release into the surrounding darkness. The mark reduces the same geometry to a small radial aperture. Use [the vector mark](../web/assets/mark.svg) at navigation sizes and [the app icon](../web/assets/app-1024.png) for a launcher.

The web apps use Manrope, served from the local installation. Native controls use the platform type system. The iOS and Android clients draw their own curves. The browser samples the original closed filaments in WebGL 2 and falls back to 2D drawing. The Mac app shares the Swift drawing code with iOS.

| Role | Value | Use |
| --- | --- | --- |
| Night | `#090605` | Immersive entry screen |
| Ground | `#0D0B0A` | Work surfaces |
| Raised | `#1A1715` | Forms, sheet surfaces and attachments |
| Paper | `#FFFAF4` | High-emphasis text and icons |
| Muted | `#BDB2AB` | Times, descriptions and context |
| Solar | `#FF9856` | Spaces, hosting and the shared entrance |
| Sky | `#79CCFF` | Chat and channels |
| Jade | `#64E3AF` | Drive and shared files |
| Rose | `#FF94B1` | Events and responses |
| Iris | `#BCA2FF` | Calls, audio and active rooms |
| Alert | `#FF9187` | Errors and destructive actions |

## Product family

**Spaces** keeps the sculpture next to the group name. The channel list, people and next gathering occupy the area directly below it. On a phone the composition stacks.

**Chat** reserves the center for the conversation and the bottom edge for writing. The wide layout exposes channels, people, events and attachments. A narrow layout moves these into the channel picker and members sheet. A person reading earlier posts can return to the newest messages when ready.

**Drive** gives images their own crop and shows filenames alongside size and sender. The web app offers grid and list views. Phone clients use platform file pickers and sharing controls.

**Events** separates upcoming and past plans. The web calendar highlights dates with events. The phone list keeps attendance within a tap of the event. An event announcement, a calendar row and a response all refer to the same event.

**Calls** draws a violet waveform above the live roster and upcoming events. The active call gives the screen to the people. In audio mode a ring around the initials responds to voice level. Video fills a tile. In a tall two-person layout, each participant has the full width. Expanding one feed shows the entire uncropped frame while keeping everyone in the conversation. A microphone icon signals mute independently of color. A minimized web call keeps one persistent return button.

![Two participants in the sample voice call](screens/voice.jpg)

**Search** borrows the active product color for the input. Results retain the color and icon of their destination. The first line names the item and the next line gives context. A text label distinguishes related-only matches.

**Mac** puts Start local network above Open Corona and Join a space. The launcher shows its version on the first screen. When sharing is active the first button changes to Invite someone, and a separate Stop control appears. The ring takes the place of introductory copy. Share app, the demo and backup tools sit outside the primary flow. A guest with a saved connection can return directly to the group.

**Invitations** use the same name and input behavior on desktop and in the browser. A pasted credential becomes a short Wi-Fi label. The active invitation is replaced with a confirmation after the other person joins. Help appears when a specific connection fails. The download guide puts both roles on the first screen.

## Motion and access

Honor reduced motion. The landing screen, Spaces and Calls have a pause control in the browser. The landing ring changes color as a visitor focuses a product. Background artwork pauses outside its visible region. Keep ambient animation out of long reading and editing tasks. Primary paths have keyboard controls on the web. Color is paired with words, icons or a selection state.

Web colors live in [spectrum.css](../web/spectrum.css). The shared [icon generator](../scripts/identity.mjs) creates the web app icons and installation manifests. The product screenshots in this folder are captures of a temporary sample group.
