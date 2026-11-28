/* ===========================================================================
   Home page in widgets (2026-10-07), drawn as a mosaic since 2026-10-20.

   The home page is a grid of HOME_COLUMNS columns and rows of a fixed height
   (--hw-row). Each widget has a place (x, y, in columns and rows), a size
   (w, h), a card border (`frame`) and a card ground (`background`), and the
   options it keeps for itself (the text of a note). The layout is one for the
   installation, kept on the server (src/home-layout.ts) and pushed to the
   other open pages when it changes (`home_layout` on the activity socket), so
   that every device shows the same page.

   The Mosaïque (2026-10-20, style A): tiles of every size,
   each with its object icon, the day in the one dark tile — who works, who
   waits for the user. Three kinds of widgets:
     · the tiles of the core drawn here: the day, the agents, the
       conversations to resume, the consumption, the scheduled tasks, the
       machine, the backup, the journal, a note;
     · those of the core whose content already exists in index.html
       (#home-widget-store): profile, shortcuts, notifications — moved into
       their cell, put back when removed, so that the render functions of
       app.js find them by id either way;
     · those the tools declare with Allkin.registerWidget (app.js), typed
       "<plugin id>:<key>", under a head with the tool's icon and name.

   A layout saved before the Mosaïque (version 1) is moved once to the new
   default; its notes and its tools' widgets are kept, below it.

   "Edit" in the page bar: each widget can then be dragged by its handle,
   resized by its corner, framed or not, grounded or not, moved up or down,
   removed; "Add a widget" lists what can be added. Every change is saved at
   once (debounced). Below 720px of page, the grid has two columns: a tile of
   three columns or less takes one of them, the others the whole width; the
   order is that of the rows, the heights are kept, and moving goes through
   the menu.

   Loaded after app.js, whose functions and constants it uses (t, api, el…);
   web/system.js uses its agent states and object icons.
   =========================================================================== */

const HOME_COLUMNS = 12;
const HOME_MAX_HEIGHT = 40;
/** Width of the page under which the grid has two columns. */
const HOME_NARROW_PX = 720;
/** The version of the page a layout is made for (src/home-layout.ts). */
const HOME_LAYOUT_VERSION = 2;

