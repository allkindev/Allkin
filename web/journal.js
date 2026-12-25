/* ===========================================================================
   Journal (2026-10-19): the event log of the machine — who did what, when,
   with what result. Server: src/journal.ts — GET /api/journal (pages, newest
   first), /api/journal/summary (the counts of the filters),
   /api/journal/export, /api/journal/integrity; every line written comes on
   the activity socket as `journal`.

   Style A « Tableau », chosen by the owner: a table
   grouped by day — time, level, event, actor, target —, the categories and
   the levels in menus, the live dot, the integrity chip (a click checks the
   chain again) and the export in the band. Since 2026-10-22 the journal has
   no page of its own: it is the list of the System page (web/system.js),
   which puts its two groups at the head of the table (systemLeadBodies) and
   draws the journal's marks on its timeline. A line opens in a window, the
   same on every screen, which steps to the line before or after.

   A line holds codes and parameters, never a sentence: the sentences are the
   keys `journal.type.<type>` of the four dictionaries, written here, so a
   change of language translates the whole journal. A type this page does not
   know (a newer server) shows its code.

   Loaded after app.js, whose helpers it uses (api, openTab, openHubMenu,
   hubEmpty, modalCloseButton…).
   =========================================================================== */

/* Phosphor glyphs, light weight (MIT, web/PHOSPHOR-LICENSE.txt). */
const JOURNAL_GLYPHS = {
  info: "M142,176a6,6,0,0,1-6,6,14,14,0,0,1-14-14V128a2,2,0,0,0-2-2,6,6,0,0,1,0-12,14,14,0,0,1,14,14v40a2,2,0,0,0,2,2A6,6,0,0,1,142,176ZM124,94a10,10,0,1,0-10-10A10,10,0,0,0,124,94Zm106,34A102,102,0,1,1,128,26,102.12,102.12,0,0,1,230,128Zm-12,0a90,90,0,1,0-90,90A90.1,90.1,0,0,0,218,128Z",
  warning: "M235.07,189.09,147.61,37.22h0a22.75,22.75,0,0,0-39.22,0L20.93,189.09a21.53,21.53,0,0,0,0,21.72A22.35,22.35,0,0,0,40.55,222h174.9a22.35,22.35,0,0,0,19.6-11.19A21.53,21.53,0,0,0,235.07,189.09ZM224.66,204.8a10.46,10.46,0,0,1-9.21,5.2H40.55a10.46,10.46,0,0,1-9.21-5.2,9.51,9.51,0,0,1,0-9.72L118.79,43.21a10.75,10.75,0,0,1,18.42,0l87.46,151.87A9.51,9.51,0,0,1,224.66,204.8ZM122,144V104a6,6,0,0,1,12,0v40a6,6,0,0,1-12,0Zm16,36a10,10,0,1,1-10-10A10,10,0,0,1,138,180Z",
  error: "M122,136V80a6,6,0,0,1,12,0v56a6,6,0,0,1-12,0ZM230,91.55v72.9a13.92,13.92,0,0,1-4.1,9.9L174.35,225.9a13.92,13.92,0,0,1-9.9,4.1H91.55a13.92,13.92,0,0,1-9.9-4.1L30.1,174.35a13.92,13.92,0,0,1-4.1-9.9V91.55a13.92,13.92,0,0,1,4.1-9.9L81.65,30.1a13.92,13.92,0,0,1,9.9-4.1h72.9a13.92,13.92,0,0,1,9.9,4.1L225.9,81.65A13.92,13.92,0,0,1,230,91.55Zm-12,0a2,2,0,0,0-.59-1.42L165.87,38.59a2,2,0,0,0-1.42-.59H91.55a2,2,0,0,0-1.41.59L38.58,90.13A2,2,0,0,0,38,91.55v72.9a2,2,0,0,0,.59,1.42l51.54,51.54a2,2,0,0,0,1.42.59h72.9a2,2,0,0,0,1.41-.59l51.56-51.54a2,2,0,0,0,.58-1.42ZM128,162a10,10,0,1,0,10,10A10,10,0,0,0,128,162Z",
  "lock-key": "M208,82H174V56a46,46,0,0,0-92,0V82H48A14,14,0,0,0,34,96V208a14,14,0,0,0,14,14H208a14,14,0,0,0,14-14V96A14,14,0,0,0,208,82ZM94,56a34,34,0,0,1,68,0V82H94ZM210,208a2,2,0,0,1-2,2H48a2,2,0,0,1-2-2V96a2,2,0,0,1,2-2H208a2,2,0,0,1,2,2Zm-82-94a26,26,0,0,0-6,51.29V184a6,6,0,0,0,12,0V165.29A26,26,0,0,0,128,114Zm0,40a14,14,0,1,1,14-14A14,14,0,0,1,128,154Z",
  "users-three": "M243.6,148.8a6,6,0,0,1-8.4-1.2A53.58,53.58,0,0,0,192,126a6,6,0,0,1,0-12,26,26,0,1,0-25.18-32.5,6,6,0,0,1-11.62-3,38,38,0,1,1,59.91,39.63A65.69,65.69,0,0,1,244.8,140.4,6,6,0,0,1,243.6,148.8ZM189.19,213a6,6,0,0,1-2.19,8.2,5.9,5.9,0,0,1-3,.81,6,6,0,0,1-5.2-3,59,59,0,0,0-101.62,0,6,6,0,1,1-10.38-6A70.1,70.1,0,0,1,103,182.55a46,46,0,1,1,50.1,0A70.1,70.1,0,0,1,189.19,213ZM128,178a34,34,0,1,0-34-34A34,34,0,0,0,128,178ZM70,120a6,6,0,0,0-6-6A26,26,0,1,1,89.18,81.49a6,6,0,1,0,11.62-3,38,38,0,1,0-59.91,39.63A65.69,65.69,0,0,0,11.2,140.4a6,6,0,1,0,9.6,7.2A53.58,53.58,0,0,1,64,126,6,6,0,0,0,70,120Z",
  "shield-check": "M208,42H48A14,14,0,0,0,34,56v56c0,51.94,25.12,83.4,46.2,100.64,22.73,18.6,45.27,24.89,46.22,25.15a6,6,0,0,0,3.16,0c.95-.26,23.49-6.55,46.22-25.15C196.88,195.4,222,163.94,222,112V56A14,14,0,0,0,208,42Zm2,70c0,37.76-13.94,68.39-41.44,91.06A131.17,131.17,0,0,1,128,225.72a130.94,130.94,0,0,1-40.56-22.66C59.94,180.39,46,149.76,46,112V56a2,2,0,0,1,2-2H208a2,2,0,0,1,2,2ZM172.24,99.76a6,6,0,0,1,0,8.48l-56,56a6,6,0,0,1-8.48,0l-24-24a6,6,0,0,1,8.48-8.48L112,151.51l51.76-51.75A6,6,0,0,1,172.24,99.76Z",
  gear: "M128,82a46,46,0,1,0,46,46A46.06,46.06,0,0,0,128,82Zm0,80a34,34,0,1,1,34-34A34,34,0,0,1,128,162ZM214,130.84c.06-1.89.06-3.79,0-5.68L229.33,106a6,6,0,0,0,1.11-5.29A105.34,105.34,0,0,0,219.76,74.9a6,6,0,0,0-4.53-3l-24.45-2.71q-1.93-2.07-4-4l-2.72-24.46a6,6,0,0,0-3-4.53,105.65,105.65,0,0,0-25.77-10.66A6,6,0,0,0,150,26.68l-19.2,15.37c-1.89-.06-3.79-.06-5.68,0L106,26.67a6,6,0,0,0-5.29-1.11A105.34,105.34,0,0,0,74.9,36.24a6,6,0,0,0-3,4.53L69.23,65.22q-2.07,1.94-4,4L40.76,72a6,6,0,0,0-4.53,3,105.65,105.65,0,0,0-10.66,25.77A6,6,0,0,0,26.68,106l15.37,19.2c-.06,1.89-.06,3.79,0,5.68L26.67,150.05a6,6,0,0,0-1.11,5.29A105.34,105.34,0,0,0,36.24,181.1a6,6,0,0,0,4.53,3l24.45,2.71q1.94,2.07,4,4L72,215.24a6,6,0,0,0,3,4.53,105.65,105.65,0,0,0,25.77,10.66,6,6,0,0,0,5.29-1.11L125.16,214c1.89.06,3.79.06,5.68,0l19.21,15.38a6,6,0,0,0,3.75,1.31,6.2,6.2,0,0,0,1.54-.2,105.34,105.34,0,0,0,25.76-10.68,6,6,0,0,0,3-4.53l2.71-24.45q2.07-1.93,4-4l24.46-2.72a6,6,0,0,0,4.53-3,105.49,105.49,0,0,0,10.66-25.77,6,6,0,0,0-1.11-5.29Zm-3.1,41.63-23.64,2.63a6,6,0,0,0-3.82,2,75.14,75.14,0,0,1-6.31,6.31,6,6,0,0,0-2,3.82l-2.63,23.63A94.28,94.28,0,0,1,155.14,218l-18.57-14.86a6,6,0,0,0-3.75-1.31h-.36a78.07,78.07,0,0,1-8.92,0,6,6,0,0,0-4.11,1.3L100.87,218a94.13,94.13,0,0,1-17.34-7.17L80.9,187.21a6,6,0,0,0-2-3.82,75.14,75.14,0,0,1-6.31-6.31,6,6,0,0,0-3.82-2l-23.63-2.63A94.28,94.28,0,0,1,38,155.14l14.86-18.57a6,6,0,0,0,1.3-4.11,78.07,78.07,0,0,1,0-8.92,6,6,0,0,0-1.3-4.11L38,100.87a94.13,94.13,0,0,1,7.17-17.34L68.79,80.9a6,6,0,0,0,3.82-2,75.14,75.14,0,0,1,6.31-6.31,6,6,0,0,0,2-3.82l2.63-23.63A94.28,94.28,0,0,1,100.86,38l18.57,14.86a6,6,0,0,0,4.11,1.3,78.07,78.07,0,0,1,8.92,0,6,6,0,0,0,4.11-1.3L155.13,38a94.13,94.13,0,0,1,17.34,7.17l2.63,23.64a6,6,0,0,0,2,3.82,75.14,75.14,0,0,1,6.31,6.31,6,6,0,0,0,3.82,2l23.63,2.63A94.28,94.28,0,0,1,218,100.86l-14.86,18.57a6,6,0,0,0-1.3,4.11,78.07,78.07,0,0,1,0,8.92,6,6,0,0,0,1.3,4.11L218,155.13A94.13,94.13,0,0,1,210.85,172.47Z",
  wrench: "M224.91,69.75a6,6,0,0,0-9.63-2.16l-41.07,37.9L154.7,101.3l-4.19-19.51,37.9-41.07a6,6,0,0,0-2.16-9.63,70,70,0,0,0-89.77,94.39l-61.39,53c-.11.09-.21.19-.32.3A30,30,0,0,0,77.2,221.23c.11-.11.21-.21.3-.32l53-61.39a70,70,0,0,0,94.39-89.77ZM160,154a58,58,0,0,1-28-7.22,6,6,0,0,0-7.45,1.33L68.57,212.88a18,18,0,0,1-25.45-25.45l64.76-55.94A6,6,0,0,0,109.2,124a58,58,0,0,1,64-84.53L139.58,75.93a6,6,0,0,0-1.45,5.33l5.65,26.35a6,6,0,0,0,4.61,4.61l26.35,5.65a6,6,0,0,0,5.33-1.45L216.49,82.8A58.06,58.06,0,0,1,160,154Z",
  clock: "M128,26A102,102,0,1,0,230,128,102.12,102.12,0,0,0,128,26Zm0,192a90,90,0,1,1,90-90A90.1,90.1,0,0,1,128,218Zm62-90a6,6,0,0,1-6,6H128a6,6,0,0,1-6-6V72a6,6,0,0,1,12,0v50h50A6,6,0,0,1,190,128Z",
  terminal: "M126,128a6,6,0,0,1-2.25,4.69l-40,32a6,6,0,0,1-7.5-9.38L110.4,128,76.25,100.69a6,6,0,1,1,7.5-9.38l40,32A6,6,0,0,1,126,128Zm50,26H136a6,6,0,0,0,0,12h40a6,6,0,0,0,0-12Zm54-98V200a14,14,0,0,1-14,14H40a14,14,0,0,1-14-14V56A14,14,0,0,1,40,42H216A14,14,0,0,1,230,56Zm-12,0a2,2,0,0,0-2-2H40a2,2,0,0,0-2,2V200a2,2,0,0,0,2,2H216a2,2,0,0,0,2-2Z",
  webhook: "M179.37,174H109.6a46,46,0,1,1-82.4-33.61,6,6,0,0,1,9.6,7.21A33.68,33.68,0,0,0,30,168a34,34,0,0,0,68,0,6,6,0,0,1,6-6h75.37a14,14,0,1,1,0,12ZM64,182a14,14,0,0,0,11.73-21.62l36.42-59.18a6,6,0,0,0-2-8.25,34,34,0,1,1,49-42.57,6,6,0,1,0,11-4.79A46,46,0,1,0,99,99.7L65.52,154.08c-.5-.05-1-.08-1.52-.08a14,14,0,0,0,0,28Zm128-60a46,46,0,0,0-18.8,4L139.73,71.61A14,14,0,1,0,128,78a12.79,12.79,0,0,0,1.52-.09l36.4,59.17a6.05,6.05,0,0,0,3.73,2.69,6,6,0,0,0,4.53-.73A34,34,0,1,1,192,202a6,6,0,0,0,0,12,46,46,0,0,0,0-92Z",
  "seal-check": "M224.42,104.2c-3.9-4.07-7.93-8.27-9.55-12.18-1.5-3.63-1.58-9-1.67-14.68-.14-9.38-.3-20-7.42-27.12S188,42.94,178.66,42.8c-5.68-.09-11-.17-14.68-1.67-3.91-1.62-8.11-5.65-12.18-9.55C145.16,25.22,137.64,18,128,18s-17.16,7.22-23.8,13.58c-4.07,3.9-8.27,7.93-12.18,9.55-3.63,1.5-9,1.58-14.68,1.67-9.38.14-20,.3-27.12,7.42S42.94,68,42.8,77.34c-.09,5.68-.17,11-1.67,14.68-1.62,3.91-5.65,8.11-9.55,12.18C25.22,110.84,18,118.36,18,128s7.22,17.16,13.58,23.8c3.9,4.07,7.93,8.27,9.55,12.18,1.5,3.63,1.58,9,1.67,14.68.14,9.38.3,20,7.42,27.12S68,213.06,77.34,213.2c5.68.09,11,.17,14.68,1.67,3.91,1.62,8.11,5.65,12.18,9.55C110.84,230.78,118.36,238,128,238s17.16-7.22,23.8-13.58c4.07-3.9,8.27-7.93,12.18-9.55,3.63-1.5,9-1.58,14.68-1.67,9.38-.14,20-.3,27.12-7.42s7.28-17.74,7.42-27.12c.09-5.68.17-11,1.67-14.68,1.62-3.91,5.65-8.11,9.55-12.18C230.78,145.16,238,137.64,238,128S230.78,110.84,224.42,104.2Zm-8.66,39.3c-4.67,4.86-9.5,9.9-12,15.9-2.38,5.74-2.48,12.52-2.58,19.08-.11,7.44-.23,15.14-3.9,18.82s-11.38,3.79-18.82,3.9c-6.56.1-13.34.2-19.08,2.58-6,2.48-11,7.31-15.91,12-5.25,5-10.68,10.24-15.49,10.24s-10.24-5.21-15.5-10.24c-4.86-4.67-9.9-9.5-15.9-12-5.74-2.38-12.52-2.48-19.08-2.58-7.44-.11-15.14-.23-18.82-3.9s-3.79-11.38-3.9-18.82c-.1-6.56-.2-13.34-2.58-19.08-2.48-6-7.31-11-12-15.91C35.21,138.24,30,132.81,30,128s5.21-10.24,10.24-15.5c4.67-4.86,9.5-9.9,12-15.9,2.38-5.74,2.48-12.52,2.58-19.08.11-7.44.23-15.14,3.9-18.82s11.38-3.79,18.82-3.9c6.56-.1,13.34-.2,19.08-2.58,6-2.48,11-7.31,15.91-12C117.76,35.21,123.19,30,128,30s10.24,5.21,15.5,10.24c4.86,4.67,9.9,9.5,15.9,12,5.74,2.38,12.52,2.48,19.08,2.58,7.44.11,15.14.23,18.82,3.9s3.79,11.38,3.9,18.82c.1,6.56.2,13.34,2.58,19.08,2.48,6,7.31,11,12,15.91,5,5.25,10.24,10.68,10.24,15.49S220.79,138.24,215.76,143.5ZM172.24,99.76a6,6,0,0,1,0,8.48l-56,56a6,6,0,0,1-8.48,0l-24-24a6,6,0,0,1,8.48-8.48L112,151.51l51.76-51.75A6,6,0,0,1,172.24,99.76Z",
  "seal-warning": "M224.42,104.2c-3.9-4.07-7.93-8.27-9.55-12.18-1.5-3.63-1.58-9-1.67-14.68-.14-9.38-.3-20-7.42-27.12S188,42.94,178.66,42.8c-5.68-.09-11-.17-14.68-1.67-3.91-1.62-8.11-5.65-12.18-9.55C145.16,25.22,137.64,18,128,18s-17.16,7.22-23.8,13.58c-4.07,3.9-8.27,7.93-12.18,9.55-3.63,1.5-9,1.58-14.68,1.67-9.38.14-20,.3-27.12,7.42S42.94,68,42.8,77.34c-.09,5.68-.17,11-1.67,14.68-1.62,3.91-5.65,8.11-9.55,12.18C25.22,110.84,18,118.36,18,128s7.22,17.16,13.58,23.8c3.9,4.07,7.93,8.27,9.55,12.18,1.5,3.63,1.58,9,1.67,14.68.14,9.38.3,20,7.42,27.12S68,213.06,77.34,213.2c5.68.09,11,.17,14.68,1.67,3.91,1.62,8.11,5.65,12.18,9.55C110.84,230.78,118.36,238,128,238s17.16-7.22,23.8-13.58c4.07-3.9,8.27-7.93,12.18-9.55,3.63-1.5,9-1.58,14.68-1.67,9.38-.14,20-.3,27.12-7.42s7.28-17.74,7.42-27.12c.09-5.68.17-11,1.67-14.68,1.62-3.91,5.65-8.11,9.55-12.18C230.78,145.16,238,137.64,238,128S230.78,110.84,224.42,104.2Zm-8.66,39.3c-4.67,4.86-9.5,9.9-12,15.9-2.38,5.74-2.48,12.52-2.58,19.08-.11,7.44-.23,15.14-3.9,18.82s-11.38,3.79-18.82,3.9c-6.56.1-13.34.2-19.08,2.58-6,2.48-11,7.31-15.91,12-5.25,5-10.68,10.24-15.49,10.24s-10.24-5.21-15.5-10.24c-4.86-4.67-9.9-9.5-15.9-12-5.74-2.38-12.52-2.48-19.08-2.58-7.44-.11-15.14-.23-18.82-3.9s-3.79-11.38-3.9-18.82c-.1-6.56-.2-13.34-2.58-19.08-2.48-6-7.31-11-12-15.91C35.21,138.24,30,132.81,30,128s5.21-10.24,10.24-15.5c4.67-4.86,9.5-9.9,12-15.9,2.38-5.74,2.48-12.52,2.58-19.08.11-7.44.23-15.14,3.9-18.82s11.38-3.79,18.82-3.9c6.56-.1,13.34-.2,19.08-2.58,6-2.48,11-7.31,15.91-12C117.76,35.21,123.19,30,128,30s10.24,5.21,15.5,10.24c4.86,4.67,9.9,9.5,15.9,12,5.74,2.38,12.52,2.48,19.08,2.58,7.44.11,15.14.23,18.82,3.9s3.79,11.38,3.9,18.82c.1,6.56.2,13.34,2.58,19.08,2.48,6,7.31,11,12,15.91,5,5.25,10.24,10.68,10.24,15.49S220.79,138.24,215.76,143.5ZM122,136V80a6,6,0,0,1,12,0v56a6,6,0,0,1-12,0Zm16,36a10,10,0,1,1-10-10A10,10,0,0,1,138,172Z",
  download: "M222,144v64a6,6,0,0,1-6,6H40a6,6,0,0,1-6-6V144a6,6,0,0,1,12,0v58H210V144a6,6,0,0,1,12,0Zm-98.24,4.24a6,6,0,0,0,8.48,0l40-40a6,6,0,0,0-8.48-8.48L134,129.51V32a6,6,0,0,0-12,0v97.51L92.24,99.76a6,6,0,0,0-8.48,8.48Z",
  sliders: "M40,86H74.6a30,30,0,0,0,58.8,0H216a6,6,0,0,0,0-12H133.4a30,30,0,0,0-58.8,0H40a6,6,0,0,0,0,12Zm64-24A18,18,0,1,1,86,80,18,18,0,0,1,104,62ZM216,170H197.4a30,30,0,0,0-58.8,0H40a6,6,0,0,0,0,12h98.6a30,30,0,0,0,58.8,0H216a6,6,0,0,0,0-12Zm-48,24a18,18,0,1,1,18-18A18,18,0,0,1,168,194Z",
  funnel: "M228.77,50.34A13.8,13.8,0,0,0,216,42H40A14,14,0,0,0,29.67,65.42l.06.07L98,138.38V216a14,14,0,0,0,21.77,11.64l32-21.33A14,14,0,0,0,158,194.66V138.38l68.33-73A13.82,13.82,0,0,0,228.77,50.34Zm-11.26,6.94L147.62,131.9A6,6,0,0,0,146,136v58.66a2,2,0,0,1-.89,1.67l-32,21.33A2,2,0,0,1,110,216V136a6,6,0,0,0-1.62-4.1L38.53,57.32A2,2,0,0,1,40,54H216a1.9,1.9,0,0,1,1.83,1.19A1.86,1.86,0,0,1,217.51,57.28Z",
  caret: "M212.24,100.24l-80,80a6,6,0,0,1-8.48,0l-80-80a6,6,0,0,1,8.48-8.48L128,167.51l75.76-75.75a6,6,0,0,1,8.48,8.48Z",
  "globe-simple": "M128,26A102,102,0,1,0,230,128,102.12,102.12,0,0,0,128,26Zm89.8,96H173.89c-1.54-40.77-18.48-68.23-30.43-82.67A90.19,90.19,0,0,1,217.8,122ZM128,215.83a110,110,0,0,1-15.19-19.45A128.37,128.37,0,0,1,94.13,134h67.74a128.37,128.37,0,0,1-18.68,62.38A110,110,0,0,1,128,215.83ZM94.13,122a128.37,128.37,0,0,1,18.68-62.38A110,110,0,0,1,128,40.17a110,110,0,0,1,15.19,19.45A128.37,128.37,0,0,1,161.87,122Zm18.41-82.67c-12,14.44-28.89,41.9-30.43,82.67H38.2A90.19,90.19,0,0,1,112.54,39.33ZM38.2,134H82.11c1.54,40.77,18.48,68.23,30.43,82.67A90.19,90.19,0,0,1,38.2,134Zm105.26,82.67c11.95-14.44,28.89-41.9,30.43-82.67H217.8A90.19,90.19,0,0,1,143.46,216.67Z",
  "caret-up": "M212.24,164.24a6,6,0,0,1-8.48,0L128,88.49,52.24,164.24a6,6,0,0,1-8.48-8.48l80-80a6,6,0,0,1,8.48,0l80,80A6,6,0,0,1,212.24,164.24Z",
  lightning: "M213.84,118.63a6,6,0,0,0-3.73-4.25L150.88,92.17l15-75a6,6,0,0,0-10.27-5.27l-112,120a6,6,0,0,0,2.28,9.71l59.23,22.21-15,75a6,6,0,0,0,3.14,6.52A6.07,6.07,0,0,0,96,246a6,6,0,0,0,4.39-1.91l112-120A6,6,0,0,0,213.84,118.63ZM106,220.46l11.85-59.28a6,6,0,0,0-3.77-6.8l-55.6-20.85,91.46-98L138.12,94.82a6,6,0,0,0,3.77,6.8l55.6,20.85Z",
  x: "M204.24,195.76a6,6,0,1,1-8.48,8.48L128,136.49,60.24,204.24a6,6,0,0,1-8.48-8.48L119.51,128,51.76,60.24a6,6,0,0,1,8.48-8.48L128,119.51l67.76-67.75a6,6,0,0,1,8.48,8.48L136.49,128Z",
  copy: "M216,34H88a6,6,0,0,0-6,6V82H40a6,6,0,0,0-6,6V216a6,6,0,0,0,6,6H168a6,6,0,0,0,6-6V174h42a6,6,0,0,0,6-6V40A6,6,0,0,0,216,34ZM162,210H46V94H162Zm48-48H174V88a6,6,0,0,0-6-6H94V46H210Z",
  chats: "M229.93,186.58A78,78,0,0,0,168.16,74.42,78,78,0,1,0,26.07,138.58L18.58,164A14,14,0,0,0,36,181.42l25.46-7.49a78,78,0,0,0,26.39,7.63,78,78,0,0,0,106.77,40.37L220,229.42A14,14,0,0,0,237.42,212ZM62,161.5a6.05,6.05,0,0,0-1.69.24l-27.77,8.17a2,2,0,0,1-2.48-2.48l8.17-27.77a6.05,6.05,0,0,0-.47-4.53,66,66,0,1,1,27.08,27.08A6,6,0,0,0,62,161.5Zm155.71,26.16,8.17,27.77a2,2,0,0,1-2.48,2.48l-27.77-8.17a6.06,6.06,0,0,0-4.53.47,66,66,0,0,1-90-28.4,77.92,77.92,0,0,0,71-94.68,66,66,0,0,1,46.07,96A6.05,6.05,0,0,0,217.74,187.66Z",
  "user-circle": "M128,26A102,102,0,1,0,230,128,102.12,102.12,0,0,0,128,26ZM71.44,198a66,66,0,0,1,113.12,0,89.8,89.8,0,0,1-113.12,0ZM94,120a34,34,0,1,1,34,34A34,34,0,0,1,94,120Zm99.51,69.64a77.53,77.53,0,0,0-40-31.38,46,46,0,1,0-51,0,77.53,77.53,0,0,0-40,31.38,90,90,0,1,1,131,0Z",
  plugs: "M148.24,139.76a6,6,0,0,0-8.48,0L120,159.51,96.49,136l19.75-19.76a6,6,0,0,0-8.48-8.48L88,127.51,68.24,107.76a6,6,0,0,0-8.48,8.48L67.51,124,42.79,148.73a30,30,0,0,0,0,42.42l6.78,6.79L19.76,227.76a6,6,0,1,0,8.48,8.48l29.82-29.81,6.79,6.78a30,30,0,0,0,42.42,0L132,188.49l7.76,7.75a6,6,0,0,0,8.48-8.48L128.49,168l19.75-19.76A6,6,0,0,0,148.24,139.76Zm-49.45,65a18,18,0,0,1-25.46,0L51.27,182.67a18,18,0,0,1,0-25.46L76,132.49,123.51,180Zm137.45-185a6,6,0,0,0-8.48,0L197.94,49.57l-6.79-6.78a30,30,0,0,0-42.42,0L124,67.51l-7.76-7.75a6,6,0,0,0-8.48,8.48l80,80a6,6,0,0,0,8.48-8.48L188.49,132l24.72-24.73a30,30,0,0,0,0-42.42l-6.78-6.79,29.81-29.82A6,6,0,0,0,236.24,19.76Zm-31.51,79L180,123.51,132.49,76l24.72-24.73a18,18,0,0,1,25.46,0l22.06,22.06a18,18,0,0,1,0,25.46Z",
  "graduation-cap": "M250.82,90.71l-120-64a5.94,5.94,0,0,0-5.64,0l-120,64a6,6,0,0,0,0,10.58L34,116.67v49.62a14,14,0,0,0,3.55,9.32C50.42,189.94,79.29,214,128,214a127.21,127.21,0,0,0,50-9.73V240a6,6,0,0,0,12,0V198.35a113.18,113.18,0,0,0,28.45-22.75,13.91,13.91,0,0,0,3.55-9.31V116.67l28.82-15.38a6,6,0,0,0,0-10.58ZM128,202c-44,0-70-21.56-81.52-34.41a2,2,0,0,1-.48-1.3V123.07l79.18,42.22a6,6,0,0,0,5.64,0L178,140.13v51C165,197.35,148.45,202,128,202Zm82-35.71a2,2,0,0,1-.48,1.3A100.25,100.25,0,0,1,190,184.3V133.73l20-10.66Zm-22.15-45a6.27,6.27,0,0,0-1-.71l-56-29.86a6,6,0,0,0-5.64,10.58L175.25,128,128,153.2,20.75,96,128,38.8,235.25,96Z",
  file: "M212.24,83.76l-56-56A6,6,0,0,0,152,26H56A14,14,0,0,0,42,40V216a14,14,0,0,0,14,14H200a14,14,0,0,0,14-14V88A6,6,0,0,0,212.24,83.76ZM158,46.48,193.52,82H158ZM200,218H56a2,2,0,0,1-2-2V40a2,2,0,0,1,2-2h90V88a6,6,0,0,0,6,6h50V216A2,2,0,0,1,200,218Zm-34-82a6,6,0,0,1-6,6H96a6,6,0,0,1,0-12h64A6,6,0,0,1,166,136Zm0,32a6,6,0,0,1-6,6H96a6,6,0,0,1,0-12h64A6,6,0,0,1,166,168Z",
  desktop: "M208,42H48A22,22,0,0,0,26,64V176a22,22,0,0,0,22,22h74v20H96a6,6,0,0,0,0,12h64a6,6,0,0,0,0-12H134V198h74a22,22,0,0,0,22-22V64A22,22,0,0,0,208,42ZM48,54H208a10,10,0,0,1,10,10v82H38V64A10,10,0,0,1,48,54ZM208,186H48a10,10,0,0,1-10-10V158H218v18A10,10,0,0,1,208,186Z",
  archive: "M224,50H32A14,14,0,0,0,18,64V88a14,14,0,0,0,14,14h2v90a14,14,0,0,0,14,14H208a14,14,0,0,0,14-14V102h2a14,14,0,0,0,14-14V64A14,14,0,0,0,224,50ZM210,192a2,2,0,0,1-2,2H48a2,2,0,0,1-2-2V102H210ZM226,88a2,2,0,0,1-2,2H32a2,2,0,0,1-2-2V64a2,2,0,0,1,2-2H224a2,2,0,0,1,2,2ZM98,136a6,6,0,0,1,6-6h48a6,6,0,0,1,0,12H104A6,6,0,0,1,98,136Z",
  out: "M222,104a6,6,0,0,1-12,0V54.49l-69.75,69.75a6,6,0,0,1-8.48-8.48L201.51,46H152a6,6,0,0,1,0-12h64a6,6,0,0,1,6,6Zm-38,26a6,6,0,0,0-6,6v72a2,2,0,0,1-2,2H48a2,2,0,0,1-2-2V80a2,2,0,0,1,2-2h72a6,6,0,0,0,0-12H48A14,14,0,0,0,34,80V208a14,14,0,0,0,14,14H176a14,14,0,0,0,14-14V136A6,6,0,0,0,184,130Z",
  notebook: "M182,112a6,6,0,0,1-6,6H112a6,6,0,0,1,0-12h64A6,6,0,0,1,182,112Zm-6,26H112a6,6,0,0,0,0,12h64a6,6,0,0,0,0-12Zm46-90V208a14,14,0,0,1-14,14H48a14,14,0,0,1-14-14V48A14,14,0,0,1,48,34H208A14,14,0,0,1,222,48ZM48,210H74V46H48a2,2,0,0,0-2,2V208A2,2,0,0,0,48,210ZM210,48a2,2,0,0,0-2-2H86V210H208a2,2,0,0,0,2-2Z",
};
const JOURNAL_NOTEBOOK_DUO =
  '<path d="M80,40V216H48a8,8,0,0,1-8-8V48a8,8,0,0,1,8-8Z" opacity="0.2"/><path d="M184,112a8,8,0,0,1-8,8H112a8,8,0,0,1,0-16h64A8,8,0,0,1,184,112Zm-8,24H112a8,8,0,0,0,0,16h64a8,8,0,0,0,0-16Zm48-88V208a16,16,0,0,1-16,16H48a16,16,0,0,1-16-16V48A16,16,0,0,1,48,32H208A16,16,0,0,1,224,48ZM48,208H72V48H48Zm160,0V48H88V208H208Z"/>';

