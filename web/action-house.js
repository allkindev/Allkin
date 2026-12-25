/* The page of an action, "In the house" (2026-12-23): the fourth way of the
   "when" hole — a device of a Home Assistant installation does something.

   The panel lists the devices of the installation, read now through the
   Home Assistant service of Allkin (GET /api/services/:id/house): found by
   name or by room, each with its state as Home Assistant words it. The one
   chosen unfolds what it must do — take a state, keep it for a while, cross
   a value, change. Nothing is typed but a number: no entity id, no state's
   code, no name of an agent.

   The server watches the device only while an action waits on it
   (src/ha-watch.ts), and the action starts through the one runner, like any
   action on an event.

   Loaded after app.js (its helpers) and action-events.js, before
   action-page.js, which calls what is here. */

/* Phosphor glyphs, light (MIT, web/PHOSPHOR-LICENSE.txt): a kind of device each. */
const HOUSE_GLYPHS = {
  "door-open": "M232,218H206V40a14,14,0,0,0-14-14H64A14,14,0,0,0,50,40V218H24a6,6,0,0,0,0,12H232a6,6,0,0,0,0-12ZM194,40V218H174V38h18A2,2,0,0,1,194,40ZM62,40a2,2,0,0,1,2-2h98V218H62Zm80,92a10,10,0,1,1-10-10A10,10,0,0,1,142,132Z",
  "thermometer-simple": "M134,154.6V88a6,6,0,0,0-12,0v66.6a30,30,0,1,0,12,0ZM128,202a18,18,0,1,1,18-18A18,18,0,0,1,128,202Zm38-67V48a38,38,0,0,0-76,0v87a62,62,0,1,0,76,0Zm-38,99a50,50,0,0,1-28.57-91A6,6,0,0,0,102,138V48a26,26,0,0,1,52,0v90a6,6,0,0,0,2.57,4.92A50,50,0,0,1,128,234Z",
  "lightbulb": "M174,232a6,6,0,0,1-6,6H88a6,6,0,0,1,0-12h80A6,6,0,0,1,174,232Zm40-128a85.56,85.56,0,0,1-32.88,67.64A18.23,18.23,0,0,0,174,186v6a14,14,0,0,1-14,14H96a14,14,0,0,1-14-14v-6a18,18,0,0,0-7-14.23h0a85.59,85.59,0,0,1-33-67.24C41.74,57.91,79.39,19.12,125.93,18A86,86,0,0,1,214,104Zm-12,0a74,74,0,0,0-75.79-74C86.17,31,53.78,64.34,54,104.42a73.67,73.67,0,0,0,28.4,57.87A29.92,29.92,0,0,1,94,186v6a2,2,0,0,0,2,2h64a2,2,0,0,0,2-2v-6a30.18,30.18,0,0,1,11.7-23.78A73.59,73.59,0,0,0,202,104Zm-20.08-9A55.58,55.58,0,0,0,137,50.08a6,6,0,1,0-2,11.84C152.38,64.84,167.13,79.6,170.08,97a6,6,0,0,0,5.91,5,6.87,6.87,0,0,0,1-.08A6,6,0,0,0,181.92,95Z",
  "person-simple-walk": "M152,78a30,30,0,1,0-30-30A30,30,0,0,0,152,78Zm0-48a18,18,0,1,1-18,18A18,18,0,0,1,152,30Zm62,114a6,6,0,0,1-6,6c-34.48,0-51.06-16.75-65.7-31.52-3.47-3.51-6.75-6.82-10.15-9.78L117,143.61l38.52,27.51A6,6,0,0,1,158,176v56a6,6,0,0,1-12,0V179.09l-33.92-24.23L77.5,234.39a6,6,0,0,1-11-4.78l55-126.61c-10.18-2.75-23.07,0-38.51,8.29a165.76,165.76,0,0,0-30.92,22,6,6,0,0,1-8.22-8.74,175.4,175.4,0,0,1,33.27-23.77c25.93-14,47.64-14.39,62.77-1.26,3.77,3.27,7.4,6.93,10.9,10.47,13.62,13.75,27.69,28,57.17,28A6,6,0,0,1,214,144Z",
  "lock-key": "M208,82H174V56a46,46,0,0,0-92,0V82H48A14,14,0,0,0,34,96V208a14,14,0,0,0,14,14H208a14,14,0,0,0,14-14V96A14,14,0,0,0,208,82ZM94,56a34,34,0,0,1,68,0V82H94ZM210,208a2,2,0,0,1-2,2H48a2,2,0,0,1-2-2V96a2,2,0,0,1,2-2H208a2,2,0,0,1,2,2Zm-82-94a26,26,0,0,0-6,51.29V184a6,6,0,0,0,12,0V165.29A26,26,0,0,0,128,114Zm0,40a14,14,0,1,1,14-14A14,14,0,0,1,128,154Z",
  "drop": "M172.53,49.06a252.86,252.86,0,0,0-41.09-38,6,6,0,0,0-6.88,0,252.86,252.86,0,0,0-41.09,38C56.34,80.26,42,113.09,42,144a86,86,0,0,0,172,0C214,113.09,199.66,80.26,172.53,49.06ZM128,218a74.09,74.09,0,0,1-74-74c0-59.62,59-108.93,74-120.51C143,35.07,202,84.38,202,144A74.09,74.09,0,0,1,128,218Zm53.92-65A55.58,55.58,0,0,1,137,197.92a7,7,0,0,1-1,.08,6,6,0,0,1-1-11.92c17.38-2.92,32.13-17.68,35.08-35.08a6,6,0,1,1,11.84,2Z",
  "garage": "M240,194H230V98.67A14,14,0,0,0,223.77,87l-88-58.66a14,14,0,0,0-15.54,0L32.23,87A14,14,0,0,0,26,98.67V194H16a6,6,0,0,0,0,12H240a6,6,0,0,0,0-12ZM38,98.67A2,2,0,0,1,38.89,97l88-58.67a2,2,0,0,1,2.22,0l88,58.67a2,2,0,0,1,.89,1.66V194H190V136a6,6,0,0,0-6-6H72a6,6,0,0,0-6,6v58H38ZM178,142v20H134V142Zm-56,20H78V142h44ZM78,174h44v20H78Zm56,0h44v20H134Z",
  "hand-tap": "M58,76a58,58,0,0,1,116,0,6,6,0,0,1-12,0,46,46,0,0,0-92,0,6,6,0,0,1-12,0Zm138,46a25.87,25.87,0,0,0-14.59,4.49A26,26,0,0,0,142,110.1V76a26,26,0,0,0-52,0v87l-7.53-12.1a26,26,0,0,0-45,26.13l29.32,50A6,6,0,0,0,77.16,221L47.87,171a14,14,0,0,1,24.25-14,1,1,0,0,0,.1.17l18.68,30A6,6,0,0,0,102,184V76a14,14,0,0,1,28,0v68a6,6,0,0,0,12,0V132a14,14,0,0,1,28,0v20a6,6,0,0,0,12,0v-4a14,14,0,0,1,28,0v36c0,22.13-7.3,37.18-7.37,37.32a6,6,0,0,0,2.69,8A5.83,5.83,0,0,0,208,230a6,6,0,0,0,5.38-3.32c.35-.7,8.63-17.55,8.63-42.68V148A26,26,0,0,0,196,122Z",
  "plug": "M236.24,67.76a6,6,0,0,0-8.48,0L192,103.51,152.49,64l35.75-35.76a6,6,0,0,0-8.48-8.48L144,55.51,116.24,27.76a6,6,0,1,0-8.48,8.48L115.51,44,61.13,98.38a38,38,0,0,0,0,53.75l17.13,17.12-50.5,50.51a6,6,0,1,0,8.48,8.48l50.51-50.5,17.13,17.13a38,38,0,0,0,53.74,0L212,140.49l7.76,7.75a6,6,0,0,0,8.48-8.48L200.49,112l35.75-35.76A6,6,0,0,0,236.24,67.76ZM149.13,186.38a26,26,0,0,1-36.77,0L69.62,143.64a26,26,0,0,1,0-36.77L124,52.49,203.51,132Z",
  "fan": "M231.06,135.52a58,58,0,0,0-88-33.42c-.69-.41-1.41-.8-2.14-1.15l16.86-67.32a6,6,0,0,0-2.58-6.51A58,58,0,1,0,98,127.86V128c0,.77,0,1.54.1,2.3L31.37,149.36A6,6,0,0,0,27,154.85,58,58,0,1,0,142.88,154c.7-.4,1.39-.83,2.06-1.29L194.81,201a6,6,0,0,0,6.94,1,58,58,0,0,0,29.31-66.51ZM110,128a18,18,0,1,1,18,18A18,18,0,0,1,110,128ZM78,76a46,46,0,0,1,67.08-40.9L129.32,98q-.66,0-1.32,0a30,30,0,0,0-27.33,17.66A45.84,45.84,0,0,1,78,76Zm30,121.3a46,46,0,0,1-69-37.64l62.39-17.82A30,30,0,0,0,128,158a29.29,29.29,0,0,0,3-.15A45.85,45.85,0,0,1,108,197.3Zm106.9-23.76a45.91,45.91,0,0,1-15,15.7l-46.63-45.12a29.91,29.91,0,0,0-.93-33.62,46,46,0,0,1,62.52,63Z",
  "battery-medium": "M200,58H32A22,22,0,0,0,10,80v96a22,22,0,0,0,22,22H200a22,22,0,0,0,22-22V80A22,22,0,0,0,200,58Zm10,118a10,10,0,0,1-10,10H32a10,10,0,0,1-10-10V80A10,10,0,0,1,32,70H200a10,10,0,0,1,10,10ZM102,96v64a6,6,0,0,1-12,0V96a6,6,0,0,1,12,0ZM62,96v64a6,6,0,0,1-12,0V96a6,6,0,0,1,12,0Zm192,0v64a6,6,0,0,1-12,0V96a6,6,0,0,1,12,0Z",
  "wind": "M182,184a30,30,0,0,1-30,30c-12.9,0-25.36-8.38-29.63-19.92a6,6,0,0,1,11.26-4.16C136.13,196.69,144.2,202,152,202a18,18,0,0,0,0-36H40a6,6,0,0,1,0-12H152A30,30,0,0,1,182,184ZM150,72a30,30,0,0,0-30-30c-12.9,0-25.36,8.38-29.63,19.92a6,6,0,1,0,11.26,4.16C104.13,59.31,112.2,54,120,54a18,18,0,0,1,0,36H24a6,6,0,0,0,0,12h96A30,30,0,0,0,150,72Zm58,2c-12.9,0-25.36,8.38-29.63,19.92a6,6,0,1,0,11.26,4.16C192.13,91.31,200.2,86,208,86a18,18,0,0,1,0,36H32a6,6,0,0,0,0,12H208a30,30,0,0,0,0-60Z",
  "television-simple": "M216,66H142.48l37.76-37.76a6,6,0,0,0-8.48-8.48L128,63.51,84.24,19.76a6,6,0,1,0-8.48,8.48L113.52,66H40A14,14,0,0,0,26,80V200a14,14,0,0,0,14,14H216a14,14,0,0,0,14-14V80A14,14,0,0,0,216,66Zm2,134a2,2,0,0,1-2,2H40a2,2,0,0,1-2-2V80a2,2,0,0,1,2-2H216a2,2,0,0,1,2,2Z",
  "video-camera": "M250.83,74.71a6,6,0,0,0-6.16.3L206,100.79V72a14,14,0,0,0-14-14H32A14,14,0,0,0,18,72V184a14,14,0,0,0,14,14H192a14,14,0,0,0,14-14V155.21L244.67,181a6,6,0,0,0,9.33-5V80A6,6,0,0,0,250.83,74.71ZM194,184a2,2,0,0,1-2,2H32a2,2,0,0,1-2-2V72a2,2,0,0,1,2-2H192a2,2,0,0,1,2,2Zm48-19.21-36-24V115.21l36-24Z",
  "user": "M229.19,213c-15.81-27.32-40.63-46.49-69.47-54.62a70,70,0,1,0-63.44,0C67.44,166.5,42.62,185.67,26.81,213a6,6,0,1,0,10.38,6C56.4,185.81,90.34,166,128,166s71.6,19.81,90.81,53a6,6,0,1,0,10.38-6ZM70,96a58,58,0,1,1,58,58A58.07,58.07,0,0,1,70,96Z",
  "cloud-sun": "M164,74a74.15,74.15,0,0,0-21.18,3.09,54.08,54.08,0,0,0-11.14-13.61l10.52-15a6,6,0,1,0-9.83-6.89l-10.52,15A53.9,53.9,0,0,0,96,50c-1.15,0-2.28,0-3.41.12L89.4,32.05a6,6,0,1,0-11.81,2.09L80.77,52.2A54,54,0,0,0,55.52,68.32L40.47,57.78a6,6,0,0,0-6.89,9.83l15,10.52A53.7,53.7,0,0,0,42,104c0,1.13,0,2.26.12,3.39l-18.07,3.18a6,6,0,0,0,1,11.91,6.38,6.38,0,0,0,1.05-.09L44.2,119.2a53.51,53.51,0,0,0,7.08,15A50,50,0,0,0,84,222h80a74,74,0,0,0,0-148ZM54,104a42,42,0,0,1,77.48-22.49A74.29,74.29,0,0,0,94.2,123,50.36,50.36,0,0,0,84,122a49.65,49.65,0,0,0-22.79,5.52A42,42,0,0,1,54,104ZM164,210H84a38,38,0,1,1,7.08-75.34,75.84,75.84,0,0,0-1.07,9,6,6,0,0,0,12,.7,61.54,61.54,0,0,1,2-12.24c0-.15.08-.29.11-.43A62.06,62.06,0,1,1,164,210Z",
  "gauge": "M205.65,74.08A109.26,109.26,0,0,0,128,42h-.39C67.17,42.21,18,92.06,18,153.13V176a14,14,0,0,0,14,14H224a14,14,0,0,0,14-14V152A109.3,109.3,0,0,0,205.65,74.08ZM226,176a2,2,0,0,1-2,2H115.78l57.07-78.47a6,6,0,0,0-9.7-7.06L100.94,178H32a2,2,0,0,1-2-2V153.13A102.36,102.36,0,0,1,30.62,142H56a6,6,0,0,0,0-12H32.71C42.6,88.4,78.53,56.86,122,54.19V80a6,6,0,0,0,12,0V54.19A98.05,98.05,0,0,1,223.53,130H200a6,6,0,0,0,0,12h25.5c.33,3.3.5,6.64.5,10Z",
  "toggle-left": "M176,58H80a70,70,0,0,0,0,140h96a70,70,0,0,0,0-140Zm0,128H80A58,58,0,0,1,80,70h96a58,58,0,0,1,0,116ZM80,90a38,38,0,1,0,38,38A38,38,0,0,0,80,90Zm0,64a26,26,0,1,1,26-26A26,26,0,0,1,80,154Z",
  "speaker-high": "M154.64,26.61a6,6,0,0,0-6.32.65L77.94,82H32A14,14,0,0,0,18,96v64a14,14,0,0,0,14,14H77.94l70.38,54.74A6,6,0,0,0,158,224V32A6,6,0,0,0,154.64,26.61ZM30,160V96a2,2,0,0,1,2-2H74v68H32A2,2,0,0,1,30,160Zm116,51.73L86,165.07V90.93l60-46.66Zm50.53-108.85a38,38,0,0,1,0,50.24,6,6,0,1,1-9-7.94,26,26,0,0,0,0-34.37,6,6,0,0,1,9-7.93ZM246,128a77.86,77.86,0,0,1-19.86,52,6,6,0,1,1-8.94-8,66,66,0,0,0,0-88,6,6,0,1,1,8.94-8A77.86,77.86,0,0,1,246,128Z",
  "sun": "M122,40V16a6,6,0,0,1,12,0V40a6,6,0,0,1-12,0Zm68,88a62,62,0,1,1-62-62A62.07,62.07,0,0,1,190,128Zm-12,0a50,50,0,1,0-50,50A50.06,50.06,0,0,0,178,128ZM59.76,68.24a6,6,0,1,0,8.48-8.48l-16-16a6,6,0,0,0-8.48,8.48Zm0,119.52-16,16a6,6,0,1,0,8.48,8.48l16-16a6,6,0,1,0-8.48-8.48ZM192,70a6,6,0,0,0,4.24-1.76l16-16a6,6,0,0,0-8.48-8.48l-16,16A6,6,0,0,0,192,70Zm4.24,117.76a6,6,0,0,0-8.48,8.48l16,16a6,6,0,0,0,8.48-8.48ZM46,128a6,6,0,0,0-6-6H16a6,6,0,0,0,0,12H40A6,6,0,0,0,46,128Zm82,82a6,6,0,0,0-6,6v24a6,6,0,0,0,12,0V216A6,6,0,0,0,128,210Zm112-88H216a6,6,0,0,0,0,12h24a6,6,0,0,0,0-12Z",
  "fire": "M181.92,153A55.58,55.58,0,0,1,137,197.92a7,7,0,0,1-1,.08,6,6,0,0,1-1-11.92c17.38-2.92,32.13-17.68,35.08-35.08a6,6,0,1,1,11.84,2ZM214,144a86,86,0,0,1-172,0c0-27.47,10.85-55.61,32.25-83.64a6,6,0,0,1,9-.67l26.34,25.56,23.09-63.31a6,6,0,0,1,9.47-2.56C163.72,37.33,214,85.4,214,144Zm-12,0c0-48.4-38.65-89.84-61.07-109.8L117.64,98.06a6,6,0,0,1-9.82,2.25l-28-27.22C62.67,97.13,54,121,54,144a74,74,0,0,0,148,0Z",
  "lightning": "M213.84,118.63a6,6,0,0,0-3.73-4.25L150.88,92.17l15-75a6,6,0,0,0-10.27-5.27l-112,120a6,6,0,0,0,2.28,9.71l59.23,22.21-15,75a6,6,0,0,0,3.14,6.52A6.07,6.07,0,0,0,96,246a6,6,0,0,0,4.39-1.91l112-120A6,6,0,0,0,213.84,118.63ZM106,220.46l11.85-59.28a6,6,0,0,0-3.77-6.8l-55.6-20.85,91.46-98L138.12,94.82a6,6,0,0,0,3.77,6.8l55.6,20.85Z",
  "bell-ringing": "M223.05,69.33A6,6,0,0,1,215,66.76,96,96,0,0,0,180.8,29.08a6,6,0,0,1,6.4-10.15,109.26,109.26,0,0,1,38.41,42.31A6,6,0,0,1,223.05,69.33ZM41,66.76A96,96,0,0,1,75.2,29.08a6,6,0,0,0-6.4-10.15A109.26,109.26,0,0,0,30.39,61.24,6,6,0,1,0,41,66.76Zm179,110.18A14,14,0,0,1,208,198h-42.5a38,38,0,0,1-75,0H48a14,14,0,0,1-12.06-21.06C45.13,161.09,50,138.63,50,112a78,78,0,0,1,156,0C206,139,210.74,160.86,220.08,176.94ZM153.29,198H102.71a26,26,0,0,0,50.58,0Zm56.42-15C199.29,165,194,141.15,194,112a66,66,0,0,0-132,0c0,29.16-5.29,53-15.71,71a2,2,0,0,0,0,2,1.9,1.9,0,0,0,1.7,1H208a1.9,1.9,0,0,0,1.7-1A2,2,0,0,0,209.71,183Z",
  "robot": "M200,50H134V16a6,6,0,0,0-12,0V50H56A30,30,0,0,0,26,80V192a30,30,0,0,0,30,30H200a30,30,0,0,0,30-30V80A30,30,0,0,0,200,50Zm18,142a18,18,0,0,1-18,18H56a18,18,0,0,1-18-18V80A18,18,0,0,1,56,62H200a18,18,0,0,1,18,18ZM74,108a10,10,0,1,1,10,10A10,10,0,0,1,74,108Zm88,0a10,10,0,1,1,10,10A10,10,0,0,1,162,108Zm2,30H92a26,26,0,0,0,0,52h72a26,26,0,0,0,0-52Zm-22,12v28H114V150ZM78,164a14,14,0,0,1,14-14h10v28H92A14,14,0,0,1,78,164Zm86,14H154V150h10a14,14,0,0,1,0,28Z",
  "rows": "M208,138H48a14,14,0,0,0-14,14v40a14,14,0,0,0,14,14H208a14,14,0,0,0,14-14V152A14,14,0,0,0,208,138Zm2,54a2,2,0,0,1-2,2H48a2,2,0,0,1-2-2V152a2,2,0,0,1,2-2H208a2,2,0,0,1,2,2ZM208,50H48A14,14,0,0,0,34,64v40a14,14,0,0,0,14,14H208a14,14,0,0,0,14-14V64A14,14,0,0,0,208,50Zm2,54a2,2,0,0,1-2,2H48a2,2,0,0,1-2-2V64a2,2,0,0,1,2-2H208a2,2,0,0,1,2,2Z",
  "square-split-horizontal": "M200,42H56A14,14,0,0,0,42,56V200a14,14,0,0,0,14,14H200a14,14,0,0,0,14-14V56A14,14,0,0,0,200,42ZM54,200V56a2,2,0,0,1,2-2h66V202H56A2,2,0,0,1,54,200Zm148,0a2,2,0,0,1-2,2H134V54h66a2,2,0,0,1,2,2Z",
  "calendar-blank": "M208,34H182V24a6,6,0,0,0-12,0V34H86V24a6,6,0,0,0-12,0V34H48A14,14,0,0,0,34,48V208a14,14,0,0,0,14,14H208a14,14,0,0,0,14-14V48A14,14,0,0,0,208,34ZM48,46H74V56a6,6,0,0,0,12,0V46h84V56a6,6,0,0,0,12,0V46h26a2,2,0,0,1,2,2V82H46V48A2,2,0,0,1,48,46ZM208,210H48a2,2,0,0,1-2-2V94H210V208A2,2,0,0,1,208,210Z",
  "timer": "M128,42a94,94,0,1,0,94,94A94.11,94.11,0,0,0,128,42Zm0,176a82,82,0,1,1,82-82A82.1,82.1,0,0,1,128,218ZM172.24,91.76a6,6,0,0,1,0,8.48l-40,40a6,6,0,1,1-8.48-8.48l40-40A6,6,0,0,1,172.24,91.76ZM98,16a6,6,0,0,1,6-6h48a6,6,0,0,1,0,12H104A6,6,0,0,1,98,16Z",
  "house-line": "M240,210H222V131.17l5.76,5.76a6,6,0,0,0,8.48-8.49L137.9,30.09a14,14,0,0,0-19.8,0L19.76,128.44a6,6,0,0,0,8.48,8.49L34,131.17V210H16a6,6,0,0,0,0,12H240a6,6,0,0,0,0-12ZM46,119.17l80.58-80.59a2,2,0,0,1,2.84,0L210,119.17V210H158V152a6,6,0,0,0-6-6H104a6,6,0,0,0-6,6v58H46ZM146,210H110V158h36Z",
};