const ph = (d) => `<g transform="scale(0.09375)" fill="currentColor" stroke="none"><path d="${d}"/></g>`;
Object.assign(HUB_ICONS, {
  hwFrame: ph("M198,80v32a6,6,0,0,1-12,0V86H160a6,6,0,0,1,0-12h32A6,6,0,0,1,198,80ZM96,170H70V144a6,6,0,0,0-12,0v32a6,6,0,0,0,6,6H96a6,6,0,0,0,0-12ZM230,56V200a14,14,0,0,1-14,14H40a14,14,0,0,1-14-14V56A14,14,0,0,1,40,42H216A14,14,0,0,1,230,56Zm-12,0a2,2,0,0,0-2-2H40a2,2,0,0,0-2,2V200a2,2,0,0,0,2,2H216a2,2,0,0,0,2-2Z"),
  hwGround: ph("M160,82H48A14,14,0,0,0,34,96V208a14,14,0,0,0,14,14H160a14,14,0,0,0,14-14V96A14,14,0,0,0,160,82Zm2,126a2,2,0,0,1-2,2H48a2,2,0,0,1-2-2V96a2,2,0,0,1,2-2H160a2,2,0,0,1,2,2ZM138,40a6,6,0,0,1,6-6h16a6,6,0,0,1,0,12H144A6,6,0,0,1,138,40Zm84,8v8a6,6,0,0,1-12,0V48a2,2,0,0,0-2-2h-8a6,6,0,0,1,0-12h8A14,14,0,0,1,222,48Zm0,48v16a6,6,0,0,1-12,0V96a6,6,0,0,1,12,0Zm0,56v8a14,14,0,0,1-14,14h-8a6,6,0,0,1,0-12h8a2,2,0,0,0,2-2v-8a6,6,0,0,1,12,0ZM82,56V48A14,14,0,0,1,96,34h8a6,6,0,0,1,0,12H96a2,2,0,0,0-2,2v8a6,6,0,0,1-12,0Z"),
  hwUp: ph("M204.24,116.24a6,6,0,0,1-8.48,0L134,54.49V216a6,6,0,0,1-12,0V54.49L60.24,116.24a6,6,0,0,1-8.48-8.48l72-72a6,6,0,0,1,8.48,0l72,72A6,6,0,0,1,204.24,116.24Z"),
  hwDown: ph("M204.24,148.24l-72,72a6,6,0,0,1-8.48,0l-72-72a6,6,0,0,1,8.48-8.48L122,201.51V40a6,6,0,0,1,12,0V201.51l61.76-61.75a6,6,0,0,1,8.48,8.48Z"),
  hwGrip: ph("M70,92A10,10,0,1,1,60,82,10,10,0,0,1,70,92Zm58-10a10,10,0,1,0,10,10A10,10,0,0,0,128,82Zm68,20a10,10,0,1,0-10-10A10,10,0,0,0,196,102ZM60,154a10,10,0,1,0,10,10A10,10,0,0,0,60,154Zm68,0a10,10,0,1,0,10,10A10,10,0,0,0,128,154Zm68,0a10,10,0,1,0,10,10A10,10,0,0,0,196,154Z"),
  hwProfile: ph("M128,26A102,102,0,1,0,230,128,102.12,102.12,0,0,0,128,26ZM71.44,198a66,66,0,0,1,113.12,0,89.8,89.8,0,0,1-113.12,0ZM94,120a34,34,0,1,1,34,34A34,34,0,0,1,94,120Zm99.51,69.64a77.53,77.53,0,0,0-40-31.38,46,46,0,1,0-51,0,77.53,77.53,0,0,0-40,31.38,90,90,0,1,1,131,0Z"),
  hwCpu: ph("M152,98H104a6,6,0,0,0-6,6v48a6,6,0,0,0,6,6h48a6,6,0,0,0,6-6V104A6,6,0,0,0,152,98Zm-6,48H110V110h36Zm86,0H214V110h18a6,6,0,0,0,0-12H214V56a14,14,0,0,0-14-14H158V24a6,6,0,0,0-12,0V42H110V24a6,6,0,0,0-12,0V42H56A14,14,0,0,0,42,56V98H24a6,6,0,0,0,0,12H42v36H24a6,6,0,0,0,0,12H42v42a14,14,0,0,0,14,14H98v18a6,6,0,0,0,12,0V214h36v18a6,6,0,0,0,12,0V214h42a14,14,0,0,0,14-14V158h18a6,6,0,0,0,0-12Zm-30,54a2,2,0,0,1-2,2H56a2,2,0,0,1-2-2V56a2,2,0,0,1,2-2H200a2,2,0,0,1,2,2Z"),
  hwCloud: ph("M188.24,164.24a6,6,0,0,1-8.48,0L158,142.49V208a6,6,0,0,1-12,0V142.49l-21.76,21.75a6,6,0,0,1-8.48-8.48l32-32a6,6,0,0,1,8.48,0l32,32A6,6,0,0,1,188.24,164.24ZM160,42A86.1,86.1,0,0,0,82.43,90.88,62,62,0,1,0,72,214h40a6,6,0,0,0,0-12H72a50,50,0,0,1,0-100,50.68,50.68,0,0,1,5.91.36A85.54,85.54,0,0,0,74,128a6,6,0,0,0,12,0,74,74,0,1,1,103.6,67.85,6,6,0,0,0,4.8,11A86,86,0,0,0,160,42Z"),
  hwBell: ph("M220.07,176.94C214.41,167.2,206,139.73,206,104a78,78,0,1,0-156,0c0,35.74-8.42,63.2-14.08,72.94A14,14,0,0,0,48,198H90.48a38,38,0,0,0,75,0H208a14,14,0,0,0,12.06-21.06ZM128,218a26,26,0,0,1-25.29-20h50.58A26,26,0,0,1,128,218Zm81.71-33a1.9,1.9,0,0,1-1.7,1H48a1.9,1.9,0,0,1-1.7-1,2,2,0,0,1,0-2C53.87,170,62,139.69,62,104a66,66,0,1,1,132,0c0,35.68,8.14,65.95,15.71,79A2,2,0,0,1,209.71,185Z"),
  hwNote: ph("M90,96a6,6,0,0,1,6-6h64a6,6,0,0,1,0,12H96A6,6,0,0,1,90,96Zm6,38h64a6,6,0,0,0,0-12H96a6,6,0,0,0,0,12Zm32,20H96a6,6,0,0,0,0,12h32a6,6,0,0,0,0-12ZM222,48V156.69a13.94,13.94,0,0,1-4.1,9.9L166.59,217.9a13.94,13.94,0,0,1-9.9,4.1H48a14,14,0,0,1-14-14V48A14,14,0,0,1,48,34H208A14,14,0,0,1,222,48ZM48,210H154V160a6,6,0,0,1,6-6h50V48a2,2,0,0,0-2-2H48a2,2,0,0,0-2,2V208A2,2,0,0,0,48,210Zm153.52-44H166v35.52Z"),
  hwPuzzle: ph("M219.21,160.24a6,6,0,0,0-5.78-.35,22,22,0,1,1-11.05-41.83,22.15,22.15,0,0,1,11.05,2.06A6,6,0,0,0,222,114.7V72a14,14,0,0,0-14-14H169.48a35,35,0,0,0,.52-6,34.1,34.1,0,0,0-10.73-24.78,33.64,33.64,0,0,0-25.45-9.15A34,34,0,0,0,102.54,58H64A14,14,0,0,0,50,72v34.53a34,34,0,0,0-30.79,10.2,34,34,0,0,0,22.31,57.18,34.34,34.34,0,0,0,8.48-.44V208a14,14,0,0,0,14,14H208a14,14,0,0,0,14-14V165.31A6,6,0,0,0,219.21,160.24ZM210,208a2,2,0,0,1-2,2H64a2,2,0,0,1-2-2V165.31a6,6,0,0,0-6-6,5.92,5.92,0,0,0-2.57.58,22,22,0,0,1-31.38-18.46,22,22,0,0,1,31.38-21.31A6,6,0,0,0,62,114.7V72a2,2,0,0,1,2-2h46.69a6,6,0,0,0,5.42-8.57,22.25,22.25,0,0,1-2-11,22,22,0,1,1,41.83,11A6,6,0,0,0,161.3,70H208a2,2,0,0,1,2,2v34.54a34,34,0,0,0-39.93,31.28,33.71,33.71,0,0,0,9.14,25.45A34.15,34.15,0,0,0,210,173.48Z"),
  // The Mosaïque (2026-10-20), and the System page that shares its pieces.
  hwArrow: ph("M220.24,132.24l-72,72a6,6,0,0,1-8.48-8.48L201.51,134H40a6,6,0,0,1,0-12H201.51L139.76,60.24a6,6,0,0,1,8.48-8.48l72,72A6,6,0,0,1,220.24,132.24Z"),
  hwFailed: ph("M164.24,100.24,136.48,128l27.76,27.76a6,6,0,1,1-8.48,8.48L128,136.48l-27.76,27.76a6,6,0,0,1-8.48-8.48L119.52,128,91.76,100.24a6,6,0,0,1,8.48-8.48L128,119.52l27.76-27.76a6,6,0,0,1,8.48,8.48ZM230,128A102,102,0,1,1,128,26,102.12,102.12,0,0,1,230,128Zm-12,0a90,90,0,1,0-90,90A90.1,90.1,0,0,0,218,128Z"),
  hwChat: ph("M128,26A102,102,0,0,0,38.35,176.69L26.73,211.56a14,14,0,0,0,17.71,17.71l34.87-11.62A102,102,0,1,0,128,26Zm0,192a90,90,0,0,1-45.06-12.08,6.09,6.09,0,0,0-3-.81,6.2,6.2,0,0,0-1.9.31L40.65,217.88a2,2,0,0,1-2.53-2.53L50.58,178a6,6,0,0,0-.5-4.91A90,90,0,1,1,128,218Z"),
  hwDone: ph("M172.24,99.76a6,6,0,0,1,0,8.48l-56,56a6,6,0,0,1-8.48,0l-24-24a6,6,0,0,1,8.48-8.48L112,151.51l51.76-51.75A6,6,0,0,1,172.24,99.76ZM230,128A102,102,0,1,1,128,26,102.12,102.12,0,0,1,230,128Zm-12,0a90,90,0,1,0-90,90A90.1,90.1,0,0,0,218,128Z"),
  hwWarning: ph("M235.07,189.09,147.61,37.22h0a22.75,22.75,0,0,0-39.22,0L20.93,189.09a21.53,21.53,0,0,0,0,21.72A22.35,22.35,0,0,0,40.55,222h174.9a22.35,22.35,0,0,0,19.6-11.19A21.53,21.53,0,0,0,235.07,189.09ZM224.66,204.8a10.46,10.46,0,0,1-9.21,5.2H40.55a10.46,10.46,0,0,1-9.21-5.2,9.51,9.51,0,0,1,0-9.72L118.79,43.21a10.75,10.75,0,0,1,18.42,0l87.46,151.87A9.51,9.51,0,0,1,224.66,204.8ZM122,144V104a6,6,0,0,1,12,0v40a6,6,0,0,1-12,0Zm16,36a10,10,0,1,1-10-10A10,10,0,0,1,138,180Z"),
  hwInfo: ph("M142,176a6,6,0,0,1-6,6,14,14,0,0,1-14-14V128a2,2,0,0,0-2-2,6,6,0,0,1,0-12,14,14,0,0,1,14,14v40a2,2,0,0,0,2,2A6,6,0,0,1,142,176ZM124,94a10,10,0,1,0-10-10A10,10,0,0,0,124,94Zm106,34A102,102,0,1,1,128,26,102.12,102.12,0,0,1,230,128Zm-12,0a90,90,0,1,0-90,90A90.1,90.1,0,0,0,218,128Z"),
  hwArchive: ph("M224,50H32A14,14,0,0,0,18,64V88a14,14,0,0,0,14,14h2v90a14,14,0,0,0,14,14H208a14,14,0,0,0,14-14V102h2a14,14,0,0,0,14-14V64A14,14,0,0,0,224,50ZM210,192a2,2,0,0,1-2,2H48a2,2,0,0,1-2-2V102H210ZM226,88a2,2,0,0,1-2,2H32a2,2,0,0,1-2-2V64a2,2,0,0,1,2-2H224a2,2,0,0,1,2,2ZM98,136a6,6,0,0,1,6-6h48a6,6,0,0,1,0,12H104A6,6,0,0,1,98,136Z"),
  hwClock: ph("M128,26A102,102,0,1,0,230,128,102.12,102.12,0,0,0,128,26Zm0,192a90,90,0,1,1,90-90A90.1,90.1,0,0,1,128,218Zm62-90a6,6,0,0,1-6,6H128a6,6,0,0,1-6-6V72a6,6,0,0,1,12,0v50h50A6,6,0,0,1,190,128Z"),
  hwChart: ph("M224,202H214V40a6,6,0,0,0-6-6H152a6,6,0,0,0-6,6V82H96a6,6,0,0,0-6,6v42H48a6,6,0,0,0-6,6v66H32a6,6,0,0,0,0,12H224a6,6,0,0,0,0-12ZM158,46h44V202H158ZM102,94h44V202H102ZM54,142H90v60H54Z"),
  hwBrain: ph("M246,124a54.13,54.13,0,0,0-32-49.33V72a46,46,0,0,0-86-22.67A46,46,0,0,0,42,72v2.67a54,54,0,0,0,0,98.63V176a46,46,0,0,0,86,22.67A46,46,0,0,0,214,176v-2.7A54.07,54.07,0,0,0,246,124ZM88,210a34,34,0,0,1-34-32.94A53.67,53.67,0,0,0,64,178h8a6,6,0,0,0,0-12H64A42,42,0,0,1,50,84.39a6,6,0,0,0,4-5.66V72a34,34,0,0,1,68,0v73.05A45.89,45.89,0,0,0,88,130a6,6,0,0,0,0,12,34,34,0,0,1,0,68Zm104-44h-8a6,6,0,0,0,0,12h8a53.67,53.67,0,0,0,10-.94A34,34,0,1,1,168,142a6,6,0,0,0,0-12,45.89,45.89,0,0,0-34,15.05V72a34,34,0,0,1,68,0v6.73a6,6,0,0,0,4,5.66A42,42,0,0,1,192,166Zm14-54a6,6,0,0,1-6,6h-4a34,34,0,0,1-34-34V80a6,6,0,0,1,12,0v4a22,22,0,0,0,22,22h4A6,6,0,0,1,206,112ZM60,118H56a6,6,0,0,1,0-12h4A22,22,0,0,0,82,84V80a6,6,0,0,1,12,0v4A34,34,0,0,1,60,118Z"),
  hwRetry: ph("M222,48V96a6,6,0,0,1-6,6H168a6,6,0,0,1,0-12h33.52L183.47,72a81.51,81.51,0,0,0-57.53-24h-.46A81.5,81.5,0,0,0,68.19,71.28a6,6,0,1,1-8.38-8.58,93.38,93.38,0,0,1,65.67-26.76H126a93.45,93.45,0,0,1,66,27.53l18,18V48a6,6,0,0,1,12,0ZM187.81,184.72a81.5,81.5,0,0,1-57.29,23.34h-.46a81.51,81.51,0,0,1-57.53-24L54.48,166H88a6,6,0,0,0,0-12H40a6,6,0,0,0-6,6v48a6,6,0,0,0,12,0V174.48l18,18.05a93.45,93.45,0,0,0,66,27.53h.52a93.38,93.38,0,0,0,65.67-26.76,6,6,0,1,0-8.38-8.58Z"),
  hwEye: ph("M245.48,125.57c-.34-.78-8.66-19.23-27.24-37.81C201,70.54,171.38,50,128,50S55,70.54,37.76,87.76c-18.58,18.58-26.9,37-27.24,37.81a6,6,0,0,0,0,4.88c.34.77,8.66,19.22,27.24,37.8C55,185.47,84.62,206,128,206s73-20.53,90.24-37.75c18.58-18.58,26.9-37,27.24-37.8A6,6,0,0,0,245.48,125.57ZM128,194c-31.38,0-58.78-11.42-81.45-33.93A134.77,134.77,0,0,1,22.69,128,134.56,134.56,0,0,1,46.55,95.94C69.22,73.42,96.62,62,128,62s58.78,11.42,81.45,33.94A134.56,134.56,0,0,1,233.31,128C226.94,140.21,195,194,128,194Zm0-112a46,46,0,1,0,46,46A46.06,46.06,0,0,0,128,82Zm0,80a34,34,0,1,1,34-34A34,34,0,0,1,128,162Z"),
  hwSearch: ph("M228.24,219.76l-51.38-51.38a86.15,86.15,0,1,0-8.48,8.48l51.38,51.38a6,6,0,0,0,8.48-8.48ZM38,112a74,74,0,1,1,74,74A74.09,74.09,0,0,1,38,112Z"),
  hwFunnel: ph("M228.77,50.34A13.8,13.8,0,0,0,216,42H40A14,14,0,0,0,29.67,65.42l.06.07L98,138.38V216a14,14,0,0,0,21.77,11.64l32-21.33A14,14,0,0,0,158,194.66V138.38l68.33-73A13.82,13.82,0,0,0,228.77,50.34Zm-11.26,6.94L147.62,131.9A6,6,0,0,0,146,136v58.66a2,2,0,0,1-.89,1.67l-32,21.33A2,2,0,0,1,110,216V136a6,6,0,0,0-1.62-4.1L38.53,57.32A2,2,0,0,1,40,54H216a1.9,1.9,0,0,1,1.83,1.19A1.86,1.86,0,0,1,217.51,57.28Z"),
  hwCaretDown: ph("M212.24,100.24l-80,80a6,6,0,0,1-8.48,0l-80-80a6,6,0,0,1,8.48-8.48L128,167.51l75.76-75.75a6,6,0,0,1,8.48,8.48Z"),
  hwCaretUp: ph("M212.24,164.24a6,6,0,0,1-8.48,0L128,88.49,52.24,164.24a6,6,0,0,1-8.48-8.48l80-80a6,6,0,0,1,8.48,0l80,80A6,6,0,0,1,212.24,164.24Z"),
  hwPulse: ph("M238,128a6,6,0,0,1-6,6H203.71l-38.34,76.68A6,6,0,0,1,160,214h-.3a6,6,0,0,1-5.31-3.85L95.51,55.57,61.46,130.48A6,6,0,0,1,56,134H24a6,6,0,0,1,0-12H52.14l38.4-84.48a6,6,0,0,1,11.07.34L160.74,193.1l33.89-67.78A6,6,0,0,1,200,122h32A6,6,0,0,1,238,128Z"),
  hwAgents: ph("M243.6,148.8a6,6,0,0,1-8.4-1.2A53.58,53.58,0,0,0,192,126a6,6,0,0,1,0-12,26,26,0,1,0-25.18-32.5,6,6,0,0,1-11.62-3,38,38,0,1,1,59.91,39.63A65.69,65.69,0,0,1,244.8,140.4,6,6,0,0,1,243.6,148.8ZM189.19,213a6,6,0,0,1-2.19,8.2,5.9,5.9,0,0,1-3,.81,6,6,0,0,1-5.2-3,59,59,0,0,0-101.62,0,6,6,0,1,1-10.38-6A70.1,70.1,0,0,1,103,182.55a46,46,0,1,1,50.1,0A70.1,70.1,0,0,1,189.19,213ZM128,178a34,34,0,1,0-34-34A34,34,0,0,0,128,178ZM70,120a6,6,0,0,0-6-6A26,26,0,1,1,89.18,81.49a6,6,0,1,0,11.62-3,38,38,0,1,0-59.91,39.63A65.69,65.69,0,0,0,11.2,140.4a6,6,0,1,0,9.6,7.2A53.58,53.58,0,0,1,64,126,6,6,0,0,0,70,120Z"),
  hwRows: ph("M208,138H48a14,14,0,0,0-14,14v40a14,14,0,0,0,14,14H208a14,14,0,0,0,14-14V152A14,14,0,0,0,208,138Zm2,54a2,2,0,0,1-2,2H48a2,2,0,0,1-2-2V152a2,2,0,0,1,2-2H208a2,2,0,0,1,2,2ZM208,50H48A14,14,0,0,0,34,64v40a14,14,0,0,0,14,14H208a14,14,0,0,0,14-14V64A14,14,0,0,0,208,50Zm2,54a2,2,0,0,1-2,2H48a2,2,0,0,1-2-2V64a2,2,0,0,1,2-2H208a2,2,0,0,1,2,2Z"),
  hwDisk: ph("M208,138H48a14,14,0,0,0-14,14v48a14,14,0,0,0,14,14H208a14,14,0,0,0,14-14V152A14,14,0,0,0,208,138Zm2,62a2,2,0,0,1-2,2H48a2,2,0,0,1-2-2V152a2,2,0,0,1,2-2H208a2,2,0,0,1,2,2ZM208,42H48A14,14,0,0,0,34,56v48a14,14,0,0,0,14,14H208a14,14,0,0,0,14-14V56A14,14,0,0,0,208,42Zm2,62a2,2,0,0,1-2,2H48a2,2,0,0,1-2-2V56a2,2,0,0,1,2-2H208a2,2,0,0,1,2,2ZM190,80a10,10,0,1,1-10-10A10,10,0,0,1,190,80Zm0,96a10,10,0,1,1-10-10A10,10,0,0,1,190,176Z"),
  hwHeat: ph("M212,58a26,26,0,1,0,26,26A26,26,0,0,0,212,58Zm0,40a14,14,0,1,1,14-14A14,14,0,0,1,212,98Zm-86,56.6V88a6,6,0,0,0-12,0v66.6a30,30,0,1,0,12,0ZM120,202a18,18,0,1,1,18-18A18,18,0,0,1,120,202Zm38-67V48a38,38,0,0,0-76,0v87a62,62,0,1,0,76,0Zm-38,99a50,50,0,0,1-28.57-91A6,6,0,0,0,94,138V48a26,26,0,0,1,52,0v90a6,6,0,0,0,2.57,4.92A50,50,0,0,1,120,234Z"),
  hwNetwork: ph("M138,204a10,10,0,1,1-10-10A10,10,0,0,1,138,204ZM235.81,88.55a170,170,0,0,0-215.62,0,6,6,0,1,0,7.62,9.27,158,158,0,0,1,200.38,0,6,6,0,1,0,7.62-9.27Zm-32.08,35.79a122,122,0,0,0-151.46,0,6,6,0,0,0,7.46,9.41,110,110,0,0,1,136.54,0A6,6,0,0,0,200,135a6,6,0,0,0,3.73-10.7Zm-32.2,35.81a74,74,0,0,0-87.06,0,6,6,0,0,0,7.06,9.7,62,62,0,0,1,72.94,0,6,6,0,0,0,8.38-1.32A6,6,0,0,0,171.53,160.15Z"),
  hwMachine: ph("M214,72a6,6,0,0,1-6,6H176a6,6,0,0,1,0-12h32A6,6,0,0,1,214,72Zm-6,26H176a6,6,0,0,0,0,12h32a6,6,0,0,0,0-12Zm38-50V208a14,14,0,0,1-14,14H152a14,14,0,0,1-14-14V190H94v20h18a6,6,0,0,1,0,12H64a6,6,0,0,1,0-12H82V190H32a22,22,0,0,1-22-22V96A22,22,0,0,1,32,74H138V48a14,14,0,0,1,14-14h80A14,14,0,0,1,246,48ZM138,178V86H32A10,10,0,0,0,22,96v72a10,10,0,0,0,10,10ZM234,48a2,2,0,0,0-2-2H152a2,2,0,0,0-2,2V208a2,2,0,0,0,2,2h80a2,2,0,0,0,2-2ZM192,170a10,10,0,1,0,10,10A10,10,0,0,0,192,170Z"),
  hwMemory: ph("M232,58H24A14,14,0,0,0,10,72V200a6,6,0,0,0,12,0V182H42v18a6,6,0,0,0,12,0V182H74v18a6,6,0,0,0,12,0V182h20v18a6,6,0,0,0,12,0V182h20v18a6,6,0,0,0,12,0V182h20v18a6,6,0,0,0,12,0V182h20v18a6,6,0,0,0,12,0V182h20v18a6,6,0,0,0,12,0V72A14,14,0,0,0,232,58ZM22,72a2,2,0,0,1,2-2H232a2,2,0,0,1,2,2v98H22Zm90,78a6,6,0,0,0,6-6V96a6,6,0,0,0-6-6H48a6,6,0,0,0-6,6v48a6,6,0,0,0,6,6ZM54,102h52v36H54Zm90,48h64a6,6,0,0,0,6-6V96a6,6,0,0,0-6-6H144a6,6,0,0,0-6,6v48A6,6,0,0,0,144,150Zm6-48h52v36H150Z"),
  hwGlobe: ph("M128,26A102,102,0,1,0,230,128,102.12,102.12,0,0,0,128,26Zm81.57,64H169.19a132.58,132.58,0,0,0-25.73-50.67A90.29,90.29,0,0,1,209.57,90ZM218,128a89.7,89.7,0,0,1-3.83,26H171.81a155.43,155.43,0,0,0,0-52h42.36A89.7,89.7,0,0,1,218,128Zm-90,87.83a110,110,0,0,1-15.19-19.45A124.24,124.24,0,0,1,99.35,166h57.3a124.24,124.24,0,0,1-13.46,30.38A110,110,0,0,1,128,215.83ZM96.45,154a139.18,139.18,0,0,1,0-52h63.1a139.18,139.18,0,0,1,0,52ZM38,128a89.7,89.7,0,0,1,3.83-26H84.19a155.43,155.43,0,0,0,0,52H41.83A89.7,89.7,0,0,1,38,128Zm90-87.83a110,110,0,0,1,15.19,19.45A124.24,124.24,0,0,1,156.65,90H99.35a124.24,124.24,0,0,1,13.46-30.38A110,110,0,0,1,128,40.17Zm-15.46-.84A132.58,132.58,0,0,0,86.81,90H46.43A90.29,90.29,0,0,1,112.54,39.33ZM46.43,166H86.81a132.58,132.58,0,0,0,25.73,50.67A90.29,90.29,0,0,1,46.43,166Zm97,50.67A132.58,132.58,0,0,0,169.19,166h40.38A90.29,90.29,0,0,1,143.46,216.67Z"),
  hwChecks: ph("M222,128a6,6,0,0,1-6,6H128a6,6,0,0,1,0-12h88A6,6,0,0,1,222,128ZM128,70h88a6,6,0,0,0,0-12H128a6,6,0,0,0,0,12Zm88,116H128a6,6,0,0,0,0,12h88a6,6,0,0,0,0-12ZM83.76,43.76,56,71.51,44.24,59.76a6,6,0,0,0-8.48,8.48l16,16a6,6,0,0,0,8.48,0l32-32a6,6,0,0,0-8.48-8.48Zm0,64L56,135.51,44.24,123.76a6,6,0,1,0-8.48,8.48l16,16a6,6,0,0,0,8.48,0l32-32a6,6,0,0,0-8.48-8.48Zm0,64L56,199.51,44.24,187.76a6,6,0,0,0-8.48,8.48l16,16a6,6,0,0,0,8.48,0l32-32a6,6,0,0,0-8.48-8.48Z"),
  hwBolt: ph("M213.84,118.63a6,6,0,0,0-3.73-4.25L150.88,92.17l15-75a6,6,0,0,0-10.27-5.27l-112,120a6,6,0,0,0,2.28,9.71l59.23,22.21-15,75a6,6,0,0,0,3.14,6.52A6.07,6.07,0,0,0,96,246a6,6,0,0,0,4.39-1.91l112-120A6,6,0,0,0,213.84,118.63ZM106,220.46l11.85-59.28a6,6,0,0,0-3.77-6.8l-55.6-20.85,91.46-98L138.12,94.82a6,6,0,0,0,3.77,6.8l55.6,20.85Z"),
  hwOpen: ph("M222,104a6,6,0,0,1-12,0V54.49l-69.75,69.75a6,6,0,0,1-8.48-8.48L201.51,46H152a6,6,0,0,1,0-12h64a6,6,0,0,1,6,6Zm-38,26a6,6,0,0,0-6,6v72a2,2,0,0,1-2,2H48a2,2,0,0,1-2-2V80a2,2,0,0,1,2-2h72a6,6,0,0,0,0-12H48A14,14,0,0,0,34,80V208a14,14,0,0,0,14,14H176a14,14,0,0,0,14-14V136A6,6,0,0,0,184,130Z"),
  hwProhibit: ph("M128,26A102,102,0,1,0,230,128,102.12,102.12,0,0,0,128,26Zm90,102a89.6,89.6,0,0,1-22.29,59.22L68.78,60.29A89.95,89.95,0,0,1,218,128ZM38,128A89.6,89.6,0,0,1,60.29,68.78L187.22,195.71A89.95,89.95,0,0,1,38,128Z"),
  hwLock: ph("M208,82H174V56a46,46,0,0,0-92,0V82H48A14,14,0,0,0,34,96V208a14,14,0,0,0,14,14H208a14,14,0,0,0,14-14V96A14,14,0,0,0,208,82ZM94,56a34,34,0,0,1,68,0V82H94ZM210,208a2,2,0,0,1-2,2H48a2,2,0,0,1-2-2V96a2,2,0,0,1,2-2H208a2,2,0,0,1,2,2Zm-82-94a26,26,0,0,0-6,51.29V184a6,6,0,0,0,12,0V165.29A26,26,0,0,0,128,114Zm0,40a14,14,0,1,1,14-14A14,14,0,0,1,128,154Z"),
  hwTree: ph("M160,110h48a14,14,0,0,0,14-14V48a14,14,0,0,0-14-14H160a14,14,0,0,0-14,14V66H128a22,22,0,0,0-22,22v34H70V112A14,14,0,0,0,56,98H24a14,14,0,0,0-14,14v32a14,14,0,0,0,14,14H56a14,14,0,0,0,14-14V134h36v34a22,22,0,0,0,22,22h18v18a14,14,0,0,0,14,14h48a14,14,0,0,0,14-14V160a14,14,0,0,0-14-14H160a14,14,0,0,0-14,14v18H128a10,10,0,0,1-10-10V88a10,10,0,0,1,10-10h18V96A14,14,0,0,0,160,110ZM58,144a2,2,0,0,1-2,2H24a2,2,0,0,1-2-2V112a2,2,0,0,1,2-2H56a2,2,0,0,1,2,2Zm100,16a2,2,0,0,1,2-2h48a2,2,0,0,1,2,2v48a2,2,0,0,1-2,2H160a2,2,0,0,1-2-2Zm0-112a2,2,0,0,1,2-2h48a2,2,0,0,1,2,2V96a2,2,0,0,1-2,2H160a2,2,0,0,1-2-2Z"),
  hwFile: ph("M212.24,83.76l-56-56A6,6,0,0,0,152,26H56A14,14,0,0,0,42,40V216a14,14,0,0,0,14,14H200a14,14,0,0,0,14-14V88A6,6,0,0,0,212.24,83.76ZM158,46.48,193.52,82H158ZM200,218H56a2,2,0,0,1-2-2V40a2,2,0,0,1,2-2h90V88a6,6,0,0,0,6,6h50V216A2,2,0,0,1,200,218Zm-34-82a6,6,0,0,1-6,6H96a6,6,0,0,1,0-12h64A6,6,0,0,1,166,136Zm0,32a6,6,0,0,1-6,6H96a6,6,0,0,1,0-12h64A6,6,0,0,1,166,168Z"),
  hwPencil: ph("M225.9,74.78,181.21,30.09a14,14,0,0,0-19.8,0L38.1,153.41a13.94,13.94,0,0,0-4.1,9.9V208a14,14,0,0,0,14,14H92.69a13.94,13.94,0,0,0,9.9-4.1L225.9,94.58a14,14,0,0,0,0-19.8ZM94.1,209.41a2,2,0,0,1-1.41.59H48a2,2,0,0,1-2-2V163.31a2,2,0,0,1,.59-1.41L136,72.48,183.51,120ZM217.41,86.1,192,111.51,144.49,64,169.9,38.58a2,2,0,0,1,2.83,0l44.68,44.69a2,2,0,0,1,0,2.83Z"),
  hwTerminal: ph("M126,128a6,6,0,0,1-2.25,4.69l-40,32a6,6,0,0,1-7.5-9.38L110.4,128,76.25,100.69a6,6,0,1,1,7.5-9.38l40,32A6,6,0,0,1,126,128Zm50,26H136a6,6,0,0,0,0,12h40a6,6,0,0,0,0-12Zm54-98V200a14,14,0,0,1-14,14H40a14,14,0,0,1-14-14V56A14,14,0,0,1,40,42H216A14,14,0,0,1,230,56Zm-12,0a2,2,0,0,0-2-2H40a2,2,0,0,0-2,2V200a2,2,0,0,0,2,2H216a2,2,0,0,0,2-2Z"),
  hwNotebook: ph("M182,112a6,6,0,0,1-6,6H112a6,6,0,0,1,0-12h64A6,6,0,0,1,182,112Zm-6,26H112a6,6,0,0,0,0,12h64a6,6,0,0,0,0-12Zm46-90V208a14,14,0,0,1-14,14H48a14,14,0,0,1-14-14V48A14,14,0,0,1,48,34H208A14,14,0,0,1,222,48ZM48,210H74V46H48a2,2,0,0,0-2,2V208A2,2,0,0,0,48,210ZM210,48a2,2,0,0,0-2-2H86V210H208a2,2,0,0,0,2-2Z"),
  hwChats: ph("M229.93,186.58A78,78,0,0,0,168.16,74.42,78,78,0,1,0,26.07,138.58L18.58,164A14,14,0,0,0,36,181.42l25.46-7.49a78,78,0,0,0,26.39,7.63,78,78,0,0,0,106.77,40.37L220,229.42A14,14,0,0,0,237.42,212ZM62,161.5a6.05,6.05,0,0,0-1.69.24l-27.77,8.17a2,2,0,0,1-2.48-2.48l8.17-27.77a6.05,6.05,0,0,0-.47-4.53,66,66,0,1,1,27.08,27.08A6,6,0,0,0,62,161.5Zm155.71,26.16,8.17,27.77a2,2,0,0,1-2.48,2.48l-27.77-8.17a6.06,6.06,0,0,0-4.53.47,66,66,0,0,1-90-28.4,77.92,77.92,0,0,0,71-94.68,66,66,0,0,1,46.07,96A6.05,6.05,0,0,0,217.74,187.66Z"),
  hwSortUp: ph("M126,128a6,6,0,0,1-6,6H48a6,6,0,0,1,0-12h72A6,6,0,0,1,126,128ZM48,70H184a6,6,0,0,0,0-12H48a6,6,0,0,0,0,12Zm56,116H48a6,6,0,0,0,0,12h56a6,6,0,0,0,0-12Zm124.24-22.24a6,6,0,0,0-8.48,0L190,193.51V112a6,6,0,0,0-12,0v81.51l-29.76-29.75a6,6,0,0,0-8.48,8.48l40,40a6,6,0,0,0,8.48,0l40-40A6,6,0,0,0,228.24,163.76Z"),
  hwSortDown: ph("M42,128a6,6,0,0,1,6-6h72a6,6,0,0,1,0,12H48A6,6,0,0,1,42,128Zm6-58h56a6,6,0,0,0,0-12H48a6,6,0,0,0,0,12ZM184,186H48a6,6,0,0,0,0,12H184a6,6,0,0,0,0-12ZM228.24,83.76l-40-40a6,6,0,0,0-8.48,0l-40,40a6,6,0,0,0,8.48,8.48L178,62.49V144a6,6,0,0,0,12,0V62.49l29.76,29.75a6,6,0,0,0,8.48-8.48Z"),
  hwCopy: ph("M216,34H88a6,6,0,0,0-6,6V82H40a6,6,0,0,0-6,6V216a6,6,0,0,0,6,6H168a6,6,0,0,0,6-6V174h42a6,6,0,0,0,6-6V40A6,6,0,0,0,216,34ZM162,210H46V94H162Zm48-48H174V88a6,6,0,0,0-6-6H94V46H210Z"),
  hwSpin: ph("M230,128a102,102,0,0,1-204,0c0-40.18,23.35-76.86,59.5-93.45a6,6,0,0,1,5,10.9C58.61,60.09,38,92.49,38,128a90,90,0,0,0,180,0c0-35.51-20.61-67.91-52.5-82.55a6,6,0,0,1,5-10.9C206.65,51.14,230,87.82,230,128Z"),
});