/* The Journal's family is sky: the tab wears
   its 500 hue, like the other tabs their own. */
const JOURNAL_ICON = `<svg class="icon icon-sm" viewBox="0 0 24 24" fill="none" stroke="#0ea5e9" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><g class="ph-light" transform="scale(0.09375)" fill="#0ea5e9" stroke="none"><path d="${JOURNAL_GLYPHS.notebook}"/></g><g class="ph-duo" transform="scale(0.09375)" fill="#0ea5e9" stroke="none">${JOURNAL_NOTEBOOK_DUO}</g></svg>`;

function journalGlyph(name) {
  return `<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><g transform="scale(0.09375)" fill="currentColor" stroke="none"><path d="${JOURNAL_GLYPHS[name] ?? JOURNAL_GLYPHS.out}"/></g></svg>`;
}

const JOURNAL_CATEGORIES = ["security", "agents", "approvals", "system", "tools", "tasks", "computers"];
const JOURNAL_CATEGORY_GLYPHS = {
  security: "lock-key",
  agents: "users-three",
  approvals: "shield-check",
  system: "gear",
  tools: "wrench",
  tasks: "clock",
  computers: "desktop",
};
const JOURNAL_LEVELS = { all: [], alerts: ["warning", "error"], errors: ["error"] };
const JOURNAL_TARGET_GLYPHS = {
  agent: "user-circle",
  session: "chats",
  plugin: "wrench",
  skill: "graduation-cap",
  service: "plugs",
  task: "clock",
  setting: "gear",
  device: "desktop",
  file: "file",
  shortcut: "out",
  mission: "file",
  computer: "desktop",
};
const JOURNAL_PAGE_SIZE = 100;
/** The chain is checked again on its own when the page opens, at most this often. */
const JOURNAL_VERIFY_EVERY_MS = 5 * 60_000;
const JOURNAL_REDACTED = "[redacted]";

