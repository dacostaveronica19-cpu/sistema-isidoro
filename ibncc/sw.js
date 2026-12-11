// Service worker do I-BNCC: guarda os arquivos do app para uso sem internet.
// Os dados de cada ano (dados/*.js) são guardados quando o ano é aberto pela primeira vez.
// Ao publicar uma nova versão, basta mudar o número abaixo.
const VERSAO = 'ibncc-v0.26.0';
const ARQUIVOS = [
  './',
  './index.html',
  './styles.css',
  './app.js',
  './docx.js',
  './dados/catalogo.js',
  './manifest.webmanifest',
  './icons/icone-192-v2.png',
  './icons/icone-512-v2.png',
  './icons/apple-touch-icon-v2.png',
  './icons/favicon-32-v2.png',
  './icons/simbolo.svg',
  './fonts/atkinson-hyperlegible-latin-400-normal.woff2',
  './fonts/atkinson-hyperlegible-latin-700-normal.woff2',
  './fonts/literata-latin-400-normal.woff2',
  './fonts/literata-latin-600-normal.woff2',
  './fonts/literata-latin-700-normal.woff2'
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSAO).then((c) => c.addAll(ARQUIVOS.map((u) => new Request(u, { cache: 'reload' })))).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((nomes) => Promise.all(nomes.filter((n) => n !== VERSAO).map((n) => caches.delete(n))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== self.location.origin) return;
  // Lista de materiais do portal: sempre da rede, com a cópia guardada só para uso sem internet.
  if (new URL(req.url).pathname === '/materiais.json') {
    e.respondWith(fetch(req).then((resp) => { if (resp && resp.ok) { const copia = resp.clone(); caches.open(VERSAO).then((c) => c.put(req, copia)); } return resp; }).catch(() => caches.match(req, { ignoreSearch: true })));
    return;
  }
  e.respondWith(
    caches.match(req, { ignoreSearch: true }).then((cached) => {
      const rede = fetch(req).then((resp) => {
        if (resp && resp.ok) {
          const copia = resp.clone();
          caches.open(VERSAO).then((c) => c.put(req, copia));
        }
        return resp;
      }).catch(() => cached);
      return cached || rede;
    })
  );
});

// O app pede para guardar os dados do ano escolhido, para que funcionem sem internet.
self.addEventListener('message', (e) => {
  const d = e.data || {};
  if (Array.isArray(d.guardar)) e.waitUntil(caches.open(VERSAO).then((c) => c.addAll(d.guardar.filter((u) => /^\.\/dados\/[\w-]+\.js$/.test(u)).map((u) => new Request(u, { cache: 'reload' })))));
});