/* ---- Object icons ----
   A drawing of object-icons.js in the hues of its family:
   the same families as the sidebar and the profile — Agents cyan,
   Conversations indigo, Scheduled tasks teal, Backup green, Shortcuts amber,
   Journal sky, the consumption the red of the profile's banner — and one
   more, the Machine, purple. */
const HOME_OBJECTS = {
  agents: { family: ["#67e8f9", "#0891b2", "#155e75"], draw: "people" },
  conversations: { family: ["#a5b4fc", "#4f46e5", "#312e81"], draw: "chats" },
  tasks: { family: ["#5eead4", "#0d9488", "#115e59"], draw: "clock" },
  backup: { family: ["#86efac", "#16a34a", "#166534"], draw: "archive" },
  shortcuts: { family: ["#fde68a", "#f59e0b", "#b45309"], draw: "star" },
  journal: { family: ["#7dd3fc", "#0284c7", "#075985"], draw: "journal" },
  usage: { family: ["#fca5a5", "#dc2626", "#7f1d1d"], draw: "chart" },
  machine: { family: ["#d8b4fe", "#9333ea", "#581c87"], draw: "cpu" },
};

/** The object icon of a kind of thing, as an <svg> string. */
function objectIconSvg(kind) {
  const object = HOME_OBJECTS[kind];
  return object ? objectIconMarkup(object.draw, object.family, kind) : "";
}