const journalState = {
  entries: [],
  next: null,
  loaded: false,
  error: "",
  /** Each load has its number: an answer that comes after a newer request is dropped. */
  request: 0,
  query: "",
  cat: "all",
  levels: "all",
  /** An agent's lines only (from its profile), or null. */
  agent: null,
  /** A stretch of time drawn on the System page's timeline, { from, to } in ms, or null. */
  span: null,
  summary: null,
  integrity: null,
  integrityAt: 0,
  checking: false,
  /** The id of the line whose window is open. */
  selected: null,
  /** The lines that just arrived: lit a moment. */
  fresh: new Set(),
};

/** The journal: the list of the System page — an agent's lines only when
 *  asked from its profile. */
function openJournalView({ agent } = {}) {
  if (agent !== undefined && agent !== journalState.agent) {
    journalState.agent = agent;
    journalState.loaded = false;
    if (state.view === "system") void refreshJournal();
  }
  openTab(null, "system");
}

/** The agent whose lines are shown was renamed: the filter takes its new id,
 *  and the server joins the lines of the old one to it (journal.ts). */
function migrateRenamedAgentInJournal(from, to) {
  if (journalState.agent !== from) return;
  journalState.agent = to;
  journalState.loaded = false;
  if (state.view === "system") void refreshJournal();
}

/* ---- Sentences --------------------------------------------------------------
   For each type: the count its plural follows (`count`), the variant of its
   sentence (`variant`, among `variants`: the key gets it as a suffix), what
   its sentence names (`params`: the agent of the line…), and what follows the
   sentence after a dash (`detail`), as a list of pieces — a text, or
   { code } for a command, a path, a signal. A type without an entry says its
   sentence alone, which may name the target of the line
   (journalDefaultParams). */

/** The agent a line is about, by the name it has now (or had then). */
const journalTargetName = (e) => (e.target ? journalTargetLabel(e.target) : "");

/** The guarded tool of an approval, as the variant of its sentence. */
const JOURNAL_APPROVAL_TOOLS = {
  run_command: "command",
  remove_agent: "removeAgent",
  update_agent_prompt: "rolePrompt",
  call_external_service: "service",
  propose_user_fact: "userFact",
  schedule_task: "schedule",
  create_event_action: "eventAction",
  cancel_scheduled_task: "unschedule",
  run_on_computer: "computer",
  read_computer_file: "computer",
  list_computer_folder: "computer",
  write_computer_file: "computer",
};
const journalApprovalVariant = (e) => JOURNAL_APPROVAL_TOOLS[String(e.data?.tool ?? "").split("__").pop()] ?? "other";
const JOURNAL_APPROVAL_VARIANTS = [...Object.values(JOURNAL_APPROVAL_TOOLS), "other"];

/** A list of changes, "+ a, + b · − c": what was given, what was taken. */
function journalListChange(added, removed, label = (item) => item) {
  const pieces = [];
  if (Array.isArray(added) && added.length) pieces.push(added.map((item) => `+ ${label(item)}`).join(", "));
  if (Array.isArray(removed) && removed.length) pieces.push(removed.map((item) => `− ${label(item)}`).join(", "));
  return pieces;
}

/** The agent a line concerns — the one it is about, the one of its
 *  conversation, or the one that wrote it —, by the name it has now. */
function journalLineAgent(e) {
  if (e.target?.kind === "agent") return journalTargetLabel(e.target);
  const id = e.target?.agentId ?? (e.actor?.kind === "agent" ? e.actor.id : null);
  return id ? journalAgent(id)?.name ?? id : "";
}

/** The tool that brought or took an agent, when its name says more than the agent's. */
function journalPluginDetail(e) {
  if (e.data?.via !== "tool" || !e.data?.plugin) return [];
  const tool = journalActorName({ kind: "tool", id: e.data.plugin });
  const agent = String(e.target?.name ?? "");
  return tool.toLocaleLowerCase() === agent.toLocaleLowerCase() ? [] : [tool];
}

/** How a process ended: its signal or its exit code, and the error it wrote last. */
function journalExitDetail(e) {
  return [
    ...(e.data?.signal ? [{ code: String(e.data.signal) }] : e.data?.exitCode !== undefined ? [t("journal.detail.exitCode", { code: e.data.exitCode })] : []),
    ...(e.data?.error ? [{ code: String(e.data.error) }] : []),
  ];
}

/** A right, as the agent page names it. */
function journalRightLabel(key) {
  return I18n.has(`journal.right.${key}`) ? t(`journal.right.${key}`) : key;
}

/** A duration in seconds, as a person says it. */
function journalSeconds(seconds) {
  const s = Math.max(0, Math.round(Number(seconds) || 0));
  return s < 120 ? tn("journal.duration.seconds", s) : tn("journal.duration.minutes", Math.round(s / 60));
}

