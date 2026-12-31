/*
 * Tip pop-ups: short "how to use this" notes shown the first time someone
 * opens each part of the site.
 *
 * Each tip is shown once per account. Which ones have been read, and whether
 * tips are on at all, are saved on the account (GET/POST /api/tips-preferences),
 * so they follow the member to any device. Anyone can turn tips off from the
 * pop-up itself or the ⚙️ menu, and turning them back on shows them all again.
 *
 * A tab's tips appear when the tab is opened, one at a time ("Next tip"). The
 * part of the page a tip is about gets a brief highlight. Tips wait while the
 * "What's new" card is open, so the two never stack up.
 *
 * Tips are presented by Clippy, the animated paperclip (js/clippy.bundle.js,
 * loaded only when the first tip shows), in a speech bubble. Where 3D isn't
 * available, or the device asks for reduced motion, a still picture of him
 * is shown instead. The 3D model is "Clippy" by Fog, CC BY 4.0, credited in
 * the bubble (see httpdocs/assets/clippy/CREDITS.txt).
 *
 * Or by Sallie, a salamander in a climbing helmet, if the member picks her
 * (from the tip card or the ⚙️ menu; saved on the account with the tips).
 * She gives the very same tips, standing up on her back legs for the ones
 * that talk to you and on all fours for the ones that point something out; {name}, {icon} and the like in a tip's text
 * become the helper's own. Her models are credited in the bubble too (see
 * httpdocs/assets/sallie/CREDITS.txt).
 *
 * Text is always inserted with textContent, never as HTML.
 */