/* ---- What an agent is at ----
   For the eye, from what the page already knows: the server's pushes of
   status, the bell's waits and errors, the unread count. Shared with the
   System page (web/system.js). */

/** "approval" (a command waits), "form" (a question), "working", "error",
 *  "unread", "idle". */
function agentLiveState(agent) {
  const pending = notifState.pending.filter((p) => p.agentId === agent.id);
  if (agent.status === "awaiting_approval" || pending.some((p) => p.kind === "approval")) return "approval";
  if (pending.some((p) => p.kind === "form")) return "form";
  if (agent.status === "working") return "working";
  if (pending.some((p) => p.kind === "error")) return "error";
  if ((agent.unreadCount ?? 0) > 0) return "unread";
  return "idle";
}

const AGENT_STATE_RANK = { approval: 0, form: 0, error: 1, working: 2, unread: 3, idle: 4 };

/** The agents (a tool's own agent left out), those who need the user first. */
function agentsByNeed() {
  return state.agents
    .filter((agent) => !agent.plugin && !agent.disabled)
    .map((agent) => ({ agent, state: agentLiveState(agent) }))
    .sort((a, b) => AGENT_STATE_RANK[a.state] - AGENT_STATE_RANK[b.state] || a.agent.name.localeCompare(b.agent.name, I18n.locale));
}

/** What a state is called; the unread count says how many replies. */
function agentStateLabel(agent, liveState = agentLiveState(agent)) {
  return liveState === "unread" ? tn("agent.state.unread", agent.unreadCount ?? 0) : t(`agent.state.${liveState}`);
}

/** An agent's picture with its state: a ring that turns while it works, red
 *  while it waits for the user or failed, a badge for its replies. */
function stateAvatarEl(agent, size = "md", { plain = false } = {}) {
  const liveState = agentLiveState(agent);
  const wrap = document.createElement("span");
  wrap.className = `st-ava st-ava--${size}`;
  const pic = document.createElement("span");
  pic.className = "st-ava-pic";
  renderTabRowAvatar(pic, agent);
  wrap.appendChild(pic);
  if (!plain) {
    wrap.dataset.state = liveState;
    const badge = (text, tone) => {
      const node = document.createElement("span");
      node.className = "st-badge";
      node.dataset.tone = tone;
      node.textContent = text;
      wrap.appendChild(node);
    };
    if (liveState === "unread") badge(String(agent.unreadCount), "ok");
    else if (liveState === "error") badge("!", "bad");
  }
  return wrap;
}

/** The state in words, behind its mark: the dots, a blinking dot, a cross. */
function agentStateEl(agent, label = null) {
  const liveState = agentLiveState(agent);
  const node = document.createElement("span");
  node.className = "st-label";
  node.dataset.state = liveState;
  if (liveState === "working") node.appendChild(thinkingDots());
  else if (liveState === "approval" || liveState === "form") node.appendChild(liveDot("red", agentStateLabel(agent, liveState)));
  else if (liveState === "unread") node.appendChild(liveDot("green", agentStateLabel(agent, liveState)));
  else if (liveState === "error") node.insertAdjacentHTML("beforeend", hubSvg("hwFailed", 'class="st-label-ico"'));
  const text = document.createElement("span");
  text.textContent = label ?? agentStateLabel(agent, liveState);
  node.appendChild(text);
  return node;
}

/**
 * The widgets of the core. `node`: its content waits in #home-widget-store.
 * `single`: placed once at most. In this order in the list of "Add".
 */
const HOME_CORE_WIDGETS = {
  today: { icon: "hwPulse", size: { w: 6, h: 6 }, minSize: { w: 4, h: 4 }, frame: false, background: false, render: liveTile(drawTodayTile) },
  agents: { object: "agents", size: { w: 4, h: 5 }, minSize: { w: 3, h: 3 }, render: liveTile(drawAgentsTile) },
  conversations: { object: "conversations", size: { w: 5, h: 5 }, minSize: { w: 3, h: 3 }, render: liveTile(drawConversationsTile) },
  usage: { object: "usage", size: { w: 3, h: 2 }, minSize: { w: 2, h: 2 }, render: liveTile(drawUsageTile) },
  tasks: { object: "tasks", size: { w: 3, h: 2 }, minSize: { w: 2, h: 2 }, render: liveTile(drawTasksTile) },
  machine: { object: "machine", size: { w: 3, h: 4 }, minSize: { w: 2, h: 3 }, render: liveTile(drawMachineTile) },
  backup: { object: "backup", size: { w: 3, h: 2 }, minSize: { w: 2, h: 2 }, render: liveTile(drawBackupTile) },
  journal: { object: "journal", size: { w: 3, h: 2 }, minSize: { w: 2, h: 2 }, render: liveTile(drawJournalTile) },
  // Three rows: a shortcut is a 40px icon over its name, and two rows left it
  // 36px under the tile's head — the icons were cut (2026-11-21).
  favorites: { object: "shortcuts", size: { w: 12, h: 3 }, minSize: { w: 2, h: 3 }, node: true },
  notifications: { icon: "hwBell", size: { w: 3, h: 5 }, minSize: { w: 3, h: 4 }, node: true },
  profile: { icon: "hwProfile", size: { w: 8, h: 2 }, minSize: { w: 3, h: 2 }, node: true },
  note: {
    icon: "hwNote",
    size: { w: 4, h: 4 },
    minSize: { w: 2, h: 2 },
    multiple: true,
    interactiveWhileEditing: true,
    render: renderNoteWidget,
  },
};

/** The page as a new installation shows it: the Mosaïque. */
function defaultHomeWidgets() {
  const tile = (type, x, y, w, h, frame = true) => ({ id: type, type, x, y, w, h, frame, background: frame, options: {} });
  return [
    tile("today", 0, 0, 6, 6, false),
    tile("usage", 6, 0, 3, 2),
    tile("tasks", 9, 0, 3, 2),
    tile("machine", 6, 2, 3, 4),
    tile("backup", 9, 2, 3, 2),
    tile("journal", 9, 4, 3, 2),
    tile("agents", 0, 6, 4, 5),
    tile("conversations", 4, 6, 5, 5),
    tile("notifications", 9, 6, 3, 5),
    tile("favorites", 0, 11, 12, 3),
  ];
}