const JOURNAL_TYPES = {
  "system.started": {
    detail: (e) => [journalValue("previous", e.data?.previous)],
  },
  "system.stopped": {
    detail: (e) => (e.data?.signal ? [{ code: String(e.data.signal) }] : []),
  },
  "system.restarting": {
    detail: (e) => [journalValue("reason", e.data?.reason)],
  },
  "system.crashed": {
    tone: "bad",
    detail: (e) => [
      ...(e.data?.phase ? [journalValue("phase", e.data.phase)] : []),
      ...(e.data?.error ? [{ code: [e.data.error, e.data.message].filter(Boolean).join(": ") }] : []),
    ],
  },
  // The history of the missions sent emptied (2026-12-21): how many left it.
  "mission.history.cleared": {
    count: (e) => Number(e.data?.count) || 0,
  },
  "journal.pruned": {
    count: (e) => Number(e.data?.days) || 0,
    detail: (e) => [
      t("journal.detail.range", { from: journalDay(e.data?.from), to: journalDay(e.data?.to) }),
      e.data?.reason === "size" ? journalValue("reason", "size") : tn("journal.value.keepDays", Number(e.data?.keepDays) || 0),
    ],
  },
  "journal.overflow": {
    tone: "warn",
    count: (e) => Number(e.data?.dropped) || 0,
    detail: () => [t("journal.value.overflow", { limit: 600 })],
  },

  /* Access. */
  "auth.signin.succeeded": {
    detail: (e) => [
      ...(e.data?.method === "first_login_password" ? [journalValue("method", "first_login_password")] : []),
      ...(e.data?.remembered ? [t("journal.detail.remembered")] : []),
    ],
  },
  "auth.signin.failed": {
    tone: "warn",
    detail: (e) => [e.data?.method === "first_login_password" ? t("journal.detail.wrongFirstLogin") : t("journal.detail.wrongCredentials")],
  },
  "auth.signin.blocked": {
    tone: "warn",
    detail: (e) => [t("journal.detail.waiting", { duration: journalSeconds(e.data?.seconds) })],
  },
  "auth.address.locked": {
    tone: "warn",
    detail: (e) => [t("journal.detail.lockedFor", { duration: journalSeconds(e.data?.seconds) })],
  },
  "auth.pin.failed": {
    tone: "warn",
    detail: (e) => (e.data?.reason ? [journalValue("reason", e.data.reason)] : [tn("journal.detail.attemptsLeft", Number(e.data?.remaining) || 0)]),
  },
  "auth.device.forgotten": {
    tone: "warn",
    detail: () => [t("journal.detail.backToPassword")],
  },
  "auth.devices.forgotten": {
    count: (e) => Number(e.data?.devices) || 0,
  },
  "auth.password.changed": {
    detail: (e) => [
      ...(e.data?.first ? [t("journal.detail.firstPassword")] : []),
      ...(e.data?.systemAccount && e.data.systemAccount !== "untouched" ? [journalValue("systemAccount", e.data.systemAccount)] : []),
    ],
  },
  "auth.pin.set": {
    detail: (e) => (e.data?.replaced ? [t("journal.detail.pinReplaced")] : []),
  },
  "auth.pin.removed": {
    detail: (e) => (Number(e.data?.devices) ? [tn("journal.detail.devicesForgotten", Number(e.data.devices))] : []),
  },
  "auth.recheck.failed": {
    tone: "warn",
    detail: (e) => [
      journalValue("route", e.data?.route),
      ...(e.data?.locked ? [t("journal.detail.lockedFor", { duration: journalSeconds(e.data.locked) })] : []),
    ],
  },
  "auth.setup.completed": {
    detail: (e) => (e.data?.activated ? [t("journal.detail.activated")] : []),
  },
  "terms.accepted": {
    detail: (e) => [
      ...(e.data?.version ? [t("journal.detail.termsVersion", { date: journalTermsDate(e.data.version) })] : []),
      ...(e.data?.previous ? [t("journal.detail.termsPrevious", { date: journalTermsDate(e.data.previous) })] : []),
    ],
  },
  "security.origin.refused": {
    tone: "warn",
    detail: (e) => [{ code: `${e.data?.method ?? ""} ${e.data?.path ?? ""}`.trim() }, ...(e.data?.origin ? [{ code: String(e.data.origin) }] : [])],
  },
  "security.preview.refused": {
    tone: "warn",
  },
  // A competence whose SKILL.md held more than a name and a description:
  // which one, and what was taken out of the folder the engine reads.
  "skill.header.cleaned": {
    tone: "warn",
    detail: (e) => [
      ...(e.target?.id ? [{ code: String(e.target.id) }] : []),
      ...(Array.isArray(e.data?.removed) ? e.data.removed.map((name) => ({ code: String(name) })) : []),
    ],
  },

  /* What an agent may do. */
  "agent.rights.changed": {
    params: (e) => ({ name: journalTargetName(e) }),
    detail: (e) => [
      ...journalListChange(e.data?.granted, e.data?.revoked, journalRightLabel),
      ...(Array.isArray(e.data?.changed) && e.data.changed.length ? [t("journal.detail.changed", { what: e.data.changed.map(journalRightLabel).join(", ") })] : []),
    ],
  },
  "agent.skills.changed": {
    params: (e) => ({ name: journalTargetName(e) }),
    detail: (e) => journalListChange(e.data?.added, e.data?.removed),
  },
  "agent.services.changed": {
    params: (e) => ({ name: journalTargetName(e) }),
    detail: (e) => journalListChange(e.data?.added, e.data?.removed),
  },
  "agent.autoapprove.changed": {
    variants: ["on", "off"],
    variant: (e) => (e.data?.on ? "on" : "off"),
    params: (e) => ({ name: journalTargetName(e) }),
    tone: "warn",
    detail: (e) => (e.data?.on ? [t("journal.detail.autoApproveOn")] : []),
  },
  "agent.patterns.changed": {
    params: (e) => ({ name: journalTargetName(e) }),
    detail: (e) => [
      ...(Array.isArray(e.data?.added) ? e.data.added.map((pattern) => ({ code: `+ ${pattern}` })) : []),
      ...(Array.isArray(e.data?.removed) ? e.data.removed.map((pattern) => ({ code: `− ${pattern}` })) : []),
    ],
  },
  "agent.autoapprove.callers": {
    params: (e) => ({ name: journalTargetName(e) }),
    tone: "warn",
    detail: (e) => journalListChange(e.data?.added, e.data?.removed, (id) => (state.agents ?? []).find((agent) => agent.id === id)?.name ?? id),
  },
  "agent.engine.changed": {
    params: (e) => ({ name: journalTargetName(e) }),
    detail: (e) => [
      ...(e.data && "accountTo" in e.data ? [t("journal.detail.fromTo", { from: e.data.accountFrom ?? "—", to: e.data.accountTo ?? "—" })] : []),
      ...(e.data && "modelTo" in e.data ? [t("journal.detail.fromTo", { from: e.data.modelFrom || t("journal.detail.defaultModel"), to: e.data.modelTo || t("journal.detail.defaultModel") })] : []),
    ],
  },
  "agent.role.edited": {
    params: (e) => ({ name: journalTargetName(e) }),
    detail: (e) => [journalValue("by", e.data?.by)],
  },

  /* The life of an agent, under the name it had then: the column of the
     target gives the one it has now. */
  "agent.created": {
    variants: ["system", "tool", "duplicate", "import", "starter"],
    variant: (e) => String(e.data?.via ?? ""),
    params: (e) => ({ name: e.target?.name ?? journalLineAgent(e), from: String(e.data?.copyOf ?? "") }),
    detail: (e) => journalPluginDetail(e),
  },
  "agent.deleted": {
    variants: ["tool"],
    variant: (e) => String(e.data?.via ?? ""),
    params: (e) => ({ name: e.target?.name ?? journalLineAgent(e) }),
    tone: "warn",
    detail: (e) => (e.data?.via === "tool" ? journalPluginDetail(e) : [t("journal.detail.agentGone")]),
  },
  "agent.renamed": {
    params: (e) => ({ oldName: String(e.data?.oldName ?? e.data?.oldId ?? ""), name: e.target?.name ?? journalLineAgent(e) }),
    detail: (e) => (e.data?.oldId && e.data?.newId ? [t("journal.detail.newId", { from: e.data.oldId, to: e.data.newId })] : []),
  },
  // A system agent switched off or on from its page (2026-11-01 to 2026-11-14): the lines of that time.
  "agent.disabled": { params: (e) => ({ name: journalTargetName(e) }), tone: "warn" },
  "agent.enabled": { params: (e) => ({ name: journalTargetName(e) }) },
  "agent.turn.failed": {
    params: (e) => ({ name: journalLineAgent(e) }),
    tone: "bad",
    detail: (e) => {
      // The engine's own failure gives an error class and its message; the others, the error said.
      const said = e.data?.failure === "exception" ? [e.data?.error, e.data?.message].filter(Boolean).join(": ") : e.data?.error;
      return [
        journalValue("failure", e.data?.failure),
        ...(e.data?.httpStatus ? [t("journal.detail.apiStatus", { status: e.data.httpStatus })] : []),
        ...(said ? [{ code: String(said) }] : []),
      ];
    },
  },
  "agent.turn.interrupted": {
    variants: ["timeout"],
    variant: (e) => String(e.data?.reason ?? ""),
    params: (e) => ({ name: journalLineAgent(e) }),
    detail: (e) => (e.data?.reason === "timeout" ? [tn("journal.detail.timeLimit", Number(e.data?.minutes) || 0)] : []),
  },
  "agent.worker.crashed": {
    params: (e) => ({ name: journalLineAgent(e) }),
    tone: "bad",
    detail: (e) => [t("journal.detail.restarting"), ...journalExitDetail(e)],
  },
  "agent.worker.gaveUp": {
    params: (e) => ({ name: journalLineAgent(e) }),
    tone: "bad",
    detail: (e) => [
      ...(Number(e.data?.crashes) ? [tn("journal.detail.crashes", Number(e.data.crashes), { duration: journalSeconds(e.data?.within) })] : []),
      t("journal.detail.wakesOnMessage"),
      ...journalExitDetail(e),
    ],
  },

  /* The user's computers (server/computers.ts): the target is the computer. */
  "computer.connected": {
    params: (e) => ({ name: journalTargetName(e) }),
    detail: (e) => [...(e.data?.os ? [{ code: String(e.data.os) }] : []), ...(e.data?.user ? [t("computers.user", { user: String(e.data.user) })] : [])],
  },
  /* A PDF an agent downloaded by its address (pdf-tool.ts). */
  "web.downloaded": { params: (e) => ({ name: String(e.data?.name ?? "") }), detail: (e) => [{ code: String(e.data?.site ?? "") }] },
  "web.download.refused": { tone: "warn", detail: (e) => [{ code: String(e.data?.site ?? "") }, journalValue("downloadReason", e.data?.reason)] },
  "goal.paused": { detail: (e) => [journalValue("goalReason", e.data?.reason)] },
  "computer.disconnected": { params: (e) => ({ name: journalTargetName(e) }) },
  "computer.command": {
    params: (e) => ({ name: journalTargetName(e) }),
    detail: (e) => [
      { code: String(e.data?.command ?? "") },
      ...(e.data?.admin ? [t("computers.cap.admin")] : []),
      ...(e.data?.exitCode !== undefined && e.data.exitCode !== 0 ? [t("journal.detail.exitCode", { code: e.data.exitCode ?? "?" })] : []),
    ],
  },
  "computer.command.refused": {
    params: (e) => ({ name: journalTargetName(e) }),
    tone: "warn",
    detail: (e) => [{ code: String(e.data?.command ?? "") }, journalValue("computerReason", e.data?.reason)],
  },
  "computer.file.read": {
    params: (e) => ({ name: journalTargetName(e) }),
    detail: (e) => [{ code: String(e.data?.path ?? "") }],
  },
  "computer.file.written": {
    params: (e) => ({ name: journalTargetName(e) }),
    detail: (e) => [{ code: String(e.data?.path ?? "") }, ...(e.data?.bytes !== undefined ? [`${e.data.bytes} B`] : [])],
  },
  "computer.screen": {
    params: (e) => ({ name: journalTargetName(e) }),
    detail: (e) => [
      { code: String(e.data?.action ?? "") },
      ...(e.data?.width ? [`${e.data.width}×${e.data.height}`] : []),
      ...(e.data?.steps ? [`${e.data.done ?? 0}/${e.data.steps}`] : []),
      ...(e.data?.reason ? [journalValue("computerReason", e.data.reason)] : []),
    ],
  },
  "computer.stopped": {
    tone: "warn",
    detail: (e) => [tn("journal.detail.computerCalls", Number(e.data?.calls) || 0)],
  },

  /* Approvals and refusals. */
  "approval.granted": {
    variants: JOURNAL_APPROVAL_VARIANTS,
    variant: journalApprovalVariant,
    detail: (e) => [
      ...(e.data?.command ? [{ code: String(e.data.command) }] : []),
      ...(e.data?.remember === "session" ? [journalValue("remember", "session")] : []),
      ...(e.data?.remember === "pattern" ? [t("journal.detail.rememberPattern", { pattern: String(e.data.pattern ?? "") })] : []),
    ],
  },
  "approval.refused": {
    variants: JOURNAL_APPROVAL_VARIANTS,
    variant: journalApprovalVariant,
    detail: (e) => (e.data?.command ? [{ code: String(e.data.command) }] : []),
  },
  "session.folder.set": {
    detail: (e) => [{ code: String(e.data?.path ?? "") }, e.data?.computer ? t("chat.workFolder.onComputer", { computer: String(e.data.computer) }) : "", t(e.data?.mode === "read" ? "chat.workFolder.read" : "chat.workFolder.write")],
  },
  "command.executed": {
    detail: (e) => [
      { code: String(e.data?.command ?? "") },
      journalValue("approval", e.data?.approval),
      ...(e.data?.exitCode !== undefined && e.data.exitCode !== 0 ? [t("journal.detail.exitCode", { code: e.data.exitCode ?? "?" })] : []),
    ],
  },
  "tool.denied": {
    variants: ["files", "command", "service", "agents", "memory", "schedule", "subtasks", "computer", "skill", "other"],
    variant: (e) => String(e.data?.kind ?? "other"),
    tone: "warn",
    detail: (e) => {
      const subject = e.data?.file_path ?? e.data?.path ?? e.data?.notebook_path ?? e.data?.command ?? e.data?.url ?? e.data?.pattern ?? e.data?.service;
      return subject ? [{ code: String(subject) }] : [];
    },
  },
  "rules.denyPatterns.changed": {
    detail: (e) => [
      ...(Array.isArray(e.data?.added) ? e.data.added.map((pattern) => ({ code: `+ ${pattern}` })) : []),
      ...(Array.isArray(e.data?.removed) ? e.data.removed.map((pattern) => ({ code: `− ${pattern}` })) : []),
    ],
  },
  "agents.rules.changed": {
    variants: ["custom", "shipped"],
    variant: (e) => (e.data?.custom ? "custom" : "shipped"),
  },

  /* The system. */
  "settings.changed": {
    detail: (e) => {
      const changes = Array.isArray(e.data?.changes) ? e.data.changes : [];
      const shown = changes.slice(0, 3).map((change) => t("journal.detail.setting", { label: journalSettingLabel(change.key), change: journalSettingChange(change.from, change.to) }));
      return changes.length > 3 ? [...shown, t("journal.detail.more", { count: changes.length - 3 })] : shown;
    },
  },
  "network.listen.changed": {
    detail: (e) => [
      { code: `${e.data?.hostFrom ?? "?"}:${e.data?.portFrom ?? "?"} → ${e.data?.hostTo ?? "?"}:${e.data?.portTo ?? "?"}` },
      t("journal.detail.atNextStart"),
    ],
  },
  "account.added": {
    params: (e) => ({ name: e.data?.label ?? "" }),
    detail: (e) => [journalValue("provider", e.data?.provider), ...(e.data?.active ? [t("journal.detail.defaultAccount")] : [])],
  },
  "account.changed": {
    variants: ["named", "provider"],
    variant: (e) => (e.data?.label ? "named" : "provider"),
    params: (e) => ({ name: e.data?.label ?? "", provider: journalValue("provider", e.data?.provider) }),
    detail: (e) => (e.data?.access || e.data?.engine ? [t("journal.detail.accessChanged")] : []),
  },
  "account.removed": {
    params: (e) => ({ name: e.data?.label ?? "" }),
  },
  "account.activated": {
    params: (e) => ({ name: e.data?.label ?? "" }),
    detail: () => [t("journal.detail.newAgentsUseIt")],
  },
  "backup.downloaded": {
    tone: (e) => (e.data?.secrets ? "warn" : undefined),
    detail: (e) => journalBackupDetail(e),
  },
  "backup.written": {
    tone: (e) => (e.data?.secrets ? "warn" : undefined),
    detail: (e) => [...(e.data?.file ? [{ code: String(e.data.file) }] : []), ...journalBackupDetail(e)],
  },
  "backup.failed": {
    tone: "bad",
    detail: (e) => (e.data?.message ? [{ code: String(e.data.message) }] : []),
  },
  "restore.applied": {
    detail: (e) => [
      tn("journal.detail.files", Number(e.data?.files) || 0),
      t("journal.detail.setAside"),
      // The groups of the machine's settings taken from the archive, if any.
      ...(e.data?.config
        ? [t("journal.detail.settingsTaken", { list: String(e.data.config).split(",").map((id) => (I18n.has(`backup.config.${id}`) ? t(`backup.config.${id}`) : id)).join(", ") })]
        : []),
    ],
  },
  "restore.failed": {
    tone: "bad",
    detail: (e) => (e.data?.message ? [{ code: String(e.data.message) }] : []),
  },
  // Profiles (2026-11-26): `profile` is the name of the one the line is about.
  "profile.created": {
    params: (e) => ({ name: String(e.data?.profile ?? "") }),
    detail: (e) => [e.data?.source === "copy" && e.data?.original ? t("journal.detail.copyOf", { name: String(e.data.original) }) : journalValue("source", e.data?.source)],
  },
  "profile.renamed": {
    params: (e) => ({ name: String(e.data?.profile ?? ""), oldName: String(e.data?.oldName ?? "") }),
  },
  "profile.deleted": {
    tone: "warn",
    params: (e) => ({ name: String(e.data?.profile ?? "") }),
  },
  "profile.switching": {
    params: (e) => ({ name: String(e.data?.profile ?? "") }),
    detail: (e) => (e.data?.left ? [t("journal.detail.leaving", { name: String(e.data.left) })] : []),
  },
  "profile.switched": {
    params: (e) => ({ name: String(e.data?.profile ?? "") }),
    detail: (e) => (e.data?.left ? [t("journal.detail.leaving", { name: String(e.data.left) })] : []),
  },
  "profile.switch.failed": {
    tone: "bad",
    detail: (e) => (e.data?.message ? [{ code: String(e.data.message) }] : []),
  },
  "update.available": {
    variants: ["engine", "version", "changes"],
    variant: (e) => (e.data?.engine ? "engine" : e.data?.version ? "version" : "changes"),
    params: (e) => ({ version: e.data?.engine ?? e.data?.version ?? "" }),
    count: (e) => Number(e.data?.commits) || 0,
  },
  "update.started": {
    variants: ["engine", "allkin"],
    variant: (e) => (e.data?.engineOnly ? "engine" : "allkin"),
    detail: (e) => [journalVersions(e)],
  },
  "update.completed": {
    variants: ["engine", "allkin"],
    variant: (e) => (e.data?.engineOnly ? "engine" : "allkin"),
    detail: (e) => [journalVersions(e)],
  },
  "update.failed": {
    tone: "bad",
    detail: (e) => [
      ...(e.data?.step ? [journalValue("step", e.data.step)] : []),
      ...(e.data?.message ? [{ code: String(e.data.message) }] : []),
    ],
  },
  "system.emergency.on": {
    tone: "warn",
    detail: () => [t("journal.detail.allStopped")],
  },
  /* The date and time of the machine (Settings › System). */
  "time.zone.changed": {
    params: (e) => ({ zone: String(e.data?.to ?? "") }),
    detail: (e) => (e.data?.from ? [{ code: t("journal.detail.fromTo", { from: String(e.data.from), to: String(e.data?.to ?? "") }) }] : []),
  },
  "time.sync.changed": {
    variants: ["on", "off"],
    variant: (e) => (e.data?.on ? "on" : "off"),
    tone: (e) => (e.data?.on ? undefined : "warn"),
  },
  "time.failed": {
    variants: ["zone", "sync"],
    variant: (e) => String(e.data?.what ?? ""),
    tone: "warn",
    detail: (e) => [...(e.data?.zone ? [{ code: String(e.data.zone) }] : []), ...(e.data?.errorCode ? [{ code: String(e.data.errorCode) }] : [])],
  },
  "network.choice.saved": {
    params: (e) => ({ server: journalValue("server", e.data?.server) }),
    detail: (e) => (e.data?.url ? [{ code: String(e.data.url) }] : []),
  },
  "network.tailscale.connect": {
    variants: ["running", "signin", "waiting"],
    variant: (e) => String(e.data?.status ?? "waiting"),
    detail: (e) => [journalValue("server", e.data?.server), ...(e.data?.withKey ? [t("journal.detail.withKey")] : [])],
  },
  "network.tailscale.install": {
    detail: (e) => [journalValue("job", e.data?.job)],
  },
  "network.tailscale.failed": {
    tone: "warn",
    params: (e) => ({ action: journalValue("action", e.data?.action) }),
    detail: (e) => (e.data?.errorCode ? [{ code: String(e.data.errorCode) }] : []),
  },
  /* Allkin's firewall (Settings › Network and SSH). */
  "network.firewall.applied": {
    variants: ["off", "allkin", "machine"],
    variant: (e) => String(e.data?.mode ?? ""),
    detail: (e) => [
      ...(e.data?.mode === "allkin" || e.data?.mode === "machine" ? [e.data?.lan ? t("journal.detail.lanOpen") : t("journal.detail.lanClosed")] : []),
      ...(e.data?.mode === "allkin" && e.data?.port ? [t("journal.detail.port", { port: String(e.data.port) })] : []),
      ...(e.data?.startup ? [t("journal.detail.atStartup")] : []),
    ],
  },
  /* Actions on the machine (web/machine.js, 2026-10-26): from the page, the
     member area of the Allkin site, or the network's safety net. */
  "machine.reboot": {
    tone: "warn",
    detail: (e) => [journalValue("via", e.data?.via)],
  },
  "machine.network.restarted": {
    detail: (e) => [journalValue("via", e.data?.via), ...(e.data?.service ? [{ code: String(e.data.service) }] : [])],
  },
  "machine.network.lost": {
    tone: "bad",
    params: (e) => ({ minutes: String(e.data?.minutes ?? 5) }),
  },
  "machine.tailscale.restarted": {
    detail: (e) => [journalValue("via", e.data?.via)],
  },
  "machine.tailscale.reauth": {
    variants: ["running", "signin", "waiting"],
    variant: (e) => String(e.data?.status ?? "waiting"),
    detail: (e) => [journalValue("via", e.data?.via)],
  },
  "machine.action.failed": {
    tone: "warn",
    params: (e) => ({ action: journalValue("machineAction", e.data?.action) }),
    detail: (e) => [journalValue("via", e.data?.via), ...(e.data?.errorCode ? [{ code: String(e.data.errorCode) }] : [])],
  },
  "network.firewall.rolledBack": {
    tone: "warn",
    params: (e) => ({ mode: journalValue("firewall", e.data?.mode) }),
    detail: (e) => [e.data?.startup ? t("journal.detail.stoppedDuringTrial") : t("journal.detail.notConfirmed")],
  },
  "network.firewall.failed": {
    tone: "warn",
    params: (e) => ({ action: journalValue("firewallAction", e.data?.action) }),
    detail: (e) => (e.data?.errorCode ? [{ code: String(e.data.errorCode) }] : []),
  },
  "network.firewall.installed": {
    detail: (e) => (e.data?.manager ? [{ code: String(e.data.manager) }] : []),
  },

  /* The machine's SSH server (Settings › Network and SSH). A key is named by its
     comment, then its fingerprint. */
  "ssh.settings.changed": {
    tone: (e) => (e.data?.passwords === true || e.data?.root === "yes" ? "warn" : undefined),
    detail: (e) => [
      ...(e.data?.port !== undefined ? [t("journal.detail.port", { port: String(e.data.port) })] : []),
      ...(e.data?.passwords !== undefined ? [e.data.passwords ? t("journal.detail.passwordsOn") : t("journal.detail.passwordsOff")] : []),
      ...(e.data?.root !== undefined ? [journalValue("sshRoot", e.data.root)] : []),
      ...(e.data?.keptPorts ? [t("journal.detail.keptPorts", { ports: String(e.data.keptPorts) })] : []),
      ...(e.data?.closedPorts ? [t("journal.detail.closedPorts", { ports: String(e.data.closedPorts) })] : []),
    ],
  },
  "ssh.key.added": { detail: (e) => journalSshKey(e) },
  "ssh.key.generated": { detail: (e) => journalSshKey(e) },
  "ssh.key.removed": { detail: (e) => journalSshKey(e) },
  "ssh.failed": {
    tone: "warn",
    params: (e) => ({ action: journalValue("sshAction", e.data?.action) }),
    detail: (e) => (e.data?.errorCode ? [{ code: String(e.data.errorCode) }] : []),
  },

  /* The files of the machine, changed by hand (the explorer in normal mode):
     the item is the target, by its absolute path. */
  "explorer.changed": {
    // "writeRoot": saved with root's rights ("Edit as root", src/allkin-admin.ts).
    variants: ["write", "writeRoot", "mkdir", "upload", "bin", "erase", "empty", "move", "copy", "archive", "extract"],
    variant: (e) => (e.data?.root ? `${String(e.data?.action ?? "")}Root` : String(e.data?.action ?? "")),
    tone: (e) => (e.data?.root || e.data?.action === "erase" || e.data?.action === "empty" ? "warn" : undefined),
    detail: (e) => journalAllkinDetail(e),
  },
  "explorer.refused": {
    variants: ["readOnly", "secret", "system", "special", "journal", "sudoers", "holds"],
    variant: (e) => String(e.data?.reason ?? ""),
    tone: "warn",
    detail: (e) => [...(e.data?.action ? [journalValue("action", e.data.action)] : []), ...(e.data?.holds ? [{ code: String(e.data.holds) }] : [])],
  },

  /* The Actions (2026-10-22): the action as target, under the name it had
     then; a run is signed by the action. An `allkin run` no action matched
     is about its agent ("unnamed"). */
  "action.created": {
    params: (e) => ({ name: journalTargetName(e) }),
    detail: (e) => journalActionDetail(e),
  },
  "action.changed": {
    params: (e) => ({ name: journalTargetName(e) }),
    detail: (e) => [
      ...(Array.isArray(e.data?.changed) && e.data.changed.length ? [t("journal.detail.changed", { what: e.data.changed.map(journalActionField).join(", ") })] : []),
      ...journalActionDetail(e),
    ],
  },
  "action.deleted": {
    params: (e) => ({ name: journalTargetName(e) }),
    detail: (e) => journalActionDetail(e),
  },
  "action.ran": {
    variants: ["unnamed"],
    variant: (e) => (e.target?.kind === "task" ? "" : "unnamed"),
    params: (e) => ({ name: journalTargetName(e) }),
    detail: (e) => [...journalActionDetail(e), ...journalRelaunches(e), ...(e.data?.duration !== undefined ? [journalSeconds(e.data.duration)] : [])],
  },
  "action.failed": {
    variants: ["unnamed"],
    variant: (e) => (e.target?.kind === "task" ? "" : "unnamed"),
    params: (e) => ({ name: journalTargetName(e) }),
    tone: "bad",
    detail: (e) => [
      e.data?.reason === "timeout" ? tn("journal.detail.timeLimit", Number(e.data?.minutes) || 0) : journalValue("reason", e.data?.reason),
      // Until it is done: why the work stopped before its end.
      ...(e.data?.goal ? [journalValue("goalReason", e.data.goal)] : []),
      ...(e.data?.message ? [{ code: String(e.data.message) }] : []),
      ...journalActionDetail(e),
      ...journalRelaunches(e),
    ],
  },
  "action.skipped": {
    variants: ["unnamed"],
    variant: (e) => (e.target?.kind === "task" ? "" : "unnamed"),
    params: (e) => ({ name: journalTargetName(e) }),
    tone: "warn",
    detail: (e) => [journalValue("reason", e.data?.reason), ...journalActionDetail(e)],
  },
  // A device of Home Assistant did what an action waits for (src/ha-watch.ts).
  "homeassistant.state": {
    params: (e) => ({ name: journalTargetName(e), device: String(e.data?.name ?? e.data?.entity ?? ""), state: String(e.data?.state ?? "") }),
  },
  // A mailbox an action waits on received mail (src/mail-watch.ts).
  "mail.received": {
    count: (e) => Number(e.data?.count) || 0,
    params: (e) => ({ name: journalTargetName(e) }),
  },
};

