# Throw Tracker

Measures the speed, trajectory, landing spot, and start/end zones of a thrown, bowled, or kicked object (cricket ball, baseball, football, vortex, frisbee, and more) from your phone's camera, an uploaded video, or a video link.

## Run it

1. Double-click `start.bat` (Windows; nothing to install).
2. On the computer, open http://localhost:8080. A QR code there opens the app on your phone.
3. On the phone (same Wi-Fi), open the `https://<your-PC-IP>:8443` address and accept the certificate warning. The certificate is self-made, and phones need HTTPS for camera access.

If the phone can't connect, allow PowerShell through Windows Firewall, or run `start.bat` once as administrator (it adds a rule).

**YouTube, Instagram, and TikTok links:** run `winget install yt-dlp` and restart. Trim a long video to the throw before tracking; reading takes about four times as long as the clip. Direct .mp4/.webm/.mov links and Dropbox/Google Drive share links work without it.

## Getting accurate numbers

- **Film side-on** to the throw, with the phone **held still** (a tripod or something to lean it on).
- **Use a higher frame rate.** 60 fps is good and 120–240 fps slow-mo is best. For slow-mo, set *Slow-motion factor* (for example, 240 fps played back at 30 = 8).
- **Scale, Draw the line** over a known distance in the plane of the throw, such as pitch length or two cones. Without it, the app guesses the scale from the ball's size (rough), or reports pixels.
- **Scale, Mark the corners** of a ground rectangle to get field zones, a top-down view, and landing coordinates in metres.
- If auto-tracking picks the wrong thing: tap the ball first, trim to the throw, adjust *Motion sensitivity*, or use *Track it by hand*.

## Auto-tracking

Every clip you upload, link or record is auto-tracked as soon as it loads (you can switch this off under the video).

- **Camera shake, pans and zooms:** the camera's movement is worked out from the background and taken away, so the path stays true to the ground.
- **Cuts:** when a clip cuts to another camera, each shot is tracked by itself.
- **Not sure:** if the thing it followed might not be the ball, the app says so instead of just giving a speed. Pause where you can see the ball and press *Tap the ball* to point it out.
- **Watermarks, scrolling tickers, scoreboards, clocks, flags, crowds:** spots that keep moving in the same place for the whole clip are found and ignored automatically. You can also draw your own *ignore areas* on the Track tab.
- **Show what the tracker sees:** while tracking, this shows only the moving pixels (yellow) and the ignored areas (red). Afterwards it dims everything except a spotlight on the ball.
- **Clip speed:** 0.05× to 4×, under the video. It only affects the clip.

### TV highlights

Highlights are hard to measure. Most shots are filmed from behind the pitcher or bowler, so the ball travels along the camera's view and its real speed can't be seen. It's often only a pixel or two wide, and replays are slowed down by an unknown amount. Side-on footage at normal speed, with a known distance in view, is what works.

## Hits off the bat: cricket, baseball and softball

With a cricket ball, baseball or softball selected, the app looks for the ball being hit and measures the delivery (or pitch) and the hit separately. A swing and a miss is left as a plain pitch. *Try the batting demo* shows it on a clip with known speeds.

- **Delivery:** release speed, speed reaching the bat, time from hand to bat, and how far in front of the bat it bounced, if it did.
- **Off the bat:** speed, angle, direction, height where it was hit, distance and landing zone. If the ball leaves the picture before it lands, the app estimates how far it would have carried, using the ball you picked, the air set in Simulate and no spin. Backspin off the bat can carry a real baseball or softball further. *Simulate this hit* opens the same shot in the simulator.
- **If it misses one:** on the Track tab, pause as bat meets ball and press *Hit is here*. Fine edges that barely change the ball's path are the ones it's most likely to miss. Tapping the ball by hand, frame by frame, works for hits too.
- **Filming:** side-on, with the bowler or pitcher, the batter and as much of the shot as possible in view. A ball hit towards or away from the camera reads slower than it really was, because only movement across the picture can be seen.
- **Live radar** pairs the delivery and the hit too, but a recorded clip is more accurate.

Untick *Look for hits off the bat* to treat everything as a plain throw.

The usual pitch lengths are on the Scale tab: 20.12 m for cricket, 18.44 m from a baseball mound to the plate, and 13.11 m from the softball circle to the plate. Youth distances are shorter, so type in your own.

## On a phone

All five screens (Clip, Scale, Track, Results, Simulate) are in the bar at the bottom, with each screen's main button just above it. The video stays at the top while you scroll. Tap *1×* beside the clip's time to change the playback speed.

