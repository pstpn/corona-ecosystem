---
name: Corona Pearl
colors:
  pearl: "#e5e9f4"
  sky: "#83cfff"
  jade: "#69e4b7"
  rose: "#ff9daf"
  iris: "#a4afff"
  ink: "#09090e"
  ground: "#101116"
  canvas: "#10131a"
  panel: "#191b22"
  control: "#262a33"
  line: "#343845"
  snow: "#f8f8fc"
  quiet: "#bbc1ce"
  slate: "#929db5"
  mint: "#9fe0c8"
  warning: "#ffda9d"
  alert: "#ff9187"
  end-call: "#e34454"
typography:
  display:
    fontFamily: "Manrope, system-ui, sans-serif"
    fontSize: "2.25rem"
    fontWeight: 600
    lineHeight: 1.12
    letterSpacing: "-0.04em"
  heading:
    fontFamily: "Manrope, system-ui, sans-serif"
    fontSize: "1.25rem"
    fontWeight: 660
    lineHeight: 1.25
    letterSpacing: "-0.025em"
  body:
    fontFamily: "Manrope, system-ui, sans-serif"
    fontSize: "1rem"
    fontWeight: 500
    lineHeight: 1.5
    letterSpacing: "-0.009em"
  label:
    fontFamily: "Manrope, system-ui, sans-serif"
    fontSize: "0.875rem"
    fontWeight: 620
    lineHeight: 1.35
    letterSpacing: "0em"
rounded:
  small: "10px"
  regular: "14px"
  large: "20px"
spacing:
  compact: "8px"
  gap: "12px"
  inset: "20px"
  section: "32px"
---
# Corona Pearl

## Overview

Corona puts the current space, the people and their work first. Keep a familiar control in the same position as a conversation changes. When the call grows, let the grid move around the controls. When a message arrives, keep the line a person is reading in view.

[Open the component catalog](kit/index.html) locally to try the controls. Edit [the shared values](kit/tokens.json), run `npm run design` and commit the regenerated files with the change. Use `npm run design:check` to catch drift.

The [watching example](kit/index.html#watch) uses an original, silent 14-second clip. Pause the viewer, seek on the host and catch up. The timer gives the same cue to both screens. Selecting a video in this catalog stays local. Use two devices in a call to check actual transmission.

## Colors

Pearl identifies Spaces, Sky identifies Chat, Jade identifies Drive, Rose identifies Events and Iris identifies Calls. Pair color with a name, familiar icon or pressed state. Use Mint for an active presentation and keep the red telephone exclusive to hangup. Ink is the deepest surface. Use Canvas around live video, Panel for controls above it, Snow for body text and Quiet for secondary text.

## Typography

Use the bundled Manrope family for Latin and Cyrillic. Native text follows Dynamic Type and the Android font scale. Reserve display text for the subject of a page. Keep labels short enough for a narrow screen. Align changing timer digits with tabular figures and let people's names take the available width.

## Layout

Keep related actions close. Leave a larger gap before a new section. Desktop navigation stays beside the work. On phones, move it below the content and keep the composer above the keyboard. Leave at least 44 CSS pixels or iOS points for touch controls, and 48 dp on Android.

## Elevation & Depth

Use a change of surface to separate the workspace, a sheet and its selected row. A backdrop blocks the underlying controls while a sheet is open. Dismissing it restores the previous focus. Keep the content under the user's finger throughout an interrupted gesture.

## Shapes

Use the smaller radius inside a row and the regular radius for actions and inputs. Give larger panels room at the corners. A circular control represents one action in a live call. Use the sixteen-segment mark unchanged.

## Components

- **Workspace navigation** pairs a product icon with a label. Unread totals stay attached to their destinations when switching spaces.
- **Search and filters** share a single clear action. Preserve the difference between an empty collection and an empty search result.
- **Composer** keeps text, the reply and the send button together. Leave room for the last message at the bottom of the history.
- **Call controls** reserve six stable positions for microphone, camera, screen, hand, invitation and hangup. Additional tasks open from the top of the call.
- **Together** keeps the call active. Ask before loading a provider, transmitting a selected video or posting a vote result. Show the difference between sending a file and sharing a clock. A short status replaces its previous line without moving the stage or controls.
- **Voice** uses the Silk ring around the remote avatar. Local speech is visible at the microphone. The Pulse press responds on contact and commits on release.
- **Motion** follows the response, transition and settle durations in the shared values. A gesture can change direction. Reduced motion keeps the final state and skips decorative motion.

## Do's and Don'ts

- Do test narrow screens, large text, both landscape directions, slow responses and interrupted taps.
- Do show a reason and a retry path when the platform cannot start a screen share.
- Do not play a microphone, share a screen or publish a result just because a panel opened.
- Do not cover a message, the edge of a document or a call control with a status label.
