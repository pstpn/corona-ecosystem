# Corona design

![Corona host on macOS](screens/mac.png)

## Visual identity

The solar ring is the common visual cue. Its threads contract while held and release into the surrounding darkness. The mark reduces the same geometry to a small radial aperture. Use [the vector mark](../web/assets/mark.svg) at navigation sizes and [the app icon](../web/assets/app-1024.png) for a launcher.

The web apps use Manrope, served from the local installation. Native controls use the platform type system. The iOS and Android clients draw their own curves. The browser samples the original closed filaments in WebGL 2 and falls back to 2D drawing. The Mac host shares the Swift drawing code with iOS.

| Role | Value | Use |
| --- | --- | --- |
| Night | `#090605` | Immersive entry screen |
| Ground | `#0D0B0A` | Work surfaces |
| Raised | `#1A1715` | Forms, sheet surfaces and attachments |
| Paper | `#FFFAF4` | High-emphasis text and icons |
| Muted | `#BDB2AB` | Times, descriptions and context |
| Ember | `#FF9657` | Primary action, selected state and activity |
| Alert | `#FF9187` | Errors and destructive actions |

## Product family

**Spaces** keeps the sculpture next to the group name. The channel list, people and next gathering occupy the area directly below it. On a phone the composition stacks.

**Chat** reserves the center for the conversation and the bottom edge for writing. The wide layout exposes channels, people, events and attachments. A narrow layout moves these into the channel picker and members sheet. A person reading earlier posts can return to the newest messages when ready.

**Drive** gives images their own crop and shows filenames alongside size and sender. The web app offers grid and list views. Phone clients use platform file pickers and sharing controls.

**Events** separates upcoming and past plans. The web calendar highlights dates with events. The phone list keeps attendance within a tap of the event. An event announcement, a calendar row and a response all refer to the same event.

## Motion and access

Honor reduced motion. The landing screen and Spaces have a pause control in the browser. Background artwork pauses outside its visible region. Keep ambient animation out of long reading and editing tasks. Primary paths have keyboard controls on the web. Color is paired with words, icons or a selection state.

The shared [icon generator](../scripts/identity.mjs) creates the web app icons and installation manifests. The product screenshots in this folder are captures of a temporary sample group.