The app runs in the phone's browser, so there is nothing to install from a store. Keep it open while a clip is being tracked. If you switch to another app, tracking waits and carries on when you come back.

**Android (Chrome):**

- On the certificate warning, tap *Advanced*, then *Proceed*.
- For an icon, open the browser menu and choose *Add to Home screen*.
- A slow-motion clip that plays slowly needs its *Slow-motion factor* set: 8 for 240 fps, 4 for 120 fps.

**iPhone (Safari):**

- On the certificate warning, tap *Show Details*, then *visit this website*.
- For an icon, tap *Share*, then *Add to Home Screen*. If it opens to a blank page, add it again with *Open as Web App* switched off.
- iPhones can refuse to stream from a computer with a home-made certificate. When that happens the app copies the linked video to the phone first, so short videos work best.
- If a clip won't start in Low Power Mode, turn that off or press play once.

## Simulate

Throw any object anywhere and see how the air changes its flight.

- **The ground:** a side-on picture of the throw, drawn to scale. Drag the yellow handle to set the angle and speed together. The sky, rain, snow and windsock follow the conditions you set.
- **The rack:** pick what to throw. The balls are drawn at their true relative sizes.
- **Throw speed:** the simulator has its own speed, separate from anything measured in a video. Type one, drag the slider, pick a typical speed for the object, or press *Generate speed* for a random one between two limits you set. *From my video* switches to the speed and angle of your tracked throw, and *Custom speed* switches back to yours. The typical speeds are rough guides.
- **Flight replay:** play the simulated flight at any speed from 0.01× to 50×, or drag through it. This is separate from the clip speed.
- **Place & weather:** search any city, stadium or country, or use your location. Live temperature, humidity, station pressure and wind come from Open-Meteo (free, no key; needs internet on the phone).
- **Altitude meter:** −1000 m to 9000 m (drag the meter or the slider). Pressure follows the barometric formula, and the air can cool 6.5 °C per km.
- **Time of day:** uses the hourly forecast for that place (or a typical daily cycle if you typed the values yourself).
- **Physics:** m·dv/dt = −½ρC_dA|v−w|(v−w) − mg + Magnus spin force + rain/snow impacts (+ lift for discs), solved with RK4.
- **Spin:** rpm plus type (backspin, topspin, curve left/right, spiral, custom axis). The Magnus coefficient comes from the spin factor S = rω/v, and spin slowly fades. A *typical spin* button fills in values per object.
- **Rain & snow:** live from the forecast or typed in. Falling water takes momentum from the ball, and a soaked ball gets heavier. Air density comes from temperature, pressure and humidity. Gravity depends on latitude and altitude.
- **Outputs:**
  - Total distance through the air, landing distance and highest point, in any unit.
  - Launch, max, min and landing speeds, launch and impact angles, drift, and energy lost to drag.
  - Graphs of path, height, speed and drag.
  - The equations with your numbers, a fitted y(x) equation, and the no-air parabola.
- **Height at time t:** enter any t from 0 to your video's length (or the flight time if no video is loaded). With a tracked throw it also shows the height measured from the video.
- **Why it matters / what if:** shows how much each condition adds or removes, with explanations, plus comparisons with 20+ scenarios (Dead Sea, Denver, Mexico City, La Paz, Everest, Antarctica, headwind/tailwind, 5 am vs 3 pm, the Moon, Mars…).

## Files

- `server/server.ps1` is the HTTPS LAN server and video-link proxy (PowerShell + inline C#).
- `public/tracker.js` does motion detection, blob finding, and frame-to-frame tracking.
- `public/analysis.js` handles curve fitting, speeds, landing/bounce detection, and the field homography.
- `public/batting.js` finds the moment of contact and pairs the delivery with the hit. `public/demo.js` draws the demo clips.
- `public/sim.js` contains the atmosphere model (density, pressure, gravity) and the drag/lift flight integrator.
- `public/simui.js` is the Simulate screen: throw speed, replay, weather, altitude meter, graphs, equations, the t-query and the what-ifs.
- `public/scene.js` draws the ground, sky and altitude picture. `public/balls.js` holds the ball drawings and the rack.
- `public/style.css` and `public/theme.js` hold the colours, type and layout. Light and dark follow the device.
- `public/app.js` is the Measure screen: camera, live radar, recording, calibration, results, and export.

## Credits

The typefaces are Besley and Libre Franklin, both under the SIL Open Font License (see `public/fonts`). Weather and place search come from [Open-Meteo](https://open-meteo.com).
