# Calls

Open **Calls** and pick a channel, or use the phone button in a direct chat. Up to six devices can join. Two devices on the same account can join the same call or different ones.

## Join a call

1. Sign in to the same server. You can use different networks. Use HTTPS for a remote server.
2. Select **Call** and allow microphone access. **Answer** also starts with audio only. Use the camera button in the call to send video. **Check camera and mic** opens a private preview.
3. For an ongoing call, choose **Join** under **Live now**. **Listen only** needs no microphone or camera.

## Ring someone

A direct call rings the other person. Starting a channel call quietly updates **Live now**. To ring someone in a channel, open **Invite to call** and choose **Ring** beside their name.

- On a 0.9 server the other person joins from **Live now**. Update the server to enable ringing, invitations and missed calls. The browser and Desktop load the remote server’s interface.
- **Decline** dismisses the invitation on your other devices too.
- An invitation lasts 35 seconds. **Missed calls** lists up to 12 unanswered calls for 24 hours or until the server restarts. Select a name to call back.
- **Account** shows notification status. Keep Corona open to receive new calls until [push](notifications.md) is configured. On Desktop keep the application running.
- An active conversation can use background audio on mobile. Locking the phone may stop video. If needed, turn the camera back on when you return. Quitting the app ends the call.

## Control the conversation

Use **Raise hand** to signal that you want to speak. Select it again to lower your hand.

With the call in focus, press **M** for the microphone, **V** for video or **H** for your hand. Hold **Space** while muted to speak until you release it. These shortcuts leave text fields alone.

Choose **Minimize call** to use [Chat](chat.md) or [Drive](drive.md). **Return to call** opens the grid again.

## Share your screen

1. Choose **Share screen** on a computer. Select a tab, window or display from the available sources.
2. On iOS 27 or later, choose **Share screen** in a compatible Corona build. Confirm the system prompt. Other apps and notifications may appear on the shared display. Audio from other apps is excluded. On Android and older iOS versions you can watch.
3. Keep the camera on if you like. Several people can share at once.
4. Expand a screen to see it in detail. **Esc** returns to the grid. **Stop sharing** ends only your presentation.

## Change a device

Open **Call settings** with the sliders at the top.

1. **Audio** shows the input level, microphone or headset, and any output and processing options your device supports. Changing devices keeps you muted.
2. **Camera** selects an input and offers **Data saver**. On phones, the front camera preview is mirrored and the rear camera preview is not. **Mirror my preview** changes only your own view.
3. **Connection** shows the path to each person. **Direct link** sends media between devices. The server still sets up the call. **Via TURN** means a relay forwards the encrypted stream.

Echo cancellation keeps your speaker from feeding the other person’s voice back to them. On iPhone the system manages this processing.

## If video breaks up

1. Tap the channel name, then **Network details** to inspect delay and loss.
2. Use **Camera** → **Data saver** to reduce camera detail first and keep shared text readable. Or turn the camera off.
3. Use **Reconnect** for a failed connection. If a direct path is unreliable, try **Retry via TURN**. It requires a [configured relay](relay.md) and compatible clients.