/** A layout made before the Mosaïque: the new default, and below it what the
 *  user wrote or brought — the notes and the tools' widgets. */
function migrateHomeLayout(widgets) {
  const next = defaultHomeWidgets();
  const kept = (widgets ?? []).filter((w) => w.type === "note" || w.type.includes(":"));
  let y = next.reduce((max, w) => Math.max(max, w.y + w.h), 0);
  for (const w of kept) {
    next.push({ ...w, x: 0, y, options: { ...(w.options ?? {}) } });
    y += w.h;
  }
  return settleHomeWidgets(next);
}

const homeWidgets = {
  /** The layout in use; null until the server answered. */
  widgets: null,
  loading: null,
  editing: false,
  narrow: false,
  /** id → { cell, content, type, instance, optionsKey, editing } */
  cells: new Map(),
  saveTimer: null,
  /** This page: a change pushed back by the server is not applied twice. */
  client: `c${Math.random().toString(36).slice(2, 12)}`,
  observer: null,
};

/** What a type is: { name, description, icon (SVG), size, minSize, multiple,
 *  frame, background, render?, node?, pluginId?, pluginName? } — null for a
 *  tool's widget whose tool is not loaded. */
function homeWidgetDef(type) {
  const core = HOME_CORE_WIDGETS[type];
  if (core) {
    return {
      ...core,
      single: !core.multiple,
      name: t(`home.widget.${type}`),
      description: t(`home.widget.${type}.desc`),
      iconSvg: core.object ? objectIconSvg(core.object) : hubSvg(core.icon),
    };
  }
  const def = HOME_PLUGIN_WIDGETS.get(type);
  if (!def) return null;
  const text = (value) => (typeof value === "function" ? value() : value ?? "");
  const plugin = loadedInterfacePlugins.find((p) => p.id === def.pluginId);
  return {
    ...def,
    single: !def.multiple,
    name: text(def.name) || def.key,
    description: text(def.description),
    iconSvg: def.icon || hubSvg("hwPuzzle"),
    size: def.size ?? { w: 4, h: 4 },
    minSize: def.minSize ?? { w: 2, h: 2 },
    pluginName: plugin?.name ?? def.pluginId,
  };
}

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

/* ---- Placement: no two widgets on the same cell ---- */

const overlaps = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

/**
 * Puts every widget back in a valid place: `fixedId` (the one being moved or
 * resized) keeps its place, whatever it covers goes down, then everything
 * rises as far as it can — the page never keeps a hole above a widget.
 */
function settleHomeWidgets(widgets, fixedId = null) {
  for (const w of widgets) {
    w.w = clamp(w.w, 1, HOME_COLUMNS);
    w.x = clamp(w.x, 0, HOME_COLUMNS - w.w);
    w.y = Math.max(0, w.y);
    w.h = clamp(w.h, 1, HOME_MAX_HEIGHT);
  }
  const order = [...widgets].sort((a, b) => (a.id === fixedId ? -1 : b.id === fixedId ? 1 : a.y - b.y || a.x - b.x));
  const placed = [];
  for (const w of order) {
    if (w.id !== fixedId) while (placed.some((p) => overlaps(p, w))) w.y++;
    placed.push(w);
  }
  const rising = [...widgets].sort((a, b) => a.y - b.y || a.x - b.x);
  const done = [];
  for (const w of rising) {
    while (w.y > 0 && !done.some((p) => overlaps(p, { ...w, y: w.y - 1 }))) w.y--;
    done.push(w);
  }
  return widgets;
}

const cloneWidgets = (widgets) => widgets.map((w) => ({ ...w, options: { ...w.options } }));

/** The widgets in reading order: the order of the narrow page. */
const homeReadingOrder = (widgets) => [...widgets].sort((a, b) => a.y - b.y || a.x - b.x);

/* ---- Loading, saving, the pushes of the other devices ---- */

async function loadHomeLayout() {
  if (homeWidgets.widgets) return;
  homeWidgets.loading ??= api("/api/home-layout")
    .then(({ layout }) => {
      if (homeWidgets.widgets) return;
      if (!layout) homeWidgets.widgets = defaultHomeWidgets();
      else if (layout.version !== undefined && layout.version < HOME_LAYOUT_VERSION) {
        // Made before the Mosaïque: moved once, for every device. (A server that
        // does not know the versions yet — not restarted — keeps the layout as it is.)
        homeWidgets.widgets = migrateHomeLayout(layout.widgets);
        saveHomeLayout();
      } else homeWidgets.widgets = layout.widgets;
    })
    .catch(() => {
      // The server could not be read: the default page, not an empty one.
      homeWidgets.widgets ??= defaultHomeWidgets();
    })
    .finally(() => (homeWidgets.loading = null));
  await homeWidgets.loading;
}

/** The home page is shown: its layout, then its widgets. */
async function showHomeWidgets() {
  watchHomeWidth();
  await loadHomeLayout();
  renderHomeGrid();
}

function saveHomeLayout() {
  clearTimeout(homeWidgets.saveTimer);
  homeWidgets.saveTimer = setTimeout(async () => {
    try {
      await api("/api/home-layout", {
        method: "PUT",
        body: JSON.stringify({ layout: { version: HOME_LAYOUT_VERSION, widgets: homeWidgets.widgets }, client: homeWidgets.client }),
      });
    } catch (err) {
      showToast(t("home.layout.saveFailed", { error: err.message }), "ko");
    }
  }, 350);
}

/** Another page changed the layout (or this one, echoed back). */
function handleHomeLayoutPush(msg) {
  if (msg.client === homeWidgets.client) return;
  // While editing, this page's own changes win: the next save writes them.
  if (homeWidgets.editing) return;
  const layout = msg.layout;
  homeWidgets.widgets = !layout ? defaultHomeWidgets() : layout.version !== undefined && layout.version < HOME_LAYOUT_VERSION ? migrateHomeLayout(layout.widgets) : layout.widgets;
  if (state.view === "overview") renderHomeGrid();
}

/* ---- The grid ---- */

/** Two columns below HOME_NARROW_PX of page: the page decides, not the
 *  screen (a sidebar or a split screen narrow it on a wide one too). */
function watchHomeWidth() {
  if (homeWidgets.observer) return;
  const grid = el("home-grid");
  homeWidgets.observer = new ResizeObserver(() => {
    const narrow = grid.clientWidth > 0 && grid.clientWidth < HOME_NARROW_PX;
    if (narrow === homeWidgets.narrow) return;
    homeWidgets.narrow = narrow;
    grid.classList.toggle("is-narrow", narrow);
    renderHomeGrid();
  });
  homeWidgets.observer.observe(grid);
}

function renderHomeGrid() {
  const grid = el("home-grid");
  const widgets = homeWidgets.widgets;
  if (!widgets) return;
  grid.classList.toggle("is-editing", homeWidgets.editing);
  const keep = new Set(widgets.map((w) => w.id));
  for (const [id, entry] of homeWidgets.cells) {
    if (!keep.has(id)) {
      releaseHomeCell(entry);
      homeWidgets.cells.delete(id);
    }
  }
  const order = homeReadingOrder(widgets);
  for (const w of widgets) {
    let entry = homeWidgets.cells.get(w.id);
    if (!entry || entry.type !== w.type) {
      if (entry) releaseHomeCell(entry);
      entry = createHomeCell(w);
      homeWidgets.cells.set(w.id, entry);
      grid.appendChild(entry.cell);
    }
    placeHomeCell(entry, w, order.indexOf(w));
    fillHomeCell(entry, w);
  }
  el("home-grid").classList.toggle("is-empty", widgets.length === 0);
}

function placeHomeCell(entry, w, order) {
  const s = entry.cell.style;
  s.setProperty("--cs", String(w.x + 1));
  s.setProperty("--rs", String(w.y + 1));
  s.setProperty("--w", String(w.w));
  s.setProperty("--h", String(w.h));
  s.setProperty("--order", String(order));
  // On the narrow page, a small tile (three columns, two rows at most) takes one of two.
  s.setProperty("--span", w.w <= 3 && w.h <= 2 ? "1" : "2");
  entry.cell.classList.toggle("no-frame", !w.frame);
  entry.cell.classList.toggle("no-ground", !w.background);
}

function createHomeCell(w) {
  const cell = document.createElement("div");
  cell.className = "hw-cell";
  cell.dataset.id = w.id;
  cell.dataset.type = w.type;
  const content = document.createElement("div");
  content.className = "hw-content";
  cell.appendChild(content);
  cell.appendChild(buildHomeChrome(w.id));
  return { cell, content, type: w.type, instance: null, optionsKey: null, editing: null };
}

/** The tools of a widget in edit mode: its handle and name, its menu, the
 *  corner that resizes it. */
function buildHomeChrome(id) {
  const chrome = document.createElement("div");
  chrome.className = "hw-chrome";
  const bar = document.createElement("div");
  bar.className = "hw-bar";
  const grip = document.createElement("button");
  grip.type = "button";
  grip.className = "hw-grip";
  grip.title = t("home.widget.move");
  grip.setAttribute("aria-label", t("home.widget.move"));
  grip.innerHTML = hubSvg("hwGrip");
  grip.addEventListener("pointerdown", (e) => startHomeDrag(e, id, "move"));
  const name = document.createElement("span");
  name.className = "hw-name";
  bar.append(grip, name);
  hubMoreButton(bar, () => homeWidgetMenu(id), t("home.widget.menu"));
  const resize = document.createElement("span");
  resize.className = "hw-resize";
  resize.title = t("home.widget.resize");
  resize.addEventListener("pointerdown", (e) => startHomeDrag(e, id, "resize"));
  chrome.append(bar, resize);
  return chrome;
}

/** A tool's widget under a head of the page's own: the tool's icon and the
 *  widget's name, like the tiles of the core. Returns where it draws. */
function pluginWidgetFrame(content, def) {
  const head = document.createElement("div");
  head.className = "ht-head";
  const icon = document.createElement("span");
  icon.className = "ht-icon ht-icon--tool";
  icon.innerHTML = def.iconSvg;
  const title = document.createElement("span");
  title.className = "ht-title";
  title.textContent = def.name;
  head.append(icon, title);
  const body = document.createElement("div");
  body.className = "ht-plugin";
  content.replaceChildren(head, body);
  return body;
}

/** What a cell shows: the waiting content of a core widget, or what its
 *  render() draws — again when the options or the edit mode change. */
function fillHomeCell(entry, w) {
  const def = homeWidgetDef(w.type);
  entry.cell.querySelector(".hw-name").textContent = def?.name ?? w.type;
  entry.cell.classList.toggle("is-missing", !def);
  entry.cell.classList.toggle("is-interactive", Boolean(def?.interactiveWhileEditing));
  if (!def) {
    if (entry.instance !== "missing") {
      releaseHomeCell(entry, false);
      const p = document.createElement("p");
      p.className = "hw-missing";
      const [pluginId] = w.type.split(":");
      p.textContent = t("home.widget.missing", { name: pluginId });
      entry.content.replaceChildren(p);
      entry.instance = "missing";
    }
    return;
  }
  if (def.node) {
    if (entry.instance !== "node") {
      const node = document.querySelector(`[data-home-widget="${w.type}"]`);
      if (node) entry.content.replaceChildren(node);
      entry.instance = "node";
    }
    return;
  }
  const optionsKey = JSON.stringify(w.options ?? {});
  const ctx = homeWidgetContext(w);
  if (entry.instance && entry.instance !== "missing" && entry.optionsKey === optionsKey && entry.editing === homeWidgets.editing) return;
  if (entry.instance?.update && entry.instance !== "missing") {
    try {
      entry.instance.update(ctx);
    } catch (err) {
      console.error(`[home] widget ${w.type} failed to update:`, err);
    }
  } else {
    releaseHomeCell(entry, false);
    entry.content.replaceChildren();
    const target = def.pluginId ? pluginWidgetFrame(entry.content, def) : entry.content;
    try {
      entry.instance = def.render(target, ctx) || {};
    } catch (err) {
      console.error(`[home] widget ${w.type} failed:`, err);
      const p = document.createElement("p");
      p.className = "hw-missing";
      p.textContent = t("home.widget.error", { error: err.message });
      entry.content.replaceChildren(p);
      entry.instance = {};
    }
  }
  entry.optionsKey = optionsKey;
  entry.editing = homeWidgets.editing;
}

