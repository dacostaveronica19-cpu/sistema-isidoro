// Gera uma página estática para cada material publicado no blog Academia Isidoro,
// mais a lista /materiais/, o sitemap.xml e o robots.txt.
//
// Uso:
//   node scripts/build-materiais.mjs                 (busca os posts na API do WordPress.com)
//   FIXTURE=posts.json node scripts/build-materiais.mjs   (usa um arquivo local, para testes)
//
// O cabeçalho, o rodapé, o aviso de cookies e o GTM são copiados do index.html,
// então uma mudança ali chega às páginas dos materiais na próxima execução.

import { readFileSync, writeFileSync, mkdirSync, rmSync, existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import he from 'he';
import sanitizeHtml from 'sanitize-html';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SITE = 'https://sistemaisidoro.com.br';
const API = 'https://public-api.wordpress.com/rest/v1.1/sites/academiaisidoro.wordpress.com/posts';
const CATEGORIES = { casa: 'aprender-em-casa', recursos: 'loja-recursos-especiais', planos: 'planos-de-aula', downloads: 'materiais-didaticos' };
const TYPES = {
  // Materiais para as famílias (crianças e adolescentes em casa), vendidos como os da loja. Página própria em /aprender-em-casa/.
  casa: { label: 'Aprender em casa', paid: true },
  recursos: { label: 'Recurso especial', paid: true },
  planos: { label: 'Plano de aula', paid: false },
  downloads: { label: 'Material gratuito', paid: false },
  formacao: { label: 'Formação continuada', paid: false },
};
// Textos para professores. Um post nessas categorias aparece em /formacao-continuada/ e no I-BNCC;
// se também estiver numa das categorias acima, mantém aquele tipo (o preço da loja, por exemplo).
const FORMACAO_CATS = ['formacao-continuada', 'inteligencia-artificial'];
const DEFAULT_IMAGE = 'https://academiaisidoro.wordpress.com/wp-content/uploads/2026/05/academia-isidoro-6a036c94490d0.png';
const AUTHOR = 'Verônica Silveira';
const FILTROS = JSON.parse(readFileSync(join(ROOT, 'config', 'filtros.json'), 'utf8'));
// Preços e conteúdo dos pacotes pagos, por endereço do material. Editado à mão em config/precos.json.
const PRECOS = JSON.parse(readFileSync(join(ROOT, 'config', 'precos.json'), 'utf8')).materiais || {};
// Textos da página /comece/ (link da bio) e endereço do formulário de inscrição por e-mail.
const CAPTACAO = JSON.parse(readFileSync(join(ROOT, 'config', 'captacao.json'), 'utf8'));
const RESERVED_SLUGS = new Set(FILTROS.grupos.map((g) => g.id));
// Jogos hospedados no próprio domínio (pasta jogos/, mantida à mão). Links do blog para o endereço
// antigo de cada jogo passam a apontar para o endereço no portal, e a página do material ganha o botão "Jogar agora".
const JOGOS = [
  {
    caminho: '/jogos/otzi/',
    titulo: 'O enigma do Homem de Gelo',
    antigo: /https?:\/\/dacostaveronica19-cpu\.github\.io\/iceman-game(?:\/(?:index\.html)?)?(?=["'?#\s<]|$)/gi,
  },
];
const comJogosNoPortal = (html) => JOGOS.reduce((h, j) => h.replace(j.antigo, SITE + j.caminho), String(html ?? ''));
const TIPO_GRUPO = { id: 'tipo', titulo: 'Tipo de material' };

// ---------- utilidades ----------
const esc = (s) => he.escape(String(s ?? ''));
const decode = (s) => he.decode(String(s ?? ''));
const plain = (html) => decode(sanitizeHtml(String(html ?? ''), { allowedTags: [], allowedAttributes: {} })).replace(/\s+/g, ' ').trim();
const safeDecode = (s) => { try { return decodeURIComponent(s); } catch { return s; } };
function truncate(text, max) {
  if (text.length <= max) return text;
  const cut = text.slice(0, max - 1);
  return cut.slice(0, Math.max(cut.lastIndexOf(' '), 40)).replace(/[\s,;:.\-–—]+$/, '') + '…';
}
const httpsUrl = (value) => { try { const u = new URL(value); return u.protocol === 'https:' ? u.href : ''; } catch { return ''; } };
const jsonLd = (obj) => JSON.stringify(obj).replace(/</g, '\\u003c');

// Compara sem acento, sem maiúsculas e só com palavras inteiras ("eja" não casa com "bandeja").
const norm = (s) => decode(String(s ?? '')).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
const reEsc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const hasWord = (text, term) => new RegExp(`(^|[^a-z0-9])${reEsc(term)}([^a-z0-9]|$)`).test(text);

function between(src, start, end, what) {
  const a = src.indexOf(start);
  if (a < 0) throw new Error(`index.html: marcador inicial não encontrado (${what}).`);
  const b = src.indexOf(end, a);
  if (b < 0) throw new Error(`index.html: marcador final não encontrado (${what}).`);
  return src.slice(a, b + end.length);
}

// ---------- posts ----------
// Mapa slug -> slug da categoria-mãe, para que um post marcado só numa subcategoria
// (por exemplo, "Anos Iniciais" dentro de "Materiais Didáticos") entre na seção certa.
const PARENT_OF = new Map();
function registerCategories(list) {
  const byId = new Map(list.map((c) => [c.ID, c]));
  for (const c of list) {
    const parent = c.parent ? byId.get(c.parent) : null;
    if (parent && parent.slug) PARENT_OF.set(c.slug, parent.slug);
  }
}
async function loadCategories() {
  const url = API.replace(/\/posts$/, '/categories') + '?number=1000';
  try {
    const res = await fetch(url, { headers: { 'User-Agent': 'sistema-isidoro-build' } });
    if (!res.ok) throw new Error(`API respondeu ${res.status}`);
    const data = await res.json();
    registerCategories(Array.isArray(data.categories) ? data.categories : []);
  } catch (err) {
    console.warn(`Não foi possível ler a hierarquia de categorias (${err.message}). Posts marcados só numa subcategoria podem ficar de fora.`);
  }
}
function ancestorsOf(slug) {
  const chain = [slug];
  while (PARENT_OF.has(chain[chain.length - 1]) && chain.length < 10) chain.push(PARENT_OF.get(chain[chain.length - 1]));
  return chain;
}

async function loadPosts() {
  if (process.env.FIXTURE) {
    const data = JSON.parse(readFileSync(process.env.FIXTURE, 'utf8'));
    if (!Array.isArray(data) && Array.isArray(data.categorias)) registerCategories(data.categorias);
    return Array.isArray(data) ? data : data.posts;
  }
  await loadCategories();
  const posts = [];
  for (let page = 1; page <= 20; page++) {
    const url = `${API}?number=100&page=${page}&status=publish&order_by=date&order=DESC`;
    const res = await fetch(url, { headers: { 'User-Agent': 'sistema-isidoro-build' } });
    if (!res.ok) throw new Error(`API do WordPress respondeu ${res.status} na página ${page}.`);
    const data = await res.json();
    const batch = Array.isArray(data.posts) ? data.posts : [];
    posts.push(...batch);
    if (batch.length < 100) break;
  }
  return posts;
}

function classify(post) {
  const slugs = Object.values(post.categories || {}).flatMap((c) => ancestorsOf(c.slug));
  return ['casa', 'recursos', 'planos', 'downloads'].find((k) => slugs.includes(CATEGORIES[k])) || (isFormacao(post) ? 'formacao' : null);
}
function isFormacao(post) {
  const slugs = Object.values(post.categories || {}).flatMap((c) => ancestorsOf(c.slug));
  return FORMACAO_CATS.some((s) => slugs.includes(s));
}
const priceTag = (post) => {
  const tag = Object.values(post.tags || {}).find((t) => /^R\$\s?\d/.test(decode(t.name)));
  return tag ? decode(tag.name) : '';
};
const priceNumber = (price) => {
  const m = price.match(/(\d{1,3}(?:\.\d{3})*|\d+)(?:,(\d{2}))?/);
  return m ? `${m[1].replace(/\./g, '')}.${m[2] || '00'}` : '';
};
// Plataformas de venda reconhecidas: devolve o nome para o botão, ou '' se o endereço não for de uma delas.
function platformOf(href) {
  try {
    const host = new URL(href).hostname;
    if (/(^|\.)hotmart\.[a-z.]+$/.test(host)) return 'Hotmart';
    if (/(^|\.)kiwify\.(com\.br|app)$/.test(host)) return 'Kiwify';
  } catch { /* endereço inválido */ }
  return '';
}
function buyUrl(rawHtml) {
  const re = /<a\b[^>]*\bhref\s*=\s*["']([^"']+)["']/gi;
  let m;
  while ((m = re.exec(rawHtml))) {
    const href = httpsUrl(decode(m[1]));
    if (href && platformOf(href)) return href;
  }
  return '';
}
// Códigos de habilidade da BNCC (EF01MA01, EF15LP01, EF01CO04, EM13CHS101...) citados no título, no texto ou nas tags do post.
// O app I-BNCC usa esta lista para mostrar o material na habilidade certa.
const CODIGO_BNCC = /\b(EF\d{2}[A-Z]{2}\d{2}|EM\d{2}[A-Z]{2,3}\d{2,3})\b/gi;
// Links para outros posts (carrossel de posts recentes, "leia também") não contam: os códigos ali são de outro material.
const LINK_OUTRO_POST = /<a\b[^>]*\bhref\s*=\s*["'][^"']*(?:academiaisidoro\.wordpress\.com\/\d{4}\/|sistemaisidoro\.com\.br\/materiais\/)[^"']*["'][^>]*>[\s\S]*?<\/a>/gi;
function habilidadesOf(post) {
  const corpo = String(post.content || '').replace(LINK_OUTRO_POST, ' ');
  const texto = [decode(post.title || ''), plain(corpo), ...Object.values(post.tags || {}).map((t) => decode(t.name))].join(' ');
  return [...new Set((texto.match(CODIGO_BNCC) || []).map((c) => c.toUpperCase()))];
}
function labelsOf(post, limit = 2) {
  const section = Object.values(CATEGORIES);
  const names = [];
  Object.values(post.categories || {}).forEach((c) => { if (!section.includes(c.slug)) names.push(decode(c.name)); });
  Object.values(post.tags || {}).forEach((t) => { const n = decode(t.name); if (!/^R\$\s?\d/.test(n)) names.push(n); });
  const seen = new Set();
  return names.filter((n) => { const k = n.toLowerCase(); if (!n || ['uncategorized', 'sem categoria', 'sem-categoria'].includes(k) || seen.has(k)) return false; seen.add(k); return true; }).slice(0, limit);
}

function classifyFacets(item) {
  const hay = item.allLabels.map(norm);
  const title = norm(item.title);
  const facets = {};
  for (const g of FILTROS.grupos) {
    facets[g.id] = g.valores
      .filter((v) => v.aliases.some((a) => { const t = norm(a); return hay.some((h) => hasWord(h, t)) || hasWord(title, t); }))
      .map((v) => v.slug);
  }
  // Um grupo pode implicar um valor de outro: todo material com período histórico é de História.
  for (const g of FILTROS.grupos) {
    if (g.implica && facets[g.id].length && !facets[g.implica.grupo].includes(g.implica.valor)) facets[g.implica.grupo].push(g.implica.valor);
  }
  return facets;
}
const grupoPorId = (id) => FILTROS.grupos.find((g) => g.id === id);
const valorPorSlug = (grupoId, slug) => grupoPorId(grupoId).valores.find((v) => v.slug === slug);

const SANITIZE = {
  allowedTags: ['p', 'br', 'hr', 'h2', 'h3', 'h4', 'ul', 'ol', 'li', 'blockquote', 'strong', 'b', 'em', 'i', 'u', 's', 'del', 'a', 'img', 'figure', 'figcaption', 'div', 'span', 'table', 'thead', 'tbody', 'tr', 'th', 'td', 'pre', 'code', 'sup', 'sub'],
  allowedAttributes: {
    '*': ['class', 'title', 'lang', 'dir'],
    a: ['href', 'target', 'rel'],
    img: ['src', 'alt', 'width', 'height', 'loading', 'referrerpolicy'],
    th: ['colspan', 'rowspan'],
    td: ['colspan', 'rowspan'],
  },
  allowedSchemes: ['http', 'https'],
  allowedSchemesByTag: { img: ['https'] },
  allowProtocolRelative: false,
  disallowedTagsMode: 'discard',
  transformTags: {
    h1: 'h2',
    // Link sem endereço http(s) vira texto simples; os de outros sites abrem em nova aba, os do portal na mesma.
    a: (tagName, attribs) => {
      if (!/^https?:\/\//i.test(attribs.href || '')) return { tagName: 'span', attribs: {} };
      if (attribs.href.startsWith(SITE + '/')) { const { target, rel, ...resto } = attribs; return { tagName, attribs: resto }; }
      return { tagName, attribs: { ...attribs, target: '_blank', rel: 'noopener noreferrer' } };
    },
    img: (tagName, attribs) => ({ tagName, attribs: { ...attribs, loading: 'lazy', referrerpolicy: 'no-referrer' } }),
  },
  // Imagem sem endereço https (relativo, http ou inexistente) é descartada.
  exclusiveFilter: (frame) => frame.tag === 'img' && !/^https:\/\//i.test(frame.attribs.src || ''),
};

// ---------- pedaços copiados do index.html ----------
const index = readFileSync(join(ROOT, 'index.html'), 'utf8');
const consentAndGtm = between(index, '<!-- Consentimento de cookies', '<!-- End Google Tag Manager -->', 'consentimento e GTM');
const headResources = between(index, '<!-- Tailwind CSS CDN -->', '</style>', 'Tailwind, fontes e CSS');
const bodyOpen = (index.match(/<body[^>]*>/) || [])[0];
if (!bodyOpen) throw new Error('index.html: tag <body> não encontrada.');
const noscriptGtm = between(index, '<noscript><iframe src="https://www.googletagmanager.com', '</noscript>', 'noscript do GTM');
let header = between(index, '<header class="bg-white border-b', '</header>', 'cabeçalho');
header = header.replace(/href="#([^"]*)"/g, 'href="/#$1"').replace('href="./"', 'href="/"');
const footer = between(index, '<footer', '</footer>', 'rodapé').replace('href="privacidade.html"', 'href="/privacidade.html"');
const cookieBanner = between(index, '<!-- Aviso de cookies -->', '</div>\n</div>\n</div>', 'aviso de cookies').replace('href="privacidade.html"', 'href="/privacidade.html"');

const PAGE_SCRIPT = `<script>
const mobileMenu = document.getElementById('mobile-menu');
const mobileMenuBtn = document.getElementById('mobile-menu-btn');
const menuIcon = document.getElementById('menu-icon');
function toggleMobileMenu() {
mobileMenu.classList.toggle('hidden');
mobileMenuBtn.setAttribute('aria-expanded', String(!mobileMenu.classList.contains('hidden')));
menuIcon.setAttribute('d', mobileMenu.classList.contains('hidden') ? 'M4 6h16M4 12h16M4 18h16' : 'M6 18L18 6M6 6l12 12');
}
mobileMenuBtn.addEventListener('click', toggleMobileMenu);
const cookieBanner = document.getElementById('cookie-banner');
function setCookieBanner(visible) {
cookieBanner.classList.toggle('hidden', !visible);
cookieBanner.hidden = !visible;
}
function saveConsent(value) {
try { localStorage.setItem('isidoro-consent', value); } catch (_) {}
gtag('consent', 'update', { analytics_storage: value === 'granted' ? 'granted' : 'denied' });
setCookieBanner(false);
}
document.getElementById('cookie-aceitar').addEventListener('click', () => saveConsent('granted'));
document.getElementById('cookie-recusar').addEventListener('click', () => saveConsent('denied'));
document.getElementById('gerenciar-cookies').addEventListener('click', () => setCookieBanner(true));
try { if (!localStorage.getItem('isidoro-consent')) setCookieBanner(true); } catch (_) { setCookieBanner(true); }
</script>`;

function pageShell({ title, description, canonical, ogType, ogImage, extraHead = '', main }) {
  return `<!DOCTYPE html>
<html lang="pt-BR">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
${consentAndGtm}
<title>${esc(title)}</title>
<meta name="description" content="${esc(description)}">
<link rel="canonical" href="${esc(canonical)}">
<link rel="icon" type="image/svg+xml" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 64 64'%3E%3Crect width='64' height='64' rx='14' fill='%235a7c6f'/%3E%3Ctext x='32' y='45' font-family='Georgia,serif' font-size='40' font-weight='700' text-anchor='middle' fill='%23ffffff'%3EI%3C/text%3E%3C/svg%3E">
<meta property="og:type" content="${ogType}">
<meta property="og:locale" content="pt_BR">
<meta property="og:site_name" content="Sistema Isidoro">
<meta property="og:title" content="${esc(title)}">
<meta property="og:description" content="${esc(description)}">
<meta property="og:url" content="${esc(canonical)}">
<meta property="og:image" content="${esc(ogImage)}">
<meta name="twitter:card" content="summary">
${extraHead}
${headResources}
</head>
${bodyOpen}
${noscriptGtm}
${header}
${main}
${footer}
${cookieBanner}
${PAGE_SCRIPT}
</body>
</html>
`;
}

// ---------- páginas ----------
function materialPage(m) {
  const { post, key, title, slug, url, description, image, labels, price, buy, inclui, modified } = m;
  const typeInfo = TYPES[key];
  const body = sanitizeHtml(comJogosNoPortal(post.content), SANITIZE);
  const jogo = JOGOS.find((j) => body.includes(`href="${SITE}${j.caminho}"`));
  const date = post.date ? new Date(post.date) : null;
  const dateText = date && !isNaN(date) ? date.toLocaleDateString('pt-BR', { year: 'numeric', month: 'long', day: 'numeric', timeZone: 'America/Sao_Paulo' }) : '';
  const schema = {
    '@context': 'https://schema.org',
    '@type': 'LearningResource',
    name: title,
    description,
    url,
    inLanguage: 'pt-BR',
    learningResourceType: typeInfo.label,
    isAccessibleForFree: !typeInfo.paid,
    author: { '@type': 'Person', name: AUTHOR },
    publisher: { '@type': 'Organization', name: 'Sistema Isidoro', url: SITE + '/' },
    image,
  };
  if (date && !isNaN(date)) schema.datePublished = date.toISOString();
  if (modified) schema.dateModified = modified;
  if (labels.length) schema.keywords = labels.join(', ');
  if (typeInfo.paid && price && buy) schema.offers = { '@type': 'Offer', price: priceNumber(price), priceCurrency: 'BRL', url: buy };

  const buyBox = typeInfo.paid && (price || buy) ? `
<div class="mb-8 rounded-xl border border-black/10 bg-white p-5">
<div class="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
<div>${price ? `<p class="text-2xl font-bold font-serif text-[#34322d]">${esc(price)}</p>` : ''}<p class="text-sm text-[#5e5e5b]">Material pago${buy ? `, vendido pela ${platformOf(buy)}` : ''}.</p></div>
${buy ? `<a href="${esc(buy)}" target="_blank" rel="noopener noreferrer" class="inline-flex justify-center items-center px-6 py-3 bg-sage text-white text-sm font-medium rounded-lg hover:opacity-90 transition-opacity">Comprar na ${platformOf(buy)}<span class="sr-only"> (abre em nova aba)</span></a>` : ''}
</div>${inclui.length ? `
<div class="mt-5 border-t border-black/10 pt-4">
<h2 class="text-sm font-semibold text-[#34322d]">O que vem no pacote</h2>
<ul class="mt-2 list-disc pl-5 space-y-1 text-sm text-[#5e5e5b]">${inclui.map((t) => `<li>${esc(t)}</li>`).join('')}</ul>
</div>` : ''}
</div>` : '';
  const jogoBox = jogo ? `
<div class="mb-8 rounded-xl border border-black/10 bg-white p-5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
<div><p class="text-lg font-bold font-serif text-[#34322d]">${esc(jogo.titulo)}</p><p class="text-sm text-[#5e5e5b]">Jogo gratuito, direto no navegador.</p></div>
<a href="${esc(jogo.caminho)}" class="inline-flex justify-center items-center px-6 py-3 bg-sage text-white text-sm font-medium rounded-lg hover:opacity-90 transition-opacity">Jogar agora</a>
</div>` : '';
  const featured = httpsUrl(post.featured_image) ? `<div class="mb-8"><img src="${esc(httpsUrl(post.featured_image))}" alt="" loading="lazy" class="w-full max-h-[32rem] object-cover rounded-xl"></div>` : '';
  const facetLinks = FILTROS.grupos.flatMap((g) => (m.facets[g.id] || []).map((v) => `<a href="/materiais/${g.id}/${v}/" class="inline-block px-2 py-0.5 rounded-full bg-[#f1f1ef] text-xs text-[#5e5e5b] hover:bg-sage hover:text-white normal-case tracking-normal">${esc(valorPorSlug(g.id, v).nome)}</a>`));
  const chips = (facetLinks.length ? facetLinks : labels.map((n) => `<span class="inline-block px-2 py-0.5 rounded-full bg-[#f1f1ef] text-xs text-[#5e5e5b] normal-case tracking-normal">${esc(n)}</span>`)).join(' ');

  const main = `<main class="flex-grow w-full mx-auto px-4 sm:px-6 lg:px-8 py-10">
<div class="max-w-3xl mx-auto">
<nav aria-label="Navegação" class="mb-8 flex flex-wrap gap-x-6 gap-y-2 text-sm font-medium">
<a href="/" class="inline-flex items-center gap-2 text-sage hover:underline">← Voltar ao portal</a>
<a href="/materiais/" class="text-sage hover:underline">Todos os materiais</a>${key === 'casa' ? '\n<a href="/aprender-em-casa/" class="text-sage hover:underline">Aprender em casa</a>' : ''}${m.formacao ? '\n<a href="/formacao-continuada/" class="text-sage hover:underline">Formação continuada</a>' : ''}
</nav>
<article>
<header class="mb-8 border-b border-black/10 pb-6">
<p class="flex flex-wrap items-center gap-2 text-xs font-semibold uppercase tracking-wider text-sage mb-3">${esc(typeInfo.label)} ${chips}</p>
<h1 class="text-4xl sm:text-5xl font-bold font-serif leading-tight text-[#34322d]">${esc(title)}</h1>
${dateText ? `<p class="mt-4 text-sm text-[#6b6a66]">${esc(dateText)}</p>` : ''}
</header>${buyBox}${jogoBox}
${featured}
<div class="article-prose text-base leading-8 text-[#34322d]">
${body}
</div>${!typeInfo.paid && (m.facets.etapa || []).includes('eja') && slug !== CAPTACAO.material ? ofertaBox() : ''}
</article>
</div>
</main>`;
  return pageShell({
    title: `${title} | Sistema Isidoro`,
    description,
    canonical: url,
    ogType: 'article',
    ogImage: image,
    extraHead: `<script type="application/ld+json">${jsonLd(schema)}</script>`,
    main,
  });
}

const TIPO_ORDEM = ['planos', 'downloads', 'recursos', 'casa', 'formacao'];
const chipBase = 'inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full border text-sm transition-colors';

function itemCard(i, { showChips = true } = {}) {
  const tags = [TYPES[i.key].label, ...(i.formacao && i.key !== 'formacao' ? [TYPES.formacao.label] : []), ...FILTROS.grupos.flatMap((g) => (i.facets[g.id] || []).map((v) => valorPorSlug(g.id, v).nome))];
  return `<li class="rounded-xl bg-white border border-black/5 p-5" data-tipo="${i.key}${i.formacao && i.key !== 'formacao' ? ' formacao' : ''}"${FILTROS.grupos.map((g) => ` data-${g.id}="${(i.facets[g.id] || []).join(' ')}"`).join('')}>
${showChips ? `<p class="text-xs text-[#6b6a66]">${tags.map(esc).join(' · ')}</p>` : ''}
<a href="/materiais/${encodeURIComponent(i.slug)}/" class="mt-1 block text-xl font-bold font-serif text-sage hover:underline">${esc(i.title)}</a>
<p class="mt-1 text-sm text-[#5e5e5b]">${esc(i.description)}</p>${i.price ? `
<p class="mt-2 text-base font-bold font-serif text-[#34322d]">${esc(i.price)}</p>` : ''}
</li>`;
}

// Totais por valor, usados nos filtros e na página inicial.
function facetas(items) {
  const grupos = FILTROS.grupos.map((g) => ({
    id: g.id, titulo: g.titulo,
    valores: g.valores.map((v) => ({ slug: v.slug, nome: v.nome, total: items.filter((i) => (i.facets[g.id] || []).includes(v.slug)).length })).filter((v) => v.total > 0),
  }));
  grupos.push({ id: TIPO_GRUPO.id, titulo: TIPO_GRUPO.titulo, valores: TIPO_ORDEM.map((k) => ({ slug: k, nome: TYPES[k].label, total: items.filter((i) => i.key === k || (k === 'formacao' && i.formacao)).length })).filter((v) => v.total > 0) });
  return grupos.filter((g) => g.valores.length);
}

const HUB_SCRIPT = `<script>
(function () {
  var items = Array.prototype.slice.call(document.querySelectorAll('#lista-materiais > li'));
  var chips = Array.prototype.slice.call(document.querySelectorAll('[data-chip]'));
  var contagem = document.getElementById('contagem');
  var vazio = document.getElementById('sem-resultado');
  var limpar = document.getElementById('limpar-filtros');
  var grupos = {};
  chips.forEach(function (c) { grupos[c.dataset.grupo] = grupos[c.dataset.grupo] || []; });
  var sel = {};
  Object.keys(grupos).forEach(function (g) { sel[g] = []; });
  var params = new URLSearchParams(location.search);
  Object.keys(sel).forEach(function (g) { (params.get(g) || '').split(',').forEach(function (v) { if (v && chips.some(function (c) { return c.dataset.grupo === g && c.dataset.valor === v; })) sel[g].push(v); }); });
  function visivel(li) {
    return Object.keys(sel).every(function (g) {
      if (!sel[g].length) return true;
      var vals = (li.getAttribute('data-' + g) || '').split(' ');
      return sel[g].some(function (v) { return vals.indexOf(v) !== -1; });
    });
  }
  function render() {
    var n = 0;
    items.forEach(function (li) { var ok = visivel(li); li.hidden = !ok; li.classList.toggle('hidden', !ok); if (ok) n++; });
    chips.forEach(function (c) {
      var on = sel[c.dataset.grupo].indexOf(c.dataset.valor) !== -1;
      c.setAttribute('aria-pressed', String(on));
      c.classList.toggle('bg-sage', on); c.classList.toggle('text-white', on); c.classList.toggle('border-sage', on);
      c.classList.toggle('bg-white', !on); c.classList.toggle('text-[#34322d]', !on); c.classList.toggle('border-black/15', !on);
    });
    contagem.textContent = n + (n === 1 ? ' material' : ' materiais');
    vazio.hidden = n !== 0; vazio.classList.toggle('hidden', n !== 0);
    var temFiltro = Object.keys(sel).some(function (g) { return sel[g].length; });
    limpar.hidden = !temFiltro; limpar.classList.toggle('hidden', !temFiltro);
    var q = new URLSearchParams();
    Object.keys(sel).forEach(function (g) { if (sel[g].length) q.set(g, sel[g].join(',')); });
    history.replaceState(null, '', location.pathname + (q.toString() ? '?' + q.toString() : ''));
  }
  chips.forEach(function (c) {
    c.addEventListener('click', function () {
      var list = sel[c.dataset.grupo], i = list.indexOf(c.dataset.valor);
      if (i === -1) list.push(c.dataset.valor); else list.splice(i, 1);
      render();
    });
  });
  limpar.addEventListener('click', function () { Object.keys(sel).forEach(function (g) { sel[g] = []; }); render(); });
  render();
})();
</script>`;

function hubPage(items) {
  const grupos = facetas(items);
  const painel = grupos.map((g) => `<fieldset class="mt-5">
<legend class="text-xs font-semibold uppercase tracking-wider text-[#6b6a66]">${esc(g.titulo)}</legend>
<div class="mt-2 flex flex-wrap gap-2">
${g.valores.map((v) => `<button type="button" data-chip data-grupo="${g.id}" data-valor="${esc(v.slug)}" aria-pressed="false" class="${chipBase} bg-white text-[#34322d] border-black/15 hover:border-sage">${esc(v.nome)} <span class="text-xs opacity-70">${v.total}</span></button>`).join('\n')}
</div>
</fieldset>`).join('\n');
  const main = `<main class="flex-grow w-full mx-auto px-4 sm:px-6 lg:px-8 py-10">
<div class="max-w-3xl mx-auto">
<nav aria-label="Navegação" class="mb-8 text-sm font-medium"><a href="/" class="text-sage hover:underline">← Voltar ao portal</a></nav>
<h1 class="text-4xl sm:text-5xl font-bold font-serif leading-tight text-[#34322d]">Todos os materiais</h1>
<p class="mt-4 text-base text-[#5e5e5b]">Planos de aula, materiais gratuitos e recursos especiais do Sistema Isidoro. Os filtros combinam entre grupos: por exemplo, EJA e História Antiga mostra o que atende às duas escolhas.</p>
${ofertaBox()}
<div class="mt-6 rounded-xl border border-black/10 bg-white p-5">
<h2 class="text-lg font-bold font-serif text-[#34322d]">Filtrar</h2>
${painel}
<div class="mt-5 flex items-center justify-between gap-4">
<p id="contagem" class="text-sm font-medium text-[#34322d]" aria-live="polite">${items.length} materiais</p>
<button type="button" id="limpar-filtros" class="text-sm text-sage underline hidden" hidden>Limpar filtros</button>
</div>
</div>
<ul id="lista-materiais" class="mt-8 space-y-4">
${items.map((i) => itemCard(i)).join('\n')}
</ul>
<p id="sem-resultado" class="mt-8 text-center text-[#5e5e5b] hidden" hidden>Nenhum material combina com essas escolhas. Tente retirar um filtro.</p>
</div>
</main>`;
  return pageShell({
    title: 'Todos os materiais | Sistema Isidoro',
    description: 'Planos de aula, materiais gratuitos e recursos especiais do Sistema Isidoro, com filtros por etapa, componente curricular, período histórico e tipo.',
    canonical: SITE + '/materiais/',
    ogType: 'website',
    ogImage: DEFAULT_IMAGE,
    main,
  }).replace('</body>', HUB_SCRIPT + '\n</body>');
}

// Página de entrada para o link da bio: a oferta gratuita, a inscrição por e-mail e a loja.
function comecePage(items) {
  const c = CAPTACAO;
  const material = items.find((i) => i.slug === c.material);
  const inscricao = httpsUrl(c.link_inscricao);
  const destino = inscricao || (material ? `/materiais/${encodeURIComponent(material.slug)}/` : '/materiais/');
  const lista = (arr) => (Array.isArray(arr) ? arr : []).map((t) => `<li>${esc(t)}</li>`).join('');
  const loja = items.filter((i) => i.key === 'recursos');
  const main = `<main class="flex-grow w-full mx-auto px-4 sm:px-6 lg:px-8 py-10">
<div class="max-w-2xl mx-auto">
<p class="text-sm text-[#6b6a66]">Materiais de <a href="${SITE}/" class="text-sage hover:underline">${esc(AUTHOR)}</a>, do Sistema Isidoro</p>
<h1 class="mt-3 text-4xl sm:text-5xl font-bold font-serif leading-tight text-[#34322d]">${esc(c.titulo)}</h1>
<p class="mt-4 text-base text-[#5e5e5b]">${esc(c.subtitulo)}</p>
<div class="mt-8 rounded-xl border border-black/10 bg-white p-5 sm:p-6">
<h2 class="text-sm font-semibold text-[#34322d]">O que a coleção contém</h2>
<ul class="mt-2 list-disc pl-5 space-y-1 text-sm text-[#5e5e5b]">${lista(c.contem)}</ul>
<h2 class="mt-5 text-sm font-semibold text-[#34322d]">Para quem</h2>
<p class="mt-1 text-sm text-[#5e5e5b]">${esc(c.para_quem)}</p>
<h2 class="mt-5 text-sm font-semibold text-[#34322d]">Como funciona</h2>
<p class="mt-1 text-sm text-[#5e5e5b]">${esc(inscricao ? c.como_funciona_com_inscricao : c.como_funciona_sem_inscricao)}</p>
<a href="${esc(destino)}"${inscricao ? ' target="_blank" rel="noopener noreferrer"' : ''} class="mt-6 w-full inline-flex justify-center items-center px-6 py-3 bg-sage text-white text-base font-medium rounded-lg hover:opacity-90 transition-opacity">${esc(inscricao ? c.chamada_com_inscricao : c.chamada_sem_inscricao)}${inscricao ? '<span class="sr-only"> (abre em nova aba)</span>' : ''}</a>
${inscricao ? `<p class="mt-3 text-xs text-[#6b6a66]">${esc(c.aviso_privacidade)} <a href="/privacidade.html" class="underline">Política de privacidade</a>.</p>` : ''}
</div>
${loja.length ? `<h2 class="mt-12 text-2xl font-bold font-serif text-[#34322d]">Materiais da loja</h2>
<ul class="mt-4 space-y-4">
${loja.map((i) => itemCard(i, { showChips: false })).join('\n')}
</ul>` : ''}
<h2 class="mt-12 text-2xl font-bold font-serif text-[#34322d]">Mais materiais</h2>
<ul class="mt-4 space-y-2 text-base">
<li><a href="/materiais/" class="text-sage hover:underline">Todos os materiais</a>, com filtros por etapa, componente curricular e período histórico</li>
${items.some((i) => i.formacao) ? '<li><a href="/formacao-continuada/" class="text-sage hover:underline">Formação continuada</a>, textos para professores</li>' : ''}
<li><a href="/" class="text-sage hover:underline">Página inicial do Sistema Isidoro</a></li>
</ul>
</div>
</main>`;
  return pageShell({
    title: `${c.titulo} | Sistema Isidoro`,
    description: c.subtitulo,
    canonical: SITE + '/comece/',
    ogType: 'website',
    ogImage: material ? material.image : DEFAULT_IMAGE,
    main,
  });
}

// Aviso que leva à página /comece/, usado na lista de materiais e nas páginas gratuitas da EJA.
function ofertaBox() {
  return `<div class="mt-6 rounded-xl border border-sage/30 bg-white p-5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
<p class="text-sm text-[#34322d]">${esc(CAPTACAO.titulo)}</p>
<a href="/comece/" class="shrink-0 inline-flex justify-center items-center px-5 py-2.5 border border-sage text-sage text-sm font-medium rounded-lg hover:bg-sage/5">Saber mais</a>
</div>`;
}

// Página /aprender-em-casa/: materiais lúdicos para as famílias. Existe mesmo sem material publicado,
// para que o endereço funcione desde já; vazia, avisa que os materiais estão a caminho e pede aos buscadores que não a listem.
const CASA_TEXTO = 'Materiais lúdicos para crianças e adolescentes aprenderem em casa, com o mínimo de uso de telas: cadernos em PDF para imprimir e resolver com lápis e papel.';
function casaPage(items) {
  const lista = items.filter((i) => naSecao(i, 'casa'));
  const main = `<main class="flex-grow w-full mx-auto px-4 sm:px-6 lg:px-8 py-10">
<div class="max-w-3xl mx-auto">
<nav aria-label="Navegação" class="mb-8 flex flex-wrap gap-x-6 gap-y-2 text-sm font-medium"><a href="/" class="text-sage hover:underline">← Voltar ao portal</a><a href="/materiais/" class="text-sage hover:underline">Todos os materiais</a></nav>
<h1 class="text-4xl sm:text-5xl font-bold font-serif leading-tight text-[#34322d]">Aprender em casa</h1>
<p class="mt-4 text-base text-[#5e5e5b]">${esc(CASA_TEXTO)}</p>
<p class="mt-3 text-sm text-[#6b6a66]">Materiais de ${esc(AUTHOR)}, professora de História, com as respostas no fim de cada caderno para a família acompanhar.</p>
${lista.length ? `<ul class="mt-8 space-y-4">
${lista.map((i) => itemCard(i, { showChips: false })).join('\n')}
</ul>` : '<p class="mt-8 rounded-xl border border-black/10 bg-white p-5 text-[#5e5e5b]">Os primeiros materiais desta seção estão a caminho.</p>'}
</div>
</main>`;
  return pageShell({
    title: 'Aprender em casa | Sistema Isidoro',
    description: truncate(CASA_TEXTO, 155),
    canonical: SITE + '/aprender-em-casa/',
    ogType: 'website',
    ogImage: lista[0] ? lista[0].image : DEFAULT_IMAGE,
    extraHead: lista.length ? '' : '<meta name="robots" content="noindex">',
    main,
  });
}

function formacaoPage(items) {
  const lista = items.filter((i) => i.formacao);
  const main = `<main class="flex-grow w-full mx-auto px-4 sm:px-6 lg:px-8 py-10">
<div class="max-w-3xl mx-auto">
<nav aria-label="Navegação" class="mb-8 flex flex-wrap gap-x-6 gap-y-2 text-sm font-medium"><a href="/" class="text-sage hover:underline">← Voltar ao portal</a><a href="/materiais/" class="text-sage hover:underline">Todos os materiais</a></nav>
<h1 class="text-4xl sm:text-5xl font-bold font-serif leading-tight text-[#34322d]">Formação continuada</h1>
<p class="mt-4 text-base text-[#5e5e5b]">Textos para professores: estudos sobre a EJA, inclusão, educação para as relações étnico-raciais e inteligência artificial na escola. ${lista.length} ${lista.length === 1 ? 'texto' : 'textos'}.</p>
<ul class="mt-8 space-y-4">
${lista.map((i) => itemCard(i)).join('\n')}
</ul>
</div>
</main>`;
  return pageShell({
    title: 'Formação continuada | Sistema Isidoro',
    description: 'Textos de formação continuada para professores da educação básica e da EJA: inclusão, relações étnico-raciais e inteligência artificial na escola.',
    canonical: SITE + '/formacao-continuada/',
    ogType: 'website',
    ogImage: DEFAULT_IMAGE,
    main,
  });
}

function landingPage(grupo, valor, items, grupos) {
  const lista = items.filter((i) => (i.facets[grupo.id] || []).includes(valor.slug));
  const prefixo = grupo.id === 'etapa' ? 'Materiais para' : 'Materiais de';
  const titulo = `${prefixo} ${valor.nome}`;
  const outros = grupo.valores.filter((v) => v.slug !== valor.slug && items.some((i) => (i.facets[grupo.id] || []).includes(v.slug)));
  const main = `<main class="flex-grow w-full mx-auto px-4 sm:px-6 lg:px-8 py-10">
<div class="max-w-3xl mx-auto">
<nav aria-label="Navegação" class="mb-8 flex flex-wrap gap-x-6 gap-y-2 text-sm font-medium"><a href="/" class="text-sage hover:underline">← Voltar ao portal</a><a href="/materiais/" class="text-sage hover:underline">Todos os materiais, com filtros</a></nav>
<h1 class="text-4xl sm:text-5xl font-bold font-serif leading-tight text-[#34322d]">${esc(titulo)}</h1>
<p class="mt-4 text-base text-[#5e5e5b]">${lista.length} ${lista.length === 1 ? 'material' : 'materiais'} do Sistema Isidoro: planos de aula, atividades e recursos de ${esc(valor.nome)}.</p>
<ul class="mt-8 space-y-4">
${lista.map((i) => itemCard(i)).join('\n')}
</ul>
${outros.length ? `<section class="mt-12 border-t border-black/10 pt-6"><h2 class="text-lg font-bold font-serif text-[#34322d]">${esc(grupo.titulo)}: outras opções</h2><p class="mt-3 flex flex-wrap gap-2">${outros.map((v) => `<a href="/materiais/${grupo.id}/${v.slug}/" class="${chipBase} bg-white text-[#34322d] border-black/15 hover:border-sage">${esc(v.nome)}</a>`).join(' ')}</p></section>` : ''}
</div>
</main>`;
  return {
    html: pageShell({
      title: `${titulo} | Sistema Isidoro`,
      description: truncate(`${lista.length} ${lista.length === 1 ? 'material didático' : 'materiais didáticos'} de ${valor.nome} no Sistema Isidoro: planos de aula, atividades e recursos para a sala de aula.`, 155),
      canonical: `${SITE}/materiais/${grupo.id}/${valor.slug}/`,
      ogType: 'website',
      ogImage: DEFAULT_IMAGE,
      main,
    }),
    titulo,
  };
}

// ---------- página inicial ----------
// Cartões das listas da página inicial, iguais aos que o JavaScript do index.html monta a partir da API.
// Ficam escritos no HTML para que buscadores e visitantes sem JavaScript vejam os materiais.
const SECOES_INICIO = {
  casa: { type: 'Aprender em casa', primary: 'Ver detalhes' },
  recursos: { type: 'Recurso especial', primary: 'Ver detalhes' },
  planos: { type: 'Plano de aula', primary: 'Ver plano de aula' },
  downloads: { type: 'Material gratuito', primary: 'Ver material' },
};
function naSecao(item, key) {
  return Object.values(item.post.categories || {}).flatMap((c) => ancestorsOf(c.slug)).includes(CATEGORIES[key]);
}
function cartaoInicio(i, key) {
  const ui = SECOES_INICIO[key];
  const loja = TYPES[key].paid;
  const preco = loja ? i.price : '';
  const comprar = loja ? i.buy : '';
  const btnBase = 'w-full inline-flex justify-center items-center px-4 py-2.5 text-sm font-medium rounded-lg transition-opacity';
  const labels = i.labels.map((n) => `<span class="inline-block px-2 py-0.5 rounded-full bg-[#f1f1ef] text-xs text-[#5e5e5b]">${esc(n)}</span>`).join('');
  return `<div data-estatico class="bg-white rounded-xl overflow-hidden shadow-sm border border-black/5 flex flex-col justify-between hover:shadow-md transition-shadow duration-200">
<div><div class="h-48 w-full bg-gray-100 relative"><img src="${esc(i.image)}" alt="" class="w-full h-full object-cover" loading="lazy" onerror="this.src='${DEFAULT_IMAGE}';"></div>
<div class="p-6"><div class="flex flex-wrap items-center gap-2"><span class="text-xs font-semibold text-sage uppercase tracking-wider">${esc(ui.type)}</span>${labels}</div><h3 class="text-xl font-bold font-serif mt-3 text-[#34322d] leading-snug">${esc(i.title)}</h3>
<p class="text-sm text-[#5e5e5b] mt-3 line-clamp-3">${esc(i.description)}</p></div></div>
<div class="p-6 pt-0 mt-auto space-y-3">${preco ? `<p class="text-xl font-bold font-serif text-[#34322d]">${esc(preco)}</p>` : ''}<a href="/materiais/${encodeURIComponent(i.slug)}/" class="${btnBase} ${comprar ? 'border border-sage text-sage hover:bg-sage/5' : 'bg-sage text-white hover:opacity-90'}">${esc(ui.primary)}</a>${comprar ? `<a href="${esc(comprar)}" target="_blank" rel="noopener noreferrer" class="${btnBase} bg-sage text-white hover:opacity-90">Comprar na ${platformOf(comprar)}<span class="sr-only"> (abre em nova aba)</span></a>` : ''}</div>
</div>`;
}
// Troca o que está entre <!-- lista-estatica:nome --> e <!-- /lista-estatica:nome --> no index.html.
// Sem os marcadores, avisa e deixa o arquivo como está.
function trocarBloco(html, nome, conteudo) {
  const ini = `<!-- lista-estatica:${nome} -->`;
  const fim = `<!-- /lista-estatica:${nome} -->`;
  const a = html.indexOf(ini);
  const b = html.indexOf(fim, a);
  if (a < 0 || b < 0) { console.warn(`index.html: marcadores da lista "${nome}" não encontrados; a lista não foi escrita.`); return html; }
  return html.slice(0, a + ini.length) + '\n' + conteudo + (conteudo ? '\n' : '') + html.slice(b);
}
function paginaInicial(html, items, grupos) {
  const vazio = { casa: 'Nenhum material disponível no momento.', recursos: 'Nenhum recurso exclusivo disponível no momento.', planos: 'Nenhum plano de aula disponível no momento.', downloads: 'Nenhum material gratuito disponível no momento.' };
  for (const key of Object.keys(SECOES_INICIO)) {
    const lista = items.filter((i) => naSecao(i, key));
    html = trocarBloco(html, key, lista.length ? lista.map((i) => cartaoInicio(i, key)).join('\n') : `<div class="col-span-full text-center py-12 text-sm text-[#6b6a66]">${vazio[key]}</div>`);
    html = html.replace(new RegExp(`(<span[^>]*data-count="${key}"[^>]*>)[^<]*(</span>)`), `$1${lista.length ? `${lista.length} ${lista.length === 1 ? 'material' : 'materiais'}` : ''}$2`);
  }
  // A seção "Aprender em casa" só aparece na página inicial quando tem material publicado.
  html = items.some((i) => naSecao(i, 'casa'))
    ? html.replace('<section id="aprender-em-casa" class="scroll-mt-20 hidden" hidden>', '<section id="aprender-em-casa" class="scroll-mt-20">')
    : html.replace('<section id="aprender-em-casa" class="scroll-mt-20">', '<section id="aprender-em-casa" class="scroll-mt-20 hidden" hidden>');
  const explorar = grupos.filter((g) => ['etapa', 'componente', 'area'].includes(g.id));
  html = trocarBloco(html, 'explorar', explorar.map((g) => `<div><h3 class="text-sm font-medium text-[#34322d]">${esc(g.titulo)}</h3><div class="mt-2 flex flex-wrap gap-2">${g.valores.map((v) => `<a href="/materiais/${encodeURIComponent(g.id)}/${encodeURIComponent(v.slug)}/" class="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full border border-black/15 bg-white text-sm text-[#34322d] hover:border-sage transition-colors">${esc(v.nome)} <span class="text-xs opacity-70">${Number(v.total)}</span></a>`).join('')}</div></div>`).join('\n'));
  // A caixa "Explorar os materiais" só aparece quando tem conteúdo.
  html = explorar.length
    ? html.replace('<div id="explorar" class="mt-8 hidden" hidden>', '<div id="explorar" class="mt-8">')
    : html.replace('<div id="explorar" class="mt-8">', '<div id="explorar" class="mt-8 hidden" hidden>');
  return html;
}

// ---------- execução ----------
const rawPosts = await loadPosts();
const items = [];
const usedSlugs = new Set();
for (const post of rawPosts) {
  const key = classify(post);
  if (!key) continue;
  const slug = safeDecode(String(post.slug || ''));
  if (!slug || !/^[\p{L}\p{N}_-]+$/u.test(slug) || usedSlugs.has(slug) || RESERVED_SLUGS.has(slug)) { console.warn(`Ignorado (slug inválido, repetido ou reservado): ${post.slug}`); continue; }
  usedSlugs.add(slug);
  const title = decode(post.title || 'Sem título');
  const description = truncate(plain(post.excerpt) || plain(post.content), 155) || title;
  const modified = post.modified ? new Date(post.modified) : null;
  const preco = TYPES[key].paid ? PRECOS[slug] || {} : {};
  const item = {
    post, key, slug, title, description,
    url: `${SITE}/materiais/${encodeURIComponent(slug)}/`,
    image: httpsUrl(post.featured_image) || DEFAULT_IMAGE,
    labels: labelsOf(post),
    allLabels: labelsOf(post, 100),
    // O preço de config/precos.json vale mais que a tag "R$" do blog; com "preco" vazio lá, nenhum preço aparece.
    price: TYPES[key].paid ? ('preco' in preco ? String(preco.preco || '').trim() : priceTag(post)) : '',
    buy: TYPES[key].paid ? (platformOf(httpsUrl(preco.link) || '') ? httpsUrl(preco.link) : buyUrl(String(post.content || ''))) : '',
    inclui: Array.isArray(preco.inclui) ? preco.inclui.map((t) => String(t).trim()).filter(Boolean) : [],
    modified: modified && !isNaN(modified) ? modified.toISOString() : '',
    date: post.date ? new Date(post.date).toISOString() : '',
    habilidades: habilidadesOf(post),
    formacao: isFormacao(post),
  };
  item.facets = classifyFacets(item);
  items.push(item);
}
for (const slug of Object.keys(PRECOS)) {
  if (!items.some((i) => i.slug === slug && TYPES[i.key].paid)) console.warn(`config/precos.json: nenhum material pago com o endereço "${slug}".`);
}
if (items.length === 0) {
  console.error('Nenhum material encontrado nas categorias do portal. Nada foi alterado (para evitar apagar o site por uma falha da API).');
  process.exit(1);
}
items.sort((a, b) => (b.date || '').localeCompare(a.date || '') || a.slug.localeCompare(b.slug));
const grupos = facetas(items);

const outDir = join(ROOT, 'materiais');
rmSync(outDir, { recursive: true, force: true });
for (const m of items) {
  const dir = join(outDir, m.slug);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'index.html'), materialPage(m));
}
mkdirSync(outDir, { recursive: true });
writeFileSync(join(outDir, 'index.html'), hubPage(items));
writeFileSync(join(ROOT, 'index.html'), paginaInicial(index, items, grupos));
mkdirSync(join(ROOT, 'comece'), { recursive: true });
writeFileSync(join(ROOT, 'comece', 'index.html'), comecePage(items));
if (!items.some((i) => i.slug === CAPTACAO.material)) console.warn(`config/captacao.json: nenhum material com o endereço "${CAPTACAO.material}".`);
mkdirSync(join(ROOT, 'aprender-em-casa'), { recursive: true });
writeFileSync(join(ROOT, 'aprender-em-casa', 'index.html'), casaPage(items));
if (items.some((i) => i.formacao)) {
  mkdirSync(join(ROOT, 'formacao-continuada'), { recursive: true });
  writeFileSync(join(ROOT, 'formacao-continuada', 'index.html'), formacaoPage(items));
}

const landings = [];
for (const g of FILTROS.grupos) {
  for (const v of g.valores) {
    if (!items.some((i) => (i.facets[g.id] || []).includes(v.slug))) continue;
    const { html } = landingPage(g, v, items, grupos);
    mkdirSync(join(outDir, g.id, v.slug), { recursive: true });
    writeFileSync(join(outDir, g.id, v.slug, 'index.html'), html);
    landings.push(`${SITE}/materiais/${g.id}/${v.slug}/`);
  }
}

// Endereços antigos dos filtros (ex.: /materiais/area/geografia/) levam ao endereço novo.
for (const { de, para } of FILTROS.enderecosAntigos || []) {
  const [g, v] = para.split('/');
  if (!items.some((i) => (i.facets[g] || []).includes(v))) continue;
  const destino = `${SITE}/materiais/${para}/`;
  mkdirSync(join(outDir, de), { recursive: true });
  writeFileSync(join(outDir, de, 'index.html'), `<!DOCTYPE html>
<html lang="pt-BR"><head><meta charset="utf-8"><title>Página transferida | Sistema Isidoro</title>
<link rel="canonical" href="${esc(destino)}"><meta name="robots" content="noindex">
<meta http-equiv="refresh" content="0; url=${esc(destino)}"></head>
<body><p>Esta página mudou de endereço: <a href="${esc(destino)}">${esc(destino)}</a></p></body></html>
`);
}

// Dados para a página inicial e para qualquer filtro no navegador.
writeFileSync(join(ROOT, 'materiais.json'), JSON.stringify({
  grupos,
  materiais: items.map((i) => ({ slug: i.slug, titulo: i.title, descricao: i.description, tipo: i.key, imagem: i.image, preco: i.price || undefined, comprar: i.buy || undefined, etapa: i.facets.etapa, componente: i.facets.componente, area: i.facets.area, rotulos: i.allLabels, habilidades: i.habilidades.length ? i.habilidades : undefined, formacao: i.formacao || undefined, data: i.date })),
}, null, 1) + '\n');

// Relatório para a autora: o que ficou sem classificação e como cada rótulo do blog foi lido.
const usoRotulos = new Map();
for (const i of items) for (const l of i.allLabels) usoRotulos.set(l, (usoRotulos.get(l) || 0) + 1);
const rotuloClassificado = (l) => FILTROS.grupos.some((g) => g.valores.some((v) => v.aliases.some((a) => hasWord(norm(l), norm(a)))));
const sem = (id) => items.filter((i) => !(i.facets[id] || []).length).map((i) => `- ${i.title} (${TYPES[i.key].label.toLowerCase()})`).join('\n') || '- (nenhum)';
mkdirSync(join(ROOT, '.github'), { recursive: true });
writeFileSync(join(ROOT, '.github', 'relatorio-filtros.md'), `# Relatório dos filtros

Gerado pela rotina de atualização. Mostra como os materiais do blog foram classificados em \`config/filtros.json\`.

## Materiais por filtro
${grupos.map((g) => `**${g.titulo}**: ${g.valores.map((v) => `${v.nome} (${v.total})`).join(', ')}`).join('\n\n')}

## Sem etapa ou modalidade (${items.filter((i) => !i.facets.etapa.length).length})
${sem('etapa')}

## Sem componente curricular (${items.filter((i) => !i.facets.componente.length).length})
${sem('componente')}

## Rótulos do blog que ainda não viraram filtro
Rótulos (categorias e tags) usados nos posts do portal que não correspondem a nenhum valor de \`config/filtros.json\`.

${[...usoRotulos].filter(([l]) => !rotuloClassificado(l)).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([l, n]) => `- ${l} (${n})`).join('\n') || '- (nenhum)'}
`);

const urls = [
  `<url><loc>${SITE}/</loc></url>`,
  // I-BNCC: ferramenta gratuita de planejamento, com prioridade alta.
  `<url><loc>${SITE}/ibncc/</loc><priority>0.9</priority></url>`,
  `<url><loc>${SITE}/materiais/</loc></url>`,
  `<url><loc>${SITE}/comece/</loc></url>`,
  ...JOGOS.filter((j) => existsSync(join(ROOT, j.caminho, 'index.html'))).map((j) => `<url><loc>${SITE}${j.caminho}</loc></url>`),
  ...(items.some((i) => i.formacao) ? [`<url><loc>${SITE}/formacao-continuada/</loc></url>`] : []),
  ...(items.some((i) => naSecao(i, 'casa')) ? [`<url><loc>${SITE}/aprender-em-casa/</loc></url>`] : []),
  ...landings.map((u) => `<url><loc>${esc(u)}</loc></url>`),
  `<url><loc>${SITE}/privacidade.html</loc></url>`,
  ...items.map((m) => `<url><loc>${esc(m.url)}</loc>${m.modified ? `<lastmod>${m.modified.slice(0, 10)}</lastmod>` : ''}</url>`),
];
writeFileSync(join(ROOT, 'sitemap.xml'), `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.join('\n')}\n</urlset>\n`);
writeFileSync(join(ROOT, 'robots.txt'), `User-agent: *\nAllow: /\n\nSitemap: ${SITE}/sitemap.xml\n`);

console.log(`${items.length} materiais gerados (${items.filter((i) => i.key === 'casa').length} de aprender em casa, ${items.filter((i) => i.key === 'planos').length} planos, ${items.filter((i) => i.key === 'downloads').length} gratuitos, ${items.filter((i) => i.key === 'recursos').length} da loja, ${items.filter((i) => i.formacao).length} de formação continuada) e ${landings.length} páginas de filtro.`);