(function () {
  'use strict';

  // tab: the data-tab it belongs to ('*' = right after login, 'any' = general
  //   tips: one unread one after each login, and all of them from Ask Clippy)
  // target: CSS selector for what Clippy stands beside and highlights (optional)
  // staff: only for admins and webmasters
  // needsTarget: skipped while its target isn't on the page (e.g. the Donate
  //   button when a webmaster has hidden it)
  // requires: features the tip is about. While a webmaster has one turned
  //   off in Website Management, the tip isn't shown (and stays unread):
  //   'tab:<id>' a tab (or 'cave-profile') hidden with Tab Visibility - a
  //   tip's own tab counts too; 'tool:<id>' a hidden map tool; 'donate' the
  //   Donate button; 'write' submitting (off in read-only mode, except for
  //   staff); 'files' photo and map file transfers.
  // lesson: tips that make up one lesson (e.g. 'layers'). Once one comes up,
  //   the rest of the lesson follows in order, each with its step number.
  // demo: what "Show me" does, one step per tap, with the page's own controls
  //   (so it's saved like any change the member makes; "Undo" puts back what
  //   was there before): { at, click: true } clicks a button, { at, check }
  //   ticks or unticks a box, { at, value } slides a slider (or sets a colour
  //   or a list); { look: true } shows the map.
  const TIPS = [
    { id: 'welcome', tab: '*', title: 'Welcome',
      text: '{hello} It looks like you\'re exploring the site! I\'ll pop up with a tip or two the first times you open each part of it. Tap the {icon} in the corner any time to ask me for tips, or turn tips off here or from the ⚙️ menu. {other}' },

    // ---- General ----
    // First of the general tips, so it's one of the very first a member sees
    { id: 'gen-accuracy', tab: 'any', requires: ['tab:edit-cave-tab', 'write'], target: '.tab[data-tab="edit-cave-tab"]', title: 'Accurate data matters',
      text: 'The survey is only as good as its data, so give the most accurate location and details you can, and say how you know (GPS, survey, old notes). Spotted something wrong or out of date? Send a correction in Edit Cave Data: every member\'s checks build on the last, so working together makes the data more accurate over time. Don\'t worry if you send something wrong by mistake: a webmaster or admin reviews every submission first, and nothing in the database changes until it\'s approved. Until then you can still fix or delete it yourself in Edit Cave Data.' },
    { id: 'gen-settings', tab: 'any', target: '#settings-menu-btn', title: 'Your settings',
      text: 'The ⚙️ menu has your account settings: two-step login (2FA), changing your username or password, and turning these tips on or off. "Ask {name}" is in there too, and you can switch to {otherName} there any time.' },
    { id: 'gen-2fa', tab: 'any', target: '#twofa-status', title: 'Two-step login',
      text: 'Turn on 2FA from the ⚙️ menu and you\'ll be asked for a code sent to your email as well as your password. Even someone who learns your password can\'t get in.' },
    { id: 'gen-username', tab: 'any', target: '#settings-menu-btn', title: 'A new username',
      text: 'Want a different username? ⚙️ → Change Username. You\'ll confirm with your password, and your trip reports and submissions stay yours under the new name.' },
    { id: 'gen-password', tab: 'any', target: '#settings-menu-btn', title: 'Changing your password',
      text: '⚙️ → Change Password. Use at least 10 characters; a short sentence you can remember works well. Forgot it? "Forgot password" on the login page emails you a reset link.' },
    { id: 'gen-member-number', tab: 'any', needsTarget: true, target: '#member-number-badge', title: 'Your member number',
      text: 'This is your member number. It\'s yours for life: it stays the same if your dues lapse, and you get it back if you rejoin years later. It\'s matched to your NSS number, so every account of yours shares it.' },
    { id: 'gen-dues', tab: 'any', needsTarget: true, target: '#membership-status', title: 'Your membership',
      text: 'This shows when your yearly dues are paid through. When they\'re nearly due, a "Pay dues" button appears here that takes you to PayPal. Paid another way? A webmaster or the Treasurer records it for you.' },
    { id: 'gen-dark', tab: 'any', target: '[data-theme-toggle]', title: 'Dark mode',
      text: 'The Dark button switches the site to dark colours, easier on the eyes at night or by a campfire. Tap it again to go back. Your choice is remembered on this device.' },
    { id: 'gen-tabs', tab: 'any', target: '.tabs', title: 'Getting around',
      text: 'Each tab is a different part of the site. I have tips for every one of them: open a tab and tap the {icon} in the corner.' },
    { id: 'gen-whatsnew', tab: 'any', target: '.tab[data-tab="site-updates"]', title: 'What\'s new',
      text: 'When the site gets new features, a "What\'s new" card shows the next time you log in. Missed one? Every change is listed in Site Updates.' },
    { id: 'gen-votes', tab: 'any', needsTarget: true, target: '.tab[data-tab="votes-tab"]', title: 'Member votes',
      text: 'When the Survey puts something to a vote, the Votes tab appears up here. A red number on it means a vote is waiting for you. It disappears again once the results have been up for a while.' },
    { id: 'gen-meetings', tab: 'any', needsTarget: true, target: '.tab[data-tab="meetings-tab"]', title: 'Meetings',
      text: 'A meeting is coming up! The Meetings tab shows when and where, and has the button to join by video. It only shows while a meeting is on the calendar.' },
    { id: 'gen-private', tab: 'any', title: 'Keeping caves safe',
      text: 'Cave locations are kept private to protect the caves and the landowners. Please don\'t share coordinates, screenshots or exports outside the Survey.' },
    { id: 'gen-landowners', tab: 'any', title: 'Respect the landowner',
      text: 'Many caves are on private land. Check a cave\'s entry status before you go: "Permission required", "Forbidden by owner", "Locked or gated" and the rest are on every cave\'s popup and profile.' },
    { id: 'gen-safety', tab: 'any', title: 'Cave safely',
      text: 'Hazards like bad air, unstable rock and histoplasmosis are shown in red on a cave\'s popup and profile, and a cave with a hazard has its whole popup in orange. Always tell someone where you\'re going and when you\'ll be back.' },
    { id: 'gen-feedback', tab: 'any', target: '.tab[data-tab="site-updates"]', title: 'Ideas and problems',
      text: 'Found something broken, or wish the site did something? Open Site Updates and use "Report a bug" or "Request a feature". The webmasters read every one.' },
    { id: 'gen-phone', tab: 'any', title: 'In the field',
      text: 'The site works on your phone too. Open the Interactive Map and tap the location button to see where you are next to the caves.' },
    { id: 'gen-logout', tab: 'any', target: '#logout-btn', title: 'Shared computers',
      text: 'On a shared or public computer, tap Log Out when you\'re done, so the next person can\'t see cave locations.' },
    { id: 'gen-donate', tab: 'any', requires: ['donate'], target: '#donate-link', needsTarget: true, title: 'Supporting the Survey',
      text: 'The Donate button supports the Florida Cave and Karst Survey through PayPal. It opens in a new tab, so you won\'t lose your place here.' },
    { id: 'gen-cavejump', tab: 'any', target: 'a[href="/cave-jump"]', title: 'Take a break',
      text: 'Need a break? Cave Jump, at the very bottom of the page, is a little game with a Top 10 scoreboard. Can you beat the webmasters?' },
    { id: 'gen-magicword', tab: 'any', target: '#magic-word-link', title: 'The magic word',
      text: 'Ever wondered what people who try to break in see? Tap Magic Word at the bottom of the page. Opening it yourself is just for fun.' },
    { id: 'gen-ask', tab: 'any', title: 'Ask me anything',
      text: 'Tap the {icon} in the bottom corner on any tab and I\'ll go through every tip for that part of the site, even the ones you\'ve already read.' },

    // ---- A cave's popup on the map (offered the first time one is opened,
    // and by Ask Clippy while one is open) ----
    { id: 'popup-details', tab: 'cave-popup', needsTarget: true, target: '.leaflet-popup .cave-popup h3', title: 'Reading a cave popup',
      text: 'This is the cave\'s record: its ID and name, type, county, coordinates and how accurate they are, who owns the land, entry status, size, equipment needed and any hazards (shown in red - and if the cave has one, the whole popup is orange). Scroll inside the popup to see it all.' },
    { id: 'popup-profile', tab: 'cave-popup', requires: ['tab:cave-profile'], needsTarget: true, target: '.leaflet-popup .popup-actions .cp-entry', title: 'Full Profile',
      text: 'Full Profile opens everything the site has on this cave on one page: its details, location history, trip reports and photos, and its maps.' },
    { id: 'popup-narrative', tab: 'cave-popup', requires: ['tab:narrative-tab'], needsTarget: true, target: '.leaflet-popup .popup-actions .btn-view-map', title: 'Trip reports',
      text: 'View Narrative opens the cave\'s trip reports in the Narrative tab, where you can read everyone\'s and write your own.' },
    { id: 'popup-edit', tab: 'cave-popup', requires: ['tab:edit-cave-tab', 'write'], needsTarget: true, target: '.leaflet-popup .popup-actions .edit-cave-btn', title: 'Fixing a cave\'s details',
      text: 'Edit Cave opens this cave in Edit Cave Data with its details filled in, so you can correct anything that\'s wrong and send it for review.' },
    { id: 'popup-move', tab: 'cave-popup', requires: ['write'], needsTarget: true, target: '.leaflet-popup .popup-actions button[data-click^="initiateMove"]', title: 'Moving a cave',
      text: 'Pin in the wrong place? First zoom in close and switch to Satellite or the LiDAR hillshade so you can see the entrance. Then tap Click to Move, tap OK, and tap the exact spot on the map. Members confirm and it\'s sent for review - the cave stays put until a webmaster or admin approves it, and you can fix or delete the request in Edit Cave Data. Webmasters and admins move it straight away.' },
    { id: 'popup-close', tab: 'cave-popup', needsTarget: true, target: '.leaflet-popup .popup-actions button[data-click^="closePopup"]', title: 'Closing the popup',
      text: 'Tap Close, the × in the corner, or anywhere on the map to close the popup. Tapping another marker opens that cave instead.' },

    // ---- Interactive Map ----
    { id: 'map-filters', tab: 'map-tab', target: '.map-options',
      title: 'Finding caves on the map',
      text: 'Narrow the map with the county, cave type, entry status and map status filters, or search for a cave by name. Tap any cave marker for its details.' },
    { id: 'map-search', tab: 'map-tab', target: '#cave-search', title: 'Search the map',
      text: 'Type part of a cave\'s name and tap Search: the map zooms to it. Clear shows every cave again.' },
    { id: 'map-unmapped', tab: 'map-tab', target: '#map-filter-map-status', title: 'Caves that need a map',
      text: 'Looking for a project? Set Map Status to "Needs a Map (Unmapped)" to see the caves nobody has surveyed yet.' },
    { id: 'map-popup', tab: 'map-tab', leadsTo: 'cave-popup', target: '#map-container', title: 'Cave popups',
      text: 'Tap any cave marker to open its popup: the cave\'s details and buttons for doing more with it. Open one and I\'ll show you around it.' },
    { id: 'map-zoom', tab: 'map-tab', target: '#map-container', title: 'Moving the map',
      text: 'Drag to move, scroll or pinch to zoom, or use the + and - buttons. The scale bar in the bottom-left corner shows distance in feet and metres.' },
    { id: 'map-3d', tab: 'map-tab', target: 'a[title="3D terrain view"]',
      title: '3D terrain view',
      text: 'The 3D button on the map shows the ground in 3D from USGS LiDAR, with the caves as pins. Use the whole map view or drag a box; a small box gives the sharpest detail.' },
    { id: 'map-3d-move', tab: 'map-tab', target: 'a[title="3D terrain view"]', title: 'Getting around in 3D',
      text: 'In the 3D view, drag to move, right-drag (or Ctrl+drag) to rotate and tilt, and scroll to zoom. On a phone: one finger moves, pinch zooms, twist rotates, and two fingers up or down tilt. Keys work too: W/A/S/D, Q/E to rotate, R/F to tilt. The compass turns you back to north.' },
    { id: 'map-3d-settings', tab: 'map-tab', target: 'a[title="3D terrain view"]', title: '3D settings',
      text: 'Florida is flat, so the 3D view raises the hills (vertical exaggeration) to make the relief easy to read: slide it from 1x to 20x. You can also move the sun, change the surface, and turn on contour lines, the heatmap and cave names.' },
    { id: 'map-sinkscan', tab: 'map-tab', target: 'a[title="Scan for possible sinkholes"]',
      title: 'Sink Scan',
      text: 'Sink Scan looks for closed depressions (possible sinkholes) in the LiDAR elevation. Each result is a place worth checking, not a confirmed find. The results also show in the 3D view, with a box to turn them off.' },
    { id: 'map-sinkscan-filters', tab: 'map-tab', target: 'a[title="Scan for possible sinkholes"]', title: 'Sorting the sinkholes',
      text: 'In the Sink Scan results, slide the Depth and Width ranges to see only the size you\'re after. Look-alikes such as ditches, dug ponds, roadside low spots and pools in a creek bed (water flows through them) are hidden; untick those boxes to see everything. Caves already in the database are left out of the new finds.' },
    { id: 'map-sinkscan-reports', tab: 'map-tab', target: 'a[title="Scan for possible sinkholes"]', title: 'Reported sinkholes in a scan',
      text: 'Any sinkhole in Florida\'s Subsidence Incident Reports always shows up in a Sink Scan with its full report - size, whether a geologist confirmed it, and the field notes - even when a filter would hide it. If the depression is already a cave in the database, the report says which one. Open "Florida sinkhole reports in this area" in the results for the list.' },
    { id: 'map-sinkscan-export', tab: 'map-tab', target: 'a[title="Scan for possible sinkholes"]', title: 'Taking the results with you',
      text: 'Sink Scan\'s CSV button saves the possible sinkholes as a spreadsheet, and GeoJSON saves them for GIS tools or Google Earth. "View in 3D" shows them on the ground in 3D.' },
    { id: 'map-waterscan', tab: 'map-tab', target: 'a[title="Find streams, rivers, lakes and ponds"]',
      title: 'Water Scan',
      text: 'Water Scan, under Sink Scan, finds the streams, lakes and ponds and checks where water might go into the ground. Leave the water data on Automatic: it uses the USGS National Map, then OpenStreetMap, whichever has streams ending in the area, and if neither does it traces the streams itself from the LiDAR elevation. Then scan the map view or drag a box.' },
    { id: 'map-waterscan-sources', tab: 'map-tab', target: 'a[title="Find streams, rivers, lakes and ponds"]', title: 'Choosing the water data',
      text: 'You can also pick Water Scan\'s source yourself: trace from LiDAR, the National Map, or OpenStreetMap (which often has small ditches and mapped sinkholes the National Map leaves out). Downloads are kept in your browser, so "Water data already downloaded" rescans an area without downloading it again. After an Automatic scan, "Trace from the LiDAR instead" is one tap away.' },
    { id: 'map-waterscan-results', tab: 'map-tab', target: 'a[title="Find streams, rivers, lakes and ponds"]',
      title: 'Water Scan results',
      text: 'Tap any stream, lake or marker for its details: where a stream ends, how deep the depression there is, and whether it lies in a wetland. Green dashed outlines are USFWS wetlands, and blue-green ones are stream channels. "Download Shapefiles" gives every layer for ArcGIS or QGIS; GeoJSON is there too.' },
    { id: 'map-waterscan-sinks', tab: 'map-tab', target: 'a[title="Find streams, rivers, lakes and ponds"]', title: 'Streams that disappear',
      text: 'In karst, a stream that ends in a closed depression often sinks underground. Water Scan marks every place a stream ends: dark purple where the map shows it going underground, purple where it ends in a depression 2 ft or deeper, orange for a shallow dip, and grey for no depression (often a pipe). The purple ones are worth a look for a cave entrance.' },
    { id: 'map-reported-sinkholes', tab: 'map-tab', target: '#reported-sinkholes', title: 'Reported sinkholes',
      text: 'Tick Show Florida Sinkhole Reports to see all of Florida\'s Subsidence Incident Reports from the Florida Geological Survey. Red dots were confirmed as sinkholes, amber were never verified, and grey were checked and found not to be. Faint, dashed dots are only roughly located. "Confirmed sinkholes only" hides the rest.' },
    { id: 'map-reported-sinkholes-details', tab: 'map-tab', target: '#reported-sinkholes', title: 'A sinkhole report',
      text: 'Tap a report dot for its details: size, shape, whether water, limestone or a cave was seen, and the field notes from the report and the geologists\' follow-up. Scroll the card to read them all. The Marker Size slider for caves sizes these dots too.' },
    { id: 'map-3d-scans', tab: 'map-tab', target: 'a[title="3D terrain view"]',
      title: 'See both scans in 3D',
      text: 'To see sinkholes and water together in 3D: 1) tap Sink Scan and scan the map view (or drag a box); 2) tap Water Scan, under it, and scan the same area; 3) tap the 3D button and choose the same area. The possible sinkholes show as red pins and the streams, lakes and ponds are painted on the ground in blue, each with its own on/off box.' },
    { id: 'map-location', tab: 'map-tab', target: '#location-control-btn', title: 'Where am I?',
      text: 'Out in the field? This button shows where you are on the map (your browser asks first). Handy for walking to an entrance.' },
    // ---- Map Georeferencer (its own page, map-georeferencer.html): one lesson,
    // each part shown as the member reaches that step (FCSTips.setPage) ----
    { id: 'gr-welcome', tab: 'georef-1', lesson: 'georef', requires: ['tool:georeferencer'], target: '.steps', title: 'The Map Georeferencer',
      text: '{hello} This is where a cave map gets lined up with the real ground, so it can go on the Interactive Map. There are three steps, shown up here: 1 Pages (pick the map), 2 Scale (tell me how big it is) and 3 Place (put it where the cave really is). I\'ll walk you through each one as you get to it.' },
    { id: 'gr-load', tab: 'georef-1', lesson: 'georef', requires: ['tool:georeferencer'], target: '#drop', title: 'Load a map',
      text: 'Drop a PDF or a picture of a cave map here, or tap "browse". Came from the Cave Maps page with "Open in Georeferencer"? Then it\'s already loaded. You can also pick any map from the collection in the list just below.' },
    { id: 'gr-pages', tab: 'georef-1', lesson: 'georef', requires: ['tool:georeferencer'], target: '#thumbs', title: 'Pick the pages',
      text: 'Each page of the file shows here. Tap the ones you want: a check mark shows it\'s picked. Pick the plan view (the cave seen from above), not the profile or cross sections. A big cave drawn on several sheets? Pick them all and they\'ll be stitched together.' },
    { id: 'gr-to-scale', tab: 'georef-1', lesson: 'georef', requires: ['tool:georeferencer'], target: '#toCalib', title: 'On to the scale',
      text: 'Got the right pages? Tap "Set scale →" and I\'ll show you how to find the scale bar.' },

    { id: 'gr-scale-find', tab: 'georef-2', lesson: 'georef', requires: ['tool:georeferencer'], target: '#calWrap', title: 'Find the scale bar',
      text: 'Now tell me how big the map is. Look for the scale bar: a ruler-like line, usually near the title block or a corner, marked something like 0 - 25 - 50 feet. Scroll or pinch to zoom in on it, and drag to move around the page.' },
    { id: 'gr-scale-auto', tab: 'georef-2', lesson: 'georef', requires: ['tool:georeferencer'], target: '#autoDetect', title: 'Let me look for it',
      text: 'Try "Auto-detect scale & north" first. It finds the scale bar, reads its numbers and whether it\'s in feet or meters, and sets the scale. It also finds the north arrow and turns the map so north is up. If the arrow is marked S for south, it turns it the other way round. Check what it found in the box below. If it got anything wrong, set it by hand: that\'s next.' },
    { id: 'gr-scale-tap', tab: 'georef-2', lesson: 'georef', requires: ['tool:georeferencer'], target: '#calWrap', title: 'Mark the scale bar',
      text: 'By hand: tap exactly on the 0 tick at one end of the scale bar, then on the tick at the other end (the 50 ft or 100 ft mark). Zoom in close so your taps land right on the lines: the longer the stretch you mark, the more accurate the map. No scale bar? Two survey stations, or two grid lines, a known distance apart work too.' },
    { id: 'gr-scale-dist', tab: 'georef-2', lesson: 'georef', requires: ['tool:georeferencer'], target: '#calDist', title: 'How far is that?',
      text: 'Type the real distance between your two taps, the number written on the scale bar, and pick feet or meters.' },
    { id: 'gr-scale-apply', tab: 'georef-2', lesson: 'georef', requires: ['tool:georeferencer'], target: '#calApply', title: 'Apply the scale',
      text: 'Tap "Apply scale". Made a wrong tap? "Reset points" starts the marks over. Several pages? Each one gets its own scale: "Next →" goes on to the next page. On the last one, "Place maps →" takes you to putting the map on the ground.' },

    { id: 'gr-where', tab: 'georef-3', lesson: 'georef', requires: ['tool:georeferencer'], target: '#locateBar', title: 'Where is the cave?',
      text: 'First, roughly where is it? Type a nearby town, road or landmark and tap Go, or just tap the spot on the map. Close is good enough: you\'ll pin it exactly in a moment.' },
    { id: 'gr-backdrop', tab: 'georef-3', lesson: 'georef', requires: ['tool:georeferencer'], target: '#baseSel', title: 'Pick a backdrop',
      text: 'Satellite imagery shows roads and clearings. "LiDAR hillshade" shows the bare ground under the trees, so sinks, cliffs and cave entrances stand out: often the best way to find the real entrance. Lower "All maps" transparency to see the ground through your map.' },
    { id: 'gr-start', tab: 'georef-3', lesson: 'georef', requires: ['tool:georeferencer'], target: '#selPanel', title: 'Georeference by points',
      text: 'Tap your map in the Maps list to select it, then tap "◎ Georeference by points" under Selected map. I\'ll show you the rest from there.' },

    { id: 'gr-orient', tab: 'georef-orient', lesson: 'georef', requires: ['tool:georeferencer'], target: '#rot', title: 'Point it north',
      text: 'First the orientation: slide "Rotate" until the map\'s north arrow points straight up, to the top of the screen. If auto-detect found the arrow, it\'s already turned. Old maps often show magnetic north, a few degrees off true north: don\'t worry, your second point will correct that. Then tap "Begin ▸" up top.' },

    { id: 'gr-entrance', tab: 'georef-points', lesson: 'georef', requires: ['tool:georeferencer'], target: '#georefBar', title: 'Pin the entrance',
      text: 'Start with the entrance. Tap the entrance on the cave map, then tap where the entrance really is on the ground: look for it on the LiDAR or satellite view, or use the coordinates from the cave\'s record. One point moves the whole map into place.' },
    { id: 'gr-more-points', tab: 'georef-points', lesson: 'georef', requires: ['tool:georeferencer'], target: '#georefBar', title: 'Add a second point',
      text: 'Now a second point, as far from the entrance as you can: another entrance, a surveyed station, a sink or a spring you can see on the ground. Map first, then the ground, just like before. Two points turn and size the map to fit; three or more stretch it to fit an old, warped drawing. "↶ Undo" takes back the last tap.' },
    { id: 'gr-points-done', tab: 'georef-points', lesson: 'georef', requires: ['tool:georeferencer'], target: '#grDone', title: 'Lined up?',
      text: 'Check the passages line up with the ground, then tap "Done". You can fine tune any time: "✥ Move maps" lets you drag a sheet, and "Selected map" has rotate, opacity and crop edges.' },

    { id: 'gr-save', tab: 'georef-done', lesson: 'georef', requires: ['tool:georeferencer'], target: '#uploadSec', title: 'Share it',
      text: 'Nicely done! Give the map a name and its cave\'s ID under "Map details", then "⬆ Send to file server" (under the GeoTIFF or the Shapefile export) puts it on the Interactive Map. A member\'s map shows to everyone once a webmaster or admin approves it. The ⬇ Export buttons download a copy instead. Want to come back to it later? 💾 Save, up top, saves your work as a project.' },
    { id: 'gr-back', tab: 'georef-done', lesson: 'georef', requires: ['tool:georeferencer'], target: '#backToSite', title: 'Back to the website',
      text: 'When you\'re finished, "← Back to website" takes you back to where you were on the site. I\'ll warn you first if there\'s anything you haven\'t saved.' },

    // ---- Map layers: a lesson, shown step by step (see `lesson` and `demo` above) ----
    { id: 'layers-intro', tab: 'map-tab', lesson: 'layers', target: '.basemap-options', title: 'Map layers',
      text: 'The map is built in layers, like sheets of tracing paper: a background at the bottom, then see-through layers on top - hillshade, slope, contour lines, the heatmap and the cave markers. Mixing them is how you read the ground. I\'ll walk you through each one, then a few good mixes. Tap "Show me" and I\'ll set it up for you one step at a time - tap again for each next step. "Undo" puts your own settings back.' },
    { id: 'layers-basemap', tab: 'map-tab', lesson: 'layers', target: '.basemap-options', title: 'Pick a background',
      text: 'Start with the background (the basemap). Satellite Imagery shows trees, roads and buildings. USGS Topo Map has contour lines, creeks, trails and place names. USGS DEM Hillshade is the bare ground from LiDAR, with the trees taken away. Street Map is roads and towns. Only one background shows at a time.',
      demo: [{ at: '#topo-basemap', click: true }, { look: true }, { at: '#hillshade-basemap', click: true }, { look: true }, { at: '#satellite-basemap', click: true }, { look: true }] },
    { id: 'layers-hillshade', tab: 'map-tab', lesson: 'layers', target: '.mc-name:has(#multi-angle-hillshade)', title: 'Multi-Angle Hillshade',
      text: 'Multi-Angle Hillshade shades the bare ground as if lit from several directions at once, so every sink, bluff and ridge shows - even under thick woods. It sits on top of whichever background you picked.',
      demo: [{ at: '#satellite-basemap', click: true }, { at: '#multi-angle-hillshade', check: true }, { at: '#hillshade-opacity', value: 0 }, { look: true }] },
    { id: 'layers-transparency', tab: 'map-tab', lesson: 'layers', target: '#hillshade-opacity', title: 'See through the hillshade',
      text: 'The Transparency slider sets how much of the background shows through: 0% is solid shading, 100% is none. Around 40-60% over Satellite shows the trees and roads and the shape of the ground beneath them at the same time.',
      demo: [{ at: '#multi-angle-hillshade', check: true }, { at: '#hillshade-opacity', value: 0 }, { look: true }, { at: '#hillshade-opacity', value: 50 }, { look: true }] },
    { id: 'layers-slope', tab: 'map-tab', lesson: 'layers', target: '.mc-name:has(#slope-layer)', title: 'Slope',
      text: 'The Slope layer colours the ground by how steep it is, from pale (flat) to red (steep). Sinkhole walls and stream banks show up as yellow-to-red rings and lines. It has its own Transparency slider, so it mixes with the hillshade underneath.',
      demo: [{ at: '#slope-layer', check: true }, { at: '#slope-opacity', value: 40 }, { look: true }] },
    { id: 'layers-contours', tab: 'map-tab', lesson: 'layers', target: '#contour-slider', title: 'Contour lines',
      text: 'Drag the Contour Lines slider to the right for lines closer together, from 100 ft apart down to 3 inches. Florida is flat, so 1-2 ft lines show the sinks best: a closed ring of lines, with smaller rings inside it, is usually a depression. Pick a line colour that stands out: yellow or orange on Satellite, blue or black on the hillshade.',
      demo: [{ at: '#contour-slider', value: 17 }, { at: '#contour-color', value: '#ffd000', say: 'yellow' }, { look: true }] },
    { id: 'layers-markers', tab: 'map-tab', lesson: 'layers', target: '.mc-group:has(#mc-caves-title)', title: 'Cave markers',
      text: 'The cave markers sit on top of everything. When you\'re reading the ground, make them smaller and set Label Size to 0 so the names don\'t cover the sinks. Marker Size also sizes the reported sinkhole dots. Untick Show Waypoints to hide them altogether.',
      demo: [{ at: '#toggle-waypoints', check: true }, { at: '#waypoint-size', value: 5 }, { at: '#label-size', value: 0 }, { look: true }] },
    { id: 'layers-heatmap', tab: 'map-tab', lesson: 'layers', target: '.mc-group:has(#mc-heatmap-title)', title: 'Heatmap',
      text: 'The Waypoints Heatmap glows where caves cluster, so the cave-rich areas stand out at a glance. Turn its Opacity down to see the ground through it, and pick the colour style you like.',
      demo: [{ at: '#waypoints-heatmap', check: true }, { at: '#heatmap-opacity', value: 45 }, { look: true }] },
    { id: 'layers-mix-woods', tab: 'map-tab', lesson: 'layers', target: '.basemap-options', title: 'Mix 1: under the trees',
      text: 'Satellite + Multi-Angle Hillshade at about 50%. The hillshade shows sinks hidden under the tree canopy, and the photo shows the roads, fences and buildings around them - handy for working out how to get there.',
      demo: [{ at: '#satellite-basemap', click: true }, { at: '#multi-angle-hillshade', check: true }, { at: '#hillshade-opacity', value: 50 }, { at: '#slope-layer', check: false }, { at: '#contour-slider', value: 0 }, { at: '#waypoints-heatmap', check: false }, { look: true }] },
    { id: 'layers-mix-sinks', tab: 'map-tab', lesson: 'layers', target: '.basemap-options', title: 'Mix 2: hunting for sinks',
      text: 'USGS DEM Hillshade + Slope at about 40% + Contour Lines at 2 ft in blue. Sinkholes jump out as rings of yellow-to-red slope with closed contour rings inside. Zoom in on anything round and check it in 3D or with Sink Scan.',
      demo: [{ at: '#hillshade-basemap', click: true }, { at: '#slope-layer', check: true }, { at: '#slope-opacity', value: 40 }, { at: '#contour-slider', value: 17 }, { at: '#contour-color', value: '#0055ff', say: 'blue' }, { at: '#waypoints-heatmap', check: false }, { look: true }] },
    { id: 'layers-mix-trip', tab: 'map-tab', lesson: 'layers', target: '.basemap-options', title: 'Mix 3: planning a trip',
      text: 'USGS Topo Map + Multi-Angle Hillshade at about 70% + the cave markers with their names. The topo gives you trails, creeks and place names, the hillshade the lie of the land, and the markers where the entrances are.',
      demo: [{ at: '#topo-basemap', click: true }, { at: '#multi-angle-hillshade', check: true }, { at: '#hillshade-opacity', value: 70 }, { at: '#slope-layer', check: false }, { at: '#contour-slider', value: 0 }, { at: '#toggle-waypoints', check: true }, { at: '#waypoint-size', value: 7 }, { at: '#label-size', value: 11 }, { at: '#waypoints-heatmap', check: false }, { look: true }] },
    { id: 'layers-mix-karst', tab: 'map-tab', lesson: 'layers', target: '.mc-group:has(#mc-heatmap-title)', title: 'Mix 4: where to look next',
      text: 'USGS DEM Hillshade + the Heatmap at about 45% + small markers without names. Compare the hottest spots with the sink-pocked ground around them: the same kind of ground nearby, with no caves on it yet, is a good place to go looking.',
      demo: [{ at: '#hillshade-basemap', click: true }, { at: '#slope-layer', check: false }, { at: '#contour-slider', value: 0 }, { at: '#waypoints-heatmap', check: true }, { at: '#heatmap-opacity', value: 45 }, { at: '#waypoint-size', value: 5 }, { at: '#label-size', value: 0 }, { look: true }] },
    { id: 'layers-saved', tab: 'map-tab', lesson: 'layers', target: '.mc-group:has(#mc-terrain-title)', title: 'Your layers are saved',
      text: 'Whatever mix you leave the map in is saved to your account, so it\'s the same next time on any device. To get back to a plain map, untick the layers and set Contour Lines to None. Ask me (the {icon} button) any time to go through this again.' },
    { id: 'map-overlays', tab: 'map-tab', requires: ['tool:cave-map-overlays', 'files'], target: '.cave-maps-controls', title: 'Cave map overlays',
      text: 'Lay a cave map over the Interactive Map to see the passages above ground. Add as many as you like, then "Clear All Maps" when you\'re done.' },
    { id: 'map-overlays-download', tab: 'map-tab', requires: ['tool:cave-map-overlays', 'files'], target: '.cave-maps-controls', title: 'Saving overlays',
      text: 'The download button next to your active overlays saves the cave map files you have on the map, ready for your own GIS or GPS software.' },
    { id: 'map-legend', tab: 'map-tab', target: '.map-legend', title: 'Legend',
      text: 'Not sure what a marker colour means? The legend under the map explains each one.' },
    { id: 'map-georef', tab: 'map-tab', requires: ['tool:georeferencer'], target: '[data-map-tool="georeferencer"]', title: 'Map Georeferencer',
      text: 'Have a scanned or PDF cave map? The Map Georeferencer lines it up with the real world, so it can be added as an overlay.' },
    { id: 'map-upload', tab: 'cave-maps-section', requires: ['tool:cave-map-upload', 'files'], target: '#cave-map-upload-fold > summary', title: 'Uploading cave maps',
      text: 'Open Upload Cave Maps (below the map viewer) to upload: pick many files at once, or one .zip full of them. Scanned maps (PDF, GIF and other pictures) go on this Cave Maps page; GeoTIFFs and shapefiles go on the Interactive Map. A zip is unpacked for you and each file sorted the same way. Add a cave ID to link the files to that cave\'s profile. Every file is virus-scanned, and maps from members show to other members once a webmaster or admin approves them.' },
    { id: 'map-review', tab: 'pending-submissions', staff: true, needsTarget: true, target: '#map-reviews-heading', title: 'Cave maps to approve',
      text: 'Cave maps members upload wait here. Download one to check it, then Approve (it\'s linked to the cave they named and everyone can see it) or Reject (its files are deleted).' },

    // ---- Cave Database ----
    { id: 'db-search', tab: 'cave-database', target: '#database-search',
      title: 'Cave Database',
      text: 'Every cave in the survey in one table. Search by cave name or ID, and narrow the list with the filters.' },
    { id: 'db-profile', tab: 'cave-database', requires: ['tab:cave-profile'], target: '#cave-database-scroll-wrapper', title: 'Opening a cave',
      text: 'Tap a cave\'s name to open its full profile: everything about it on one page, with trip reports, photos and maps.' },
    { id: 'db-filters', tab: 'cave-database', target: 'div:has(> #database-filter-county)', title: 'Filters',
      text: 'Narrow the list by county, cave type, entry status and entrance type. The filters work together, so you can find, say, every land cave in Marion County.' },
    { id: 'db-entrance', tab: 'cave-database', target: '#database-filter-entrance-type', title: 'Entrance types',
      text: 'Looking for a walk-in, a crawl or a pit? The entrance type filter finds caves by how you get in, which tells you what gear to bring.' },
    { id: 'db-pages', tab: 'cave-database', target: '#cave-database-pagination', needsTarget: true, title: 'More caves',
      text: 'The table shows a page at a time. Use the page buttons to go through it, or show every cave at once.' },
    { id: 'db-export', tab: 'cave-database', target: 'div:has(> button[data-click="exportToCSV()"])',
      title: 'Exports',
      text: 'Export the caves you are viewing as a spreadsheet (CSV or Excel) or GPX for a GPS. Each export is marked with an Export ID linked to your account, so please keep cave locations private.' },
    { id: 'db-gpx', tab: 'cave-database', target: 'button[data-click="exportToGPX()"]', title: 'Caves on your GPS',
      text: 'Export GPX puts the caves as waypoints on a handheld GPS or phone apps like Gaia GPS. Filter the list first so you only carry the caves you need.' },
    { id: 'db-onmap', tab: 'cave-database', requires: ['tab:map-tab'], target: '.view-all-caves-on-map', title: 'See them on the map',
      text: '"View All Caves on Map" jumps to the Interactive Map with the caves plotted, for a look at where they are.' },

    // ---- Cave Profile (opened from a cave, not a tab) ----
    { id: 'cp-intro', tab: 'cave-profile', needsTarget: true, target: '#cave-profile .cp-title', title: 'Cave Profile',
      text: 'Everything the site holds about one cave, on one page: the record, its location and history, trip reports and photos, and its maps.' },
    { id: 'cp-badges', tab: 'cave-profile', needsTarget: true, target: '#cave-profile .cp-title', title: 'At a glance',
      text: 'Under the name are its type, county, entry status and number of entrances. Hazards show as red badges, so check them before a trip.' },
    { id: 'cp-nav', tab: 'cave-profile', needsTarget: true, target: '#cave-profile .cp-nav', title: 'Jumping around',
      text: 'Tap Overview, Location, Survey Details, Narratives & Photos or Maps & GIS to jump to that part. The numbers show how many trip reports and maps it has.' },
    { id: 'cp-actions', tab: 'cave-profile', needsTarget: true, target: '#cave-profile .cp-actions', title: 'Profile buttons',
      text: 'View on Map shows the cave on the Interactive Map. Edit lets you suggest corrections. Add Narrative opens the Narrative tab so you can write a trip report.' },
    { id: 'cp-download', tab: 'cave-profile', needsTarget: true, target: '#cave-profile [data-cp="download"]', title: 'Download a profile',
      text: 'Download saves the cave\'s details as a text file to take with you. Like every export, it\'s marked with an Export ID linked to your account.' },
    { id: 'cp-location', tab: 'cave-profile', needsTarget: true, target: '#cave-profile #cp-location', title: 'Location history',
      text: 'The Location card shows the coordinates, how accurate they are, and every time the pin was moved: who moved it, when, and how far.' },
    { id: 'cp-survey', tab: 'cave-profile', needsTarget: true, target: '#cave-profile #cp-survey', title: 'Survey details',
      text: 'Length, depth, geology, map status, equipment needed, exploration possibilities and every entrance are listed here.' },
    { id: 'cp-narratives', tab: 'cave-profile', needsTarget: true, target: '#cave-profile #cp-narratives', title: 'Trip reports and photos',
      text: 'Everyone\'s trip reports for this cave, newest first. Tap "Read more" to open one, and tap a photo to see it full size.' },
    { id: 'cp-maps', tab: 'cave-profile', requires: ['files'], needsTarget: true, target: '#cave-profile #cp-maps', title: 'Maps & GIS',
      text: 'The cave\'s maps, georeferenced images and shapefiles. "Show on map" lays one over the Interactive Map, and Download saves a copy.' },
    { id: 'cp-find', tab: 'cave-profile', needsTarget: true, target: '#cave-profile .cp-find', title: 'Another cave',
      text: 'Type a name or ID here to jump straight to another cave\'s profile. ← Back takes you to where you were.' },

    // ---- Statistics ----
    { id: 'stats-cards', tab: 'statistics', target: '#stats-grid', title: 'The numbers',
      text: 'These cards sum up the whole database: counties, cave types, hazards, geology, the discovery timeline, top contributors and more.' },
    { id: 'stats-layout', tab: 'statistics', target: '#stats-customize-toggle-btn',
      title: 'Your own layout',
      text: 'Tap Customize Layout to hide the cards you don\'t need and drag the rest into the order you like, then Save Layout. Your layout is saved to your account.' },
    { id: 'stats-reset', tab: 'statistics', target: '#stats-customize-toggle-btn', title: 'Start over',
      text: 'Hid a card you want back? Customize Layout → Reset to Default brings every card back in the original order.' },
    { id: 'stats-coverage', tab: 'statistics', target: '#stats-grid', title: 'Where help is needed',
      text: 'The Documentation Coverage card shows how many caves still need a map, coordinates or a trip report. It\'s a good list of ways to help.' },
    { id: 'stats-contributors', tab: 'statistics', target: '#stats-grid', title: 'Top contributors',
      text: 'Top Contributors credits the members who have sent the most caves and corrections. Every approved submission counts.' },

    // ---- Edit Cave Data ----
    { id: 'edit-mine', tab: 'edit-cave-tab', requires: ['write'], target: '#my-submissions-section', needsTarget: true, title: 'Your submissions',
      text: 'Everything you\'ve sent that\'s waiting for review is listed here. Made a mistake? Tap Edit to reopen it in the form, fix it and tap Update Submission, or tap Delete to take it back. Only you can do this, and only until a webmaster or admin reviews it.' },
    { id: 'edit-proposals', tab: 'edit-cave-tab', requires: ['write'], target: '#edit-cave-select',
      title: 'Suggesting changes',
      text: 'Choose a cave to correct its details, or tap New Cave to add one. Use "Select location on Interactive Map" to place it exactly. Changes are sent to the webmasters for review before they appear.' },
    { id: 'edit-new', tab: 'edit-cave-tab', requires: ['write'], target: '#new-cave-btn', title: 'Reporting a new cave',
      text: 'Found a cave that isn\'t in the survey? Tap New Cave, fill in what you know and send it. Even a name, a location and a note is a good start: others can add the rest.' },
    { id: 'edit-search', tab: 'edit-cave-tab', requires: ['write'], target: '#edit-cave-search', title: 'Finding the cave',
      text: 'Type part of a cave\'s name or its ID here and tap Search, then choose it from the list below.' },
    { id: 'edit-location', tab: 'edit-cave-tab', requires: ['write', 'tab:map-tab'], target: '#pick-location-btn', title: 'Placing the entrance',
      text: 'Tap "Select location on Interactive Map", then tap the entrance on the map. The latitude and longitude fill in for you.' },
    { id: 'edit-accuracy', tab: 'edit-cave-tab', requires: ['write'], target: '#edit-location-accuracy', title: 'How accurate?',
      text: 'Say how accurate the coordinates are (5 feet from LiDAR, 10 feet, and so on) so other cavers know how much to trust them.' },
    { id: 'edit-entrances', tab: 'edit-cave-tab', requires: ['write'], target: '#edit-num-entrances', title: 'More than one way in',
      text: 'If the cave has other entrances, enter how many here and a row appears for each one, with its own location, type and elevation.' },
    { id: 'edit-access', tab: 'edit-cave-tab', requires: ['write'], target: '#edit-entry-status', title: 'Who owns it?',
      text: 'Entry status says whether the cave is on public land, private property, needs permission, is gated, and so on. Add the owner or managing agency in Owner/Entity Info if you know it.' },
    { id: 'edit-equipment', tab: 'edit-cave-tab', requires: ['write'], target: '.checkbox-group:has(#edit-equipment-B)', title: 'What to bring',
      text: 'Tick the gear the cave needs (rope, ladder, wetsuit, boat...) so the next group comes prepared.' },
    { id: 'edit-mapping', tab: 'edit-cave-tab', requires: ['write'], target: '#edit-map-status', title: 'Mapping and geology',
      text: 'Record how the cave was mapped and whether a map is in progress, plus its geological formation and topographic province if you know them.' },
    { id: 'edit-dimensions', tab: 'edit-cave-tab', requires: ['write'], target: '#edit-length', title: 'How big?',
      text: 'Fill in the overall length (all surveyed passage), horizontal length (straight line, end to end), vertical extent, water depth and deepest pitch in feet, from a survey or your best estimate (say which in the notes).' },
    { id: 'edit-exploration', tab: 'edit-cave-tab', requires: ['write'], target: '.checkbox-group:has(#edit-exploration-B)', title: 'Room to explore?',
      text: 'Think it goes further? Tick the exploration possibilities: a possible dig, a climb, a pit, water too high... It helps others find projects.' },
    { id: 'edit-hazards', tab: 'edit-cave-tab', requires: ['write'], target: '.checkbox-group:has(#hazard-bad-air)', title: 'Hazards',
      text: 'Tick any hazards (bad air, unstable rock, histoplasmosis...) and add notes. They\'re shown on the cave\'s profile to keep the next caver safe.' },
    { id: 'edit-notes', tab: 'edit-cave-tab', requires: ['write'], target: '#edit-notes', title: 'Notes',
      text: 'Anything that doesn\'t fit elsewhere goes in Notes: how to find the entrance, where your information came from, or what you changed and why.' },
    { id: 'edit-reporter', tab: 'edit-cave-tab', requires: ['write'], target: '#edit-reporter-name', title: 'Credit where it\'s due',
      text: 'Add your name and NSS number so the Survey can credit you for the report.' },

    // ---- Cave Maps ----
    { id: 'maps-browse', tab: 'cave-maps-section', requires: ['files'], target: '#cave-maps-search',
      title: 'Cave Maps',
      text: 'Search the collection by cave name, then pick a map to preview it. These are the scanned and drawn maps; GeoTIFFs and shapefiles are on the Interactive Map.' },
    { id: 'maps-pick', tab: 'cave-maps-section', requires: ['files'], target: '#cave-maps-dropdown', title: 'Previewing a map',
      text: 'Pick a map from this list to see a preview, then use Download to save a copy.' },
    { id: 'maps-overlay', tab: 'cave-maps-section', requires: ['files', 'tool:cave-map-overlays', 'tab:map-tab'], target: '#cave-maps-search', title: 'Maps on the map',
      text: 'To lay a cave map over the satellite or LiDAR view, use "Add Cave Map Overlay" on the Interactive Map tab.' },

    // ---- Narrative ----
    { id: 'narratives', tab: 'narrative-tab', target: '#narrative-cave-select',
      title: 'Narratives and trip reports',
      text: 'Pick a cave to read its narratives and trip reports. Untick "Show only caves with narratives" to see every cave. "Go to on Map" shows the picked cave on the Interactive Map, and it\'s still picked when you come back here.' },
    { id: 'narr-write', tab: 'narrative-tab', requires: ['write'], target: '#narrative-cave-select', title: 'Writing a trip report',
      text: 'Choose a cave and scroll to "Your Narrative" to write your own: what you saw, who went, conditions, anything the next caver should know. Tap Save Your Narrative when you\'re done; you can come back and change it any time.' },
    { id: 'narr-format', tab: 'narrative-tab', requires: ['write'], target: '#narrative-cave-select', title: 'Formatting',
      text: 'The toolbar over your narrative adds headings, bold, colours, lists and links, so a long trip report stays easy to read.' },
    { id: 'narr-photos', tab: 'narrative-tab', requires: ['write', 'files'], target: '#narrative-cave-select', title: 'Adding photos',
      text: 'Under your narrative, choose photos to add (several at once is fine). A bar shows each one uploading, then a virus scan. You see them straight away; other members see them once a webmaster approves them. You can delete your own photos later. Videos can\'t be uploaded: put them on YouTube and paste the link into your narrative.' },
    { id: 'narr-recent', tab: 'narrative-tab', target: '#narrative-log-container', title: 'What\'s new',
      text: 'Recent Narrative Activity lists the latest trip reports from everyone. Tap it to see them all.' },
    { id: 'narr-search', tab: 'narrative-tab', target: '#narrative-search', title: 'Finding a cave',
      text: 'Type a cave\'s name or ID here to find it quickly in the list below.' },

    // ---- Approved Submissions ----
    { id: 'approved', tab: 'approved-submissions', target: '#approved-submissions h3', title: 'Approved Submissions',
      text: 'New caves and changes that the webmasters have accepted are listed here, so you can see what\'s been added to the survey.' },
    { id: 'approved-mine', tab: 'approved-submissions', target: '#approved-submissions h3', title: 'Was mine approved?',
      text: 'Look here for your own submissions once they\'ve been reviewed, with who approved them and when.' },

    // ---- Site Updates ----
    { id: 'updates-feedback', tab: 'site-updates',
      title: 'Site Updates',
      text: 'Every change to the site is listed here. Use "Request a feature" or "Report a bug" to tell the webmasters what you need; you can follow your requests here.' },
    { id: 'updates-bug', tab: 'site-updates', target: 'button.fb-bug', title: 'Reporting a bug',
      text: 'Say what you did, what you expected, and what happened instead. A screenshot helps a lot. You\'ll see its progress here: new, planned, in progress, done.' },
    { id: 'updates-feature', tab: 'site-updates', target: 'button.fb-feature', title: 'Asking for a feature',
      text: 'Describe what you\'d like to do and why it would help. The webmasters may reply right here, and you\'ll see when it\'s planned or done.' },
    { id: 'updates-list', tab: 'site-updates', target: '#site-updates-list', title: 'The change list',
      text: 'The newest changes are at the top. Each entry says what changed, so you can try the new things.' },

    // ---- Votes (the tab only shows while a vote is open or its results are up) ----
    { id: 'votes-intro', tab: 'votes-tab', title: 'Member votes',
      text: 'This is where the Survey votes on things. Each vote says what it\'s about, who can vote, and when voting closes. You get one vote per question.' },
    { id: 'votes-cast', tab: 'votes-tab', needsTarget: true, target: '#votes-root .civic-card form', title: 'Casting your vote',
      text: 'Pick a choice, then tap Cast my vote and confirm. Take your time: once it\'s cast, a vote can\'t be changed.' },
    { id: 'votes-secret', tab: 'votes-tab', title: 'A secret ballot',
      text: 'Votes are secret. The site only remembers that you voted, so you can\'t vote twice, never what you picked. Not even the webmasters can see it.' },
    { id: 'votes-wait', tab: 'votes-tab', needsTarget: true, target: '#votes-root .civic-done', title: 'You\'ve voted',
      text: 'Your vote is in. Nobody sees the totals until voting closes, so early results can\'t sway anyone. Come back after it closes to see how it went.' },
    { id: 'votes-cant', tab: 'votes-tab', needsTarget: true, target: '#votes-root .civic-note', title: 'Can\'t vote?',
      text: 'Some votes are only for members whose dues are paid up. Once your dues are paid, you can vote, as long as voting is still open.' },
    { id: 'votes-results', tab: 'votes-tab', needsTarget: true, target: '#votes-root .civic-bar', title: 'The results',
      text: 'Voting has closed, so here\'s the count. The winning choice is in green with a tick. Results stay up for a while, then the tab hides until the next vote.' },
    { id: 'votes-create', tab: 'votes-tab', staff: true, needsTarget: true, target: '#votes-root details.civic-form', title: 'Setting up a vote',
      text: 'Open "Set up a new vote": write the question, put each choice on its own line, and set when voting opens and closes. Choose whether everyone or only dues-paid members can vote, and tick the email box to let members know.' },
    { id: 'votes-manage', tab: 'votes-tab', staff: true, needsTarget: true, target: '#votes-root .civic-section-title', title: 'Managing votes',
      text: 'Down here you can close a vote early, change its closing time, cancel or delete it. While it\'s open you only see how many have voted, not the totals; they show once it closes.' },
    { id: 'votes-hidden', tab: 'votes-tab', staff: true, title: 'When members see this tab',
      text: 'Members only see the Votes tab while a vote is open or its results are still up. Webmasters always see it, so you can set the next one up ahead of time.' },

    // ---- Meetings (the tab only shows while a meeting is coming up) ----
    { id: 'meet-intro', tab: 'meetings-tab', title: 'Meetings',
      text: 'Upcoming meetings are listed here with the date and time in your own time zone, where it is, and what it\'s about.' },
    { id: 'meet-join', tab: 'meetings-tab', needsTarget: true, target: '#meetings-root .civic-join', title: 'Joining by video',
      text: 'Tap Join video meeting and the call opens in a new tab. Allow your microphone and camera when your browser asks. On a phone it may offer the Jitsi or Zoom app.' },
    { id: 'meet-when', tab: 'meetings-tab', title: 'When can I join?',
      text: 'For video meetings, the Join button appears 15 minutes before the start. Pop in a little early to check your sound.' },
    { id: 'meet-calendar', tab: 'meetings-tab', needsTarget: true, target: '#meetings-root .civic-ics', title: 'Add it to your calendar',
      text: 'Tap Add to calendar to save the meeting to your phone or computer\'s calendar, so you get a reminder.' },
    { id: 'meet-announce', tab: 'meetings-tab', staff: true, needsTarget: true, target: '#meetings-root details.civic-form', title: 'Announcing a meeting',
      text: 'Open "Announce a meeting": set the time, length and place. For video, let the site make a private Jitsi room, or paste a Zoom, Google Meet or Teams link. Tick the email box to tell every member now; everyone gets a reminder email the day before either way.' },
    { id: 'meet-host', tab: 'meetings-tab', staff: true, title: 'Hosting on Jitsi',
      text: 'Whoever opens a Jitsi room first may need to sign in with Google or GitHub to start it; everyone else just joins. Need a recording or transcript? Use your own Zoom or Google Meet link, and tell everyone it\'s being recorded.' },

    // ---- Staff ----
    { id: 'pending-review', tab: 'pending-submissions', staff: true,
      title: 'Reviewing submissions',
      text: 'New caves and changes from members wait here. Check each one, then approve it (it goes into the database) or reject it with a reason the member will see.' },

    { id: 'photo-review', tab: 'pending-submissions', staff: true, needsTarget: true, target: '#photo-reviews-heading',
      title: 'Photos waiting for approval',
      text: 'Photos members add to narratives are hidden from everyone else until you approve them here. Tap a photo to see it full size. Rejecting deletes it and takes it out of the narrative. Every photo was already virus-scanned when it was uploaded.' },

    { id: 'accounts', tab: 'account-management', staff: true,
      title: 'Account Management',
      text: 'Approve new sign-ups, change roles, and turn accounts on or off. "Send reset link" emails a member a link to set a new password; their password stays the same unless they use it.' },
    { id: 'acct-nss-verify', tab: 'account-management', staff: true, target: '#nss-verify-section', title: 'Checking NSS membership',
      text: 'NSS Membership Verification lists everyone who needs their NSS membership checked. Tap "Open the NSS Member Directory", sign in there with your own NSS login (this site never sees it), and search each person by name or NSS number - the Copy buttons help. Then tap Active (add the expiry date if the directory shows one) or Not active. Checks come due again after a year, when the NSS membership expires, or if a member changes their NSS number.' },
    { id: 'acct-pending', tab: 'account-management', staff: true, target: '#pending-approvals-section', title: 'New sign-ups',
      text: 'People who sign up wait here until a webmaster approves them. The number beside the heading shows how many are waiting.' },
    { id: 'acct-search', tab: 'account-management', staff: true, target: '#user-account-search', title: 'Finding a member',
      text: 'Search members by username, email or name. Each one has buttons to change their role, add their name, or send them a password reset link.' },
    { id: 'acct-dues', tab: 'account-management', staff: true, target: '#dues-settings-section', title: 'Membership dues',
      text: 'Set the yearly dues, when reminder emails go out, and whether expired members are blocked. You can also download a spreadsheet of who has paid.' },
    { id: 'acct-create', tab: 'account-management', staff: true, target: '.control-section:has(#new-user-username)', title: 'Creating an account',
      text: 'Make an account for someone yourself. Give them a temporary password and ask them to change it from the ⚙️ menu after logging in.' },

    { id: 'website-mgmt', tab: 'website-management', staff: true,
      title: 'Website Management',
      text: 'Security Alerts, staff activity, data downloads, maintenance mode, the notice banner and backups are all here. Tap Security Alerts to open it.' },
    { id: 'wm-alerts', tab: 'website-management', staff: true, target: '#security-alerts-section', title: 'Security Alerts',
      text: 'Attacks the site stopped, grouped by address, with whether a member account was involved. Most are bots and are just listed here; you\'re only emailed about serious ones (a forged login, a member\'s account or address, or a sustained attack). Password reset requests are listed here too, so you can see who asked for one. Export (CSV) saves every logged attack as a spreadsheet; Export (JSON) keeps every detail.' },
    { id: 'wm-lockouts', tab: 'website-management', staff: true, target: '#security-alerts-section', title: 'Magic word counts',
      text: 'At the top of Security Alerts, counts show how often the "you didn\'t say the magic word" screen was shown today, this week and this month: for too many wrong passwords, for hacking attempts, and when someone curious or a bot opens it directly. Open "Recent" under the counts to see each one\'s IP address and the account they tried.' },
    { id: 'wm-downloads', tab: 'website-management', staff: true, target: '#downloads-section', title: 'Tracing an export',
      text: 'If a cave list ever turns up where it shouldn\'t, put its Export ID in here to see who made it, when, and from where.' },
    { id: 'wm-staff', tab: 'website-management', staff: true, target: '#staff-activity-section', title: 'Staff Activity',
      text: 'Every change made by a webmaster, admin or the Treasurer is listed here: who, what, when and from what address.' },
    { id: 'wm-maintenance', tab: 'website-management', staff: true, target: '.control-section:has(#maintenance-mode-toggle)', title: 'Maintenance mode',
      text: 'Take the site down for members while you work on it, or schedule a window ahead of time. Copy the webmaster link first: it\'s how you get back in while the site is down.' },
    { id: 'wm-banner', tab: 'website-management', staff: true, target: '.control-section:has(#banner-enabled-toggle)', title: 'Notice banner',
      text: 'Put a yellow (general) or red (urgent) message across the top of the site for everyone.' },
    { id: 'wm-readonly', tab: 'website-management', staff: true, target: '.control-section:has(#readonly-mode-toggle)', title: 'Read-only mode',
      text: 'Lets members look but not submit anything: useful while you move the site or restore a backup.' },
    { id: 'wm-tabs', tab: 'website-management', staff: true, target: '.control-section:has(.tab-visibility-checkbox)', title: 'Tab visibility',
      text: 'Hide tabs from members, for example while a part of the site is being worked on.' },
    { id: 'wm-login', tab: 'website-management', staff: true, target: '.control-section:has(#login-lockout-threshold-input)', title: 'Login security',
      text: 'Choose how many wrong passwords lock an account and for how long (6 is recommended), and whether accounts that act maliciously are restricted automatically. Members are warned on the try before the last one, including that the lockout screen plays a loud sound, and they\'re taken back to the login page afterwards.' },
    { id: 'wm-paypal', tab: 'website-management', staff: true, target: '#donate-settings-section', needsTarget: true, title: 'PayPal & Donate button',
      text: 'Set the PayPal account (an email or a paypal.me link) used by both the Donate button and the dues payment links, and check the preview links. The switch here hides the Donate button for everyone.' },
    { id: 'wm-backups', tab: 'website-management', staff: true, target: '.control-section:has(#backup-upload-file)', title: 'Backups',
      text: 'Back up now, download a full backup to keep somewhere safe, or restore from one. Keep the backup passphrase somewhere safe too: a backup can\'t be restored without it.' },
  ];

  // At most this many new tips each time a tab is opened (the rest come on
  // later visits, or from Ask Clippy)
  const AUTO_PER_VISIT = 3;

  const MIN_VISIBLE_PX = 4;
  const CLIPPY_SCRIPT = '/js/clippy.bundle.js?v=8';
  const CC_BY = 'https://creativecommons.org/licenses/by/4.0/';
  // The two helpers a member can choose between. Their models' licence
  // (CC BY 4.0) asks for the credits shown in each tip card.
  const HELPERS = {
    clippy: {
      name: 'Clippy', icon: '📎', still: '/assets/clippy/clippy.png', alt: 'Clippy, the paperclip helper',
      hello: 'Hi! I\'m Clippy.',
      credits: [{ what: 'Clippy 3D model', by: 'Fog', author: 'https://sketchfab.com/fog_', source: 'https://sketchfab.com/3d-models/clippy-fe8e85c14ecd4f6fa5e02ea6ac296eef' }],
    },
    sallie: {
      name: 'Sallie', icon: '🦎', still: '/assets/sallie/sallie.png?v=3', alt: 'Sallie, the salamander helper, in a climbing helmet',
      hello: 'Hi! I\'m Sallie, a salamander who loves caves as much as you do.',
      credits: [
        { what: 'Salamander 3D model ("Ensatina salamander")', by: 'Fayer Wildlife 3D', author: 'https://sketchfab.com/faerbogdan99', source: 'https://sketchfab.com/3d-models/ensatina-salamander-d7e14c7257cc47e6be2366d8b9d4d097' },
        { what: 'helmet ("Industrial Helmet / Climbing Helmet")', by: 'Mayday Academy', author: 'https://sketchfab.com/Mayday-Academy', source: 'https://sketchfab.com/3d-models/industrial-helmet-climbing-helmet-d4b0738c10fc4b6a9ccfaaffdedbf52c' },
      ],
    },
  };
  const helperId = () => (prefs && HELPERS[prefs.helper] ? prefs.helper : 'sallie');
  const helper = () => HELPERS[helperId()];
  const otherId = () => (helperId() === 'sallie' ? 'clippy' : 'sallie');
  // A tip's text with the helper's own name and button in it
  function tipText(text) {
    const h = helper(), o = HELPERS[otherId()];
    const other = otherId() === 'sallie' ? 'Rather have Sallie the salamander show you around? Switch to her from the ⚙️ menu.' : 'Rather have Clippy the paperclip show you around? Switch to him from the ⚙️ menu.';
    return String(text).replace(/\{hello\}/g, h.hello).replace(/\{name\}/g, h.name).replace(/\{icon\}/g, h.icon)
      .replace(/\{otherName\}/g, o.name).replace(/\{other\}/g, other).trim();
  }
  let prefs = null;        // { enabled, seen: [] }
  let queue = [];          // tips waiting to be shown
  let showing = null;      // the tip on screen
  let waitTimer = null;
  let loggedIn = false;
  let clippyScript = null; // Promise for the bundle
  let clippyLive = false;  // the 3D Clippy is on screen (not the still picture)
  let clippyGen = 0;       // which Clippy is current (one may still be leaving)
  let clippyBorn = 0;      // when the current Clippy popped up
  let pointingAt = null;   // the feature Clippy is standing beside
  let asking = false;      // showing tips because someone asked (Ask Clippy)
  let site = null;         // GET /api/site-status: what the webmasters have turned off
  let notices = [];        // coming votes and meetings still to be acknowledged this visit

  const token = () => sessionStorage.getItem('sessionToken');
  const isStaff = () => window.FCSRole && FCSRole.isAdminOrWebmaster();
  const reducedMotion = () => !!(window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches);
  const el = (tag, cls, text) => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  };

  function injectStyles() {
    if (document.getElementById('fcs-tips-style')) return;
    const st = document.createElement('style');
    st.id = 'fcs-tips-style';
    st.textContent = `
      /* A layer over the page: Clippy and his bubble are placed in it by
         place() below, beside whatever the tip is about */
      .fcs-tip-wrap { position: fixed; inset: 0; z-index: 2990; pointer-events: none; overflow: hidden;
        font: 14px/1.45 system-ui, -apple-system, Segoe UI, Roboto, sans-serif; }
      .fcs-clippy { position: absolute; left: 12px; top: calc(100vh - 138px); width: 130px; height: 130px; pointer-events: auto;
        transition: left .9s cubic-bezier(.45,.05,.35,1), top .9s cubic-bezier(.45,.05,.35,1); }
      .fcs-tip-wrap.fcs-follow .fcs-clippy, .fcs-tip-wrap.fcs-follow .fcs-tip { transition-duration: .12s; }
      .fcs-clippy canvas { display: block; }
      .fcs-clippy img { width: 100%; height: 100%; object-fit: contain; cursor: pointer; }
      .fcs-clippy img.fcs-bob { animation: fcs-clippy-bob 2.4s ease-in-out infinite; transform-origin: 50% 100%; }
      @keyframes fcs-clippy-bob { 0%,100% { transform: rotate(-2deg); } 50% { transform: rotate(2deg) translateY(-3px); } }
      .fcs-tip { position: absolute; width: 360px; max-width: calc(100vw - 16px); box-sizing: border-box;
        transition: left .25s, top .25s; pointer-events: auto; background: #ffffe1; color: #1f2937;
        border: 1px solid #6b6340; border-radius: 12px; box-shadow: 0 6px 22px rgba(0,0,0,.25);
        animation: fcs-tip-in .25s ease-out; }
      @keyframes fcs-tip-in { from { opacity: 0; transform: translateY(8px) scale(.97); } }
      /* the bubble's tail, pointing at Clippy (down, or up when the bubble is below him) */
      .fcs-tip::before, .fcs-tip::after { content: ''; position: absolute; left: var(--tail, 52px); border-style: solid; }
      .fcs-tip::before { bottom: -15px; border-width: 15px 12px 0 0; border-color: #6b6340 transparent transparent; }
      .fcs-tip::after { bottom: -13px; margin-left: 1px; border-width: 13px 10px 0 0; border-color: #ffffe1 transparent transparent; }
      .fcs-tip.fcs-below::before { bottom: auto; top: -15px; border-width: 0 12px 15px 0; border-color: transparent transparent #6b6340; }
      .fcs-tip.fcs-below::after { bottom: auto; top: -13px; border-width: 0 10px 13px 0; border-color: transparent transparent #ffffe1; }
      .fcs-tip-head { display: flex; align-items: flex-start; gap: 8px; padding: 10px 10px 0 12px; }
      .fcs-tip h4 { margin: 0; font-size: 15px; color: #1f2937; flex: 1; }
      .fcs-tip p { margin: 4px 12px 8px; }
      .fcs-tip-foot { display: flex; gap: 8px; align-items: center; padding: 0 12px 10px; flex-wrap: wrap; }
      .fcs-tip button { font: 600 13px system-ui, sans-serif; border-radius: 6px; padding: 6px 12px; cursor: pointer; }
      .fcs-tip button.fcs-tip-off { background: transparent; color: #475569; border: none; padding: 6px 2px; text-decoration: underline; margin-right: auto; }
      .fcs-tip button.fcs-tip-off:hover { color: #0f172a; }
      .fcs-tip button.fcs-tip-x { background: transparent; color: #475569; border: none; font-size: 20px; line-height: 1; padding: 0 6px; }
      .fcs-tip button.fcs-tip-x:hover { background: rgba(0,0,0,.06); color: #0f172a; }
      .fcs-tip button.fcs-tip-ok { background: #2a4d69; color: #fff; border: 1px solid #2a4d69; }
      .fcs-tip button.fcs-tip-ok:hover { background: #1e3a52; }
      .fcs-tip button.fcs-tip-show { background: #f59e0b; color: #1f2937; border: 1px solid #b45309; }
      .fcs-tip button.fcs-tip-show:hover { background: #fbbf24; }
      .fcs-tip button.fcs-tip-undo { background: #fff; color: #1f2937; border: 1px solid #94a3b8; }
      .fcs-tip button.fcs-tip-undo:hover { background: #f1f5f9; }
      .fcs-tip button:disabled { opacity: .55; cursor: default; }
      .fcs-tip-did { margin: -2px 12px 8px; padding: 5px 8px; border-radius: 6px; background: #fef3c7; color: #78350f; font-size: 13px; font-weight: 600; }
      .fcs-tip-did[hidden] { display: none; }
      .fcs-tip-step { margin: 2px 12px 0; font-size: 11.5px; font-weight: 600; color: #92400e; text-transform: uppercase; letter-spacing: .03em; }
      .fcs-tip-credit { margin: 0 12px 8px; font-size: 10.5px; color: #6b7280; }
      .fcs-tip-credit a { color: #6b7280; }
      /* The ring around what a tip is about: drawn in Clippy's own layer over
         the page, not on the feature itself, so a popup or a scrolling box
         around the feature can't cut it off */
      .fcs-tip-ring { position: absolute; pointer-events: none; box-sizing: border-box; border: 3px solid #f59e0b;
        border-radius: 8px; box-shadow: 0 0 0 2px rgba(255,255,255,.7), 0 0 12px rgba(245,158,11,.55);
        animation: fcs-tip-pulse 1.2s ease-in-out 3; }
      @keyframes fcs-tip-pulse { 50% { border-color: rgba(245,158,11,.3); } }
      @media (max-width: 600px) { .fcs-clippy { width: 100px; height: 100px; top: calc(100vh - 108px); } }
      /* Ask Clippy: the paperclip button in the corner */
      .fcs-ask { position: fixed; left: 10px; bottom: 10px; z-index: 2980; width: 42px; height: 42px; border-radius: 50%;
        border: 1px solid #6b6340; background: #ffffe1; box-shadow: 0 2px 8px rgba(0,0,0,.25); font-size: 21px; line-height: 1;
        cursor: pointer; padding: 0; opacity: .85; transition: transform .15s, opacity .15s; }
      .fcs-ask:hover, .fcs-ask:focus-visible { opacity: 1; transform: scale(1.08) rotate(-8deg); }
      .fcs-ask[hidden] { display: none; }
      @media print { .fcs-ask, .fcs-tip-wrap { display: none !important; } }
      @media (prefers-reduced-motion: reduce) { .fcs-tip-ring, .fcs-tip, .fcs-clippy img.fcs-bob { animation: none; }
        .fcs-clippy, .fcs-tip { transition: none; } }
    `;
    document.head.appendChild(st);
  }

  function save(body) {
    const t = token();
    if (!t) return Promise.resolve(null);
    return fetch('/api/tips-preferences', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + t },
      body: JSON.stringify(body),
    }).then(r => (r.ok ? r.json() : null)).then(data => {
      if (data && loggedIn) prefs = data;
      updateMenu();
      return data;
    }).catch(err => { console.warn('Could not save the tip setting:', err); return null; });
  }

  // ---- Clippy ----
  function loadClippy() {
    if (window.FCSClippy) return Promise.resolve(true);
    if (!clippyScript) {
      clippyScript = new Promise((resolve) => {
        const s = document.createElement('script');
        s.src = CLIPPY_SCRIPT;
        s.onload = () => resolve(!!window.FCSClippy);
        s.onerror = () => resolve(false);
        document.head.appendChild(s);
      });
    }
    return clippyScript;
  }

  function stillClippy(stage) {
    const img = el('img', reducedMotion() ? null : 'fcs-bob');
    img.src = helper().still;
    img.alt = helper().alt;
    stage.appendChild(img);
  }

  // Puts the chosen helper in the stage: the 3D one, or the still picture
  async function mountHelper(wrap, stage) {
    clippyLive = false;
    clippyBorn = Date.now();
    const gen = ++clippyGen;
    stage.title = helper().name;
    if (!reducedMotion() && await loadClippy()) {
      let live = false;
      try { live = await FCSClippy.mount(stage, helperId()); } catch (err) { live = false; }
      if (gen !== clippyGen) return false;
      clippyLive = live;
    }
    if (!wrap.isConnected) return false;
    if (!clippyLive) stillClippy(stage);
    return true;
  }

  // Clippy or Sallie: saved on the account; the one on screen is swapped straight away
  async function setHelper(id) {
    if (!prefs || !HELPERS[id] || id === helperId()) return;
    prefs.helper = id;
    save({ helper: id });
    updateMenu();
    const wrap = document.getElementById('fcs-tip-wrap');
    const stage = stageOf(wrap);
    if (!wrap || !stage) return;
    if (clippyLive && window.FCSClippy) await FCSClippy.leave();
    if (window.FCSClippy) FCSClippy.unmount();
    stage.textContent = '';
    if (!await mountHelper(wrap, stage)) return;
    // the card on screen now speaks for the new helper
    const card = document.getElementById('fcs-tip');
    if (card && showing) {
      const p = card.querySelector('p');
      if (p) p.textContent = tipText(showing.text);
      const credit = card.querySelector('.fcs-tip-credit');
      if (credit) fillCredit(credit);
    }
    if (showing) standFor(showing, pointingAt);
    if (pointingAt) lookAt(...Object.values(await moveClippy(wrap, onScreen(pointingAt))), onScreen(pointingAt));
  }
  // Sallie stands up on her back legs for every tip (she only goes down on
  // all fours to scamper from one spot to the next); Clippy always stands
  let upright = false;
  function standFor() { setUpright(helperId() === 'sallie'); }
  function setUpright(on) {
    upright = on;
    if (clippyLive && window.FCSClippy && FCSClippy.stand) FCSClippy.stand(on);
  }
  const switchLabel = () => `Switch to ${HELPERS[otherId()].name} ${HELPERS[otherId()].icon}`;

  // The credits the models' licence asks for
  function fillCredit(credit) {
    credit.textContent = '';
    const list = helper().credits;
    list.forEach((c, i) => {
      if (i) credit.appendChild(document.createTextNode('; '));
      credit.appendChild(document.createTextNode((i ? c.what : c.what.charAt(0).toUpperCase() + c.what.slice(1)) + ' by '));
      credit.appendChild(link(c.by, c.author));
      credit.appendChild(document.createTextNode(' ('));
      credit.appendChild(link('source', c.source));
      credit.appendChild(document.createTextNode(')'));
    });
    credit.appendChild(document.createTextNode(', '));
    credit.appendChild(link('CC BY 4.0', CC_BY));
    credit.appendChild(document.createTextNode(helperId() === 'sallie' ? '; put together and animated for this site.' : ', animated for this site.'));
  }

  // The wrapper (bubble + Clippy) in the corner; Clippy pops up the first time
  async function ensureClippy() {
    let wrap = document.getElementById('fcs-tip-wrap');
    if (wrap) {
      if (clippyLive && window.FCSClippy) FCSClippy.play('attention');
      return wrap;
    }
    injectStyles();
    wrap = el('div', 'fcs-tip-wrap');
    wrap.id = 'fcs-tip-wrap';
    const stage = el('div', 'fcs-clippy');
    wrap.appendChild(stage);
    document.body.appendChild(wrap);
    updateAskButton();
    if (!await mountHelper(wrap, stage)) return null;
    return wrap;
  }

  // Clippy says goodbye and the corner is cleared
  function dismissClippy() {
    const wrap = document.getElementById('fcs-tip-wrap');
    if (!wrap) return;
    wrap.id = '';
    const gen = clippyGen;
    const live = clippyLive;
    const gone = () => {
      wrap.remove();
      updateAskButton();
      // Only if no newer Clippy has popped up meanwhile
      if (gen === clippyGen) { if (live && window.FCSClippy) FCSClippy.unmount(); clippyLive = false; }
    };
    if (live && window.FCSClippy) FCSClippy.leave().then(gone); else gone();
  }

  let watchTimer = null;
  function clearHighlight() {
    clearInterval(watchTimer);
    watchTimer = null;
    document.querySelectorAll('.fcs-tip-ring').forEach(n => n.remove());
  }
  // Rings the feature (a few pixels outside its edges); hidden while it's off screen
  const RING_PAD = 5;
  function placeRing(ring, node) {
    const r = node && onScreen(node);
    ring.style.display = r ? '' : 'none';
    if (!r) return;
    ring.style.left = (r.left - RING_PAD) + 'px';
    ring.style.top = (r.top - RING_PAD) + 'px';
    ring.style.width = (r.width + RING_PAD * 2) + 'px';
    ring.style.height = (r.height + RING_PAD * 2) + 'px';
  }
  function highlight(wrap, node) {
    clearHighlight();
    if (!node) return;
    const ring = el('div', 'fcs-tip-ring');
    ring.setAttribute('aria-hidden', 'true');
    wrap.insertBefore(ring, wrap.firstChild);   // under Clippy and his bubble
    placeRing(ring, node);
    // Things that move without scrolling the page (a map being dragged, a
    // popup sliding into view): keep Clippy, his bubble and the ring with it
    let last = '';
    watchTimer = setInterval(() => {
      if (!ring.isConnected) { clearInterval(watchTimer); return; }
      const r = node.getBoundingClientRect();
      const now = `${Math.round(r.left)},${Math.round(r.top)},${Math.round(r.width)},${Math.round(r.height)}`;
      if (last && now !== last) follow();
      last = now;
    }, 200);
  }

  // ---- Where Clippy stands ----
  // Beside the feature a tip is about (to its right, else its left, else
  // below or above it), or in the bottom-left corner when there isn't one.
  // His bubble goes above or below him, on whichever side covers the least
  // of that feature.
  const EDGE = 8, GAP = 10, TAIL = 52;
  const wait = (ms) => new Promise(r => setTimeout(r, ms));
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const viewW = () => document.documentElement.clientWidth || window.innerWidth;
  const viewH = () => window.innerHeight;
  const stageOf = (wrap) => wrap && wrap.querySelector('.fcs-clippy');

  function onScreen(node) {
    if (!visible(node)) return null;
    const r = node.getBoundingClientRect();
    return r.bottom > 0 && r.top < viewH() && r.right > 0 && r.left < viewW() ? r : null;
  }

  function clippySpot(S, r) {
    const vw = viewW(), vh = viewH();
    if (!r) return { x: 12, y: vh - S - EDGE };
    const midY = clamp(r.top + r.height / 2 - S / 2, EDGE, vh - S - EDGE);
    if (r.right + GAP + S <= vw - EDGE) return { x: r.right + GAP, y: midY };
    if (r.left - GAP - S >= EDGE) return { x: r.left - GAP - S, y: midY };
    // A wide feature (or a phone): under it, or over it, near its left end
    const x = clamp(r.left + 16, EDGE, vw - S - EDGE);
    if (r.bottom + GAP + S <= vh - EDGE) return { x, y: r.bottom + GAP };
    if (r.top - GAP - S >= EDGE) return { x, y: r.top - GAP - S };
    return { x: clamp(r.right - S - 16, EDGE, vw - S - EDGE), y: clamp(r.bottom - S - 8, EDGE, vh - S - EDGE) };
  }

  function overlap(a, b) {
    if (!b) return 0;
    const w = Math.min(a.right, b.right) - Math.max(a.left, b.left);
    const h = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
    return w > 0 && h > 0 ? w * h : 0;
  }

  function bubbleSpot(card, spot, S, r) {
    const vw = viewW(), vh = viewH();
    const W = card.offsetWidth, H = card.offsetHeight;
    const cx = spot.x + S / 2;
    const options = [];
    // tail end at Clippy: the bubble reaching right of him, or left of him
    [cx - TAIL, cx - W + TAIL].forEach((l) => {
      const left = clamp(l, EDGE, vw - W - EDGE);
      [{ top: spot.y - H - 14, below: false }, { top: spot.y + S + 14, below: true }].forEach((v) => {
        const box = { left, top: v.top, right: left + W, bottom: v.top + H };
        const fits = v.top >= EDGE && v.top + H <= vh - EDGE;
        options.push({ left, top: v.top, below: v.below, cost: (fits ? 0 : 1e9) + overlap(box, r) });
      });
    });
    return options.reduce((a, b) => (b.cost < a.cost ? b : a));
  }
  function placeBubble(card, spot, S, r) {
    const vh = viewH();
    const W = card.offsetWidth, H = card.offsetHeight;
    const cx = spot.x + S / 2;
    const best = bubbleSpot(card, spot, S, r);
    const top = clamp(best.top, EDGE, Math.max(EDGE, vh - H - EDGE));
    card.style.left = best.left + 'px';
    card.style.top = top + 'px';
    card.classList.toggle('fcs-below', best.below);
    card.style.setProperty('--tail', clamp(cx - best.left - 6, 14, W - 30) + 'px');
  }

  function lookAt(spot, S, r) {
    if (!clippyLive || !window.FCSClippy) return;
    if (!r) { FCSClippy.lookToward(0, 0); return; }
    const dx = (r.left + r.width / 2) - (spot.x + S / 2);
    const dy = (r.top + r.height / 2) - (spot.y + S / 2);
    FCSClippy.lookToward(clamp(dx / 150, -1, 1), clamp(dy / 150, -1, 1));
  }

  // Hops over to the feature (or the corner); Sallie walks there. onGo(ms),
  // if given, is told when the trip starts and how long it takes.
  async function moveClippy(wrap, r, onGo) {
    const stage = stageOf(wrap);
    const S = stage.offsetWidth || 130;
    const spot = clippySpot(S, r);
    const from = { x: stage.offsetLeft, y: stage.offsetTop };
    // A Clippy who has only just popped up finishes doing so first
    const settle = 1000 - (Date.now() - clippyBorn);
    if (settle > 0) await wait(settle);
    const dx = spot.x - from.x, dy = spot.y - from.y, far = Math.hypot(dx, dy) > 24 && !reducedMotion();
    const go = (ms) => { if (onGo) onGo(ms); stage.style.left = spot.x + 'px'; stage.style.top = spot.y + 'px'; };
    if (far && helperId() === 'sallie' && clippyLive && window.FCSClippy && FCSClippy.walk) {
      // Sallie drops onto all fours, turns the way she's going, walks there
      // at a salamander's pace, and turns back to you (standing up again if
      // she was standing)
      const wasUp = upright;
      if (wasUp) { setUpright(false); await wait(450); }
      const TURN = 300, ms = Math.round(clamp(Math.hypot(dx, dy) * 2.6, 1000, 2800));
      FCSClippy.lookToward(0, 0);
      FCSClippy.walk(dx, dy, ms + 2 * TURN, TURN);
      await wait(TURN);
      stage.style.transition = `left ${ms}ms cubic-bezier(.3,.08,.7,.92), top ${ms}ms cubic-bezier(.3,.08,.7,.92)`;
      go(ms);
      await wait(ms);
      stage.style.transition = '';
      await wait(TURN);
      if (wasUp) setUpright(true);
    } else {
      go(900);
      if (far) {
        if (clippyLive && window.FCSClippy) {
          FCSClippy.lookToward(0, 0);
          FCSClippy.play('travel', Math.sign(dx));
        }
        await wait(950);
      }
    }
    return { spot, S };
  }

  // Scrolling or resizing: Clippy and his bubble stay with the feature
  let followFrame = 0, followEnd = null;
  function follow() {
    if (followFrame) return;
    followFrame = requestAnimationFrame(() => {
      followFrame = 0;
      const wrap = document.getElementById('fcs-tip-wrap');
      const card = document.getElementById('fcs-tip');
      if (!wrap || !card || card.style.visibility === 'hidden') return;
      wrap.classList.add('fcs-follow');
      const stage = stageOf(wrap);
      const S = stage.offsetWidth || 130;
      const r = onScreen(pointingAt);
      const spot = clippySpot(S, r);
      stage.style.left = spot.x + 'px';
      stage.style.top = spot.y + 'px';
      placeBubble(card, spot, S, r);
      lookAt(spot, S, r);
      const ring = wrap.querySelector('.fcs-tip-ring');
      if (ring) placeRing(ring, pointingAt);
      clearTimeout(followEnd);
      followEnd = setTimeout(() => wrap.classList.remove('fcs-follow'), 250);
    });
  }
  window.addEventListener('scroll', follow, { passive: true, capture: true });
  window.addEventListener('resize', follow);

  // Removes the speech bubble (Clippy stays if more tips are coming)
  function hideBubble() {
    clearHighlight();
    pointingAt = null;
    const card = document.getElementById('fcs-tip');
    if (card) card.remove();
    showing = null;
  }
  function hide() {
    hideBubble();
    dismissClippy();
  }

  function visible(node) {
    if (!node) return false;
    const r = node.getBoundingClientRect();
    return r.width >= MIN_VISIBLE_PX && r.height >= MIN_VISIBLE_PX;
  }

  function markSeen(tip) {
    if (!prefs || prefs.seen.includes(tip.id)) return;
    prefs.seen.push(tip.id);
    save({ seen: [tip.id] });
  }

  function link(text, href) {
    const a = el('a', null, text);
    a.href = href; a.target = '_blank'; a.rel = 'noopener noreferrer';
    return a;
  }

  // ---- "Show me": Clippy works the page's own controls (see `demo` above) ----
  // The ring goes on a box's label, which is easier to see than the box itself
  const ringFor = (node) => (node.type === 'checkbox' && node.closest('label')) || node;
  async function pointTo(wrap, node) {
    if (node) {
      const r = node.getBoundingClientRect();
      if (r.bottom < 0 || r.top > viewH() - 40) {
        node.scrollIntoView({ block: 'center', behavior: reducedMotion() ? 'auto' : 'smooth' });
        await wait(reducedMotion() ? 50 : 550);
      }
    }
    pointingAt = node;
    highlight(wrap, node);
    // walks over to it like any other tip, the bubble gliding along with her
    const card = document.getElementById('fcs-tip');
    const stage = stageOf(wrap), S = stage.offsetWidth || 130, r = onScreen(node);
    const spot = clippySpot(S, r);
    await moveClippy(wrap, r, (ms) => {
      if (!card) return;
      if (!reducedMotion()) {
        card.style.transition = `left ${ms}ms cubic-bezier(.3,.08,.7,.92), top ${ms}ms cubic-bezier(.3,.08,.7,.92)`;
        setTimeout(() => { card.style.transition = ''; }, ms + 100);
      }
      placeBubble(card, spot, S, r);
    });
    lookAt(spot, S, r);
    follow();
    await wait(reducedMotion() ? 50 : 450);
  }
  // Tells the page a control changed, just as if the member had changed it
  function fire(node, type) { node.dispatchEvent(new Event(type, { bubbles: true })); }
  async function slideTo(node, to) {
    const from = +node.value, steps = reducedMotion() ? 1 : 14;
    for (let i = 1; i <= steps; i++) {
      node.value = String(Math.round(from + (to - from) * i / steps));
      fire(node, 'input');
      if (i < steps) await wait(45);
    }
    fire(node, 'change');
  }
  async function applyStep(node, step) {
    if (step.click) { node.click(); return; }
    if ('check' in step) {
      if (node.checked !== step.check) { node.checked = step.check; fire(node, 'change'); }
      return;
    }
    if ('value' in step) {
      if (node.type === 'range') { if (+node.value !== +step.value) await slideTo(node, +step.value); return; }
      if (String(node.value).toLowerCase() !== String(step.value).toLowerCase()) {
        node.value = step.value; fire(node, 'input'); fire(node, 'change');
      }
    }
  }
  const demoNode = (sel) => { try { return document.querySelector(sel); } catch (err) { return null; } };
  // What a demo step did, in words, for the bubble ("Ticked Slope")
  function labelOf(node) {
    const lab = (node.id && document.querySelector(`label[for="${node.id}"]`)) || node.closest('label');
    return lab ? lab.textContent.trim() : (node.textContent || '').trim();
  }
  function describeStep(node, step) {
    if (step.look) return 'Have a look at the map.';
    if (step.click) return `Picked ${node.textContent.trim()}.`;
    if ('check' in step) return `${step.check ? 'Ticked' : 'Unticked'} ${labelOf(node)}.`;
    if (node.type === 'range') {
      const shown = node.id && document.getElementById(node.id === 'contour-slider' ? 'contour-value' : node.id + '-value');
      let lab = node.id === 'contour-slider' ? 'Contour Lines' : labelOf(node);
      // "Transparency" alone could be any layer's: name the layer too
      const layer = node.parentElement && node.parentElement.querySelector('.mc-name');
      if (/^(transparency|opacity)$/i.test(lab) && layer) lab = `${layer.textContent.trim()} ${lab.toLowerCase()}`;
      return `Set ${lab} to ${shown ? shown.textContent.trim() : node.value}.`;
    }
    return step.say ? `Set ${labelOf(node)} to ${step.say}.` : `Set ${labelOf(node)}.`;
  }
  // The demo steps that can be done here: a control that isn't on the page
  // (or a map that isn't showing) is left out, and so is one that wouldn't
  // change anything - a box that's already ticked, a slider already there -
  // unless an earlier step (picking a background) may have changed it
  function demoSteps(tip) {
    const picksBackground = tip.demo.some(st => st.click);
    return tip.demo.filter(step => {
      if (step.look) { const m = document.getElementById('map-container'); return !!(m && visible(m)); }
      const node = demoNode(step.at);
      if (!node || !visible(ringFor(node))) return false;
      if (step.click) return !node.classList.contains('active') || tip.demo.filter(st => st.click).length > 1;
      if (picksBackground && node.id === 'multi-angle-hillshade') return true;
      if ('check' in step) return node.checked !== step.check;
      if ('value' in step) return String(node.value).toLowerCase() !== String(step.value).toLowerCase();
      return true;
    }).filter((step, i, list) => !(step.look && (i === 0 || list[i - 1].look)));   // no "look" with nothing before it
  }
  // One step of a demo: Clippy points at the control, then changes it
  async function runDemoStep(tip, wrap, step) {
    if (step.look) {
      const m = document.getElementById('map-container');
      await pointTo(wrap, m);
      return describeStep(m, step);
    }
    const node = demoNode(step.at);
    if (!node) return '';
    await pointTo(wrap, ringFor(node));
    if (showing !== tip) return '';
    await wait(reducedMotion() ? 50 : 300);
    await applyStep(node, step);
    return describeStep(node, step);
  }
  // What the controls a demo touches were set to, so "Undo" can put them back
  function demoSnapshot(demo) {
    const snap = { basemap: null, controls: [] };
    const seen = new Set();
    for (const step of demo) {
      if (step.look) continue;
      const node = demoNode(step.at);
      if (!node) continue;
      if (step.click) {
        if (!snap.basemap) { const a = document.querySelector('.basemap-options .basemap-btn.active'); snap.basemap = a ? a.id : null; }
        continue;
      }
      if (seen.has(node)) continue;
      seen.add(node);
      snap.controls.push(node.type === 'checkbox' ? { node, check: node.checked } : { node, value: node.value });
    }
    // switching the background can switch the hillshade on, so its box is always put back too
    const hs = document.getElementById('multi-angle-hillshade');
    if (snap.basemap && hs && !seen.has(hs)) snap.controls.push({ node: hs, check: hs.checked });
    return snap;
  }
  async function demoRestore(snap) {
    if (snap.basemap) {
      const b = document.getElementById(snap.basemap);
      if (b && !b.classList.contains('active')) b.click();
    }
    for (const c of snap.controls) await applyStep(c.node, 'check' in c ? { check: c.check } : { value: c.value });
  }

  // Shows the next tip in the queue, once nothing else is in the way
  async function showNext() {
    clearTimeout(waitTimer);
    // a vote or meeting announcement comes up even with tips turned off
    const forced = queue.length && queue[0].notice;
    if (!prefs || (!prefs.enabled && !asking && !forced) || showing) return;
    if (!asking) queue = queue.filter(t => t.notice || !prefs.seen.includes(t.id));
    if (!queue.length) { asking = false; dismissClippy(); return; }
    // Wait for the "What's new" card, a 3D view or the sign-in screen to go away
    if (document.getElementById('site-updates-card') || document.querySelector('.terrain3d-overlay') || !token()) {
      waitTimer = setTimeout(showNext, 1000);
      return;
    }
    const tip = queue.shift();
    const left = queue.length;
    showing = tip;
    const wrap = await ensureClippy();
    if (!wrap || showing !== tip) return;

    const card = el('div', 'fcs-tip');
    card.id = 'fcs-tip';
    card.setAttribute('role', 'dialog');
    card.setAttribute('aria-labelledby', 'fcs-tip-title');
    const head = el('div', 'fcs-tip-head');
    const h = el('h4', null, tip.title);
    h.id = 'fcs-tip-title';
    const x = el('button', 'fcs-tip-x', '×');
    x.type = 'button'; x.title = 'Close'; x.setAttribute('aria-label', 'Close');
    head.appendChild(h); head.appendChild(x);
    const foot = el('div', 'fcs-tip-foot');
    const off = el('button', 'fcs-tip-off', 'Turn off tips');
    off.type = 'button';
    const ok = el('button', 'fcs-tip-ok', tip.notice ? 'Got it' : left ? `Next tip (${left} more)` : 'Got it');
    ok.type = 'button';
    if (tip.notice) ok.title = 'Tap to say you\'ve seen this. Until you do, I\'ll keep mentioning it.';
    if (prefs.enabled && !tip.notice) foot.appendChild(off);
    let openTab = null;
    if (tip.notice && tip.target && visible(document.querySelector(tip.target))) {
      openTab = el('button', 'fcs-tip-show', tip.notice.kind === 'vote' ? 'Open Votes' : 'Open Meetings');
      openTab.type = 'button';
      foot.appendChild(openTab);
    }
    let showMe = null, undo = null;
    if (tip.demo) {
      showMe = el('button', 'fcs-tip-show', 'Show me');
      showMe.type = 'button'; showMe.title = `${helper().name} sets the map up this way, one control at a time`;
      undo = el('button', 'fcs-tip-undo', 'Undo');
      undo.type = 'button'; undo.title = 'Puts back the settings you had before'; undo.hidden = true;
      foot.appendChild(undo); foot.appendChild(showMe);
    }
    foot.appendChild(ok);
    // The models' licence (CC BY 4.0) asks for this credit
    const credit = el('div', 'fcs-tip-credit');
    fillCredit(credit);
    card.appendChild(head);
    const step = lessonStep(tip);
    if (step) card.appendChild(el('div', 'fcs-tip-step', step));
    card.appendChild(el('p', null, tip.notice ? tip.text : tipText(tip.text))); card.appendChild(foot); card.appendChild(credit);

    let target = null;
    try { target = tip.target ? document.querySelector(tip.target) : null; } catch (err) { target = null; } // (an older browser without :has())
    if (!visible(target)) target = null;
    if (!target && tip.needsTarget) { showing = null; showNext(); return; }   // left unread for later
    if (target) {
      // Bring it on screen if it's above or below what's showing
      const r = target.getBoundingClientRect();
      if (r.bottom < 0 || r.top > viewH() - 40) {
        target.scrollIntoView({ block: 'center', behavior: reducedMotion() ? 'auto' : 'smooth' });
        await wait(reducedMotion() ? 50 : 600);
        if (showing !== tip) return;
      }
    }
    // On a small screen there may be no room for Clippy and his bubble
    // without covering it: the page scrolls it up near the top to make some
    card.style.visibility = 'hidden';
    wrap.appendChild(card);
    if (target) {
      const S0 = (stageOf(wrap) || {}).offsetWidth || 130;
      const r0 = onScreen(target);
      if (r0 && r0.top > 80 && bubbleSpot(card, clippySpot(S0, r0), S0, r0).cost > 0) {
        window.scrollBy({ top: r0.top - 70, behavior: reducedMotion() ? 'auto' : 'smooth' });
        await wait(reducedMotion() ? 50 : 600);
        if (showing !== tip) return;
      }
    }
    card.remove();
    // Clippy hops over to it, then the bubble appears and he points it out.
    // Sallie stands up on her back legs to talk to you.
    pointingAt = target;
    standFor(tip, target);
    const { spot, S } = await moveClippy(wrap, onScreen(target));
    if (showing !== tip || !wrap.isConnected) return;
    const r = onScreen(target);
    card.style.visibility = 'hidden';
    wrap.appendChild(card);
    placeBubble(card, spot, S, r);
    card.style.visibility = '';
    highlight(wrap, target);
    lookAt(spot, S, r);
    if (target && clippyLive && window.FCSClippy) FCSClippy.play('point');

    const done = () => { if (!tip.notice) markSeen(tip); hideBubble(); document.removeEventListener('keydown', onKey); };
    const closeAll = () => { if (tip.notice) dropNotice(tip); done(); queue = []; asking = false; dismissClippy(); };
    const onKey = (e) => { if (e.key === 'Escape' && showing === tip && !document.querySelector('.terrain3d-overlay')) closeAll(); };
    x.addEventListener('click', closeAll);
    ok.addEventListener('click', () => { if (tip.notice) ackNotice(tip); done(); setTimeout(showNext, 250); });
    if (openTab) openTab.addEventListener('click', () => {
      ackNotice(tip); done();
      const t = document.querySelector(tip.target);
      if (t) t.click();   // opening the tab brings its own tips
    });
    if (showMe) {
      // "Show me" does one step per tap: the member moves it on with the same button
      let before = null, steps = null, at = 0;
      const did = el('div', 'fcs-tip-did');
      did.setAttribute('aria-live', 'polite');
      did.hidden = true;
      card.insertBefore(did, foot);
      const label = () => {
        if (!steps || at >= steps.length) { showMe.textContent = steps ? 'Show me again' : 'Show me'; return; }
        showMe.textContent = `Next step (${at + 1} of ${steps.length})`;
      };
      showMe.addEventListener('click', async () => {
        if (!steps || at >= steps.length) {
          steps = demoSteps(tip); at = 0;
          if (!before) before = demoSnapshot(tip.demo);
        }
        if (!steps.length || steps.every(st => st.look)) {
          did.textContent = 'Your map is already set up this way - have a look.'; did.hidden = false;
          steps = null; label(); follow();
          return;
        }
        showMe.disabled = true; undo.disabled = true;
        const text = await runDemoStep(tip, wrap, steps[at]);
        if (showing !== tip) return;
        at++;
        did.textContent = at >= steps.length ? `${text} That's it - tap "Next tip" when you're ready.` : text;
        did.hidden = !text;
        showMe.disabled = false; undo.disabled = false; undo.hidden = false;
        label();
        follow();
      });
      undo.addEventListener('click', async () => {
        if (!before) return;
        showMe.disabled = true; undo.disabled = true;
        await demoRestore(before);
        before = null; steps = null; at = 0;
        if (showing !== tip) return;
        did.textContent = 'Put your settings back the way they were.'; did.hidden = false;
        await pointTo(wrap, target);
        showMe.disabled = false; undo.hidden = true;
        label();
      });
    }
    off.addEventListener('click', () => { done(); setEnabled(false); });
    document.addEventListener('keydown', onKey);
  }

  function tipsFor(tab) {
    return TIPS.filter(t => t.tab === tab && (!t.staff || isStaff()) && featuresOn(t) && (!t.needsTarget || targetShown(t)));
  }
  // Is everything this tip is about turned on? (see `requires` above)
  function featureOn(req) {
    if (!site) return true;
    const [kind, name] = req.split(':');
    if (kind === 'tab') return !(site.hiddenTabs || []).includes(name);
    if (kind === 'tool') return !(site.hiddenMapTools || []).includes(name);
    if (req === 'donate') return !site.donateHidden;
    if (req === 'write') return !site.readOnlyMode || isStaff();
    if (req === 'files') return !site.disableLargeFiles;
    return true;
  }
  function featuresOn(tip) {
    const own = /^(\*|any|cave-popup)$/.test(tip.tab) ? [] : ['tab:' + tip.tab];
    return own.concat(tip.requires || []).every(featureOn);
  }
  // portal.html passes on each /api/site-status it loads, so a change made
  // in Website Management reaches people who are already logged in
  function setSiteStatus(status) {
    if (status && typeof status === 'object') site = status;
  }
  async function loadSiteStatus() {
    try {
      const res = await fetch('/api/site-status');
      if (res.ok) setSiteStatus(await res.json());
    } catch (err) { /* keep the last one */ }
  }
  // A needsTarget tip is only offered while what it's about is on the page
  // (the Donate button, a member's own submissions...), and stays unread
  // until then, so it isn't used up before it can be shown.
  function targetShown(tip) {
    let node = null;
    try { node = tip.target ? document.querySelector(tip.target) : null; } catch (err) { node = null; }
    return visible(node);
  }

  const unread = (list) => list.filter(t => !prefs.seen.includes(t.id));
  const activeTab = () => { const a = document.querySelector('.tab.active'); return a ? a.getAttribute('data-tab') : null; };

  // A lesson's tips stay together, in order: wherever the first of them
  // comes in a list, the rest of the lesson (from `pool`) follows it, and
  // none of them comes anywhere else
  function keepLessons(list, pool) {
    const out = [], done = new Set();
    for (const t of list) {
      if (!t.lesson) { out.push(t); continue; }
      if (done.has(t.lesson)) continue;
      done.add(t.lesson);
      const all = pool.filter(x => x.lesson === t.lesson);
      // start from this step (a lesson half read picks up where it left off)
      out.push(...all.slice(Math.max(0, all.indexOf(t))));
    }
    return out;
  }
  // "Map layers · step 2 of 13"
  const LESSON_NAMES = { layers: 'Map layers', georef: 'Georeferencing a map' };
  function lessonStep(tip) {
    if (!tip.lesson) return null;
    const all = TIPS.filter(t => t.lesson === tip.lesson && (!t.staff || isStaff()) && featuresOn(t));
    const i = all.indexOf(tip);
    return i < 0 ? null : `${LESSON_NAMES[tip.lesson] || 'Lesson'} · step ${i + 1} of ${all.length}`;
  }

  // A tab was opened: a few of its unread tips replace whatever was waiting
  function onTab(tab) {
    if (asking) { asking = false; hideBubble(); queue = []; dismissClippy(); }
    if (!prefs) return;
    if (!prefs.enabled) {
      // only the announcements: one interrupted by the tab change comes back
      if (showing && showing.notice) { hideBubble(); queue = notices.slice(); setTimeout(showNext, 400); }
      return;
    }
    hideBubble();
    // Votes and Meetings load their cards after the tab opens; wait for them
    // so tips about a ballot, a result or a Join button can find it
    if ((tab === 'votes-tab' || tab === 'meetings-tab') && !onTab.waited) {
      setTimeout(() => { if (activeTab() === tab) { onTab.waited = true; onTab(tab); onTab.waited = false; } }, 900);
      return;
    }
    const mine = unread(tipsFor(tab));
    queue = notices.concat(keepLessons(mine.slice(0, AUTO_PER_VISIT), mine));
    if (!queue.length) { dismissClippy(); return; }
    // The map's own buttons (3D, Sink Scan) are drawn a moment after the tab opens
    setTimeout(showNext, tab === 'map-tab' ? 1200 : 400);
  }

  function setEnabled(on) {
    if (!prefs) return;
    prefs.enabled = on;
    if (!on) { hide(); queue = []; asking = false; }
    updateMenu();
    save({ enabled: on }).then(() => {
      if (on) {
        queue = loginQueue();
        showNext();
      }
    });
  }

  // The ⚙️ menu item
  function updateMenu() {
    updateAskButton();
    const askItem = document.getElementById('ask-clippy-btn');
    if (askItem) askItem.textContent = `Ask ${helper().name}`;
    const swItem = document.getElementById('switch-helper-btn');
    if (swItem) { swItem.textContent = switchLabel(); swItem.hidden = !prefs; }
    const btn = document.getElementById('tips-toggle-btn');
    if (!btn) return;
    btn.textContent = prefs && !prefs.enabled ? 'Turn On Tips' : 'Turn Off Tips';
    btn.title = prefs && !prefs.enabled ? 'Shows the tips again, from the start' : 'Stops the tip pop-ups';
  }
  function toggleFromMenu() {
    if (prefs) setEnabled(!prefs.enabled);
  }
  function switchHelper() {
    if (prefs) setHelper(otherId());
  }

  // What shows after login: the welcome, one unread general tip, and a few
  // for the tab that's open
  function loginQueue() {
    const tab = activeTab();
    const mine = tab ? unread(tipsFor(tab)) : [];
    return unread(tipsFor('*')).concat(unread(tipsFor('any')).slice(0, 1), keepLessons(mine.slice(0, AUTO_PER_VISIT), mine));
  }

  // Ask Clippy (the 📎 button or the ⚙️ menu): every tip for the tab that's
  // open, then the general ones, unread ones first - even ones already read,
  // and even with tips turned off
  function ask() {
    if (!prefs || !loggedIn) return;
    const order = (list) => unread(list).concat(list.filter(t => prefs.seen.includes(t.id)));
    const tab = activeTab();
    hideBubble();
    asking = true;
    // a cave popup open on the map: its tips come first
    const popupOpen = !!document.querySelector('.leaflet-popup .cave-popup');
    // a cave profile has no tab of its own: while one is open, its tips
    const profileOpen = !!document.querySelector('#cave-profile.active');
    const here = profileOpen ? 'cave-profile' : (tab || pageCtx);
    const mine = here ? tipsFor(here) : [];
    // (a page of its own, like the Georeferencer, has only its own tips)
    queue = (popupOpen ? order(tipsFor('cave-popup')) : []).concat(keepLessons(order(mine), mine), pageCtx ? [] : order(tipsFor('any')));
    showNext();
  }

  // The 📎 button: while signed in with tips on, and Clippy isn't already out
  function updateAskButton() {
    let btn = document.getElementById('fcs-ask');
    const want = loggedIn && prefs && prefs.enabled;
    if (!btn) {
      if (!want) return;
      injectStyles();
      btn = el('button', 'fcs-ask');
      btn.id = 'fcs-ask';
      btn.type = 'button';
      btn.addEventListener('click', ask);
      document.body.appendChild(btn);
    }
    btn.textContent = helper().icon;
    btn.title = `Ask ${helper().name} for tips`;
    btn.setAttribute('aria-label', btn.title);
    btn.hidden = !want || !!document.getElementById('fcs-tip-wrap');
  }

  // ---- Announcements of coming votes and meetings ----------------------------
  // Every member is told about each coming vote (they can vote in) and meeting,
  // even with tips turned off, until they tap "Got it". After that, once a day
  // up to the day itself: a meeting's day, the day a vote opens, or for an open
  // vote they haven't voted in yet, each day until it closes.
  const localDay = (d) => { const x = new Date(d); return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`; };
  function whenText(iso) {
    const d = new Date(iso), today = localDay(Date.now()), tmrw = localDay(Date.now() + 86400000);
    const time = d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
    if (localDay(d) === today) return `today at ${time}`;
    if (localDay(d) === tmrw) return `tomorrow at ${time}`;
    return `on ${d.toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' })} at ${time}`;
  }
  function noticeTip(n) {
    const reminder = !!n.ackAt;
    if (n.kind === 'meeting') {
      const where = n.location ? ` at ${n.location}` : '';
      const video = n.video && n.video !== 'none' ? (n.location ? ', or join by video' : ' by video') : '';
      const text = n.state === 'now'
        ? `"${n.title}" is happening right now${where}${video}. The Meetings tab has the details${n.video !== 'none' ? ' and the Join button' : ''}.`
        : `${reminder ? 'Just a reminder: ' : ''}"${n.title}" is ${whenText(n.startsAt)}${where}${video}. The Meetings tab has the details and an Add to calendar button.`;
      return { id: 'notice-' + n.key, notice: n, title: n.state === 'now' ? '📅 Meeting happening now' : reminder ? '📅 Meeting reminder' : '📅 Meeting coming up', text,
        target: '.tab[data-tab="meetings-tab"]' };
    }
    const text = n.state === 'scheduled'
      ? `${reminder ? 'Just a reminder: a' : 'A'} member vote is coming up: "${n.title}". Voting opens ${whenText(n.opensAt)} and closes ${whenText(n.closesAt)}. The Votes tab appears when it opens.`
      : `${reminder ? 'Just a reminder: a' : 'A'} member vote is open: "${n.title}". Voting closes ${whenText(n.closesAt)}. Open the Votes tab to cast your secret ballot.`;
    return { id: 'notice-' + n.key, notice: n, title: reminder ? '🗳️ Vote reminder' : n.state === 'scheduled' ? '🗳️ Vote coming up' : '🗳️ Time to vote', text,
      target: n.state === 'open' ? '.tab[data-tab="votes-tab"]' : null };
  }
  async function loadNotices() {
    let items = [];
    try {
      const res = await fetch('/api/civic/notices', { headers: { Authorization: 'Bearer ' + token() } });
      if (res.ok) items = (await res.json()).items || [];
    } catch (err) { items = []; }
    const today = localDay(Date.now());
    const dayOf = (n) => localDay(n.kind === 'meeting' ? n.startsAt : n.state === 'scheduled' ? n.opensAt : n.closesAt);
    return items
      .filter(n => !n.ackAt || (n.remindedOn !== today && today <= dayOf(n)))
      .sort((a, b) => (a.ackAt ? 1 : 0) - (b.ackAt ? 1 : 0))
      .map(noticeTip);
  }
  function dropNotice(tip) { notices = notices.filter(t => t.id !== tip.id); }
  function ackNotice(tip) {
    dropNotice(tip);
    fetch('/api/civic/notices/ack', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + token(), 'Content-Type': 'application/json' },
      body: JSON.stringify({ key: tip.notice.key, today: localDay(Date.now()) }),
    }).catch(() => {});
  }

  // After login: load this account's setting, then show the welcome tip and
  // those for the tab that's open
  async function startAfterLogin() {
    loggedIn = true;
    hide();
    queue = [];
    try {
      const [res] = await Promise.all([
        fetch('/api/tips-preferences', { headers: { Authorization: 'Bearer ' + token() } }),
        loadSiteStatus(),
      ]);
      prefs = res.ok ? await res.json() : null;
    } catch (err) {
      prefs = null;
    }
    updateMenu();
    if (!prefs || !loggedIn) return;
    // a page of its own (the Georeferencer): just its tips for where it's at
    if (pageCtx) {
      queue = prefs.enabled ? unread(tipsFor(pageCtx)) : [];
      if (queue.length) setTimeout(showNext, 800);
      return;
    }
    notices = await loadNotices();
    if (!loggedIn) return;
    queue = notices.concat(prefs.enabled ? loginQueue() : []);
    if (queue.length) setTimeout(showNext, 800);
  }

  function stop() {
    loggedIn = false;
    asking = false;
    clearTimeout(waitTimer);
    hide();
    queue = [];
    notices = [];
    prefs = null;
    updateAskButton();
  }

  // Tabs are plain <div class="tab" data-tab="..."> elements
  document.addEventListener('click', (e) => {
    const tab = e.target && e.target.closest && e.target.closest('.tab[data-tab]');
    if (tab && loggedIn) onTab(tab.getAttribute('data-tab'));
  });

  // Something on the page that has its own tips was opened (e.g. a cave's
  // popup on the map): its tips come next. If Clippy is already out (often
  // still saying "open one and I'll show you around it"), they take over
  // straight away and the tip on screen waits its turn behind them.
  function onContext(ctx) {
    if (!loggedIn || !prefs || (!prefs.enabled && !asking)) return;
    if (showing && showing.tab === ctx) return;   // already going through them
    const list = asking ? tipsFor(ctx) : unread(tipsFor(ctx));
    if (!list.length) return;
    const ids = new Set(list.map(t => t.id));
    const rest = queue.filter(t => !ids.has(t.id));
    if (showing) {
      // the tip that asked for this has done its job; any other one comes back after
      if (showing.leadsTo === ctx) markSeen(showing);
      else rest.unshift(showing);
      hideBubble();
    }
    clearTimeout(waitTimer);
    queue = list.concat(rest);
    waitTimer = setTimeout(showNext, 400);
  }

  // A page with tips of its own (map-georeferencer.html) says which part of
  // it is showing: setPage('georef-2') on reaching step 2, and so on
  let pageCtx = null;
  function setPage(ctx) {
    const first = !pageCtx;
    pageCtx = ctx;
    if (first) { startAfterLogin(); return; }
    // moved on to another step: the last step's tips that are left wait for
    // the next time it's opened (unread), rather than coming up out of place
    if (showing && showing.tab !== ctx) { hideBubble(); dismissClippy(); }
    queue = [];
    onContext(ctx);
  }

  window.FCSTips = { setPage, startAfterLogin, stop, toggleFromMenu, switchHelper, tipText, HELPERS, ask, onContext, setSiteStatus, tipsFor, TIPS };
})();