function homeWidgetContext(w) {
  return {
    id: w.id,
    options: { ...(w.options ?? {}) },
    editing: homeWidgets.editing,
    narrow: homeWidgets.narrow,
    /** Merges `patch` into the widget's options and saves. */
    setOptions(patch) {
      const target = homeWidgets.widgets?.find((x) => x.id === w.id);
      if (!target) return;
      target.options = { ...target.options, ...patch };
      // Its own change: the widget already shows it, no new render.
      const entry = homeWidgets.cells.get(w.id);
      if (entry) entry.optionsKey = JSON.stringify(target.options);
      saveHomeLayout();
    },
  };
}

/** A cell leaves the page: a core content goes back to wait, a drawn one is
 *  told to stop. */
function releaseHomeCell(entry, removeCell = true) {
  if (entry.instance === "node") {
    const node = entry.content.firstElementChild;
    if (node) el("home-widget-store").appendChild(node);
  } else if (entry.instance && entry.instance !== "missing") {
    try {
      entry.instance.destroy?.();
    } catch (err) {
      console.error("[home] widget failed to stop:", err);
    }
  }
  entry.instance = null;
  entry.optionsKey = null;
  if (removeCell) entry.cell.remove();
}

/* ---- Edit mode ---- */

function startHomeEditing() {
  if (!homeWidgets.widgets) return;
  homeWidgets.editing = true;
  setHomeBar();
  renderHomeGrid();
}

/** Ends edit mode (the Done button, or the page left). */
function stopHomeEditing() {
  if (!homeWidgets.editing) return;
  homeWidgets.editing = false;
  closeHubMenu();
  setHomeBar();
  renderHomeGrid();
}

function setHomeBar() {
  const editing = homeWidgets.editing;
  for (const id of ["home-new-agent-btn", "import-agent-btn", "home-system-btn", "home-edit-btn"]) el(id).classList.toggle("hidden", editing);
  // Explorer: only with the file explorer installed (see loadInterfacePlugins).
  el("home-explorer-btn").classList.toggle("hidden", editing || !TAB_VIEWS.has("explorer"));
  for (const id of ["home-add-widget-btn", "home-reset-btn", "home-done-btn"]) el(id).classList.toggle("hidden", !editing);
  el("overview-bar").classList.toggle("is-editing", editing);
  if (editing) el("home-subtitle").textContent = t("home.edit.hint");
  else renderHomeHeader();
}

function updateHomeWidget(id, change) {
  const w = homeWidgets.widgets.find((x) => x.id === id);
  if (!w) return;
  Object.assign(w, change);
  settleHomeWidgets(homeWidgets.widgets, id);
  renderHomeGrid();
  saveHomeLayout();
}

function moveHomeWidget(id, direction) {
  const order = homeReadingOrder(homeWidgets.widgets);
  const index = order.findIndex((w) => w.id === id);
  const other = order[index + direction];
  if (!other) return;
  // The one going up takes the place of the one above it, which goes down.
  const [rising, falling] = direction < 0 ? [order[index], other] : [other, order[index]];
  rising.x = clamp(falling.x, 0, HOME_COLUMNS - rising.w);
  rising.y = falling.y;
  settleHomeWidgets(homeWidgets.widgets, rising.id);
  renderHomeGrid();
  saveHomeLayout();
}

function removeHomeWidget(id) {
  homeWidgets.widgets = homeWidgets.widgets.filter((w) => w.id !== id);
  settleHomeWidgets(homeWidgets.widgets);
  renderHomeGrid();
  saveHomeLayout();
}

function homeWidgetMenu(id) {
  const w = homeWidgets.widgets.find((x) => x.id === id);
  if (!w) return [];
  const order = homeReadingOrder(homeWidgets.widgets);
  const index = order.indexOf(w);
  return [
    { label: t(w.frame ? "home.widget.frame.hide" : "home.widget.frame.show"), icon: "hwFrame", onClick: () => updateHomeWidget(id, { frame: !w.frame }) },
    { label: t(w.background ? "home.widget.ground.hide" : "home.widget.ground.show"), icon: "hwGround", onClick: () => updateHomeWidget(id, { background: !w.background }) },
    "sep",
    { label: t("home.widget.up"), icon: "hwUp", disabled: index <= 0, onClick: () => moveHomeWidget(id, -1) },
    { label: t("home.widget.down"), icon: "hwDown", disabled: index >= order.length - 1, onClick: () => moveHomeWidget(id, 1) },
    "sep",
    { label: t("home.widget.remove"), icon: "trash", danger: true, onClick: () => removeHomeWidget(id) },
  ];
}

/* ---- Moving and resizing with the pointer ---- */

function startHomeDrag(e, id, mode) {
  if (!homeWidgets.editing || e.button > 0) return;
  // On the narrow page, a widget moves through its menu: only its height changes here.
  if (mode === "move" && homeWidgets.narrow) return;
  const w = homeWidgets.widgets.find((x) => x.id === id);
  const entry = homeWidgets.cells.get(id);
  if (!w || !entry) return;
  e.preventDefault();
  const grid = el("home-grid");
  const styles = getComputedStyle(grid);
  const gap = parseFloat(styles.columnGap) || 0;
  const rowGap = parseFloat(styles.rowGap) || 0;
  const rowH = parseFloat(styles.getPropertyValue("--hw-row")) || 40;
  const colStep = (grid.clientWidth - gap * (HOME_COLUMNS - 1)) / HOME_COLUMNS + gap;
  const rowStep = rowH + rowGap;
  const def = homeWidgetDef(w.type);
  const min = def?.minSize ?? { w: 1, h: 1 };
  const start = { x: e.clientX, y: e.clientY, w: { ...w }, snapshot: cloneWidgets(homeWidgets.widgets) };
  let last = `${w.x},${w.y},${w.w},${w.h}`;
  entry.cell.classList.add(mode === "move" ? "is-dragging" : "is-resizing");
  grid.classList.add("is-busy");
  const target = e.currentTarget;
  target.setPointerCapture?.(e.pointerId);

  const onMove = (ev) => {
    const dx = ev.clientX - start.x;
    const dy = ev.clientY - start.y;
    const next = { ...start.w };
    if (mode === "move") {
      next.x = clamp(start.w.x + Math.round(dx / colStep), 0, HOME_COLUMNS - start.w.w);
      next.y = Math.max(0, start.w.y + Math.round(dy / rowStep));
    } else {
      if (!homeWidgets.narrow) next.w = clamp(start.w.w + Math.round(dx / colStep), Math.min(min.w, HOME_COLUMNS), HOME_COLUMNS - start.w.x);
      next.h = clamp(start.w.h + Math.round(dy / rowStep), min.h, HOME_MAX_HEIGHT);
    }
    // The widget follows the pointer; its slot in the grid snaps to the cells.
    if (mode === "move") {
      entry.cell.style.transform = `translate(${dx - (next.x - start.w.x) * colStep}px, ${dy - (next.y - start.w.y) * rowStep}px)`;
    }
    const key = `${next.x},${next.y},${next.w},${next.h}`;
    if (key === last) return;
    last = key;
    const working = cloneWidgets(start.snapshot);
    Object.assign(working.find((x) => x.id === id), { x: next.x, y: next.y, w: next.w, h: next.h });
    homeWidgets.widgets = settleHomeWidgets(working, id);
    renderHomeGrid();
    if (mode === "move") {
      const placed = homeWidgets.widgets.find((x) => x.id === id);
      // Settling may have lifted it: the offset is measured from where it is.
      entry.cell.style.transform = `translate(${dx - (placed.x - start.w.x) * colStep}px, ${dy - (placed.y - start.w.y) * rowStep}px)`;
    }
  };
  const onUp = () => {
    target.removeEventListener("pointermove", onMove);
    target.removeEventListener("pointerup", onUp);
    target.removeEventListener("pointercancel", onUp);
    entry.cell.style.transform = "";
    entry.cell.classList.remove("is-dragging", "is-resizing");
    grid.classList.remove("is-busy");
    if (last !== `${start.w.x},${start.w.y},${start.w.w},${start.w.h}`) saveHomeLayout();
  };
  target.addEventListener("pointermove", onMove);
  target.addEventListener("pointerup", onUp);
  target.addEventListener("pointercancel", onUp);
}

/* ---- Adding a widget ---- */