/** What an action's line says after its sentence: at its time or on an
 *  event, which one, and how many lines a run was given. */
function journalActionDetail(e) {
  return [
    ...(e.data?.trigger ? [journalValue("trigger", e.data.trigger)] : []),
    ...(e.data?.event ? [actionEventName(String(e.data.event))] : []),
    ...(Number(e.data?.events) > 1 ? [tn("journal.detail.events", Number(e.data.events))] : []),
  ];
}

/** How many times a run "until it is done" was sent back to work. */
function journalRelaunches(e) {
  const count = Number(e.data?.relaunches) || 0;
  return count > 0 ? [tn("journal.detail.relaunches", count)] : [];
}

/** A field of an action, as its window names it. */
function journalActionField(field) {
  return I18n.has(`journal.actionField.${field}`) ? t(`journal.actionField.${field}`) : String(field);
}

/** Whether an action may wait for this type: the twin of canTriggerAction
 *  (src/journal-events.ts) — not an action's own line, nor a server going down. */
function journalCanTrigger(type) {
  if (typeof type !== "string" || type.startsWith("action.")) return false;
  if (["journal.overflow", "system.stopped", "system.restarting", "system.crashed"].includes(type)) return false;
  return cronEventTypes ? cronEventTypes.some((one) => one.type === type) : true;
}

/** An SSH key of a line: its comment, then the head of its fingerprint (the
 *  server keeps no more of it, see keyData in server/ssh-routes.ts). */
function journalSshKey(e) {
  return [...(e.data?.comment ? [String(e.data.comment)] : []), ...(e.data?.fingerprint ? [{ code: `${String(e.data.fingerprint)}…` }] : [])];
}

/** The folder an item came from or went to, beside the explorer: the shared
 *  folder, or an agent's files (by the name it has now). */
function journalScopeName(scope) {
  return scope === SHARE_SCOPE ? t("share.name") : journalAgent(scope)?.name ?? String(scope);
}

/** What a change made in the explorer did besides its target: where the item came
 *  from or went, the file an upload brought, where a deletion put it, how
 *  much an archive or the bin held. */
function journalAllkinDetail(e) {
  const here = String(e.target?.id ?? "");
  const elsewhere = (scope, path) => (scope && scope !== ALLKIN_SCOPE ? `${journalScopeName(scope)} · ${path}` : String(path));
  if (e.data?.from) return [{ code: t("journal.detail.fromTo", { from: elsewhere(e.data.fromScope, e.data.from), to: here }) }];
  if (e.data?.to) return [{ code: t("journal.detail.fromTo", { from: here, to: elsewhere(e.data.toScope, e.data.to) }) }];
  if (e.data?.name) return [{ code: String(e.data.name) }];
  if (e.data?.binned) return [{ code: String(e.data.binned) }];
  if (e.data?.files !== undefined) return [tn("journal.detail.files", Number(e.data.files) || 0)];
  if (e.data?.items !== undefined) return [tn("journal.detail.items", Number(e.data.items) || 0)];
  return [];
}

/** A setting, as the Settings name it. */
function journalSettingLabel(key) {
  if (I18n.has(`journal.setting.${key}`)) return t(`journal.setting.${key}`);
  // The rights of a new agent are the rights of the agent page.
  return I18n.has(`journal.right.${key}`) ? t(`journal.right.${key}`) : String(key);
}