/* Home Assistant's own logo — its paths and colours untouched. */
const HOUSE_LOGO = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="-12 -12 264 264" fill="none" aria-hidden="true"><path d="M240 224.762C240 233.012 233.25 239.762 225 239.762H15C6.75 239.762 0 233.012 0 224.762V134.762C0 126.512 4.77 114.993 10.61 109.153L109.39 10.3725C115.22 4.5425 124.77 4.5425 130.6 10.3725L229.39 109.162C235.22 114.992 240 126.522 240 134.772V224.772V224.762Z" fill="#F2F4F9"/><path d="M229.39 109.153L130.61 10.3725C124.78 4.5425 115.23 4.5425 109.4 10.3725L10.61 109.153C4.78 114.983 0 126.512 0 134.762V224.762C0 233.012 6.75 239.762 15 239.762H107.27L66.64 199.132C64.55 199.852 62.32 200.262 60 200.262C48.7 200.262 39.5 191.062 39.5 179.762C39.5 168.462 48.7 159.262 60 159.262C71.3 159.262 80.5 168.462 80.5 179.762C80.5 182.092 80.09 184.322 79.37 186.412L111 218.042V102.162C104.2 98.8225 99.5 91.8425 99.5 83.7725C99.5 72.4725 108.7 63.2725 120 63.2725C131.3 63.2725 140.5 72.4725 140.5 83.7725C140.5 91.8425 135.8 98.8225 129 102.162V183.432L160.46 151.972C159.84 150.012 159.5 147.932 159.5 145.772C159.5 134.472 168.7 125.272 180 125.272C191.3 125.272 200.5 134.472 200.5 145.772C200.5 157.072 191.3 166.272 180 166.272C177.5 166.272 175.12 165.802 172.91 164.982L129 208.892V239.772H225C233.25 239.772 240 233.022 240 224.772V134.772C240 126.522 235.23 115.002 229.39 109.162V109.153Z" fill="#18BCF2"/></svg>`;
const houseLogo = (cls = "") => `<span class="act-ev-ico act-house-logo${cls ? ` ${cls}` : ""}">${HOUSE_LOGO}</span>`;

/* The glyph of a device: by what it measures or is, then by its kind. */
const HOUSE_CLASS_GLYPH = {
  door: "door-open", garage_door: "garage", garage: "garage", window: "square-split-horizontal", opening: "door-open",
  motion: "person-simple-walk", occupancy: "person-simple-walk", presence: "person-simple-walk",
  moisture: "drop", humidity: "drop", water: "drop", smoke: "fire", gas: "fire", heat: "fire", carbon_monoxide: "fire",
  temperature: "thermometer-simple", battery: "battery-medium", power: "lightning", energy: "lightning", voltage: "lightning", current: "lightning",
  illuminance: "sun", light: "sun", lock: "lock-key", plug: "plug", outlet: "plug", sound: "speaker-high", wind_speed: "wind",
};
const HOUSE_DOMAIN_GLYPH = {
  light: "lightbulb", switch: "toggle-left", input_boolean: "toggle-left", lock: "lock-key", cover: "rows", climate: "thermometer-simple",
  water_heater: "thermometer-simple", fan: "fan", media_player: "television-simple", camera: "video-camera", person: "user", device_tracker: "user",
  weather: "cloud-sun", sun: "sun", button: "hand-tap", input_button: "hand-tap", event: "hand-tap", vacuum: "robot",
  alarm_control_panel: "bell-ringing", timer: "timer", calendar: "calendar-blank", sensor: "gauge", number: "gauge", input_number: "gauge",
};
/* The states shown stronger: the device is "doing" something. */
const HOUSE_LIT = new Set(["on", "open", "opening", "unlocked", "playing", "home", "heat", "cool", "cleaning", "triggered"]);
/* How long a state must be kept before the action starts, in minutes. */
const HOUSE_FOR = [0, 1, 5, 15, 30, 60];
const HOUSE_ROWS_MAX = 60;

function houseGlyph(name, cls = "") {
  const d = HOUSE_GLYPHS[name] ?? HOUSE_GLYPHS["house-line"];
  return `<svg class="act-glyph${cls ? ` ${cls}` : ""}" viewBox="0 0 24 24" fill="none" aria-hidden="true"><g transform="scale(0.09375)" fill="currentColor" stroke="none"><path d="${d}"/></g></svg>`;
}

/** A device's tile: its glyph in the hue of the house's family. */
function houseTile(entity) {
  const [light, mid, deep] = OBJECT_FAMILIES.orange;
  const glyph = HOUSE_CLASS_GLYPH[entity?.deviceClass] ?? HOUSE_DOMAIN_GLYPH[entity?.domain] ?? "house-line";
  return `<span class="act-ev-ico" style="--fam-light:${light};--fam-mid:${mid};--fam-deep:${deep}">${houseGlyph(glyph)}</span>`;
}

const housePlain = (text) => String(text ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
const houseNumber = (value) => {
  const n = Number(value);
  return Number.isFinite(n) ? n.toLocaleString(I18n.locale, { maximumFractionDigits: 2 }) : String(value ?? "");
};
const houseDuration = (minutes) => (minutes < 60 ? tn("cron.form.minutes", minutes) : tn("cron.form.hours", minutes / 60));

/** A device's state as the row shows it. */
function houseStateShown(entity) {
  if (entity.numeric && entity.state !== "" && Number.isFinite(Number(entity.state))) return `${houseNumber(entity.state)}${entity.unit ? ` ${entity.unit}` : ""}`;
  // A date (a button, an event) says nothing at a glance.
  if (/^\d{4}-\d\d-\d\dT/.test(entity.state)) return "";
  // Two states Home Assistant's own pages word themselves: no translation comes for them.
  if (entity.state === "unavailable" || entity.state === "unknown") return t(`actions.page.ha.state.${entity.state}`);
  return entity.stateName || entity.state;
}

/** What the draft holds of the house: the device watched, and the panel's own state. */
function actionHouseDraft(job) {
  return {
    ha: job?.trigger === "ha" && job.ha ? { ...job.ha } : null,
    house: { services: null, serviceId: job?.ha?.serviceId ?? "", data: null, loading: false, error: "", query: "", area: "" },
  };
}

/** The device is chosen, and what it must do is whole. */
function actionHouseReady(ha) {
  if (!ha?.serviceId || !ha.entity) return false;
  if (ha.mode === "to") return Boolean(ha.state);
  if (ha.mode === "above" || ha.mode === "below") return ha.value !== "" && ha.value !== null && ha.value !== undefined && Number.isFinite(Number(String(ha.value).replace(",", ".")));
  return ha.mode === "any";
}

/** What the device must do, said inside the sentence: « Quand … ». */
function actionHouseSaid(ha) {
  const name = ha.name || ha.entity;
  if (ha.mode === "any") return t("actions.page.ha.said.any", { name });
  if (ha.mode === "above" || ha.mode === "below") return t(`actions.page.ha.said.${ha.mode}`, { name, value: `${houseNumber(String(ha.value).replace(",", "."))}${ha.unit ? ` ${ha.unit}` : ""}` });
  const state = ha.stateName || ha.state;
  return ha.forMinutes ? t("actions.page.ha.said.for", { name, state, duration: houseDuration(ha.forMinutes) }) : t("actions.page.ha.said.to", { name, state });
}

/** The services that are a Home Assistant installation, then the devices of the one shown. */
async function loadActionHouse(d, { again = false } = {}) {
  const h = d.house;
  if (h.loading) return;
  const shown = () => actionPage.draft === d && ((d.open === "when" && d.view === "ha") || !d.open);
  h.loading = true;
  h.error = "";
  if (shown() && d.open) renderActionPage();
  try {
    if (!h.services || again) {
      const { services } = await api("/api/services");
      h.services = (services ?? []).filter((service) => service.homeAssistant).sort((a, b) => byText(a.label, b.label));
    }
    if (!h.services.some((service) => service.id === h.serviceId)) h.serviceId = h.services[0]?.id ?? "";
    if (h.serviceId && (!h.data || h.data.serviceId !== h.serviceId || again)) {
      h.data = null;
      h.data = { ...(await api(`/api/services/${encodeURIComponent(h.serviceId)}/house`)), serviceId: h.serviceId };
    }
  } catch (err) {
    h.error = err.code || "failed";
  } finally {
    h.loading = false;
    if (shown()) renderActionPage({ focus: d.open && !window.matchMedia("(pointer: coarse)").matches ? '[data-field="houseQuery"]' : "" });
  }
}

/** The devices a search and a room keep, the one chosen first. */
function houseFound(d) {
  const h = d.house;
  const words = housePlain(h.query).split(/\s+/).filter(Boolean);
  const chosen = d.ha?.serviceId === h.serviceId ? d.ha.entity : "";
  return (h.data?.entities ?? [])
    .filter((entity) => {
      if (h.area === "\u0000" ? entity.area : h.area && entity.area !== h.area) return false;
      const hay = housePlain(`${entity.name} ${entity.area} ${entity.id}`);
      return words.every((word) => hay.includes(word));
    })
    .sort((a, b) => (b.id === chosen) - (a.id === chosen) || byText(a.area || "\uffff", b.area || "\uffff") || byText(a.name, b.name));
}

function houseAreaChipsHtml(d) {
  const h = d.house;
  const all = h.data?.entities ?? [];
  const chip = (id, label, n) => `<button type="button" class="hub-chip act-fam${h.area === id ? " active" : ""}" data-house-area="${actEsc(id)}" aria-pressed="${h.area === id}"><span>${actEsc(label)}</span><span class="hub-chip-count">${n}</span></button>`;
  const count = (area) => all.filter((entity) => entity.area === area).length;
  const areas = [...(h.data?.areas ?? [])].sort((a, b) => count(b) - count(a) || byText(a, b));
  const none = count("");
  return chip("", t("actions.page.ha.all"), all.length) + areas.map((area) => chip(area, area, count(area))).join("") + (none && areas.length ? chip("\u0000", t("actions.page.ha.noArea"), none) : "");
}

/** What the chosen device must do: under its row. */
function houseHowHtml(d, entity) {
  const ha = d.ha;
  const chip = (attrs, label, on) => `<button type="button" class="hub-chip act-fam${on ? " active" : ""}" ${attrs} aria-pressed="${on}"><span>${actEsc(label)}</span></button>`;
  const any = chip('data-house-mode="any"', t("actions.page.ha.any"), ha.mode === "any");
  const done = `<button type="button" class="act-btn act-house-done" data-do="house-done"${actionHouseReady(ha) ? "" : " disabled"}>${actionGlyph("check")}<span>${actEsc(t("actions.page.ha.done"))}</span></button>`;
  let body;
  if (entity.numeric) {
    const crossing = ha.mode === "above" || ha.mode === "below";
    body = `<span class="act-house-how-label">${actEsc(t("actions.page.ha.crosses"))}</span>
      ${chip('data-house-mode="above"', t("actions.page.ha.above"), ha.mode === "above")}${chip('data-house-mode="below"', t("actions.page.ha.below"), ha.mode === "below")}
      ${crossing ? `<span class="act-house-value"><input type="text" inputmode="decimal" class="act-house-number" data-field="houseValue" value="${actEsc(ha.value ?? "")}" aria-label="${actEsc(t("actions.page.ha.value"))}" autocomplete="off">${entity.unit ? `<span>${actEsc(entity.unit)}</span>` : ""}</span>` : ""}
      ${any}`;
  } else {
    const states = entity.states.map((one) => chip(`data-house-state="${actEsc(one.value)}"`, one.label, ha.mode === "to" && ha.state === one.value)).join("");
    const wait = ha.mode === "to" ? `<i class="act-house-br"></i><span class="act-house-wait">${actionFineLine("actions.page.ha.for", { when: actionToken("houseFor", ha.forMinutes ? t("actions.page.ha.for.after", { duration: houseDuration(ha.forMinutes) }) : t("actions.page.ha.for.now")) })}</span>` : "";
    body = `${states ? `<span class="act-house-how-label">${actEsc(t("actions.page.ha.becomes"))}</span>${states}` : ""}${any}${wait}`;
  }
  return `<div class="act-house-how">${body}${done}</div>`;
}

function houseResultsHtml(d) {
  const h = d.house;
  const found = houseFound(d);
  if (!found.length) return `<p class="act-none">${actEsc(t("actions.page.ha.none"))}</p>`;
  const chosen = d.ha?.serviceId === h.serviceId ? d.ha.entity : "";
  const row = (entity) => {
    const picked = entity.id === chosen;
    const state = houseStateShown(entity);
    return `<button type="button" class="act-res act-house-res${picked ? " is-picked" : ""}" data-house-entity="${actEsc(entity.id)}" role="option" aria-selected="${picked}" title="${actEsc(entity.id)}">
      ${houseTile(entity)}
      <span class="act-res-text"><span class="act-res-line"><span class="act-res-name">${actionMark(entity.name, h.query.trim())}</span></span>${entity.area ? `<span class="act-res-fam"><span>${actEsc(entity.area)}</span></span>` : ""}</span>
      <span class="act-house-state${HOUSE_LIT.has(entity.state) ? " is-on" : ""}${entity.state === "unavailable" || entity.state === "unknown" ? " is-off" : ""}">${actEsc(state)}</span>
    </button>${picked ? houseHowHtml(d, entity) : ""}`;
  };
  const more = found.length - HOUSE_ROWS_MAX;
  return found.slice(0, HOUSE_ROWS_MAX).map(row).join("") + (more > 0 ? `<p class="act-none">${actEsc(tn("actions.page.ha.more", more))}</p>` : "");
}

/** The rows and the chips alone: the search keeps its caret. */
function renderHouseResults() {
  const d = actionPage.draft;
  const results = el("action-house-results");
  if (!d || !results) return;
  results.innerHTML = houseResultsHtml(d);
  el("action-house-areas").innerHTML = houseAreaChipsHtml(d);
}

function actionPanelHouse(d) {
  const h = d.house;
  const service = (h.services ?? []).find((one) => one.id === h.serviceId);
  const said = (glyph, text, button = "") => `<div class="act-house-empty">${actionGlyph(glyph)}<p>${actEsc(text)}</p>${button}</div>`;
  const retry = `<button type="button" class="secondary act-btn" data-do="house-retry">${actionGlyph("arrows-clockwise")}<span>${actEsc(t("actions.page.ha.retry"))}</span></button>`;
  let body;
  if (h.error) {
    const key = I18n.has(`actions.page.ha.error.${h.error}`) ? `actions.page.ha.error.${h.error}` : "actions.page.ha.error.failed";
    body = said("warning", t(key, { name: service?.label ?? "Home Assistant" }), retry);
  } else if (h.services && !h.services.length) {
    body = `<div class="act-house-empty">${houseLogo()}<p><b>${actEsc(t("actions.page.ha.noService"))}</b><br>${actEsc(t("actions.page.ha.noService.note"))}</p><button type="button" class="secondary act-btn" data-do="house-services"><span>${actEsc(t("actions.page.ha.noService.button"))}</span></button></div>`;
  } else if (!h.data) {
    body = said("info", t("actions.page.ha.loading"));
  } else {
    body = `<div class="act-find">
        <label class="hub-search act-search act-search-big">${actionGlyph("magnifying-glass")}<input type="search" data-field="houseQuery" value="${actEsc(h.query)}" placeholder="${actEsc(t("actions.page.ha.search"))}" autocomplete="off" spellcheck="false" aria-controls="action-house-results"></label>
        <div class="act-fams" id="action-house-areas">${houseAreaChipsHtml(d)}</div>
      </div>
      <div class="act-results" id="action-house-results" role="listbox">${houseResultsHtml(d)}</div>`;
  }
  // Which installation: its name, a menu when there are several.
  const several = (h.services ?? []).length > 1;
  const where = service
    ? `<p class="act-keys act-house-where">${houseLogo("is-mini")}${several ? actionToken("houseService", service.label) : `<span>${actEsc(service.label)}</span>`}${h.data ? `<span>· ${actEsc(tn("actions.page.ha.count", h.data.entities.length))}</span>` : ""}</p>`
    : "";
  return `<header class="act-ph">${actionModeSwitch(d)}${where}</header>${body}`;
}

/** The menus of the house's words: the installation, the wait, where the answer goes. */
function openHouseToken(button, key, d) {
  const h = d.house;
  if (key === "houseService") {
    openHubMenu(
      button,
      (h.services ?? []).map((service) => ({
        label: service.label,
        active: service.id === h.serviceId,
        onClick: () => {
          h.serviceId = service.id;
          h.area = "";
          h.query = "";
          void loadActionHouse(d);
        },
      })),
      { choice: true },
    );
    return true;
  }
  if (key === "houseFor") {
    openHubMenu(
      button,
      HOUSE_FOR.map((minutes) => ({
        label: minutes ? t("actions.page.ha.for.after", { duration: houseDuration(minutes) }) : t("actions.page.ha.for.now"),
        active: (d.ha.forMinutes ?? 0) === minutes,
        onClick: () => {
          d.ha.forMinutes = minutes;
          renderActionPage();
        },
      })),
      { choice: true },
    );
    return true;
  }
  if (key === "houseNotify") {
    const pick = (id, name) => () => {
      d.ha.notify = id;
      d.ha.notifyName = name;
      renderActionPage();
    };
    const open = () =>
      openHubMenu(
        button,
        [
          { label: t("actions.page.ha.reply.stay"), active: !d.ha.notify, onClick: pick("", "") },
          (h.data?.notify ?? []).length ? "sep" : null,
          ...(h.data?.notify ?? []).map((one) => ({ label: one.name, description: one.id, active: d.ha.notify === one.id, onClick: pick(one.id, one.name) })),
        ].filter(Boolean),
        { choice: true },
      );
    // The list is the installation's: read first when the panel never was.
    if (h.data?.serviceId === d.ha.serviceId) open();
    else {
      h.serviceId = d.ha.serviceId;
      void loadActionHouse(d).then(() => {
        const again = el("action-page").querySelector('[data-token="houseNotify"]');
        if (again && !h.error) openHouseToken(again, key, d);
        else if (h.error) showToast(t(I18n.has(`actions.page.ha.error.${h.error}`) ? `actions.page.ha.error.${h.error}` : "actions.page.ha.error.failed", { name: "Home Assistant" }), "ko");
      });
    }
    return true;
  }
  return false;
}

/** Where the agent's answer goes: a word of the second sentence. */
function actionHouseFineHtml(d) {
  if (d.trigger !== "ha" || d.kind !== "agent" || !d.ha) return "";
  const where = d.ha.notify ? t("actions.page.ha.reply.notify", { name: d.ha.notifyName || d.ha.notify }) : t("actions.page.ha.reply.stay");
  return `<span class="act-seg-text">${actionFineLine("actions.page.fine.reply", { where: actionToken("houseNotify", where) })}</span>`;
}

/** A click in the house's panel; true when it was one. */
function onHouseClick(e, d) {
  const on = (selector) => e.target.closest(selector);
  const h = d.house;
  let node;
  if ((node = on("[data-house-entity]"))) {
    const entity = (h.data?.entities ?? []).find((one) => one.id === node.dataset.houseEntity);
    if (!entity) return true;
    // A second click on the chosen one changes nothing: its choices are under it.
    if (d.ha?.serviceId === h.serviceId && d.ha.entity === entity.id) return true;
    // What it most likely waits for: the state it is not in now.
    const other = entity.states.find((one) => one.value !== entity.state) ?? entity.states[0];
    d.ha = {
      serviceId: h.serviceId,
      entity: entity.id,
      name: entity.name,
      notify: d.ha?.serviceId === h.serviceId ? d.ha.notify ?? "" : "",
      notifyName: d.ha?.serviceId === h.serviceId ? d.ha.notifyName ?? "" : "",
      ...(entity.numeric ? { mode: "above", value: "", unit: entity.unit ?? "" } : other ? { mode: "to", state: other.value, stateName: other.label } : { mode: "any" }),
    };
    d.trigger = "ha";
    clearActionError("when");
    renderActionPage({ focus: entity.numeric ? '[data-field="houseValue"]' : "" });
    el("action-page").querySelector(".act-house-res.is-picked")?.scrollIntoView({ block: "nearest" });
  } else if ((node = on("[data-house-state]"))) {
    const entity = (h.data?.entities ?? []).find((one) => one.id === d.ha?.entity);
    const state = entity?.states.find((one) => one.value === node.dataset.houseState);
    if (!state) return true;
    Object.assign(d.ha, { mode: "to", state: state.value, stateName: state.label });
    renderActionPage();
  } else if ((node = on("[data-house-mode]"))) {
    const mode = node.dataset.houseMode;
    if (!d.ha) return true;
    d.ha.mode = mode;
    if (mode === "any") {
      delete d.ha.state;
      delete d.ha.stateName;
      delete d.ha.forMinutes;
    }
    renderActionPage({ focus: mode === "any" ? "" : '[data-field="houseValue"]' });
  } else if ((node = on("[data-house-area]"))) {
    h.area = node.dataset.houseArea;
    renderHouseResults();
  } else if ((node = on('[data-do="house-done"]'))) {
    d.open = nextActionHole(d) === "when" ? null : nextActionHole(d);
    renderActionPage({ focus: d.open ? "" : ".act-say-text" });
  } else if ((node = on('[data-do="house-retry"]'))) {
    void loadActionHouse(d, { again: true });
  } else if ((node = on('[data-do="house-services"]'))) {
    openTab(null, "services");
  } else return false;
  return true;
}

/** A field of the house's panel; true when it was one. */
function onHouseInput(field, value, d) {
  if (field === "houseQuery") {
    d.house.query = value;
    renderHouseResults();
    return true;
  }
  if (field === "houseValue") {
    if (d.ha) d.ha.value = value;
    const done = el("action-page").querySelector(".act-house-done");
    if (done) done.disabled = !actionHouseReady(d.ha);
    // The hole and the name follow the number without the field being drawn again.
    const hole = el("action-page").querySelector('[data-hole="when"] .act-hole-text');
    if (hole && actionHouseReady(d.ha)) hole.textContent = actionHouseSaid(d.ha);
    updateActionName();
    updateActionChrome();
    return true;
  }
  return false;
}