function newHomeWidgetId() {
  return `w-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

function addHomeWidget(type) {
  const def = homeWidgetDef(type);
  if (!def) return;
  const bottom = homeWidgets.widgets.reduce((max, w) => Math.max(max, w.y + w.h), 0);
  const size = def.size ?? { w: 4, h: 4 };
  // A core widget placed once keeps its type as id; any other gets a new one.
  const id = def.single && /^[a-z0-9-]+$/.test(type) && !homeWidgets.widgets.some((w) => w.id === type) ? type : newHomeWidgetId();
  homeWidgets.widgets.push({
    id,
    type,
    x: 0,
    y: bottom,
    w: clamp(size.w, 1, HOME_COLUMNS),
    h: clamp(size.h, 1, HOME_MAX_HEIGHT),
    frame: def.frame !== false,
    background: def.background !== false,
    options: {},
  });
  settleHomeWidgets(homeWidgets.widgets, id);
  renderHomeGrid();
  saveHomeLayout();
  // The new widget is the last of the page: brought into view.
  requestAnimationFrame(() => homeWidgets.cells.get(id)?.cell.scrollIntoView({ block: "nearest", behavior: "smooth" }));
}

/** The window listing what can be added: the core's widgets, then the tools'.
 *  The one window of the interface: a head, a body that scrolls, a foot. */
function openHomeWidgetPicker() {
  const backdrop = document.createElement("div");
  backdrop.className = "modal-backdrop";
  backdrop.innerHTML = '<div class="modal hw-picker" role="dialog" aria-modal="true"><div class="modal-head"><h2 class="modal-title" id="hw-picker-title"></h2></div><div class="modal-body"></div><div class="modal-foot"></div></div>';
  const modal = backdrop.querySelector(".modal");
  modal.setAttribute("aria-labelledby", "hw-picker-title");
  backdrop.querySelector(".modal-title").textContent = t("home.widgets.add.title");
  backdrop.querySelector(".modal-head").appendChild(modalCloseButton());
  const intro = document.createElement("p");
  intro.className = "dim hw-picker-intro";
  intro.textContent = t("home.widgets.add.text");
  const list = document.createElement("div");
  list.className = "hw-picker-list";
  backdrop.querySelector(".modal-body").append(intro, list);
  const closeBtn = document.createElement("button");
  closeBtn.type = "button";
  closeBtn.className = "modal-cancel";
  closeBtn.textContent = t("common.close");
  backdrop.querySelector(".modal-foot").appendChild(closeBtn);

  const close = () => {
    document.removeEventListener("keydown", onKey, true);
    backdrop.remove();
  };
  const onKey = (e) => {
    if (e.key !== "Escape") return;
    e.stopPropagation();
    close();
  };
  document.addEventListener("keydown", onKey, true);
  backdrop.addEventListener("mousedown", (e) => {
    if (e.target === backdrop) close();
  });
  onModalDismiss(backdrop, close);

  const present = new Set(homeWidgets.widgets.map((w) => w.type));
  const section = (label) => {
    const h = document.createElement("h3");
    h.className = "hw-picker-section";
    h.textContent = label;
    list.appendChild(h);
  };
  const item = (type) => {
    const def = homeWidgetDef(type);
    if (!def) return;
    const taken = def.single && present.has(type);
    const row = document.createElement("button");
    row.type = "button";
    row.className = "hw-picker-item";
    row.disabled = taken;
    const icon = document.createElement("span");
    icon.className = "hw-picker-icon";
    icon.innerHTML = def.iconSvg;
    const text = document.createElement("span");
    text.className = "hw-picker-text";
    const name = document.createElement("span");
    name.className = "hw-picker-name";
    name.textContent = def.name;
    const desc = document.createElement("span");
    desc.className = "hw-picker-desc";
    desc.textContent = taken ? t("home.widgets.onPage") : [def.description, def.pluginName && t("home.widgets.fromTool", { name: def.pluginName })].filter(Boolean).join(" · ");
    text.append(name, desc);
    row.append(icon, text);
    row.addEventListener("click", () => {
      close();
      addHomeWidget(type);
    });
    list.appendChild(row);
  };
  section(t("home.widgets.core"));
  for (const type of Object.keys(HOME_CORE_WIDGETS)) item(type);
  section(t("home.widgets.tools"));
  if (HOME_PLUGIN_WIDGETS.size === 0) {
    const none = document.createElement("p");
    none.className = "hw-picker-none";
    none.textContent = t("home.widgets.tools.none");
    list.appendChild(none);
  }
  for (const type of HOME_PLUGIN_WIDGETS.keys()) item(type);

  document.body.appendChild(backdrop);
  closeBtn.focus();
}

async function resetHomeLayoutToDefault() {
  const ok = await appConfirm({ title: t("home.edit.reset.title"), text: t("home.edit.reset.text"), okLabel: t("home.edit.reset") });
  if (!ok) return;
  clearTimeout(homeWidgets.saveTimer);
  try {
    await api(`/api/home-layout?client=${encodeURIComponent(homeWidgets.client)}`, { method: "DELETE" });
    homeWidgets.widgets = defaultHomeWidgets();
    renderHomeGrid();
  } catch (err) {
    showToast(err.message, "ko");
  }
}

/* ===========================================================================
   The tiles of the Mosaïque (2026-10-20)

   Each draws itself from what the page holds: /api/overview (polled every 4
   seconds while the page shows, renderHomeTiles), the agents' statuses and
   the bell's waits (refreshHomeTiles at each change), the machine's snapshot
   of every 2 seconds (renderHomeMachine). Two read their own data, on demand:
   the conversations to resume and the journal's alerts of the day.
   =========================================================================== */

const homeTiles = {
  /** The last answer of /api/overview. */
  overview: null,
  conversations: null,
  conversationsAt: 0,
  conversationsLoading: null,
  /** Today's warnings and errors of the journal, newest first. */
  alerts: null,
  alertsDay: "",
  alertsLoading: null,
  /** widget id → its draw() */
  drawers: new Map(),
};

const CONVERSATIONS_TTL_MS = 30_000;

/** A tile of the core that draws from the page's data: render(), update() on
 *  a change of mode, and a draw() the data's arrivals call. */
function liveTile(draw) {
  return (container, ctx) => {
    let current = ctx;
    const redraw = () => draw(container, current);
    homeTiles.drawers.set(ctx.id, redraw);
    redraw();
    return {
      update(next) {
        current = next;
        redraw();
      },
      destroy() {
        homeTiles.drawers.delete(current.id);
      },
    };
  };
}

/** /api/overview answered: every tile draws again. */
function renderHomeTiles(overview) {
  homeTiles.overview = overview;
  refreshHomeTiles();
}

/** What the tiles show changed (a status, a wait, a reply). */
function refreshHomeTiles() {
  if (state.view !== "overview") return;
  for (const draw of homeTiles.drawers.values()) {
    try {
      draw();
    } catch (err) {
      console.error("[home] tile failed:", err);
    }
  }
}

/** The machine's snapshot of every 2 seconds (handleSystemStats, app.js). */
function renderHomeMachine() {
  if (state.view !== "overview") return;
  for (const [id, draw] of homeTiles.drawers) {
    if (homeWidgets.widgets?.find((w) => w.id === id)?.type === "machine") draw();
  }
}

/** A line of the journal as it is written: a warning or an error of today
 *  joins the Journal tile. */
function homeTilesOnJournal(entry) {
  if (!homeTiles.alerts || (entry.level !== "warning" && entry.level !== "error")) return;
  if (localDayKey(new Date(entry.at)) !== homeTiles.alertsDay) return;
  homeTiles.alerts = [entry, ...homeTiles.alerts.filter((e) => e.id !== entry.id)].slice(0, 50);
  refreshHomeTiles();
}

const localDayKey = (date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;

/** "10:41" today, "yesterday" the day before, a date further back. */
function shortWhen(iso) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const today = new Date();
  if (localDayKey(date) === localDayKey(today)) return date.toLocaleTimeString(I18n.locale, { hour: "2-digit", minute: "2-digit" });
  const yesterday = new Date(today);
  yesterday.setDate(today.getDate() - 1);
  if (localDayKey(date) === localDayKey(yesterday)) return t("time.yesterday");
  return date.toLocaleDateString(I18n.locale, { day: "numeric", month: "short" });
}

/** The frame of a tile: its head (object icon, title that opens its page,
 *  what it adds at the right) and its body. */
function tileFrame(container, { object, title, meta = "", open = null, className = "" }) {
  const tile = document.createElement("div");
  tile.className = `ht${className ? ` ${className}` : ""}`;
  const head = document.createElement("div");
  head.className = "ht-head";
  const icon = document.createElement("span");
  icon.className = "ht-icon";
  icon.innerHTML = objectIconSvg(object);
  const label = document.createElement(open ? "button" : "span");
  label.className = "ht-title";
  label.textContent = title;
  if (open) {
    label.type = "button";
    label.title = t("home.tile.open", { name: title });
    label.addEventListener("click", open);
  }
  const side = document.createElement("span");
  side.className = "ht-meta";
  side.textContent = meta;
  head.append(icon, label, side);
  const body = document.createElement("div");
  body.className = "ht-body";
  tile.append(head, body);
  container.replaceChildren(tile);
  return { tile, body };
}

const make = (tag, className, text) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
};

/* ---- The day: the dark tile ---- */

function drawTodayTile(container) {
  const agents = agentsByNeed();
  const working = agents.filter((a) => a.state === "working").length;
  const waiting = agents.filter((a) => a.state === "approval" || a.state === "form").length;
  const failed = agents.filter((a) => a.state === "error").length;
  const unread = state.agents.reduce((sum, agent) => sum + (agent.plugin ? 0 : agent.unreadCount ?? 0), 0);

  const tile = make("div", "ht ht--hero");
  const top = make("div", "ht-hero-top");
  const now = new Date().toLocaleTimeString(I18n.locale, { hour: "2-digit", minute: "2-digit" });
  top.append(make("span", "ht-hero-label", t("home.today.label", { time: now })));
  const all = make("button", "ht-hero-link");
  all.type = "button";
  all.innerHTML = `<span></span>${hubSvg("hwArrow")}`;
  all.firstChild.textContent = t("home.today.all");
  all.addEventListener("click", () => openNotifPanel());
  top.append(all);

  const parts = [];
  if (working) parts.push(tn("home.today.working", working));
  if (waiting) parts.push(tn("home.today.waiting", waiting));
  const title = make("p", "ht-hero-title");
  title.textContent = parts.length === 2 ? t("home.today.both", { working: parts[0], waiting: parts[1] }) : parts.length === 1 ? t("home.today.one", { text: parts[0] }) : t("home.today.calm");

  // Who needs the user, then who works, then who replied: four at most.
  const people = make("div", "ht-people");
  for (const { agent, state: liveState } of agents.filter((a) => a.state !== "idle").slice(0, 4)) {
    const person = make("button", "ht-person");
    person.type = "button";
    person.title = `${agent.name} — ${agentStateLabel(agent, liveState)}`;
    person.append(stateAvatarEl(agent, "md"), make("span", "ht-person-name", agent.name), make("span", "ht-person-sub", agentStateLabel(agent, liveState)));
    person.lastChild.dataset.state = liveState;
    person.addEventListener("click", () => openTab(agent.id, "chat"));
    people.append(person);
  }
  if (!people.childElementCount) people.append(make("p", "ht-hero-note", t("home.today.calmNote")));

  const chips = make("div", "ht-hero-chips");
  const chip = (tone, icon, text, onClick) => {
    const node = make("button", "ht-hero-chip");
    node.type = "button";
    node.dataset.tone = tone;
    node.innerHTML = hubSvg(icon);
    node.append(make("span", "", text));
    node.addEventListener("click", onClick);
    chips.append(node);
  };
  if (failed) chip("bad", "hwFailed", tn("home.today.failed", failed), () => openNotifPanel());
  if (unread) chip("ok", "hwChat", tn("home.today.unread", unread), () => openNotifPanel());
  const tasks = homeTiles.overview?.stats?.tasks;
  if (tasks?.nextAt) chip("info", "hwClock", t("home.today.nextTask", { time: tasks.nextAt }), () => openCronView());
  tile.append(top, title, people, chips);
  container.replaceChildren(tile);
}

/* ---- The agents ---- */

function drawAgentsTile(container) {
  const agents = agentsByNeed();
  const working = agents.filter((a) => a.state === "working").length;
  const meta = [tn("home.agents.count", agents.length), working ? tn("home.agents.working", working) : ""].filter(Boolean).join(" · ");
  const { body } = tileFrame(container, { object: "agents", title: t("home.widget.agents"), meta, open: () => openSidebarPanel("agents") });
  const grid = make("div", "ht-avas");
  for (const { agent, state: liveState } of agents) {
    const cell = make("button", "ht-ava");
    cell.type = "button";
    cell.title = `${agent.name} — ${agentStateLabel(agent, liveState)}`;
    cell.append(stateAvatarEl(agent, "md"), make("span", "ht-ava-name", agent.name));
    cell.addEventListener("click", () => openTab(agent.id, "profile"));
    grid.append(cell);
  }
  body.append(grid);
}

/* ---- The conversations to resume ---- */

function loadHomeConversations() {
  if (homeTiles.conversationsLoading) return;
  homeTiles.conversationsLoading = api("/api/home/conversations?limit=8")
    .then(({ conversations }) => {
      homeTiles.conversations = conversations ?? [];
      homeTiles.conversationsAt = Date.now();
    })
    .catch(() => {
      homeTiles.conversations ??= [];
    })
    .finally(() => {
      homeTiles.conversationsLoading = null;
      refreshHomeTiles();
    });
}

function drawConversationsTile(container) {
  if (Date.now() - homeTiles.conversationsAt > CONVERSATIONS_TTL_MS) loadHomeConversations();
  const { body } = tileFrame(container, { object: "conversations", title: t("home.widget.conversations"), meta: t("home.conversations.meta") });
  const list = make("ul", "ht-rows");
  const known = (homeTiles.conversations ?? []).filter((c) => state.agents.some((a) => a.id === c.agentId));
  for (const conversation of known) {
    const agent = state.agents.find((a) => a.id === conversation.agentId);
    const item = make("li");
    const row = make("button", "ht-row");
    row.type = "button";
    const main = make("span", "ht-row-main");
    const excerpt = conversation.last ? `${conversation.last.role === "user" ? t("home.conversations.you") : agent.name} — ${plainExcerpt(conversation.last.text)}` : agent.name;
    main.append(make("span", "ht-row-title", conversation.title || agent.name), make("span", "ht-row-sub", excerpt));
    const side = make("span", "ht-row-side");
    side.append(make("span", "ht-row-time", shortWhen(conversation.last?.at ?? conversation.updatedAt)));
    const liveState = agentLiveState(agent);
    if (liveState === "working") side.append(thinkingDots());
    else if (liveState === "approval" || liveState === "form") side.append(liveDot("red", agentStateLabel(agent, liveState)));
    row.append(stateAvatarEl(agent, "sm"), main, side);
    row.title = conversation.title;
    row.addEventListener("click", () => openTab(agent.id, "chat", { composeSessionId: conversation.sessionId }));
    item.append(row);
    list.append(item);
  }
  if (!list.childElementCount) list.append(make("li", "ht-empty", homeTiles.conversations ? t("home.conversations.none") : t("common.loading")));
  body.append(list);
}

/* ---- The consumption: today, and the week in bars ---- */

function weekBarsEl(byDay) {
  const days = [];
  for (let i = 6; i >= 0; i--) {
    const date = new Date();
    date.setDate(date.getDate() - i);
    const counters = byDay?.[localDayKey(date)];
    // The billed tokens: the cache's re-reads would flatten every other day.
    days.push({ date, value: counters ? billedTokens(counters) : 0 });
  }
  const max = Math.max(...days.map((d) => d.value), 1);
  const bars = make("div", "ht-bars");
  bars.setAttribute("role", "img");
  bars.setAttribute("aria-label", t("home.usage.week"));
  for (const [i, day] of days.entries()) {
    const bar = make("span", `ht-bar${i === days.length - 1 ? " is-today" : ""}`);
    bar.style.setProperty("--v", `${Math.max(4, (day.value / max) * 100)}%`);
    bar.title = `${day.date.toLocaleDateString(I18n.locale, { weekday: "long", day: "numeric" })} — ${formatTokens(day.value)}`;
    bars.append(bar);
  }
  return bars;
}

function drawUsageTile(container) {
  const usage = homeTiles.overview?.usage;
  const today = usage?.today;
  const total = today ? billedTokens(today) : 0;
  const { body } = tileFrame(container, { object: "usage", title: t("home.widget.usage"), meta: t("home.usage.meta"), open: () => openUsageView() });
  const row = make("div", "ht-split");
  const figure = make("div", "ht-figure");
  figure.append(make("span", "ht-big", usage ? formatTokens(total) : "—"), make("span", "ht-sub", tn("home.usage.today", total)));
  row.append(figure, weekBarsEl(usage?.byDay));
  body.append(row);
}

/* ---- The scheduled tasks ---- */

function drawTasksTile(container) {
  const tasks = homeTiles.overview?.stats?.tasks;
  const { body } = tileFrame(container, { object: "tasks", title: t("home.widget.tasks"), meta: tasks ? tn("home.tasks.total", tasks.total) : "", open: () => openCronView() });
  const row = make("div", "ht-split");
  const figure = make("div", "ht-figure");
  if (tasks && tasks.total === 0) figure.append(make("span", "ht-mid", t("home.tasks.empty")), make("span", "ht-sub", t("home.tasks.noneHint")));
  else figure.append(make("span", "ht-big", tasks ? String(tasks.remaining) : "—"), make("span", "ht-sub", tn("home.tasks.remaining", tasks?.remaining ?? 0)));
  row.append(figure);
  if (tasks?.nextAt) {
    const next = make("div", "ht-next");
    next.append(make("span", "ht-next-at", tasks.nextAt), make("span", "ht-next-name", tasks.nextLabel ?? t("home.tasks.nextFallback")));
    row.append(next);
  }
  body.append(row);
}

/* ---- The machine: three rings ---- */

/** A gauge as a ring, the value in its middle; a button when it opens something. */
function ringGauge({ percent, label, title = "", onClick = null }) {
  const node = make(onClick ? "button" : "div", "ht-ring");
  if (onClick) {
    node.type = "button";
    node.addEventListener("click", onClick);
  }
  if (title) node.title = title;
  const value = Number.isFinite(percent) ? Math.max(0, Math.min(100, percent)) : 0;
  node.dataset.level = sysLevel(value);
  const c = 2 * Math.PI * 26;
  node.innerHTML = `<span class="ht-ring-dial"><svg viewBox="0 0 60 60" aria-hidden="true"><circle class="ht-ring-track" cx="30" cy="30" r="26"/><circle class="ht-ring-fill" cx="30" cy="30" r="26" stroke-dasharray="${((c * value) / 100).toFixed(2)} ${c.toFixed(2)}" transform="rotate(-90 30 30)"/></svg><span class="ht-ring-value"></span></span><span class="ht-ring-label"></span>`;
  node.querySelector(".ht-ring-value").textContent = Number.isFinite(percent) ? `${Math.round(percent)} %` : "—";
  node.querySelector(".ht-ring-label").textContent = label;
  return node;
}

function drawMachineTile(container) {
  const stats = state.systemStats;
  const { body } = tileFrame(container, { object: "machine", title: t("home.widget.machine"), open: () => openSystemView() });
  const rings = make("div", "ht-rings");
  rings.append(
    ringGauge({ percent: stats?.cpu.percent, label: t("system.cpu"), title: t("system.processes.byCpu"), onClick: () => openProcessWindow("cpu") }),
    ringGauge({
      percent: stats?.mem.percent,
      label: t("system.memory"),
      title: stats ? `${formatBytesSys(stats.mem.usedBytes)} / ${formatBytesSys(stats.mem.totalBytes)} — ${t("system.processes.byMem")}` : t("system.processes.byMem"),
      onClick: () => openProcessWindow("mem"),
    }),
    ringGauge({
      percent: stats?.disk.percent,
      label: t("system.disk"),
      title: stats ? `${formatBytesSys(stats.disk.usedBytes)} / ${formatBytesSys(stats.disk.totalBytes)} · ${stats.disk.path}` : "",
      onClick: () => openSystemInfoWindow("disks"),
    }),
  );
  body.append(rings);
  if (stats) {
    const server = stats.allkin?.server ?? null;
    const running = (stats.allkin?.agents ?? []).filter((agent) => agent.pid !== null).length;
    const parts = [];
    if (server?.etimeSeconds != null) parts.push(t("home.server.uptime", { value: formatDurationSys(server.etimeSeconds) }));
    parts.push(tn("home.agentProcesses", running));
    body.append(make("p", "ht-caption", parts.join(" · ")));
  }
}

/* ---- The backup ---- */

function drawBackupTile(container) {
  const backup = homeTiles.overview?.backup;
  const { body } = tileFrame(container, { object: "backup", title: t("home.widget.backup"), open: () => void openBackupModal() });
  const row = make("div", "ht-split");
  const figure = make("div", "ht-figure");
  const last = backup?.last ?? null;
  const auto = backup?.auto ?? {};
  const autoOn = Boolean(auto.frequency && auto.frequency !== "off");
  // Called out when it asks for attention: never made, older than a month,
  // or older than a week with no automatic backup.
  const age = last ? Date.now() - Date.parse(last.at) : Infinity;
  const DAY = 86_400_000;
  const alert = Boolean(backup) && (age > 30 * DAY || (!autoOn && age > 7 * DAY));
  figure.append(
    make("span", `ht-mid${alert ? " is-alert" : ""}`, backup ? (last ? formatRelativeTime(last.at) : t("home.backup.never")) : "—"),
    make(
      "span",
      "ht-sub",
      backup ? [last ? formatBytesSys(last.bytes) : t("home.backup.neverHint"), t(autoOn ? `backup.auto.frequency.${auto.frequency}` : "home.backup.autoOff")].join(" · ") : "",
    ),
  );
  const mark = make("span", `ht-mark${alert ? " is-alert" : ""}`);
  mark.innerHTML = hubSvg(alert ? "hwWarning" : "hwDone");
  row.append(figure, mark);
  body.append(row);
}

/* ---- The journal: today's alerts ---- */

function loadHomeAlerts() {
  if (homeTiles.alertsLoading) return;
  const midnight = new Date();
  midnight.setHours(0, 0, 0, 0);
  const day = localDayKey(midnight);
  homeTiles.alertsLoading = api(`/api/journal?level=warning,error&from=${encodeURIComponent(midnight.toISOString())}&limit=50`)
    .then(({ entries }) => {
      homeTiles.alerts = entries ?? [];
      homeTiles.alertsDay = day;
    })
    .catch(() => {
      homeTiles.alerts ??= [];
    })
    .finally(() => {
      homeTiles.alertsLoading = null;
      refreshHomeTiles();
    });
}

function drawJournalTile(container) {
  if (!homeTiles.alerts || homeTiles.alertsDay !== localDayKey(new Date())) loadHomeAlerts();
  const alerts = homeTiles.alerts ?? [];
  const { body } = tileFrame(container, { object: "journal", title: t("home.widget.journal"), meta: t("home.journal.meta"), open: () => openJournalView() });
  const figure = make("div", "ht-figure");
  const count = make("span", `ht-mid${alerts.length ? " is-warn" : ""}`, homeTiles.alerts ? (alerts.length ? tn("home.journal.alerts", alerts.length) : t("home.journal.none")) : "—");
  figure.append(count);
  const latest = alerts[0];
  if (latest) {
    const time = new Date(latest.at).toLocaleTimeString(I18n.locale, { hour: "2-digit", minute: "2-digit" });
    figure.append(make("span", "ht-sub", `${time} · ${journalSentence(latest) ?? latest.type}`));
  } else if (homeTiles.alerts) figure.append(make("span", "ht-sub", t("home.journal.noneHint")));
  body.append(figure);
}

/* ---- The note: a text of one's own, in markdown ---- */

function renderNoteWidget(container, ctx) {
  const draw = (c) => {
    container.replaceChildren();
    if (c.editing) {
      const area = document.createElement("textarea");
      area.className = "hw-note-input";
      area.value = c.options.text ?? "";
      area.placeholder = t("home.widget.note.placeholder");
      area.setAttribute("aria-label", t("home.widget.note"));
      area.maxLength = 8000;
      area.addEventListener("input", () => c.setOptions({ text: area.value }));
      container.appendChild(area);
      return;
    }
    const text = (c.options.text ?? "").trim();
    const body = document.createElement("div");
    body.className = "hw-note md-body";
    if (text) body.innerHTML = window.renderMarkdown ? window.renderMarkdown(text) : escapeHtml(text);
    else {
      body.classList.add("is-empty");
      body.textContent = t("home.widget.note.empty");
    }
    container.appendChild(body);
  };
  draw(ctx);
  return { update: draw };
}

/* ---- The heads of the core's own widgets ---- */

// The shortcuts and the notifications are written in index.html: their heads
// take the icons of the tiles there, once.
for (const holder of el("overview-view").querySelectorAll("[data-object-icon]")) holder.innerHTML = objectIconSvg(holder.dataset.objectIcon);
for (const holder of el("overview-view").querySelectorAll("[data-hub-icon]")) holder.innerHTML = hubSvg(holder.dataset.hubIcon);

/* ---- The buttons of the page bar ---- */

el("home-edit-btn").addEventListener("click", startHomeEditing);
el("home-done-btn").addEventListener("click", stopHomeEditing);
el("home-add-widget-btn").addEventListener("click", openHomeWidgetPicker);
el("home-reset-btn").addEventListener("click", () => void resetHomeLayoutToDefault());