/** A value of a setting, as a person reads it. */
function journalSettingValue(value) {
  if (value === null || value === undefined || value === "") return "—";
  if (typeof value === "boolean") return value ? t("common.yes") : t("common.no");
  if (Array.isArray(value)) return value.length ? value.join(", ") : "—";
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

/** Before → after; for a group (the automatic backup, the notifications),
 *  only what changed in it. */
function journalSettingChange(from, to) {
  if (from && to && typeof from === "object" && typeof to === "object" && !Array.isArray(from) && !Array.isArray(to)) {
    const keys = [...new Set([...Object.keys(from), ...Object.keys(to)])].filter((key) => JSON.stringify(from[key]) !== JSON.stringify(to[key]));
    return keys.map((key) => `${journalSettingLabel(key)} ${journalSettingValue(from[key])} → ${journalSettingValue(to[key])}`).join(", ");
  }
  return `${journalSettingValue(from)} → ${journalSettingValue(to)}`;
}

/** What a backup held: its size, its parts, the secrets in clear. */
function journalBackupDetail(e) {
  return [
    ...(Number(e.data?.bytes) ? [formatSize(Number(e.data.bytes))] : []),
    ...(e.data?.part && e.data.part !== "all" ? [journalValue("part", e.data.part)] : []),
    ...(e.data?.data ? [t("journal.detail.withAgentFiles")] : []),
    ...(e.data?.uploads ? [t("journal.detail.withUploads")] : []),
    ...(e.data?.secrets ? [t("journal.detail.withSecrets")] : []),
  ];
}

/** "1.0.0-alpha.1 → 1.0.0-alpha.2". */
function journalVersions(e) {
  return t("journal.detail.fromTo", { from: e.data?.versionFrom ?? "?", to: e.data?.versionTo ?? "?" });
}

/** The date of a version of the terms of use (YYYY-MM-DD), in the language
 *  shown: app.js's termsDate, read at display. */
function journalTermsDate(version) {
  return typeof termsDate === "function" ? termsDate(String(version)) : String(version);
}

/** The text of a known value of a field (previous: "abrupt" → "after an
 *  abrupt stop"), or the value itself. */
function journalValue(field, value) {
  const key = `journal.value.${field}.${value}`;
  return I18n.has(key) ? t(key) : String(value ?? "");
}

function journalDay(day) {
  if (typeof day !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return String(day ?? "");
  return new Date(`${day}T12:00:00`).toLocaleDateString(I18n.locale, { day: "numeric", month: "long", year: "numeric" });
}

/** What the sentence of a type without parameters of its own may name: the
 *  target of the line — an agent, a service, a mission, an action — and the
 *  computer the line holds. Without it "{name}" stayed as written in the
 *  sentences of the browser, the missions, the machines over SSH
 *  (2026-12-18). */
function journalDefaultParams(entry) {
  return {
    name: journalTargetName(entry),
    ...(typeof entry.data?.computer === "string" ? { computer: entry.data.computer } : {}),
  };
}

/** The sentence of a line, in the language in force; null for a type this
 *  page does not know. */
function journalSentence(entry) {
  const spec = JOURNAL_TYPES[entry.type];
  let key = `journal.type.${entry.type}`;
  if (spec?.variant) {
    const variant = spec.variant(entry);
    if (I18n.has(`${key}.${variant}`) || I18n.has(`${key}.${variant}.other`)) key = `${key}.${variant}`;
  }
  const params = spec?.params ? spec.params(entry) : journalDefaultParams(entry);
  if (spec?.count) {
    const count = spec.count(entry);
    if (I18n.has(`${key}.one`) || I18n.has(`${key}.other`)) return tn(key, count, params);
  }
  if (I18n.has(key)) return t(key, params);
  return null;
}

/** What follows the sentence: pieces of text or code, the empty ones dropped. */
function journalDetail(entry) {
  const spec = JOURNAL_TYPES[entry.type];
  if (!spec?.detail) return [];
  try {
    return spec.detail(entry).filter((piece) => (typeof piece === "string" ? piece.trim() : piece?.code));
  } catch {
    return [];
  }
}

/** The values of a field that have a text of their own (journalValue). */
const JOURNAL_VALUES = {
  downloadReason: ["address", "forbidden-site", "blocked-network", "unresolved", "refused", "unreachable", "too-large", "not-a-pdf", "failed"],
  goalReason: ["user", "needs_user", "impossible", "idle", "limit", "failed", "disabled"],
  previous: ["none", "stopped", "restarting", "crashed", "abrupt"],
  source: ["empty", "copy", "archive"],
  reason: ["update", "engine", "restore", "profile", "size", "unknown_device", "pin", "timeout", "limit", "paused", "running", "goal", "agent", "error"],
  trigger: ["schedule", "event"],
  phase: ["start"],
  method: ["password", "first_login_password"],
  systemAccount: ["changed", "failed"],
  route: ["/api/pin", "/api/settings/password"],
  by: ["user", "agent"],
  remember: ["session", "pattern"],
  approval: ["asked", "list", "ahead"],
  kind: ["files", "command", "service", "agents", "memory", "schedule", "subtasks", "computer", "other"],
  computerReason: ["offline", "disconnected", "cancelled", "timeout", "forbidden", "confirm-refused", "locked", "not-found", "too-large", "unsupported", "user-active", "secure-desktop", "no-display", "stale-ref", "failed"],
  provider: ["anthropic", "anthropic-account", "openrouter", "deepseek", "zai", "moonshot", "minimax", "nvidia", "groq", "openai", "gemini", "mistral", "xai", "ollama", "lmstudio", "litellm", "custom", "openai-format"],
  server: ["tailscale", "headscale", "allkin"],
  status: ["running", "signin", "waiting"],
  job: ["running", "done", "failed"],
  action: ["connect", "disconnect", "logout", "install", "write", "mkdir", "upload", "delete", "move", "copy", "archive", "extract", "empty"],
  part: ["all", "core", "data", "uploads"],
  channel: ["git", "release"],
  step: ["fetch", "merge", "deps", "engine", "build", "download", "unpack", "switch", "restart"],
  failure: ["execution", "maxTurns", "budget", "structuredOutput", "api", "exception", "other"],
  via: ["system", "tool", "duplicate", "import", "starter"],
};

/** For each word typed, what holds it in the language of the page — the
 *  server sees codes only: the types whose sentence holds it ("démarré" finds
 *  the starts) and the values whose text does ("plantage" finds `crashed`).
 *  Case and accents aside. */
function journalWordHints(words) {
  const plain = (text) => String(text).normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  const sentences = Object.entries(JOURNAL_TYPES).map(([type, spec]) => {
    const keys = [`journal.type.${type}`, ...(spec.variants ?? []).map((variant) => `journal.type.${type}.${variant}`)];
    const texts = keys
      .flatMap((key) => [key, `${key}.one`, `${key}.other`])
      .filter((key) => I18n.has(key))
      .map((key) => t(key, { count: "", name: "" }));
    return [type, plain(texts.join(" "))];
  });
  const values = Object.entries(JOURNAL_VALUES).flatMap(([field, list]) =>
    list.map((value) => [value, plain(journalValue(field, value))]),
  );
  const map = {};
  for (const word of words) {
    const wanted = plain(word);
    const types = sentences.filter(([, text]) => text.includes(wanted)).map(([type]) => type);
    const found = values.filter(([, text]) => text.includes(wanted)).map(([value]) => value);
    if (types.length || found.length) map[word] = { t: types, v: [...new Set(found)] };
  }
  return map;
}

/* ---- Who, and on what --------------------------------------------------- */

function journalAgent(id) {
  return state.agents.find((agent) => agent.id === id) ?? null;
}

/** The lines written for someone who is not signed in: the server signs them
 *  with the request, like the owner's, but their author is an address — a
 *  failed sign-in may come from anywhere (2026-10-22). */
const JOURNAL_STRANGER_TYPES = new Set(["auth.signin.failed", "auth.signin.blocked", "auth.address.locked"]);

/** Who acted on a line, as the page shows it. */
function journalActorOf(entry) {
  return entry.actor?.kind === "user" && JOURNAL_STRANGER_TYPES.has(entry.type) ? { ...entry.actor, stranger: true } : entry.actor;
}

/** The name of who acted, as a person reads it. */
function journalActorName(actor) {
  switch (actor?.kind) {
    case "user":
      if (actor.stranger) return actor.ip || t("journal.actor.someone");
      return t("journal.actor.you");
    case "agent":
      return journalAgent(actor.id)?.name ?? actor.id;
    case "tool":
      return PLUGIN_APPS.find((app) => app.key === actor.id || app.id === actor.id)?.name ?? actor.id;
    case "cli":
      return t("journal.actor.cli");
    case "schedule":
      return t("journal.actor.schedule");
    case "webhook":
      return t("journal.actor.webhook");
    default:
      return t("journal.actor.system");
  }
}

/** What else is known of who acted: the device and the address for the
 *  owner, the kind for the others. */
function journalActorNote(actor) {
  if (actor?.kind === "user") {
    const device = [actor.os, actor.browser].filter(Boolean).join(" — ") || t("journal.actor.unknownDevice");
    return actor.ip && !actor.stranger ? `${device} · ${actor.ip}` : device;
  }
  const key = `journal.who.${actor?.kind ?? "system"}`;
  return I18n.has(key) ? t(key) : "";
}

/** The tile of who acted: an agent's picture, the owner's, a tool's, the logo. */
function journalActorTile(actor, size = "") {
  const tile = document.createElement("span");
  tile.className = `cron-row-icon jr-ava${size ? ` is-${size}` : ""}`;
  tile.setAttribute("aria-hidden", "true");
  if (actor?.kind === "agent") {
    renderTabRowAvatar(tile, journalAgent(actor.id) ?? { id: actor.id, name: actor.id });
  } else if (actor?.kind === "user" && actor.stranger) {
    tile.innerHTML = journalGlyph("globe-simple");
  } else if (actor?.kind === "user") {
    tile.classList.add("is-avatar");
    renderUserAvatar(tile);
  } else if (actor?.kind === "tool") {
    const app = PLUGIN_APPS.find((one) => one.key === actor.id || one.id === actor.id);
    if (app?.icon) setPluginTile(tile, { icon: app.icon });
    else tile.innerHTML = journalGlyph("wrench");
  } else if (actor?.kind === "cli") tile.innerHTML = journalGlyph("terminal");
  else if (actor?.kind === "schedule") tile.innerHTML = journalGlyph("clock");
  else if (actor?.kind === "webhook") tile.innerHTML = journalGlyph("webhook");
  else {
    const logo = document.createElement("img");
    logo.className = "jr-logo";
    logo.src = "/logo.webp";
    logo.alt = "";
    tile.appendChild(logo);
  }
  return tile;
}

function journalActorEl(actor, { note = true, size = "" } = {}) {
  const wrap = document.createElement("span");
  wrap.className = "jr-actor";
  wrap.appendChild(journalActorTile(actor, size));
  const text = document.createElement("span");
  text.className = "jr-actor-text";
  const name = document.createElement("span");
  name.className = "jr-actor-name";
  name.textContent = journalActorName(actor);
  text.appendChild(name);
  if (note && actor?.kind === "user" && actor.os) {
    const sub = document.createElement("span");
    sub.className = "jr-actor-sub";
    sub.textContent = actor.os;
    text.appendChild(sub);
  }
  wrap.appendChild(text);
  wrap.title = [journalActorName(actor), journalActorNote(actor)].filter(Boolean).join(" — ");
  return wrap;
}

/** Where a target leads, or null: a profile, a conversation, a page. */
function journalTargetOpen(target) {
  if (!target) return null;
  switch (target.kind) {
    case "agent":
      return journalAgent(target.id) ? () => openTab(target.id, "profile") : null;
    case "session":
      return target.agentId && journalAgent(target.agentId) ? () => openHistoryAt(target.agentId, target.id) : null;
    case "plugin":
      return () => void openPluginPage(target.id);
    case "skill":
      return () => openSkillsView();
    case "service":
      return () => openServicesView();
    case "task":
      return () => openCronView();
    case "shortcut":
      return () => openShortcutsView();
    case "mission":
      return () => openMissionsView();
    case "setting":
    case "device":
      return () => {
        if (target.kind === "device") openSettingsView("account", "devices-group");
        else openSettingsView();
      };
    case "file":
      // An item of the machine: its folder, in the explorer.
      if (target.agentId !== ALLKIN_SCOPE || !TAB_VIEWS.has("explorer")) return null;
      return () => openAllkinFolder(target.id.slice(0, target.id.lastIndexOf("/")) || "/");
    default:
      return null;
  }
}

function journalTargetLabel(target) {
  if (target.kind === "agent") return journalAgent(target.id)?.name ?? target.name ?? target.id;
  // A conversation has no name of its own in a line: its agent says which.
  if (target.kind === "session" && !target.name) {
    const agent = target.agentId ? journalAgent(target.agentId)?.name ?? target.agentId : "";
    return agent ? t("journal.target.sessionOf", { agent }) : t("journal.target.session");
  }
  return target.name ?? target.id;
}

function journalTargetEl(target) {
  if (!target) {
    const none = document.createElement("span");
    none.className = "jr-target-none";
    none.textContent = "—";
    return none;
  }
  const open = journalTargetOpen(target);
  const node = document.createElement(open ? "button" : "span");
  node.className = `jr-target${open ? "" : " is-gone"}`;
  if (open) {
    node.type = "button";
    node.addEventListener("click", (e) => {
      e.stopPropagation();
      open();
    });
  }
  node.innerHTML = journalGlyph(JOURNAL_TARGET_GLYPHS[target.kind] ?? "out");
  const label = document.createElement("span");
  label.textContent = journalTargetLabel(target);
  node.appendChild(label);
  node.title = journalTargetLabel(target);
  return node;
}

/* ---- Pieces of a row -------------------------------------------------------- */

function journalLevelEl(level) {
  const node = document.createElement("span");
  node.className = "jr-lvl";
  node.dataset.lvl = level;
  node.title = t(`journal.level.${level}`);
  node.innerHTML = journalGlyph(level === "error" ? "error" : level === "warning" ? "warning" : "info");
  return node;
}

/** The sentence and what follows it: `— detail · detail`. A type this page
 *  does not know shows its code. */
function journalEventEl(entry) {
  const span = document.createElement("span");
  span.className = "jr-event";
  const sentence = journalSentence(entry);
  if (sentence) span.append(sentence);
  else {
    const code = document.createElement("code");
    code.className = "jr-code";
    code.textContent = entry.type;
    span.appendChild(code);
  }
  if (entry.count) {
    const repeat = document.createElement("span");
    repeat.className = "jr-count";
    repeat.dataset.lvl = entry.level;
    repeat.textContent = tn("journal.repeat", entry.count);
    if (entry.since && entry.until) {
      repeat.title = t("journal.repeat.title", { since: journalTime(entry.since), until: journalTime(entry.until) });
    }
    span.appendChild(repeat);
  }
  const detail = journalDetail(entry);
  if (detail.length) {
    const sep = document.createElement("span");
    sep.className = "jr-sep";
    sep.textContent = "—";
    span.appendChild(sep);
    const res = document.createElement("span");
    res.className = "jr-res";
    const spec = JOURNAL_TYPES[entry.type];
    const tone = typeof spec?.tone === "function" ? spec.tone(entry) : spec?.tone;
    if (tone) res.dataset.tone = tone;
    detail.forEach((piece, i) => {
      if (i) res.append(" · ");
      if (typeof piece === "string") res.append(piece);
      else {
        const code = document.createElement("code");
        code.className = "jr-code";
        code.textContent = piece.code;
        res.appendChild(code);
      }
    });
    span.appendChild(res);
  }
  return span;
}

function journalTime(at) {
  return new Date(at).toLocaleTimeString(I18n.locale, { hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

function journalDayKey(at) {
  const d = new Date(at);
  return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
}

/** The day's heading: "Today · Monday 19 October", a weekday further back. */
function journalDayHeading(at) {
  const label = dayLabel(at);
  const long = new Date(at).toLocaleDateString(I18n.locale, { weekday: "long", day: "numeric", month: "long" });
  return label === long ? [label] : [label, long];
}

/* ---- Loading ---------------------------------------------------------------- */

function journalFiltered() {
  return Boolean(journalState.query.trim() || journalState.agent || journalState.span);
}

function journalParams(extra = {}) {
  const params = new URLSearchParams();
  if (journalState.cat !== "all") params.set("cat", journalState.cat);
  const levels = JOURNAL_LEVELS[journalState.levels] ?? [];
  if (levels.length) params.set("level", levels.join(","));
  if (journalState.agent) params.set("agent", journalState.agent);
  if (journalState.span) {
    params.set("from", new Date(journalState.span.from).toISOString());
    params.set("to", new Date(journalState.span.to).toISOString());
  }
  const words = journalState.query.trim().split(/\s+/).filter(Boolean).slice(0, 10);
  if (words.length) {
    params.set("q", words.join(" "));
    const map = journalWordHints(words);
    if (Object.keys(map).length) params.set("qmap", JSON.stringify(map));
  }
  for (const [key, value] of Object.entries(extra)) params.set(key, value);
  return params;
}

/** The first page again, with the counts of the filters. */
async function refreshJournal() {
  const request = ++journalState.request;
  const levels = JOURNAL_LEVELS[journalState.levels] ?? [];
  try {
    const [page, summary] = await Promise.all([
      api(`/api/journal?${journalParams({ limit: String(JOURNAL_PAGE_SIZE) })}`),
      api(`/api/journal/summary${levels.length ? `?level=${levels.join(",")}` : ""}`),
    ]);
    if (request !== journalState.request) return;
    journalState.entries = page.entries;
    journalState.next = page.next;
    journalState.summary = summary;
    journalState.loaded = true;
    journalState.error = "";
    if (journalState.selected && !page.entries.some((e) => e.id === journalState.selected)) journalState.selected = null;
  } catch (err) {
    if (request !== journalState.request) return;
    journalState.error = err.message;
  }
  renderJournalPage();
  // The timeline's marks follow the list's filters.
  void loadSystemMarks();
}

async function loadMoreJournal() {
  if (!journalState.next) return;
  const button = el("journal-more-btn");
  button.disabled = true;
  const request = journalState.request;
  try {
    const page = await api(`/api/journal?${journalParams({ limit: String(JOURNAL_PAGE_SIZE), before: journalState.next })}`);
    if (request !== journalState.request) return;
    const known = new Set(journalState.entries.map((e) => e.id));
    journalState.entries.push(...page.entries.filter((e) => !known.has(e.id)));
    journalState.next = page.next;
  } catch (err) {
    showToast(err.message, "ko");
  } finally {
    button.disabled = false;
  }
  renderJournalTable();
}

/** Walks the whole chain again (the server does): the chip says the result. */
async function checkJournalIntegrity() {
  if (journalState.checking) return;
  journalState.checking = true;
  renderJournalIntegrity();
  try {
    journalState.integrity = await api("/api/journal/integrity");
    journalState.integrityAt = Date.now();
  } catch (err) {
    showToast(err.message, "ko");
  } finally {
    journalState.checking = false;
  }
  renderJournalIntegrity();
  journalWindowRefresh?.();
}

/* ---- The band ------------------------------------------------------------- */

function renderJournalBand() {
  const summary = journalState.summary;
  const counted = summary && !journalFiltered();
  el("journal-cats-label").textContent = journalState.cat === "all" ? t("journal.categories") : t(`journal.cat.${journalState.cat}`);
  el("journal-cats-btn").classList.toggle("is-on", journalState.cat !== "all");
  el("journal-cats-btn").title = counted ? tn("journal.group.count", summary.total) : "";
  el("journal-levels-label").textContent = journalState.levels === "all" ? t("journal.levels") : t(`journal.levels.${journalState.levels}`);
  el("journal-levels-btn").classList.toggle("is-on", journalState.levels !== "all");
  const agentFilter = el("journal-agent-filter");
  agentFilter.replaceChildren();
  agentFilter.classList.toggle("hidden", !journalState.agent);
  if (journalState.agent) {
    const agent = journalAgent(journalState.agent);
    agentFilter.appendChild(journalActorTile({ kind: "agent", id: journalState.agent }, "small"));
    const name = document.createElement("span");
    name.textContent = t("journal.agentFilter", { name: agent?.name ?? journalState.agent });
    const off = document.createElement("button");
    off.type = "button";
    off.className = "jr-agent-filter-off";
    off.title = t("journal.agentFilter.off");
    off.setAttribute("aria-label", t("journal.agentFilter.off"));
    off.innerHTML = journalGlyph("x");
    off.addEventListener("click", () => {
      journalState.agent = null;
      journalState.selected = null;
      void refreshJournal();
    });
    agentFilter.append(name, off);
  }
  renderJournalIntegrity();
}

function renderJournalIntegrity() {
  const chip = el("journal-integrity");
  if (!chip) return;
  const integrity = journalState.integrity;
  const broken = integrity && !integrity.ok;
  chip.dataset.state = journalState.checking ? "checking" : broken ? "broken" : integrity ? "ok" : "unknown";
  chip.innerHTML = journalGlyph(broken ? "seal-warning" : "seal-check");
  const label = document.createElement("span");
  label.className = "page-bar-label";
  if (journalState.checking) label.textContent = t("journal.integrity.checking");
  else if (broken) label.textContent = t("journal.integrity.broken", { date: journalBreakDate(integrity.broken) });
  else if (integrity) label.textContent = t("journal.integrity.ok");
  else label.textContent = t("journal.integrity.unknown");
  chip.appendChild(label);
  chip.title = broken
    ? t("journal.integrity.brokenTitle")
    : integrity
      ? t("journal.integrity.okTitle", { when: formatRelativeTime(journalState.integrityAt) })
      : t("journal.integrity.unknown");
  chip.setAttribute("aria-label", chip.title);
}

/** When the chain breaks: the day of the line, and its time when it reads. */
function journalBreakDate(broken) {
  if (broken?.at) {
    return new Date(broken.at).toLocaleString(I18n.locale, { day: "numeric", month: "numeric", hour: "2-digit", minute: "2-digit" });
  }
  const day = /^(\d{4}-\d{2}-\d{2})#/.exec(broken?.id ?? "")?.[1];
  return day ? new Date(`${day}T12:00:00`).toLocaleDateString(I18n.locale, { day: "numeric", month: "numeric" }) : "?";
}

/** The integrity chip: checks again, and says where a break is. */
function onJournalIntegrityClick() {
  if (journalState.integrity && !journalState.integrity.ok) openJournalIntegrityWindow();
  else void checkJournalIntegrity();
}

function openJournalIntegrityWindow() {
  const integrity = journalState.integrity;
  const back = document.createElement("div");
  back.className = "modal-backdrop jr-modal";
  back.innerHTML = '<div class="modal modal-wide jr-verify" role="dialog" aria-modal="true"><div class="modal-head"><h2 class="modal-title"></h2><span class="modal-head-meta"></span></div><div class="modal-body"></div><div class="modal-foot"></div></div>';
  const modal = back.querySelector(".modal");
  modal.setAttribute("aria-label", t("journal.integrity.window"));
  back.querySelector(".modal-title").textContent = t("journal.integrity.window");
  back.querySelector(".modal-head-meta").textContent = tn("journal.integrity.lines", integrity?.lines ?? 0);
  back.querySelector(".modal-head").appendChild(modalCloseButton());
  const body = back.querySelector(".modal-body");
  const state = document.createElement("div");
  state.className = "jr-verify-state";
  state.innerHTML = journalGlyph("seal-warning");
  const text = document.createElement("div");
  const title = document.createElement("p");
  title.className = "jr-verify-title";
  title.textContent = t("journal.integrity.broken", { date: journalBreakDate(integrity?.broken) });
  const explain = document.createElement("p");
  explain.className = "jr-verify-text";
  explain.textContent = t(`journal.integrity.reason.${integrity?.broken?.reason ?? "chain"}`, {
    id: integrity?.broken?.id ?? "?",
    after: integrity?.broken?.after ?? "?",
  });
  text.append(title, explain);
  state.appendChild(text);
  body.appendChild(state);
  const fields = document.createElement("dl");
  fields.className = "jr-fields";
  const field = (key, value) => {
    const dt = document.createElement("dt");
    dt.textContent = t(key);
    const dd = document.createElement("dd");
    dd.textContent = value;
    fields.append(dt, dd);
  };
  if (integrity?.first) field("journal.integrity.first", integrity.first);
  if (integrity?.broken?.after) field("journal.integrity.after", integrity.broken.after);
  if (integrity?.broken?.id) field("journal.integrity.at", integrity.broken.id);
  field("journal.integrity.method", t("journal.integrity.methodText"));
  body.appendChild(fields);
  const foot = back.querySelector(".modal-foot");
  const again = document.createElement("button");
  again.type = "button";
  again.className = "secondary";
  again.textContent = t("journal.integrity.again");
  const close = document.createElement("button");
  close.type = "button";
  close.className = "modal-cancel";
  close.textContent = t("common.close");
  foot.append(again, close);
  const dismiss = () => back.remove();
  onModalDismiss(back, dismiss);
  again.addEventListener("click", () => {
    dismiss();
    void checkJournalIntegrity();
  });
  document.body.appendChild(back);
}

/** The levels: all, alerts and errors, errors only. */
function openJournalLevelsMenu(anchor) {
  openHubMenu(
    anchor,
    ["all", "alerts", "errors"].map((choice) => ({
      label: t(`journal.levels.${choice}`),
      iconHtml: journalGlyph(choice === "errors" ? "error" : choice === "alerts" ? "warning" : "info"),
      active: journalState.levels === choice,
      onClick: () => {
        journalState.levels = choice;
        journalState.selected = null;
        void refreshJournal();
      },
    })),
    { label: t("journal.levels"), choice: true },
  );
}

/** The categories, each with its count. */
function openJournalCatsMenu(anchor) {
  const summary = journalState.summary;
  const counted = summary && !journalFiltered();
  openHubMenu(
    anchor,
    ["all", ...JOURNAL_CATEGORIES].map((cat) => ({
      label: t(`journal.cat.${cat}`),
      iconHtml: journalGlyph(cat === "all" ? "notebook" : JOURNAL_CATEGORY_GLYPHS[cat]),
      active: journalState.cat === cat,
      meta: counted ? String(cat === "all" ? summary.total : summary.byCat?.[cat] ?? 0) : "",
      onClick: () => {
        journalState.cat = cat;
        journalState.selected = null;
        void refreshJournal();
      },
    })),
    { label: t("journal.categories"), choice: true },
  );
}

/** On a narrow page: the categories and the levels in one menu. */
function openJournalFiltersMenu(anchor) {
  const summary = journalState.summary;
  const counted = summary && !journalFiltered();
  openHubMenu(
    anchor,
    [
      ...["all", ...JOURNAL_CATEGORIES].map((cat) => ({
        label: t(`journal.cat.${cat}`),
        iconHtml: journalGlyph(cat === "all" ? "notebook" : JOURNAL_CATEGORY_GLYPHS[cat]),
        active: journalState.cat === cat,
        meta: counted ? String(cat === "all" ? summary.total : summary.byCat?.[cat] ?? 0) : "",
        onClick: () => {
          journalState.cat = cat;
          journalState.selected = null;
          void refreshJournal();
        },
      })),
      "sep",
      ...["all", "alerts", "errors"].map((choice) => ({
        label: t(`journal.levels.${choice}`),
        iconHtml: journalGlyph(choice === "errors" ? "error" : choice === "alerts" ? "warning" : "info"),
        active: journalState.levels === choice,
        onClick: () => {
          journalState.levels = choice;
          journalState.selected = null;
          void refreshJournal();
        },
      })),
    ],
    { label: t("journal.filters"), choice: true },
  );
}

function openJournalExportMenu(anchor) {
  const shown = journalState.entries.length;
  openHubMenu(
    anchor,
    [
      { label: t("journal.export.csv"), iconHtml: journalGlyph("file"), meta: tn("journal.group.count", shown), disabled: !shown, onClick: exportJournalCsv },
      { label: t("journal.export.jsonl"), iconHtml: journalGlyph("file"), meta: tn("journal.group.count", shown), disabled: !shown, onClick: () => exportJournalJsonl(false) },
      "sep",
      { label: t("journal.export.all"), iconHtml: journalGlyph("archive"), onClick: () => exportJournalJsonl(true) },
    ],
    { label: t("journal.export") },
  );
}

/* ---- The table ------------------------------------------------------------- */

function renderJournalPage() {
  if (!el("journal-list")) return;
  const errorEl = el("journal-error");
  errorEl.textContent = journalState.error;
  errorEl.classList.toggle("hidden", !journalState.error);
  if (document.activeElement !== el("journal-search")) el("journal-search").value = journalState.query;
  renderJournalBand();
  renderJournalTable();
}

function renderJournalTable() {
  const container = el("journal-list");
  const more = el("journal-more");
  // The System page's groups first: what waits, what happens now.
  const lead = systemLeadBodies();
  if (!journalState.loaded && !lead.length) {
    if (!journalState.error) hubSkeletons(container, 4);
    more.classList.add("hidden");
    return;
  }
  const entries = journalState.loaded ? journalState.entries : [];
  const filtered = journalFiltered() || journalState.cat !== "all" || journalState.levels !== "all";
  container.replaceChildren();
  more.classList.toggle("hidden", !journalState.next);
  if (!entries.length && !lead.length) {
    container.appendChild(
      hubEmpty({
        icon: JOURNAL_ICON,
        title: filtered ? t("journal.empty.filtered") : t("journal.empty.title"),
        text: filtered ? "" : t("journal.empty.text"),
      }),
    );
    return;
  }
  const table = document.createElement("table");
  table.className = "hub-table jr-table";
  const head = document.createElement("thead");
  const hr = document.createElement("tr");
  for (const [key, cls] of [
    ["journal.col.time", "jr-col-time"],
    ["journal.col.level", "jr-col-lvl"],
    ["journal.col.event", "jr-col-event"],
    ["journal.col.actor", "jr-col-actor"],
    ["journal.col.target", "jr-col-target"],
    ["", "jr-col-end"],
  ]) {
    const th = document.createElement("th");
    th.scope = "col";
    th.className = cls;
    if (cls === "jr-col-lvl") {
      const hidden = document.createElement("span");
      hidden.className = "visually-hidden";
      hidden.textContent = t(key);
      th.appendChild(hidden);
    } else if (key) th.textContent = t(key);
    hr.appendChild(th);
  }
  head.appendChild(hr);
  table.appendChild(head);
  for (const body of lead) table.appendChild(body);
  // Nothing in the journal for these filters, under groups that do hold something.
  if (!entries.length && journalState.loaded) {
    const body = document.createElement("tbody");
    const tr = document.createElement("tr");
    const td = document.createElement("td");
    td.colSpan = 6;
    td.className = "jr-none";
    td.textContent = filtered ? t("journal.empty.filtered") : t("journal.empty.title");
    tr.appendChild(td);
    body.appendChild(tr);
    table.appendChild(body);
  }
  // One group a day, in the time of this device.
  const days = [];
  for (const entry of entries) {
    const key = journalDayKey(entry.at);
    if (days.at(-1)?.key !== key) days.push({ key, at: entry.at, entries: [] });
    days.at(-1).entries.push(entry);
  }
  days.forEach((day, index) => {
    const body = document.createElement("tbody");
    const group = document.createElement("tr");
    group.className = "hub-table-group";
    const th = document.createElement("th");
    th.colSpan = 6;
    const [label, long] = journalDayHeading(day.at);
    const strong = document.createElement("span");
    strong.className = "jr-group-day";
    strong.textContent = label;
    th.appendChild(strong);
    if (long) th.append(` · ${long}`);
    // The last day may go on in the next page: its count would lie.
    if (index < days.length - 1 || !journalState.next) {
      const count = document.createElement("span");
      count.className = "jr-group-count";
      count.textContent = tn("journal.group.count", day.entries.length);
      th.appendChild(count);
    }
    group.appendChild(th);
    body.appendChild(group);
    for (const entry of day.entries) body.appendChild(journalRow(entry));
    table.appendChild(body);
  });
  container.appendChild(table);
}

function journalRow(entry) {
  const tr = document.createElement("tr");
  tr.className = "hub-row jr-row";
  tr.tabIndex = 0;
  tr.dataset.id = entry.id;
  tr.dataset.lvl = entry.level;
  tr.classList.toggle("is-new", journalState.fresh.has(entry.id));
  tr.classList.toggle("is-selected", journalState.selected === entry.id);
  tr.setAttribute("aria-selected", String(journalState.selected === entry.id));
  const cell = (cls) => {
    const td = document.createElement("td");
    td.className = cls;
    tr.appendChild(td);
    return td;
  };
  cell("jr-col-time").textContent = journalTime(entry.at);
  cell("jr-col-lvl").appendChild(journalLevelEl(entry.level));
  const event = cell("jr-col-event");
  event.appendChild(journalEventEl(entry));
  const sub = document.createElement("span");
  sub.className = "jr-sub-narrow";
  sub.appendChild(journalActorEl(journalActorOf(entry), { size: "small" }));
  if (entry.target) sub.appendChild(journalTargetEl(entry.target));
  event.appendChild(sub);
  cell("jr-col-actor").appendChild(journalActorEl(journalActorOf(entry)));
  cell("jr-col-target").appendChild(journalTargetEl(entry.target));
  cell("jr-col-end").textContent = new Date(entry.at).toLocaleTimeString(I18n.locale, { hour: "2-digit", minute: "2-digit" });
  tr.addEventListener("click", (e) => {
    if (e.target.closest("button, a")) return;
    openJournalEntryWindow(entry);
  });
  tr.addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      openJournalEntryWindow(entry);
    }
  });
  return tr;
}

/* ---- The window of a line ----------------------------------------------------
   The same on every screen (2026-10-22):
   the head names it — the glyph of its category with the dot of its level,
   its sentence, its time —; the body is everything it holds; the foot steps
   to the line above or below in the list (↑ ↓ too), creates an action this
   event will start, closes. The whole screen on a phone. */

/** Draws the open window again (the chain was checked meanwhile), or null. */
let journalWindowRefresh = null;

/** `target`: a line of the list, its id, or a line of the timeline that the
 *  list does not hold (it then has no line before or after). */
function openJournalEntryWindow(target) {
  const first = typeof target === "string" ? journalState.entries.find((e) => e.id === target) : target;
  if (!first) return;
  document.querySelector(".jr-entry-backdrop")?.remove();
  let entry = first;
  let shownId = null;
  const back = document.createElement("div");
  back.className = "modal-backdrop jr-modal jr-entry-backdrop";
  const modal = document.createElement("div");
  modal.className = "modal modal-tall jr-sheet jr-entry";
  modal.setAttribute("role", "dialog");
  modal.setAttribute("aria-modal", "true");
  back.appendChild(modal);

  const select = (id) => {
    journalState.selected = id;
    for (const row of el("journal-list").querySelectorAll("tr.jr-row[data-id]")) {
      const on = row.dataset.id === id;
      row.classList.toggle("is-selected", on);
      row.setAttribute("aria-selected", String(on));
    }
  };
  const step = (delta) => {
    const index = journalState.entries.findIndex((e) => e.id === entry.id);
    const next = index < 0 ? null : journalState.entries[index + delta];
    if (!next) return;
    entry = next;
    draw();
    el("journal-list").querySelector(`tr[data-id="${CSS.escape(entry.id)}"]`)?.scrollIntoView({ block: "nearest" });
  };

  const draw = () => {
    select(entry.id);
    modal.setAttribute("aria-label", journalSentence(entry) ?? entry.type);
    const head = document.createElement("div");
    head.className = "modal-head";
    const glyph = document.createElement("span");
    glyph.className = "modal-icon jr-det-glyph";
    glyph.dataset.cat = entry.cat;
    glyph.dataset.lvl = entry.level;
    glyph.innerHTML = journalGlyph(JOURNAL_CATEGORY_GLYPHS[entry.cat] ?? "notebook");
    const title = document.createElement("h2");
    title.className = "modal-title";
    title.textContent = journalSentence(entry) ?? entry.type;
    const meta = document.createElement("span");
    meta.className = "modal-head-meta";
    meta.textContent = journalTime(entry.at);
    head.append(glyph, title, meta, modalCloseButton());

    const body = document.createElement("div");
    body.className = "modal-body";
    // When, of what kind, how serious — then what happened and where it leads.
    const opening = document.createElement("section");
    opening.className = "jr-det-section jr-entry-first";
    const line = document.createElement("div");
    line.className = "jr-det-meta";
    line.appendChild(hubPill(entry.level === "error" ? "bad" : entry.level === "warning" ? "warn" : "info", t(`journal.level.${entry.level}`)));
    const cat = document.createElement("span");
    cat.textContent = I18n.has(`journal.catLong.${entry.cat}`) ? t(`journal.catLong.${entry.cat}`) : entry.cat;
    const when = document.createElement("span");
    when.textContent = new Date(entry.at).toLocaleString(I18n.locale, { weekday: "long", day: "numeric", month: "long", year: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit" });
    line.append(cat, "·", when);
    opening.appendChild(line);
    body.append(opening, journalDetailContent(entry, { head: false, createAction: false }));
    const say = body.querySelectorAll(".jr-det-section")[1];
    if (say && !say.querySelector(".jr-det-label")) {
      opening.append(...say.childNodes);
      say.remove();
    }

    const foot = document.createElement("div");
    foot.className = "modal-foot";
    const aside = document.createElement("div");
    aside.className = "modal-foot-aside jr-entry-nav";
    const index = journalState.entries.findIndex((e) => e.id === entry.id);
    const arrow = (delta, glyphName, label) => {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "secondary jr-entry-step";
      button.title = label;
      button.setAttribute("aria-label", label);
      button.innerHTML = journalGlyph(glyphName);
      button.disabled = index < 0 || !journalState.entries[index + delta];
      button.addEventListener("click", () => step(delta));
      return button;
    };
    aside.append(arrow(-1, "caret-up", t("journal.window.newer")), arrow(1, "caret", t("journal.window.older")));
    if (index >= 0) {
      const place = document.createElement("span");
      place.className = "jr-entry-place";
      place.textContent = t("journal.window.place", { index: index + 1, total: journalState.entries.length });
      aside.appendChild(place);
    }
    foot.appendChild(aside);
    // An action this event will start (app.js, openActionForEvent).
    if (journalCanTrigger(entry.type)) {
      const create = document.createElement("button");
      create.type = "button";
      create.className = "secondary jr-entry-action";
      create.innerHTML = journalGlyph("lightning");
      const label = document.createElement("span");
      label.textContent = t("journal.detail.createAction");
      create.appendChild(label);
      const shown = entry;
      create.addEventListener("click", () => {
        void openActionForEvent(shown).then((opened) => {
          if (!opened) showToast(t("api.serverOutdated"), "ko");
          else close();
        });
      });
      foot.appendChild(create);
    }
    const done = document.createElement("button");
    done.type = "button";
    done.className = "secondary modal-cancel";
    done.textContent = t("common.close");
    foot.appendChild(done);

    // Drawn again for the same line (its chain checked): it keeps its place.
    const scroll = entry.id === shownId ? modal.querySelector(".modal-body")?.scrollTop ?? 0 : 0;
    modal.replaceChildren(head, body, foot);
    body.scrollTop = scroll;
    shownId = entry.id;
    onModalDismiss(modal, close);
  };

  const onKey = (e) => {
    // A menu or another window over this one has the keys.
    if (document.querySelector("#hub-menu:not(.hidden)") || back.nextElementSibling?.matches?.(".modal-backdrop")) return;
    if (e.key === "Escape") {
      e.preventDefault();
      close();
      return;
    }
    if (e.target.closest?.("input, textarea, select")) return;
    if (e.key === "ArrowUp" || e.key === "ArrowDown") {
      e.preventDefault();
      step(e.key === "ArrowDown" ? 1 : -1);
    }
  };
  back.addEventListener("mousedown", (e) => {
    if (e.target === back) close();
  });
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    document.removeEventListener("keydown", onKey, true);
    journalWindowRefresh = null;
    back.remove();
    const id = journalState.selected;
    select(null);
    if (id) el("journal-list").querySelector(`tr[data-id="${CSS.escape(id)}"]`)?.focus({ preventScroll: true });
  };
  document.addEventListener("keydown", onKey, true);
  journalWindowRefresh = draw;
  draw();
  document.body.appendChild(back);
  modal.querySelector(".modal-close")?.focus({ preventScroll: true });
}

/** Everything a line holds: what happened, who, the details, the
 *  fingerprints, the raw line. */
function journalDetailContent(entry, { head = true, close = null, createAction = true } = {}) {
  const root = document.createDocumentFragment();
  if (head) {
    const top = document.createElement("div");
    top.className = "jr-det-head";
    const glyph = document.createElement("span");
    glyph.className = "jr-det-glyph";
    glyph.dataset.cat = entry.cat;
    glyph.dataset.lvl = entry.level;
    glyph.innerHTML = journalGlyph(JOURNAL_CATEGORY_GLYPHS[entry.cat] ?? "notebook");
    const titles = document.createElement("div");
    titles.className = "jr-det-titles";
    const title = document.createElement("h2");
    title.className = "jr-det-title";
    title.textContent = journalSentence(entry) ?? entry.type;
    const meta = document.createElement("div");
    meta.className = "jr-det-meta";
    meta.appendChild(hubPill(entry.level === "error" ? "bad" : entry.level === "warning" ? "warn" : "info", t(`journal.level.${entry.level}`)));
    const cat = document.createElement("span");
    cat.textContent = I18n.has(`journal.catLong.${entry.cat}`) ? t(`journal.catLong.${entry.cat}`) : entry.cat;
    const when = document.createElement("span");
    when.textContent = new Date(entry.at).toLocaleString(I18n.locale, { weekday: "long", day: "numeric", month: "long", year: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit" });
    meta.append(cat, "·", when);
    titles.append(title, meta);
    top.append(glyph, titles);
    if (close) {
      const x = document.createElement("button");
      x.type = "button";
      x.className = "secondary modal-close jr-det-close";
      x.title = t("common.close");
      x.setAttribute("aria-label", t("common.close"));
      x.innerHTML = journalGlyph("x");
      x.addEventListener("click", close);
      top.appendChild(x);
    }
    root.appendChild(top);
  }

  const section = (labelKey, action = null) => {
    const sec = document.createElement("section");
    sec.className = "jr-det-section";
    if (labelKey) {
      const row = document.createElement("div");
      row.className = "jr-det-label-row";
      const label = document.createElement("h3");
      label.className = "jr-det-label";
      label.textContent = t(labelKey);
      row.appendChild(label);
      if (action) row.appendChild(action);
      sec.appendChild(row);
    }
    root.appendChild(sec);
    return sec;
  };

  // What happened, and where it leads.
  const say = section(null);
  const sentence = document.createElement("p");
  sentence.className = "jr-det-say";
  sentence.appendChild(journalEventEl(entry));
  say.appendChild(sentence);
  const open = journalTargetOpen(entry.target);
  const actions = document.createElement("div");
  actions.className = "jr-det-actions";
  if (open) {
    const go = document.createElement("button");
    go.type = "button";
    go.className = "secondary";
    go.innerHTML = journalGlyph(JOURNAL_TARGET_GLYPHS[entry.target.kind] ?? "out");
    const label = document.createElement("span");
    label.textContent = t(`journal.open.${entry.target.kind}`);
    go.appendChild(label);
    go.addEventListener("click", open);
    actions.appendChild(go);
  }
  // An action's run: its conversation, which stays among its agent's.
  if (entry.type.startsWith("action.") && entry.data?.session && entry.target?.agentId && journalAgent(entry.target.agentId)) {
    const talk = document.createElement("button");
    talk.type = "button";
    talk.className = "secondary";
    talk.innerHTML = journalGlyph("chats");
    const label = document.createElement("span");
    label.textContent = t("journal.open.session");
    talk.appendChild(label);
    talk.addEventListener("click", () => openHistoryAt(entry.target.agentId, String(entry.data.session)));
    actions.appendChild(talk);
  }
  if (entry.actor?.kind === "agent" && journalAgent(entry.actor.id) && entry.target?.id !== entry.actor.id) {
    const profile = document.createElement("button");
    profile.type = "button";
    profile.className = "secondary";
    profile.innerHTML = journalGlyph("user-circle");
    const label = document.createElement("span");
    label.textContent = t("journal.open.agent");
    profile.appendChild(label);
    profile.addEventListener("click", () => openTab(entry.actor.id, "profile"));
    actions.appendChild(profile);
  }
  // The window of a new action set on this event (app.js, openActionForEvent);
  // the window of a line has it in its foot.
  if (createAction && journalCanTrigger(entry.type)) {
    const create = document.createElement("button");
    create.type = "button";
    create.className = "secondary";
    create.innerHTML = journalGlyph("clock");
    const label = document.createElement("span");
    label.textContent = t("journal.detail.createAction");
    create.appendChild(label);
    create.addEventListener("click", () => {
      void openActionForEvent(entry).then((opened) => {
        if (!opened) showToast(t("api.serverOutdated"), "ko");
        // On a narrow page the line is a window: the action's takes its place.
        else create.closest(".jr-modal")?.remove();
      });
    });
    actions.appendChild(create);
  }
  if (actions.childElementCount) say.appendChild(actions);

  // Who.
  const who = section("journal.detail.who");
  const whoRow = document.createElement("div");
  whoRow.className = "jr-who";
  const actor = journalActorOf(entry);
  whoRow.appendChild(journalActorTile(actor, "large"));
  const whoText = document.createElement("div");
  whoText.className = "jr-who-text";
  const whoName = document.createElement("span");
  whoName.className = "jr-who-name";
  whoName.textContent = journalActorName(actor);
  const whoNote = document.createElement("span");
  whoNote.className = "jr-who-sub";
  whoNote.textContent = journalActorNote(actor);
  whoText.append(whoName, whoNote);
  whoRow.appendChild(whoText);
  who.appendChild(whoRow);

  // The details: the parameters of the line, then its place.
  const details = section("journal.detail.details");
  const fields = document.createElement("dl");
  fields.className = "jr-fields";
  const field = (label, value, { code = false } = {}) => {
    const dt = document.createElement("dt");
    dt.textContent = label;
    const dd = document.createElement("dd");
    if (code) {
      const c = document.createElement("code");
      c.className = "jr-code";
      c.textContent = value;
      dd.appendChild(c);
    } else dd.textContent = value;
    fields.append(dt, dd);
  };
  for (const [key, value] of Object.entries(entry.data ?? {})) {
    const label = I18n.has(`journal.field.${key}`) ? t(`journal.field.${key}`) : key;
    if (value === JOURNAL_REDACTED) field(label, t("journal.redacted"));
    else if (key === "changes" && Array.isArray(value)) {
      // The settings changed: one row each, before → after.
      for (const change of value) if (change && typeof change === "object") field(journalSettingLabel(change.key), journalSettingChange(change.from, change.to));
    } else if (key === "bytes" && typeof value === "number") field(label, formatSize(value));
    else if (key === "event" && typeof value === "string" && entry.type.startsWith("action.")) field(label, actionEventName(value));
    else if (Array.isArray(value)) {
      if (!value.length) continue;
      // Rights by the name the agent page gives them, an action's fields by its window's; the rest as it is.
      const action = entry.type.startsWith("action.");
      const rights = !action && (key === "granted" || key === "revoked" || key === "changed");
      field(label, value.map((item) => (rights ? journalRightLabel(item) : action && key === "changed" ? journalActionField(item) : String(item))).join(", "));
    } else if (typeof value === "boolean") field(label, value ? t("common.yes") : t("common.no"));
    else if (value && typeof value === "object") field(label, JSON.stringify(value), { code: true });
    else if (typeof value === "string" && I18n.has(`journal.value.${key}.${value}`)) field(label, t(`journal.value.${key}.${value}`));
    else field(label, String(value), { code: typeof value === "string" && /[/\\]|^SIG|^\S+$/.test(value) && value.length < 120 });
  }
  if (entry.target) field(t("journal.col.target"), journalTargetLabel(entry.target));
  if (entry.count) field(t("journal.detail.repeats"), t("journal.repeat.title", { since: journalTime(entry.since), until: journalTime(entry.until) }));
  field(t("journal.detail.line"), entry.id, { code: true });
  details.appendChild(fields);

  // The fingerprints: this line's, the one before's, and what the chain says.
  const verify = document.createElement("button");
  verify.type = "button";
  verify.className = "secondary jr-copy";
  verify.innerHTML = journalGlyph("seal-check");
  const verifyLabel = document.createElement("span");
  verifyLabel.textContent = t("journal.detail.verify");
  verify.appendChild(verifyLabel);
  verify.addEventListener("click", () => void checkJournalIntegrity());
  const prints = section("journal.detail.fingerprint", verify);
  const hashes = document.createElement("dl");
  hashes.className = "jr-fields";
  const hashField = (label, value) => {
    const dt = document.createElement("dt");
    dt.textContent = t(label);
    const dd = document.createElement("dd");
    dd.className = "jr-hash";
    dd.textContent = value || "—";
    hashes.append(dt, dd);
  };
  hashField("journal.detail.thisLine", entry.hash);
  hashField("journal.detail.previous", entry.prev);
  prints.appendChild(hashes);
  const chain = document.createElement("p");
  chain.className = "jr-chain";
  const integrity = journalState.integrity;
  const broken = integrity && !integrity.ok;
  chain.dataset.state = broken ? "broken" : integrity ? "ok" : "unknown";
  chain.innerHTML = journalGlyph(broken ? "seal-warning" : "seal-check");
  const chainText = document.createElement("span");
  const strong = document.createElement("strong");
  strong.textContent = entry.prev ? t("journal.detail.chained") : t("journal.detail.first");
  chainText.appendChild(strong);
  chainText.append(
    " — ",
    broken
      ? t("journal.detail.chainBroken", { id: integrity.broken?.id ?? "?" })
      : integrity
        ? t("journal.detail.chainOk", { when: formatRelativeTime(journalState.integrityAt) })
        : t("journal.detail.chainUnknown"),
  );
  chain.appendChild(chainText);
  prints.appendChild(chain);

  // The raw line, as the server keeps it.
  const raw = { ...entry };
  delete raw.hash;
  const copy = document.createElement("button");
  copy.type = "button";
  copy.className = "secondary jr-copy";
  copy.innerHTML = journalGlyph("copy");
  const copyLabel = document.createElement("span");
  copyLabel.textContent = t("journal.detail.copy");
  copy.appendChild(copyLabel);
  copy.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(JSON.stringify(raw));
      showToast(t("journal.detail.copied"));
    } catch {
      showToast(t("journal.detail.copyFailed"), "ko");
    }
  });
  const rawSection = section("journal.detail.raw", copy);
  const pre = document.createElement("pre");
  pre.className = "jr-json";
  pre.textContent = JSON.stringify(raw, null, 2);
  rawSection.appendChild(pre);
  return root;
}

/* ---- Live -------------------------------------------------------------------- */

/** Whether a line pushed live belongs to what the page shows. A search
 *  reads sentences only the server can match with the page's help: a page
 *  searching waits for its next load. */
function journalMatches(entry) {
  if (journalState.query.trim()) return false;
  if (journalState.cat !== "all" && entry.cat !== journalState.cat) return false;
  const levels = JOURNAL_LEVELS[journalState.levels] ?? [];
  if (levels.length && !levels.includes(entry.level)) return false;
  if (journalState.agent) {
    const byAgent = entry.actor?.kind === "agent" && entry.actor.id === journalState.agent;
    const aboutAgent = (entry.target?.kind === "agent" && entry.target.id === journalState.agent) || entry.target?.agentId === journalState.agent;
    if (!byAgent && !aboutAgent) return false;
  }
  return true;
}

/** A line just written (activity socket): counted, and shown on top when
 *  it belongs to the page, lit a moment. */
function handleJournalPush(entry) {
  if (!entry || !journalState.loaded) return;
  const summary = journalState.summary;
  const levels = JOURNAL_LEVELS[journalState.levels] ?? [];
  if (summary) {
    summary.byLevel[entry.level] = (summary.byLevel[entry.level] ?? 0) + 1;
    if (!levels.length || levels.includes(entry.level)) {
      summary.total += 1;
      summary.byCat[entry.cat] = (summary.byCat[entry.cat] ?? 0) + 1;
    }
  }
  if (journalMatches(entry) && !journalState.entries.some((e) => e.id === entry.id)) {
    journalState.entries.unshift(entry);
    journalState.fresh.add(entry.id);
    setTimeout(() => {
      journalState.fresh.delete(entry.id);
      el("journal-list")?.querySelector(`tr[data-id="${CSS.escape(entry.id)}"]`)?.classList.remove("is-new");
    }, 3000);
    // Whatever was checked no longer covers this line: the chip says it at the next check.
  }
  if (state.view !== "system") return;
  renderJournalBand();
  renderJournalTable();
}

/* ---- Export ------------------------------------------------------------------ */

function journalFileName(extension) {
  return `allkin-journal-${new Date().toISOString().slice(0, 10)}.${extension}`;
}

/** The lines shown, for a spreadsheet: their sentences in the language in
 *  force, beside their codes. */
function exportJournalCsv() {
  const cell = (value) => {
    const text = String(value ?? "");
    return /[",\n;]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
  };
  const header = ["journal.csv.at", "journal.csv.level", "journal.csv.category", "journal.csv.event", "journal.csv.actor", "journal.csv.target", "journal.csv.type", "journal.csv.id"].map((key) => cell(t(key)));
  const rows = journalState.entries.map((entry) => {
    const detail = journalDetail(entry).map((piece) => (typeof piece === "string" ? piece : piece.code)).join(" · ");
    const sentence = [journalSentence(entry) ?? entry.type, entry.count ? tn("journal.repeat", entry.count) : "", detail].filter(Boolean).join(" — ");
    return [
      new Date(entry.at).toLocaleString(I18n.locale),
      t(`journal.level.${entry.level}`),
      I18n.has(`journal.catLong.${entry.cat}`) ? t(`journal.catLong.${entry.cat}`) : entry.cat,
      sentence,
      [journalActorName(journalActorOf(entry)), journalActorNote(journalActorOf(entry))].filter(Boolean).join(" — "),
      entry.target ? journalTargetLabel(entry.target) : "",
      entry.type,
      entry.id,
    ].map(cell);
  });
  downloadTextFile(journalFileName("csv"), [header, ...rows].map((row) => row.join(",")).join("\n") + "\n", "text/csv");
}

/** The lines exactly as written, fingerprints included: the server sends
 *  them (with the filters of the page, or the whole journal). */
function exportJournalJsonl(all) {
  const params = all ? new URLSearchParams() : journalParams();
  const link = document.createElement("a");
  link.href = `/api/journal/export${params.toString() ? `?${params}` : ""}`;
  link.download = journalFileName("jsonl");
  document.body.appendChild(link);
  link.click();
  link.remove();
}

/* ---- Wiring ------------------------------------------------------------------- */

(() => {
  let searchTimer = null;
  el("journal-search").addEventListener("input", (e) => {
    journalState.query = e.target.value;
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      journalState.selected = null;
      void refreshJournal();
    }, 250);
  });
  el("journal-levels-btn").addEventListener("click", (e) => {
    e.stopPropagation();
    openJournalLevelsMenu(e.currentTarget);
  });
  el("journal-filters-btn").addEventListener("click", (e) => {
    e.stopPropagation();
    openJournalFiltersMenu(e.currentTarget);
  });
  el("journal-export").addEventListener("click", (e) => {
    e.stopPropagation();
    openJournalExportMenu(e.currentTarget);
  });
  el("journal-cats-btn").addEventListener("click", (e) => {
    e.stopPropagation();
    openJournalCatsMenu(e.currentTarget);
  });
  el("journal-integrity").addEventListener("click", onJournalIntegrityClick);
  el("journal-more-btn").addEventListener("click", () => void loadMoreJournal());
  // Back from the background: the socket may have missed lines.
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && state.view === "system" && journalState.loaded) void refreshJournal();
  });
})();
