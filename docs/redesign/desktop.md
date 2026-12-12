# Desktop studies

Open [the interactive comparison](desktop.html) in a browser with the repository's dependencies installed. It uses the project's local fonts and Phosphor icons. The Northwind workspace, responses and widget events are fixtures. No network requests leave the page.

The first catalog and editor mockups felt too rough. They changed the placement of controls but shared the same generic treatment. Future Hopper studies should vary how people browse, what moves, and how the product responds to a send. Keep the method, name and purpose legible throughout. Make decorative motion optional and leave the search field ready for input.

| Before | After | Why |
| --- | --- | --- |
| One catalog with a choice of starting screen | Dusk uses a pixel skyline and a sleeping Hopper. Post uses file tabs and a stamp. Flux pairs a list with a response. | Compare three ways to find the request that solves a particular problem. |
| A static Send button | A parcel travels along the URL. The response appears line by line. | Give a send a beginning and an end while keeping the controls available. |
| A permanent footer with connectivity and a result | Latest sits beside the environment. The clock opens history and recent requests. | Keep the latest response close without giving activity its own section on the home screen. |
| A countdown strip on the widget | A clock ring pauses on hover and focus. One grouped notice opens the exact run or the newly saved request. | Preserve enough time to inspect the event without leaving a permanent grip. |

## Where this fits

| Mockup area | Existing app code |
| --- | --- |
| Workspace, environment and search | [Header](../../src/views/Header.tsx), [FindView](../../src/views/FindView.tsx), [Pins](../../src/store/pins.ts) |
| Response preview and editor | [RequestView](../../src/views/RequestView.tsx), [ResponsePane](../../src/views/response/ResponsePane.tsx) |
| Activity sheet and edge widget | [History](../../src/views/History.tsx), [Recent](../../src/views/Recent.tsx), [FloatingHopper](../../src/views/FloatingHopper.tsx), [panel window](../../src-tauri/src/panel.rs) |
| Typography, motion and mascot | [Tokens](../../src/styles/tokens.css), [UI primitives](../../src/ui/primitives.tsx), [Sprite](../../src/components/Sprite.tsx) |

Try searching for “renewal”, pinning a result, sending it and opening the widget. The mockup keeps the selected collection and search when changing designs. It resets edits when leaving the editor. For a production version, preserve in-progress drafts and keep approvals separate from timed notifications.

## Foundry studies

The [comparison](desktop.html) opens with Matriz in Prism. The [animation preview](matriz.html) has a replay control for the filtering sequence. Select an icon above the layout to try it in the header and the widget. Switch between Funnel, Relay and Prism with the same list and response visible. Use the Foundry menu to revisit Waves and Originals.

The early Matriz separated the hopper tiers far enough to read as floating blocks. They now share edges. Keep the inlet and spout centered, draw the mesh with round points, and give each satellite three visible faces. The large cube rotates above the inlet. Each cycle one satellite leaves the orbit and enters the opening. Light travels down the four tiers and a smaller cube exits the spout.

| Icon | Motion | Use |
| --- | --- | --- |
| Coleta | A rotating dot cube and three gems above a stationary iron hopper | Study |
| Matriz | Three small cubes orbit a rotating cube above a compact hopper | Illustration on the home screen and in the empty response pane |
| Órbita | The cube expands to fill the space between the gems | Study |
| Cascata | Hollow square rings narrow toward a single outlet | Study |

The [live mark](../../src/components/HopperMark.tsx) and [icon generator](../../src-tauri/icons/source/generate.mjs) use the [same projection](../../src/components/prism.ts). Run `pnpm icons` to rebuild the desktop assets. The system icons, widget and header use only the centred hopper. The orbit, satellites and large cube belong to the illustration. The standalone comparison contains a snapshot of the drawing function so it can be opened directly from disk.

| Before | After | Why |
| --- | --- | --- |
| The wave floated above the response. | [Funnel](desktop.html#funnel) narrows a rotating mesh into an outlet. A gem drops through it when the selection changes. | The motion echoes Hopper's silhouette. |
| The animation spanned the pane in a single direction. | [Relay](desktop.html#relay) sends pulses through two red arches into one iron hopper. | Make the destination of both flows visible. |
| The wave deformed as a single surface. | [Prism](desktop.html#prism) separates a dotted cube into eight pieces and brings them back together. | Explore depth and a block shape while keeping the same catalog. |

The mine, ore, lanterns and particle shapes are drawn locally. The motion illustrates the selected request. Only the response text reports the outcome of a simulated send.

## Wave studies

Choose **Waves** to revisit Tide, Aurora and Orbit, or **Originals** for Dusk, Post and Flux. The search and collection carry across.

The dotted wave in Flux and the pixel landscape in Dusk were the parts worth keeping. These studies make the dots part of the scenery and give each design a different way to inspect a saved response.

| Before | After | Why |
| --- | --- | --- |
| Flux showed a green wave above the response. | [Tide](desktop.html#tide) turns it into a sea at sunset. Pick a different request to see Hopper jump. Use the arrow keys to browse from search. | Check the JSON without losing the search results. Desktop rows also show the path. |
| Dusk opened an editor for every request. | [Aurora](desktop.html#aurora) puts the lights above the forest. Expand a row to read the response and press Escape to close it. | Keep the full width for names and notes until someone wants a response. |
| The header showed the latest run even when another request was selected. | [Orbit](desktop.html#orbit) moves the dots into rings above the collections. Select a status beside a request to inspect that run, or its name to edit. | A status belongs to one request and environment. All three headers keep a separate Latest response action. |

## Desktop implementation

The app now opens a resizable desktop window. The library keeps the current collection, selection and search while the editor is open. Select a request for a read-only preview of its latest response. Double-click or press Enter to edit. Use the clock menu for Recent and History. The original studies above remain available for comparison.

The illustration lives in [PrismScene](../../src/components/PrismScene.tsx). The editor replaces the library and gives the request and response independently scrollable panes. Drag the separator, focus it and use the arrow keys, or double-click to reset. Below 861 pixels the panes stack.

An independent, non-activating widget groups agent responses and newly saved requests while the desktop is in the background. Its latest item opens the matching run or request. The existing edge handle is opt-in for new users. Approval decisions stay in the desktop window.

## The window frame

The window is frameless and Windows 11 still rounds and shadows it. The header is the title bar: the brand, the workspace and the actions sit on it, pressing anywhere that is not a control drags the window, and a double click maximizes or restores it. It ends with Minimize, Maximize and Close drawn with the same icons, radius and hover tint as the buttons beside them, in `src/components/WindowControls.tsx`.

| Before | After | Why |
| --- | --- | --- |
| A native caption above the app header | One bar for both | The caption was the only strip of the window that could not follow the theme, and it cost 32 pixels of height for a second row of the same words. |
| Two sets of minimize, maximize and close | One set, at the end of the header, reached by the pointer or the keyboard | The OS buttons were grey and in their own band; these keep the app's focus ring and tooltips. |
| The panel started 32 pixels lower | The first pixel is the app | Nothing above the content but the window edge. |

