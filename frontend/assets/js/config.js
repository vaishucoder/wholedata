/* =====================================================================
   SITE CONFIG. The only file you edit to switch data sources.

   source: 'local'  → reads data/seed.js (design work only, no backend)
   source: 'live'   → reads the live database through the backend bundle

   Leave apiBase empty so the site calls its own origin. serve.js proxies
   /rest/* and /uploads/* to the backend on port 5000, which means the
   site also works when opened from a phone on the same Wi-Fi.
   ===================================================================== */
window.FEST_CONFIG = {
  source: 'live',
  apiBase: '',            // '' = same origin (proxied by serve.js)
  supabaseAnonKey: '',    // not needed by this backend

  cacheSeconds: 30,       // reuse site data across page clicks for 30 s
  timezone: 'Asia/Kolkata',

  brand: { name: 'DAKSHAM', suffix: '3.AI' }
};
