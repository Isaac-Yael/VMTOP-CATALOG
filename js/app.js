/* ================================================================
   VMTOP Catálogo – app.js
   Sin dependencias externas. Funciona en GitHub Pages (file:// + https://)
   Preparado para +5000 productos con renderizado virtual por lotes.
   ================================================================ */

'use strict';

/* ─── Configuración ─────────────────────────────────────────────── */
const CONFIG = {
  dataUrl:       'productos.json',
  stravenUrl:    'data/straven.json',   // Juguetes Straven (independiente del CSV)
  batchSize:     40,          // productos por lote (infinite scroll)
  debounceMs:    220,         // delay búsqueda
  imgPlaceholder:'<span class="sin-foto">📷<small>Foto no disponible</small></span>',
  currency:      'MXN',
  currencyLocale:'es-MX',
};

/* ─── Envío ──────────────────────────────────────────────────────── */
const SHIPPING_THRESHOLD = Infinity;   // ya no hay envío gratis por monto
const SHIPPING_COST      = 185;
function calcShipping(total) { return total >= SHIPPING_THRESHOLD ? 0 : SHIPPING_COST; }

/* ─── Buen Fin 2026 ──────────────────────────────────────────────────
   Del 11 al 17 de noviembre (hora de CDMX): 7% de descuento en precio Mayoreo
   de productos VMTOP. Se activa y desactiva solo por fecha.
   Prueba: ?buenfin=1 lo fuerza encendido, ?buenfin=0 apagado. */
const BUEN_FIN = {
  inicio: Date.parse('2026-11-11T00:00:00-06:00'),
  fin:    Date.parse('2026-11-18T00:00:00-06:00'),
  pct:    7,
};
const BF_ACTIVE = false;   // Buen Fin 2026 terminó. Para reactivar una promo, ver git (commit "Buen Fin visual + PDF").
/* Precio mayoreo con descuento Buen Fin (igual que el catálogo PDF) */
function bfPrice(n) { return Math.round(parsePrice(n) * (100 - BUEN_FIN.pct) + 1e-7) / 100; }

/* ─── Estado global ──────────────────────────────────────────────── */
const STATE = {
  all:            [],   // todos los productos originales
  filtered:       [],   // resultado de búsqueda/filtro/sort
  rendered:       0,    // cuántos ya se pintaron
  loading:        false,
  search:         '',
  category:       '',
  sort:           'default',
  priceMin:       null,
  priceMax:       null,
};

/* ─── Elementos del DOM ──────────────────────────────────────────── */
const $ = (id) => document.getElementById(id);
const DOM = {
  grid:          $('productGrid'),
  searchInput:   $('searchInput'),
  searchClear:   $('searchClear'),
  productCount:  null,
  categoryList:  $('categoryList'),
  clearCategory: $('clearCategory'),
  sortSelect:    $('sortSelect'),
  emptyState:    $('emptyState'),
  activeFilters: $('activeFilters'),
  loader:        $('loader'),
  sentinel:      $('scrollSentinel'),
  filterToggle:  $('filterToggle'),
  sidebar:       $('sidebar'),
  resetSearch:   $('resetSearch'),
  modalOverlay:  $('modalOverlay'),
  modalContent:  $('modalContent'),
  modalClose:    $('modalClose'),
  priceMin:      $('priceMin'),
  priceMax:      $('priceMax'),
  rangeMin:      $('priceRangeMin'),
  rangeMax:      $('priceRangeMax'),
  clearPrice:    $('clearPrice'),
};

/* ─── Utilidades ─────────────────────────────────────────────────── */
// Parsea precios aunque vengan con comas como separador de miles ("1,350.00" → 1350)
const parsePrice = (n) => parseFloat(String(n ?? 0).replace(/,/g, '')) || 0;
const fmt = (n) => {
  const num = parseFloat(String(n ?? '').replace(/,/g, ''));
  if (isNaN(num)) return '—';
  return num.toLocaleString(CONFIG.currencyLocale, {
    style: 'currency',
    currency: CONFIG.currency,
    minimumFractionDigits: 2,
  });
};

const escHtml = (s) => String(s ?? '')
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;');

const debounce = (fn, ms) => {
  let t;
  return (...args) => { clearTimeout(t); t = setTimeout(() => fn(...args), ms); };
};

const normalize = (s) => String(s ?? '').toLowerCase().normalize('NFD').replace(/\p{Diacritic}/gu, '');

/* ─── Formateador de precio sin símbolo para tarjeta compacta ────── */
const fmtShort = (n) => {
  const num = parseFloat(String(n ?? '').replace(/,/g, ''));
  if (isNaN(num)) return '—';
  return '$' + num.toLocaleString(CONFIG.currencyLocale, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
};

/* ─── Carga de datos ─────────────────────────────────────────────── */
async function loadData() {
  setLoader(true);
  try {
    const res = await fetch(CONFIG.dataUrl);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    const vmtop = Array.isArray(data) ? data : (data.productos ?? []);
    const straven = await loadStraven();
    // productos.json ya viene ordenado por categoría (Navidad primero).
    // Los juguetes Straven van al inicio de la categoría Entretenimiento.
    const iEnt = vmtop.findIndex(p => p.categoria === STRAVEN_CATEGORIA);
    vmtop.forEach(p => { if (p.promo) PROMO_MAP[String(p.sku).toUpperCase()] = parseFloat(p.promo);
      if (p.promo_precio) PROMO_FIX[String(p.sku).toUpperCase()] = { antes: +p.promo_antes, precio: +p.promo_precio }; });
    vmtop.forEach(p => { if (p.liquidacion && p.precio_liquidacion) LIQ_PRECIOS[String(p.sku).toUpperCase()] = parseFloat(p.precio_liquidacion); });
    STATE.all = iEnt >= 0
      ? [...vmtop.slice(0, iEnt), ...straven, ...vmtop.slice(iEnt)]
      : [...vmtop, ...straven];
    // Sección "Liquidación" justo después de Navidad (copias; los productos siguen en su categoría)
    const liqs = vmtop.filter(p => p.liquidacion && p.precio_liquidacion)
                      .map(p => ({ ...p, categoria: LIQ_CATEGORIA, _liqDup: true }));
    if (liqs.length) {
      let iNav = -1;
      STATE.all.forEach((p, i) => { if (p.categoria === 'Navidad') iNav = i; });
      STATE.all.splice(iNav + 1, 0, ...liqs);
    }
    init();
  } catch (e) {
    DOM.grid.innerHTML = `<p style="color:#f87171;padding:32px">
      Error al cargar productos.json: ${escHtml(e.message)}</p>`;
  } finally {
    setLoader(false);
  }
}

/* ─── Juguetes Straven (data/straven.json) ───────────────────────────
   Productos de Straven, independientes del CSV de VMTOP.
   Precio por pieza según el total de piezas Straven en el carrito:
   público / 1 docena / 2 docenas / 3 docenas. Los paquetes tienen precio fijo
   y no cuentan para la docena. No se combinan con precios de VMTOP. */
let STRAVEN_INFO = { whatsapp: '55 3890 0271', descuentos: [] };
const STRAVEN_CATEGORIA = 'Entretenimiento';

async function loadStraven() {
  try {
    const res = await fetch(CONFIG.stravenUrl, { cache: 'no-cache' });
    if (!res.ok) return [];
    const d = await res.json();
    STRAVEN_INFO = {
      whatsapp:   d.whatsapp || STRAVEN_INFO.whatsapp,
      descuentos: (d.descuentos_docena || []).slice().sort((a, b) => a.min_piezas - b.min_piezas),
    };
    const base = { tienda: 'straven', categoria: STRAVEN_CATEGORIA, inventario: -1 };
    (d.productos || []).forEach(x => { if (x.promo_pct || x.precio_promo)
      STR_PROMO[String(x.sku).toUpperCase()] = { pct: +x.promo_pct || 0, precio: +x.precio_promo || 0 }; });
    const prods = (d.productos || []).map(x => ({ ...base, ...x,
      nombre: `${x.marca} · ${x.nombre}` }));
    const pm = d.paquete_mixto;
    const paqs = (pm && pm.opciones && pm.opciones.length) ? [{ ...base, ...pm, paquete: true,
      precio_publico: pm.opciones[0].precio_paquete, precio_pieza: pm.opciones[0].precio_pieza }] : [];
    return [...prods, ...paqs];
  } catch (e) {
    console.warn('No se pudieron cargar los juguetes Straven:', e);
    return [];
  }
}

const isStraven = (p) => p && p.tienda === 'straven';

/* Liquidación: precio único (sin mayoreo/distribuidor/caja ni descuentos adicionales) */
const LIQ_PRECIOS = {};
const LIQ_CATEGORIA = '🔥 Liquidación';
const liqPrice = (p) => {
  if (!p) return 0;
  const v = parseFloat(p.precio_liquidacion) || LIQ_PRECIOS[String(p.sku || '').toUpperCase()] || 0;
  return v > 0 ? v : 0;
};
const isLiq = (p) => !isStraven(p) && liqPrice(p) > 0;
/* ─── Promociones por categoría (Navidad -15%, Juguetes -10%, Straven -30%) ───
   El % de VMTOP viene de productos.json (campo "promo", lo pone el convertidor).
   Aplica a Público, Mayoreo, Distribuidor y precio único; NO a precio caja ni a liquidación.
   Straven: 30% sobre su precio normal, sin descuento por docena. */
const STRAVEN_PROMO = 30;
const PROMO_MAP = {};
const PROMO_FIX = {};   // sku → { antes, precio } para excepciones (promo_antes / promo_precio)
function promoMayAntes(p) { const x = PROMO_FIX[String(p.sku || '').toUpperCase()]; return x ? x.antes : parsePrice(p.precio_mayoreo); }
function promoMayPrecio(p) { const x = PROMO_FIX[String(p.sku || '').toUpperCase()]; return x ? x.precio : dPrice(p.precio_mayoreo, promoPct(p)); }
const STR_PROMO = {};   // sku → { pct, precio } desde data/straven.json (promo_pct / precio_promo)
/* Navidad / Juguetes con promo (no precio único ni liquidación): solo precio Mayoreo con descuento */
function isPromoMay(p) { return !!p && !isStraven(p) && !isLiq(p) && !isUnico(p) && promoPct(p) > 0; }
function strPrecio(p) {
  const x = STR_PROMO[String(p.sku || '').toUpperCase()];
  return x && x.precio ? x.precio : dPrice(p.precio_publico, promoPct(p));
}
function promoPct(p) {
  if (!p) return 0;
  if (isStraven(p)) { const x = STR_PROMO[String(p.sku || '').toUpperCase()]; return (x && x.pct) || STRAVEN_PROMO; }
  if (isLiq(p)) return 0;
  return parseFloat(p.promo) || PROMO_MAP[String(p.sku || '').toUpperCase()] || 0;
}
const dPrice = (v, pct) => Math.round(parsePrice(v) * (100 - pct)) / 100;
const pv = (v, pct, f) => pct ? `<del class="promo-antes">${f(v)}</del> ${f(dPrice(v, pct))}` : f(v);
function promoBadge(p) {
  const pct = promoPct(p); if (!pct) return '';
  const ic = isStraven(p) ? '🧸' : (p.promo_label === 'Navidad' ? '🎄' : '🎁');
  return `<span class="promo-badge">${ic} -${pct}%</span>`;
}

/* Precio único (juguetes de data/juguetes.csv): un solo precio en cualquier cantidad */
const isUnico = (p) => !isStraven(p) && !isLiq(p) && parseFloat(p && p.precio_unico) > 0;

/* Paquete con opciones (24 / 100 pzas): cada opción entra al carrito como su propio renglón */
function stravenVariant(p, idx) {
  const o = p.opciones[idx];
  return { ...p, opciones: undefined, sku: `${p.sku}-${o.piezas}`,
           nombre: `${p.nombre} · ${o.piezas} piezas`, piezas: o.piezas,
           precio_paquete: o.precio_paquete, precio_pieza: o.precio_pieza,
           precio_publico: o.precio_paquete };
}
function stravenOptionsHtml(p, name) {
  return `<div class="str-opciones" role="radiogroup" aria-label="Elige el paquete">${p.opciones.map((o, i) => `
    <label class="str-opcion"><input type="radio" name="${name}" value="${i}" ${i === 0 ? 'checked' : ''} />
      <span><strong>${escHtml(String(o.piezas))} piezas</strong> · ${pv(o.precio_paquete, STRAVEN_PROMO, fmtShort)} <em>(${fmtShort(dPrice(o.precio_pieza, STRAVEN_PROMO))} c/u)</em></span></label>`).join('')}
  </div>`;
}

/* Nivel de docena según piezas Straven (sin paquetes) */
function stravenTier(qty) {
  let tier = null;
  STRAVEN_INFO.descuentos.forEach((t, i) => { if (qty >= t.min_piezas) tier = i + 1; });
  return tier; // null = público, 1/2/3 = docenas
}
function stravenUnitPrice(item, tier) {
  if (item.paquete) return parsePrice(item.precio_paquete);
  const k = { 1: 'precio_1_docena', 2: 'precio_2_docenas', 3: 'precio_3_docenas' }[tier];
  return parsePrice((k && item[k]) || item.precio_publico);
}

function stravenPricesHtml(p, modal = false) {
  const row = modal ? 'modal-price-row' : 'price-row';
  const f = modal ? fmt : fmtShort;
  if (p.paquete && p.opciones) {
    return p.opciones.map(o => `
        <div class="${row} str-pub"><span class="price-label">Paquete ${escHtml(String(o.piezas))} pzas</span><span class="price-value">${pv(o.precio_paquete, STRAVEN_PROMO, f)}</span></div>
        <div class="${row} str-doc"><span class="price-label">${escHtml(String(o.piezas))} pzas · precio por pieza</span><span class="price-value">${pv(o.precio_pieza, STRAVEN_PROMO, f)}</span></div>`).join('');
  }
  if (p.paquete) {
    return `
        <div class="${row} str-pub"><span class="price-label">Paquete ${escHtml(String(p.piezas))} pzas</span><span class="price-value">${pv(p.precio_paquete, STRAVEN_PROMO, f)}</span></div>
        <div class="${row} str-doc"><span class="price-label">Precio por pieza</span><span class="price-value">${pv(p.precio_pieza, STRAVEN_PROMO, f)}</span></div>`;
  }
  const lbl = (i, fb) => STRAVEN_INFO.descuentos[i] ? `${STRAVEN_INFO.descuentos[i].etiqueta} (-${STRAVEN_INFO.descuentos[i].porcentaje}%)` : fb;
  if (STRAVEN_PROMO) return `
        <div class="${row} str-pub"><span class="price-label">Precio por pieza</span><span class="price-value"><del class="promo-antes">${f(p.precio_publico)}</del> ${f(strPrecio(p))}</span></div>
        <div class="${row} str-doc"><span class="price-label">-${promoPct(p)}% · no aplica descuento por docena</span><span class="price-value"></span></div>`;
  return `
        <div class="${row} str-pub"><span class="price-label">Público</span><span class="price-value">${f(p.precio_publico)}</span></div>
        <div class="${row} str-doc"><span class="price-label">${lbl(0, '1 docena')}</span><span class="price-value">${f(p.precio_1_docena)}</span></div>
        <div class="${row} str-doc"><span class="price-label">${lbl(1, '2 docenas')}</span><span class="price-value">${f(p.precio_2_docenas)}</span></div>
        <div class="${row} str-doc"><span class="price-label">${lbl(2, '3 docenas')}</span><span class="price-value">${f(p.precio_3_docenas)}</span></div>`;
}

/* ─── Inicialización post-carga ──────────────────────────────────── */
function init() {
  if (BF_ACTIVE) showBuenFinStrip();
  buildCategories();
  initPriceFilter();
  applyFilters();
  setupObserver();
}

/* Franja Buen Fin debajo de los banners */
function showBuenFinStrip() {
  const slider = document.getElementById('bannerSlider');
  if (!slider || document.querySelector('.bf-strip')) return;
  const d = document.createElement('div');
  d.className = 'bf-strip';
  d.innerHTML = `
    <div class="bf-strip-title">🔥 BUEN FIN <span>del 11 al 17 de noviembre</span></div>
    <div class="bf-strip-items">
      <div class="bf-strip-item"><b>-${BUEN_FIN.pct}%</b><span>en precio Mayoreo<br><em>+3% adicional pagando en efectivo</em></span></div>
      <div class="bf-strip-item"><b>🚚</b><span>Envío gratis en precio Distribuidor<br><em>+5% de descuento pagando en efectivo</em></span></div>
    </div>`;
  slider.insertAdjacentElement('afterend', d);
}

/* ─── Categorías ─────────────────────────────────────────────────── */
function buildCategories() {
  // Mismo orden en que vienen los productos (Navidad primero), no alfabético
  const counts = new Map();
  STATE.all.forEach((p) => {
    const cat = p.categoria ?? p.Categoria ?? p.CATEGORIA ?? 'Sin categoría';
    counts.set(cat, (counts.get(cat) ?? 0) + 1);
  });

  const sorted = [...counts.entries()];
  DOM.categoryList.innerHTML = sorted.map(([cat, n]) => `
    <li class="category-item" data-cat="${escHtml(cat)}" role="button" tabindex="0">
      <span>${escHtml(cat)}</span>
      <span class="category-count">${n}</span>
    </li>`).join('');

  DOM.categoryList.querySelectorAll('.category-item').forEach((li) => {
    const handler = () => selectCategory(li.dataset.cat);
    li.addEventListener('click', handler);
    li.addEventListener('keydown', (e) => e.key === 'Enter' && handler());
  });
}

function selectCategory(cat) {
  STATE.category = STATE.category === cat ? '' : cat;
  // Actualizar UI sidebar
  DOM.categoryList.querySelectorAll('.category-item').forEach((li) => {
    li.classList.toggle('active', li.dataset.cat === STATE.category);
  });
  applyFilters();
  closeSidebar();
}

/* ─── Filtro de precio ───────────────────────────────────────────── */
function initPriceFilter() {
  const prices = STATE.all
    .map(p => parsePrice(getField(p, 'precio_caja', 'PrecioCaja', 'Precio Caja')))
    .filter(n => !isNaN(n) && n > 0);

  if (!prices.length) return;

  const globalMin = Math.floor(Math.min(...prices));
  const globalMax = Math.ceil(Math.max(...prices));

  DOM.rangeMin.min = globalMin; DOM.rangeMin.max = globalMax; DOM.rangeMin.value = globalMin;
  DOM.rangeMax.min = globalMin; DOM.rangeMax.max = globalMax; DOM.rangeMax.value = globalMax;
  DOM.priceMin.value = globalMin;
  DOM.priceMax.value = globalMax;

  updateRangeFill();

  DOM.rangeMin.addEventListener('input', () => {
    const v = Math.min(+DOM.rangeMin.value, +DOM.rangeMax.value - 1);
    DOM.rangeMin.value = v;
    DOM.priceMin.value = v;
    STATE.priceMin = v;
    updateRangeFill(); applyFilters();
  });
  DOM.rangeMax.addEventListener('input', () => {
    const v = Math.max(+DOM.rangeMax.value, +DOM.rangeMin.value + 1);
    DOM.rangeMax.value = v;
    DOM.priceMax.value = v;
    STATE.priceMax = v;
    updateRangeFill(); applyFilters();
  });
  DOM.priceMin.addEventListener('change', () => {
    const v = Math.max(+DOM.rangeMin.min, Math.min(+DOM.priceMin.value, +DOM.rangeMax.value - 1));
    DOM.priceMin.value = v; DOM.rangeMin.value = v;
    STATE.priceMin = v; updateRangeFill(); applyFilters();
  });
  DOM.priceMax.addEventListener('change', () => {
    const v = Math.min(+DOM.rangeMax.max, Math.max(+DOM.priceMax.value, +DOM.rangeMin.value + 1));
    DOM.priceMax.value = v; DOM.rangeMax.value = v;
    STATE.priceMax = v; updateRangeFill(); applyFilters();
  });
  DOM.clearPrice.addEventListener('click', () => {
    DOM.rangeMin.value = globalMin; DOM.rangeMax.value = globalMax;
    DOM.priceMin.value = globalMin; DOM.priceMax.value = globalMax;
    STATE.priceMin = null; STATE.priceMax = null;
    updateRangeFill(); applyFilters();
  });
}

function updateRangeFill() {
  const wrap   = DOM.rangeMin.closest('.price-range-wrap');
  const min    = +DOM.rangeMin.min, max = +DOM.rangeMin.max;
  const vMin   = +DOM.rangeMin.value, vMax = +DOM.rangeMax.value;
  const pLeft  = ((vMin - min) / (max - min)) * 100;
  const pRight = ((vMax - min) / (max - min)) * 100;

  // Crear pistas si no existen
  let track = wrap.querySelector('.price-range-track');
  let fill  = wrap.querySelector('.price-range-fill');
  if (!track) { track = document.createElement('div'); track.className = 'price-range-track'; wrap.prepend(track); }
  if (!fill)  { fill  = document.createElement('div'); fill.className  = 'price-range-fill';  wrap.prepend(fill); }

  fill.style.left  = pLeft + '%';
  fill.style.width = (pRight - pLeft) + '%';
}

/* ─── Filtros, búsqueda y ordenación ────────────────────────────── */
function applyFilters() {
  const q = normalize(STATE.search);
  const cat = STATE.category;

  STATE.filtered = STATE.all.filter((p) => {
    const sku  = normalize(p.sku ?? p.SKU ?? '');
    const name = normalize(p.nombre ?? p.Nombre ?? p.NOMBRE ?? '');
    const pcat = p.categoria ?? p.Categoria ?? p.CATEGORIA ?? '';
    const pcaja = isStraven(p) ? parsePrice(p.precio_pieza ?? p.precio_publico)
                               : parsePrice(getField(p, 'precio_caja', 'PrecioCaja', 'Precio Caja'));

    // Las copias de la sección Liquidación solo se ven en esa sección o en la vista general sin búsqueda
    if (p._liqDup && cat !== LIQ_CATEGORIA && (cat || q || STATE.sort !== 'default')) return false;
    const matchQ    = !q || sku.includes(q) || name.includes(q);
    const matchCat  = !cat || pcat === cat;
    const matchPMin = STATE.priceMin === null || pcaja >= STATE.priceMin;
    const matchPMax = STATE.priceMax === null || pcaja <= STATE.priceMax;
    return matchQ && matchCat && matchPMin && matchPMax;
  });

  applySort();
  renderReset();
  updateCountAndFilters();
}

function applySort() {
  const s = STATE.sort;
  if (s === 'default') return;

  STATE.filtered.sort((a, b) => {
    const nameA = (a.nombre ?? a.Nombre ?? '').toLowerCase();
    const nameB = (b.nombre ?? b.Nombre ?? '').toLowerCase();
    const skuA  = (a.sku ?? a.SKU ?? '').toLowerCase();
    const skuB  = (b.sku ?? b.SKU ?? '').toLowerCase();
    const pA    = parsePrice(a.precio_publico ?? a.PrecioPublico);
    const pB    = parsePrice(b.precio_publico ?? b.PrecioPublico);

    switch (s) {
      case 'name_asc':   return nameA.localeCompare(nameB);
      case 'name_desc':  return nameB.localeCompare(nameA);
      case 'price_asc':  return pA - pB;
      case 'price_desc': return pB - pA;
      case 'sku_asc':    return skuA.localeCompare(skuB);
      default:           return 0;
    }
  });
}

function updateCountAndFilters() {
  if (DOM.productCount) DOM.productCount.textContent = STATE.filtered.length.toLocaleString();
  DOM.emptyState.hidden = STATE.filtered.length > 0;

  // Chips de filtros activos
  const chips = [];
  if (STATE.search)   chips.push({ label: `"${STATE.search}"`, clear: () => { STATE.search = ''; DOM.searchInput.value = ''; DOM.searchClear.hidden = true; applyFilters(); } });
  if (STATE.category) chips.push({ label: STATE.category, clear: () => { STATE.category = ''; DOM.categoryList.querySelectorAll('.category-item').forEach(li => li.classList.remove('active')); applyFilters(); } });

  DOM.activeFilters.innerHTML = chips.map((c, i) =>
    `<span class="filter-chip">${escHtml(c.label)}<button data-idx="${i}" aria-label="Quitar filtro">✕</button></span>`
  ).join('');

  DOM.activeFilters.querySelectorAll('button').forEach((btn) => {
    btn.addEventListener('click', () => chips[+btn.dataset.idx].clear());
  });
}

/* ─── Renderizado por lotes ──────────────────────────────────────── */
function renderReset() {
  DOM.grid.innerHTML = '';
  STATE.rendered = 0;
  renderBatch();
}

function renderBatch() {
  if (STATE.loading) return;
  const { filtered, rendered } = STATE;
  if (rendered >= filtered.length) return;

  STATE.loading = true;
  const batch = filtered.slice(rendered, rendered + CONFIG.batchSize);

  // Usar fragment para minimizar reflows
  const frag = document.createDocumentFragment();
  batch.forEach((p) => frag.appendChild(createCard(p)));
  DOM.grid.appendChild(frag);

  STATE.rendered += batch.length;
  STATE.loading = false;
}

/* ─── Tarjeta de producto ────────────────────────────────────────── */
function getField(p, ...keys) {
  for (const k of keys) if (p[k] !== undefined && p[k] !== null && p[k] !== '') return p[k];
  return null;
}

function createCard(p) {
  const sku       = getField(p, 'sku', 'SKU') ?? '';
  const name      = getField(p, 'nombre', 'Nombre', 'NOMBRE') ?? 'Sin nombre';
  const cat       = getField(p, 'categoria', 'Categoria', 'CATEGORIA') ?? 'Sin categoría';
  const img       = (getField(p, 'imagen', 'Imagen', 'IMAGEN', 'image', 'img') ?? '').toLowerCase();
  const pPub      = getField(p, 'precio_publico', 'PrecioPublico', 'precio_público', 'Precio Público');
  const pMay      = getField(p, 'precio_mayoreo', 'PrecioMayoreo', 'Precio Mayoreo');
  const pDist     = getField(p, 'precio_distribuidor', 'PrecioDistribuidor', 'Precio Distribuidor');
  const pCaja     = getField(p, 'precio_caja', 'PrecioCaja', 'Precio Caja');
  const piezas    = getField(p, 'piezas_caja', 'PiezasCaja', 'Piezas por Caja', 'piezas');
  const desc      = getField(p, 'descuento', 'Descuento');
  const inventario = parseInt(getField(p, 'inventario', 'Inventario', 'INVENTARIO') ?? -1);
  const sinStock  = inventario === 0;

  const str = isStraven(p);
  const card = document.createElement('article');
  const liq = isLiq(p);
  card.className = 'product-card' + (str ? ' product-card--straven' : '') + (liq ? ' product-card--liq' : '');
  card.setAttribute('role', 'listitem');
  card.setAttribute('tabindex', '0');
  card.setAttribute('aria-label', name);

  card.innerHTML = `
    ${(desc && !liq && !promoPct(p)) ? `<span class="discount-badge">${escHtml(String(desc))}%</span>` : ''}
    ${promoBadge(p)}
    ${liq ? `<span class="liq-badge">🔥 Liquidación</span>` : ''}
    ${str ? `<span class="straven-badge">Straven</span>` : ''}
    ${p.destacado ? `<span class="destacado-badge">⭐ Destacado</span>` : ''}
    ${(BF_ACTIVE && !str && !liq) ? `<span class="bf-badge" aria-label="Buen Fin: ${BUEN_FIN.pct}% de descuento en precio mayoreo"><small>Buen Fin</small><b>-${BUEN_FIN.pct}%</b><small>en mayoreo</small></span>` : ''}
    <div class="card-img-wrap">
      <span class="img-placeholder">${img ? '' : CONFIG.imgPlaceholder}</span>
      ${img ? `<img class="card-img" data-src="img/${escHtml(img)}" alt="${escHtml(name)}" loading="lazy" />` : ''}
    </div>
    <div class="card-body">
      <span class="card-sku">${escHtml(sku)}${inventario >= 0 ? ` <span class="card-stock${sinStock ? ' card-stock--out' : ''}">— ${sinStock ? 'Sin stock' : `${inventario} disponibles`}</span>` : ''}</span>
      <span class="card-name">${escHtml(name)}</span>
      <span class="card-category">${escHtml(cat)}</span>
      ${str ? `<div class="card-prices">${stravenPricesHtml(p)}</div>` : liq ? `<div class="card-prices">
        <div class="price-row liq">
          <span class="price-label">Liquidación</span>
          <span class="price-value">${fmtShort(liqPrice(p))}</span>
        </div>
        <div class="liq-nota">Precio único por pieza · sin descuentos adicionales</div>
      </div>` : isPromoMay(p) ? `<div class="card-prices">
        <div class="price-row mayoreo promo-may">
          <span class="price-label">Mayoreo</span>
          <span class="price-value"><del class="promo-antes">${fmtShort(promoMayAntes(p))}</del> ${fmtShort(promoMayPrecio(p))}</span>
        </div>
        <div class="promo-may-nota">Antes ${fmtShort(promoMayAntes(p))} · ahora ${fmtShort(promoMayPrecio(p))} por pieza</div>
      </div>` : isUnico(p) ? `<div class="card-prices">
        <div class="price-row mayoreo unico">
          <span class="price-label">Precio</span>
          <span class="price-value">${pv(p.precio_unico, promoPct(p), fmtShort)}</span>
        </div>${p.sin_descuentos ? '<div class="liq-nota">Precio único · no aplican descuentos</div>' : ''}
      </div>` : `<div class="card-prices">
        <div class="price-row public">
          <span class="price-label">Público</span>
          <span class="price-value">${fmtShort(pPub)}</span>
        </div>
        ${BF_ACTIVE ? `<div class="price-row mayoreo bf">
          <span class="price-label">Mayoreo</span>
          <span class="price-value"><del class="bf-antes">${fmtShort(pMay)}</del> ${fmtShort(bfPrice(pMay))}</span>
        </div>` : `<div class="price-row mayoreo">
          <span class="price-label">Mayoreo</span>
          <span class="price-value">${pv(pMay, promoPct(p), fmtShort)}</span>
        </div>`}
        <div class="price-row dist">
          <span class="price-label">Distribuidor</span>
          <span class="price-value">${fmtShort(pDist)}</span>
        </div>
        <div class="price-row caja">
          <span class="price-label">Caja${piezas ? ` (${escHtml(String(piezas))} pzas)` : ''}</span>
          <span class="price-value">${fmtShort(pCaja)}</span>
        </div>
      </div>`}
    </div>`;

  // Lazy load imagen con IntersectionObserver
  const imgEl = card.querySelector('.card-img');
  if (imgEl) {
    imgObserver.observe(imgEl);
    const revealImg = () => {
      imgEl.classList.add('loaded');
      const ph = imgEl.closest('.card-img-wrap').querySelector('.img-placeholder');
      if (ph) ph.style.display = 'none';
    };
    imgEl.addEventListener('load', revealImg);
    // Imagen ya cacheada: complete es true antes de que load dispare
    if (imgEl.complete && imgEl.naturalWidth) revealImg();
    imgEl.addEventListener('error', () => { imgEl.style.display = 'none'; const ph = imgEl.closest('.card-img-wrap').querySelector('.img-placeholder'); if (ph) { ph.innerHTML = CONFIG.imgPlaceholder; ph.style.display = ''; } });
  }

  // Botón agregar al carrito
  const addBtn = document.createElement('button');
  addBtn.className = 'btn-add-cart';
  if (sinStock) {
    addBtn.innerHTML = 'Sin stock';
    addBtn.disabled  = true;
  } else {
    addBtn.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" width="14" height="14"><path d="M6 2L3 6v14a2 2 0 002 2h14a2 2 0 002-2V6l-3-4z"/><line x1="3" y1="6" x2="21" y2="6"/><path d="M16 10a4 4 0 01-8 0"/></svg> Agregar al carrito`;
    addBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      openQtyPopup(p);
    });
  }
  card.appendChild(addBtn);

  // Click → modal
  const openModal = () => showModal(p);
  card.addEventListener('click', openModal);
  card.addEventListener('keydown', (e) => e.key === 'Enter' && openModal());

  return card;
}

/* ─── Lazy loading de imágenes ───────────────────────────────────── */
const imgObserver = new IntersectionObserver((entries) => {
  entries.forEach((entry) => {
    if (entry.isIntersecting) {
      const img = entry.target;
      img.src = img.dataset.src;
      imgObserver.unobserve(img);
    }
  });
}, { rootMargin: '200px' });

/* ─── Infinite scroll ────────────────────────────────────────────── */
function setupObserver() {
  const scrollObserver = new IntersectionObserver((entries) => {
    if (entries[0].isIntersecting) renderBatch();
  }, { rootMargin: '300px' });
  scrollObserver.observe(DOM.sentinel);
}

/* ─── Modal detalle ──────────────────────────────────────────────── */
function showModal(p) {
  const sku    = getField(p, 'sku', 'SKU') ?? '';
  const name   = getField(p, 'nombre', 'Nombre', 'NOMBRE') ?? 'Sin nombre';
  const cat    = getField(p, 'categoria', 'Categoria', 'CATEGORIA') ?? 'Sin categoría';
  const img    = (getField(p, 'imagen', 'Imagen', 'IMAGEN', 'image', 'img') ?? '').toLowerCase();
  const pPub   = getField(p, 'precio_publico', 'PrecioPublico', 'precio_público', 'Precio Público');
  const pMay   = getField(p, 'precio_mayoreo', 'PrecioMayoreo', 'Precio Mayoreo');
  const pDist  = getField(p, 'precio_distribuidor', 'PrecioDistribuidor', 'Precio Distribuidor');
  const pCaja  = getField(p, 'precio_caja', 'PrecioCaja', 'Precio Caja');
  const piezas     = getField(p, 'piezas_caja', 'PiezasCaja', 'Piezas por Caja', 'piezas');
  const desc       = getField(p, 'descuento', 'Descuento');
  const inventario = parseInt(getField(p, 'inventario', 'Inventario', 'INVENTARIO') ?? -1);
  const str = isStraven(p);
  const liq = isLiq(p);
  const strNote = str ? `<div class="straven-note">Producto de <strong>Straven</strong>. Precios de Straven: ${STRAVEN_PROMO ? 'descuento de temporada ya aplicado; no se combina con descuento por docena, 3% en efectivo ni otras promociones, ni con precios de VMTOP.' : 'el descuento por docena se calcula con el total de juguetes Straven del carrito y no se combina con precios de VMTOP. 3% adicional pagando en efectivo.'} Dudas: WhatsApp Straven ${escHtml(STRAVEN_INFO.whatsapp)}.</div>` : '';

  DOM.modalContent.innerHTML = `
    <div class="modal-inner">
      <div class="modal-img-wrap">
        ${img
          ? `<img class="modal-img" src="img/${escHtml(img)}" alt="${escHtml(name)}" />`
          : `<div class="modal-sin-foto" style="width:100%;height:100%;display:flex;align-items:center;justify-content:center;font-size:64px">${CONFIG.imgPlaceholder}</div>`
        }
      </div>
      <div class="modal-info">
        <div class="modal-sku">SKU: ${escHtml(sku)}</div>
        <div class="modal-name">${escHtml(name)}</div>
        <div class="modal-cat"><span class="card-category">${escHtml(cat)}</span></div>
        ${(desc && !liq && !promoPct(p)) ? `<div><span class="discount-badge" style="position:static;display:inline-block">Descuento ${escHtml(String(desc))}%</span></div>` : ''}
        ${promoPct(p) ? `<div class="promo-note">${promoBadge(p)} ${isStraven(p) ? `Precio Straven con ${promoPct(p)}% de descuento (no aplica descuento por docena).` : (isUnico(p) ? `Descuento de ${promoPct(p)}% ya aplicado.` : `Descuento de ${promoPct(p)}% en precio Mayoreo.`)} No válido con 3% en efectivo ni otras promociones.</div>` : ''}
        ${liq ? `<div><span class="liq-badge" style="position:static;display:inline-block">🔥 Liquidación</span></div>` : ''}
        ${str ? `<div class="modal-prices">${stravenPricesHtml(p, true)}</div>${strNote}` : liq ? `<div class="modal-prices">
          <div class="modal-price-row liq">
            <span class="price-label">Precio Liquidación</span>
            <span class="price-value">${fmt(liqPrice(p))}</span>
          </div>
          <div class="liq-note">🔥 Producto en liquidación: precio único por pieza en cualquier cantidad. No aplican precio distribuidor, precio caja, 3% pagando en efectivo ni otras promociones.</div>
        </div>` : isPromoMay(p) ? `<div class="modal-prices">
          <div class="modal-price-row mayoreo promo-may">
            <span class="price-label">Precio Mayoreo</span>
            <span class="price-value"><del class="promo-antes">${fmt(promoMayAntes(p))}</del> ${fmt(promoMayPrecio(p))}</span>
          </div>
        </div>` : isUnico(p) ? `<div class="modal-prices">
          <div class="modal-price-row mayoreo">
            <span class="price-label">Precio por pieza</span>
            <span class="price-value">${pv(p.precio_unico, promoPct(p), fmt)}</span>
          </div>${p.sin_descuentos ? '<div class="liq-note">Precio único en cualquier cantidad. No aplican descuentos, 3% en efectivo ni otras promociones.</div>' : ''}
        </div>` : `<div class="modal-prices">
          <div class="modal-price-row public">
            <span class="price-label">Precio Público</span>
            <span class="price-value" style="color:var(--clr-text)">${fmt(pPub)}</span>
          </div>
          ${BF_ACTIVE ? `<div class="modal-price-row mayoreo bf">
            <span class="price-label">Precio Mayoreo <span class="bf-chip">Buen Fin -${BUEN_FIN.pct}%</span></span>
            <span class="price-value"><del class="bf-antes">${fmt(pMay)}</del> ${fmt(bfPrice(pMay))}</span>
          </div>
          <div class="bf-note">🔥 Buen Fin del 11 al 17 de noviembre: Mayoreo -${BUEN_FIN.pct}% + 3% adicional pagando en efectivo. Distribuidor: envío gratis + 5% pagando en efectivo.</div>` : `<div class="modal-price-row mayoreo">
            <span class="price-label">Precio Mayoreo</span>
            <span class="price-value" style="color:var(--clr-accent)">${pv(pMay, promoPct(p), fmt)}</span>
          </div>`}
          <div class="modal-price-row dist">
            <span class="price-label">Precio Distribuidor</span>
            <span class="price-value" style="color:var(--clr-success)">${fmt(pDist)}</span>
          </div>
          <div class="modal-price-row caja">
            <span class="price-label">Caja${piezas ? ` (${escHtml(String(piezas))} pzas)` : ''}</span>
            <span class="price-value" style="color:#93c5fd">${fmt(pCaja)}</span>
          </div>
        </div>`}
        <div class="modal-cart-actions">
          ${(str && p.opciones) ? stravenOptionsHtml(p, 'modalPaqOpt') : ''}
          <div class="modal-qty-wrap">
            <button class="qty-popup-btn" id="modalQtyMinus">−</button>
            <input type="number" id="modalQtyInput" class="qty-popup-input" min="1" value="1" />
            <button class="qty-popup-btn" id="modalQtyPlus">+</button>
          </div>
          ${(piezas && !str && !isPromoMay(p)) ? `<button class="btn-add-caja" id="modalBtnCaja">📦 Agregar caja completa (${escHtml(String(piezas))} pzas)</button>` : ''}
          <button class="btn-modal-add-cart" id="modalBtnAddCart">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" width="15" height="15">
              <path d="M6 2L3 6v14a2 2 0 002 2h14a2 2 0 002-2V6l-3-4z"/><line x1="3" y1="6" x2="21" y2="6"/>
              <path d="M16 10a4 4 0 01-8 0"/>
            </svg>
            Agregar al carrito
          </button>
        </div>
      </div>
    </div>`;

  DOM.modalOverlay.hidden = false;
  document.body.style.overflow = 'hidden';
  document.body.classList.add('modal-open');
  DOM.modalClose.focus();

  // Controles de cantidad en el modal
  const modalQtyInput = $('modalQtyInput');
  const modalCap = (val) => inventario >= 0 ? Math.min(val, inventario) : val;

  $('modalQtyMinus').addEventListener('click', () => {
    modalQtyInput.value = Math.max(1, (parseInt(modalQtyInput.value) || 1) - 1);
  });
  $('modalQtyPlus').addEventListener('click', () => {
    modalQtyInput.value = modalCap((parseInt(modalQtyInput.value) || 1) + 1);
  });
  modalQtyInput.addEventListener('input', () => {
    if (inventario < 0) return;
    const val = parseInt(modalQtyInput.value);
    if (isNaN(val) || val < 1)    { modalQtyInput.value = 1; return; }
    if (val > inventario) modalQtyInput.value = inventario;
  });
  if (piezas && !str) {
    const cajaCap = inventario >= 0 ? Math.min(piezas, inventario) : piezas;
    $('modalBtnCaja').addEventListener('click', () => { modalQtyInput.value = cajaCap; });
  }
  $('modalBtnAddCart').addEventListener('click', () => {
    let qty = Math.max(1, parseInt(modalQtyInput.value) || 1);
    if (inventario >= 0) qty = Math.min(qty, inventario);
    let item = p;
    if (str && p.opciones) {
      const sel = DOM.modalContent.querySelector('input[name="modalPaqOpt"]:checked');
      item = stravenVariant(p, sel ? +sel.value : 0);
    }
    addToCart(item);
    const sku2 = getField(item, 'sku', 'SKU') ?? 'SIN-SKU';
    if (cart[sku2]) cart[sku2].qty = qty;
    saveCart(); renderCart(); updateCartCount();
    closeModal();
    openCart();
  });
}

function closeModal() {
  DOM.modalOverlay.hidden = true;
  document.body.style.overflow = '';
  document.body.classList.remove('modal-open');
}

/* ─── Sidebar móvil ──────────────────────────────────────────────── */
let backdrop = null;

function openSidebar() {
  DOM.sidebar.classList.add('open');
  DOM.filterToggle.setAttribute('aria-expanded', 'true');
  if (!backdrop) {
    backdrop = document.createElement('div');
    backdrop.className = 'sidebar-backdrop';
    document.body.appendChild(backdrop);
    backdrop.addEventListener('click', closeSidebar);
  }
  backdrop.classList.add('visible');
}

function closeSidebar() {
  DOM.sidebar.classList.remove('open');
  DOM.filterToggle.setAttribute('aria-expanded', 'false');
  backdrop?.classList.remove('visible');
}

/* ─── Loader helper ──────────────────────────────────────────────── */
function setLoader(on) {
  DOM.loader.hidden = !on;
}

/* ─── Event listeners ────────────────────────────────────────────── */
DOM.searchInput.addEventListener('input', debounce((e) => {
  STATE.search = e.target.value.trim();
  DOM.searchClear.hidden = !STATE.search;
  applyFilters();
}, CONFIG.debounceMs));

DOM.searchClear.addEventListener('click', () => {
  STATE.search = '';
  DOM.searchInput.value = '';
  DOM.searchClear.hidden = true;
  applyFilters();
  DOM.searchInput.focus();
});

DOM.clearCategory.addEventListener('click', () => {
  STATE.category = '';
  DOM.categoryList.querySelectorAll('.category-item').forEach(li => li.classList.remove('active'));
  applyFilters();
});

DOM.sortSelect.addEventListener('change', () => {
  STATE.sort = DOM.sortSelect.value;
  applyFilters();
});

DOM.filterToggle.addEventListener('click', () => {
  DOM.sidebar.classList.contains('open') ? closeSidebar() : openSidebar();
});

DOM.modalClose.addEventListener('click', closeModal);
DOM.modalOverlay.addEventListener('click', (e) => {
  if (e.target === DOM.modalOverlay) closeModal();
});

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') closeModal();
});

DOM.resetSearch.addEventListener('click', () => {
  STATE.search = '';
  STATE.category = '';
  STATE.sort = 'default';
  DOM.searchInput.value = '';
  DOM.searchClear.hidden = true;
  DOM.sortSelect.value = 'default';
  DOM.categoryList.querySelectorAll('.category-item').forEach(li => li.classList.remove('active'));
  applyFilters();
});

/* ─── Carrito ────────────────────────────────────────────────────── */
const CART_KEY    = 'vmtop_cart';
const WA_NUMBER        = '525568850885';  // Botón flotante (contacto general)
const WA_PEDIDOS       = '525568850885';  // Pedidos por transferencia

const CART_DOM = {
  btn:       $('cartBtn'),
  count:     $('cartCount'),
  panel:     $('cartPanel'),
  backdrop:  $('cartBackdrop'),
  close:     $('cartClose'),
  items:     $('cartItems'),
  empty:     $('cartEmpty'),
  footer:    $('cartFooter'),
  totalItems:$('cartTotalItems'),
  whatsapp:  $('btnWhatsapp'),
  clear:     $('btnClearCart'),
  payOnline: $('btnPayOnline'),
  payNote:   $('cartOnlinePayNote'),
};

// Estructura: { [sku]: { sku, nombre, imagen, qty } }
let cart = loadCart();

function loadCart() {
  try { return JSON.parse(localStorage.getItem(CART_KEY)) || {}; }
  catch { return {}; }
}
function saveCart() {
  localStorage.setItem(CART_KEY, JSON.stringify(cart));
}

/* ─── Cálculo de precios activos ─────────────────────────────────── */
const DIST_THRESHOLD = 5999;

function calcCartPricing() {
  const all = Object.values(cart);
  const entries  = all.filter(i => !isStraven(i));   // VMTOP
  const strItems = all.filter(i => isStraven(i));    // Straven

  // Total a precio mayoreo → determina si aplica distribuidor (solo VMTOP)
  const totalMayoreo = entries.reduce((sum, item) => {
    return sum + item.qty * (isLiq(item) ? liqPrice(item) : parsePrice(item.precio_mayoreo));
  }, 0);

  const distActive = totalMayoreo >= DIST_THRESHOLD;
  let grandTotal = 0;

  const priced = entries.map(item => {
    const pMay   = parsePrice(item.precio_mayoreo);
    const pDist  = parsePrice(item.precio_distribuidor);
    const pCaja  = parsePrice(item.precio_caja);
    const piezas = parseInt(item.piezas_caja)         || 0;

    let unitPrice, tier;

    if (isLiq(item)) {
      unitPrice = liqPrice(item);
      const lineTotal = unitPrice * item.qty;
      grandTotal += lineTotal;
      return { ...item, unitPrice, originalUnitPrice: unitPrice, descuento: 0, tier: 'liq', lineTotal };
    }
    if (isUnico(item)) {
      const base = parseFloat(item.precio_unico), pp = promoPct(item);
      unitPrice = pp ? dPrice(base, pp) : base;
      const lineTotal = unitPrice * item.qty;
      grandTotal += lineTotal;
      return { ...item, unitPrice, originalUnitPrice: base, descuento: pp, tier: 'unico', lineTotal };
    }
    if (isPromoMay(item)) {
      const pp = promoPct(item); unitPrice = promoMayPrecio(item);
      const lineTotal = unitPrice * item.qty; grandTotal += lineTotal;
      return { ...item, unitPrice, originalUnitPrice: promoMayAntes(item), descuento: pp, tier: 'mayoreo', lineTotal };
    }
    if (piezas && item.qty >= piezas && pCaja) {
      // precio_caja ya es el precio unitario al comprar caja completa
      unitPrice = pCaja;
      tier = 'caja';
    } else if (distActive && pDist) {
      unitPrice = pDist;
      tier = 'dist';
    } else if (BF_ACTIVE) {
      unitPrice = pMay;
      tier = 'mayoreo_bf';
    } else {
      unitPrice = pMay;
      tier = 'mayoreo';
    }

    let desc = parseFloat(item.descuento) || 0;
    const originalUnitPrice = unitPrice;
    const pp = promoPct(item);
    if (pp) {
      // Promo solo sobre precio Mayoreo. Si con caja/distribuidor sale más caro, se cobra el Mayoreo con descuento.
      const mayPromo = dPrice(pMay, pp);
      if (tier === 'mayoreo' || tier === 'mayoreo_bf' || mayPromo < unitPrice) {
        tier = 'mayoreo'; desc = pp; unitPrice = mayPromo;
        return (() => { const lineTotal = unitPrice * item.qty; grandTotal += lineTotal;
          return { ...item, unitPrice, originalUnitPrice: pMay, descuento: desc, tier, lineTotal }; })();
      }
      desc = 0;
    }
    else if (tier === 'mayoreo_bf') { desc = BUEN_FIN.pct; unitPrice = bfPrice(pMay); }
    else if (desc > 0) unitPrice = Math.round(unitPrice * (1 - desc / 100) * 100) / 100;

    const lineTotal = unitPrice * item.qty;
    grandTotal += lineTotal;
    return { ...item, unitPrice, originalUnitPrice, descuento: desc, tier, lineTotal };
  });

  // Straven: nivel de docena por total de piezas Straven (sin paquetes)
  const stravenQty  = strItems.filter(i => !i.paquete).reduce((s, i) => s + i.qty, 0);
  const stravenLvl  = stravenTier(stravenQty);
  let stravenTotal  = 0;
  const strPriced = strItems.map(item => {
    if (STRAVEN_PROMO) {
      const base = parsePrice(item.paquete ? item.precio_paquete : item.precio_publico);
      const unitPrice = item.paquete ? dPrice(base, STRAVEN_PROMO) : strPrecio(item);
      const lineTotal = Math.round(unitPrice * item.qty * 100) / 100;
      stravenTotal += lineTotal;
      return { ...item, unitPrice, originalUnitPrice: base, descuento: item.paquete ? STRAVEN_PROMO : promoPct(item), tier: item.paquete ? 'str_paq' : 'str_promo', lineTotal };
    }
    const unitPrice = stravenUnitPrice(item, stravenLvl);
    const lineTotal = Math.round(unitPrice * item.qty * 100) / 100;
    stravenTotal += lineTotal;
    const tier = item.paquete ? 'str_paq' : (stravenLvl ? `str_d${stravenLvl}` : 'str_pub');
    return { ...item, unitPrice, originalUnitPrice: unitPrice, descuento: 0, tier, lineTotal };
  });
  const vmtopTotal = grandTotal;
  grandTotal += stravenTotal;

  return { priced: [...strPriced, ...priced], vmtopPriced: priced, strPriced, grandTotal, vmtopTotal,
           stravenTotal, stravenQty, stravenLvl, distActive, totalMayoreo };
}

function addToCart(p) {
  const sku       = getField(p, 'sku', 'SKU') ?? 'SIN-SKU';
  const name      = getField(p, 'nombre', 'Nombre', 'NOMBRE') ?? 'Producto';
  const img       = (getField(p, 'imagen', 'Imagen', 'IMAGEN', 'image', 'img') ?? '').toLowerCase();
  const pMay      = getField(p, 'precio_mayoreo',       'PrecioMayoreo',      'Precio Mayoreo')      ?? 0;
  const pDist     = getField(p, 'precio_distribuidor',  'PrecioDistribuidor', 'Precio Distribuidor') ?? 0;
  const pCaja     = getField(p, 'precio_caja',          'PrecioCaja',         'Precio Caja')         ?? 0;
  const piezas    = getField(p, 'piezas_caja',          'PiezasCaja',         'Piezas por Caja', 'piezas') ?? 0;
  const inventario = parseInt(getField(p, 'inventario', 'Inventario', 'INVENTARIO') ?? -1);
  const descuento  = parseFloat(getField(p, 'descuento', 'Descuento') ?? 0) || 0;

  if (cart[sku]) {
    const newQty = cart[sku].qty + 1;
    cart[sku].qty = (inventario >= 0) ? Math.min(newQty, inventario) : newQty;
  } else if (isStraven(p)) {
    cart[sku] = { sku, nombre: name, imagen: img, qty: 1, tienda: 'straven', inventario: -1,
                  paquete: !!p.paquete, piezas: p.piezas || 0,
                  precio_publico: p.precio_publico, precio_paquete: p.precio_paquete || 0,
                  precio_1_docena: p.precio_1_docena || 0, precio_2_docenas: p.precio_2_docenas || 0,
                  precio_3_docenas: p.precio_3_docenas || 0 };
  } else {
    cart[sku] = { sku, nombre: name, imagen: img, qty: 1,
                  precio_mayoreo: pMay, precio_distribuidor: pDist,
                  precio_caja: pCaja, piezas_caja: piezas, inventario, descuento,
                  ...(isLiq(p) ? { liquidacion: true, precio_liquidacion: liqPrice(p) } : {}),
                  ...(isUnico(p) ? { precio_unico: parseFloat(p.precio_unico) } : {}),
                  ...(p.promo ? { promo: p.promo, promo_label: p.promo_label } : {}) };
  }
  saveCart();
  renderCart();
  updateCartCount();
}

function removeFromCart(sku) {
  delete cart[sku];
  saveCart();
  renderCart();
  updateCartCount();
}

function updateQty(sku, delta) {
  if (!cart[sku]) return;
  const inv    = cart[sku].inventario ?? -1;
  const newQty = cart[sku].qty + delta;
  cart[sku].qty = Math.max(1, inv >= 0 ? Math.min(newQty, inv) : newQty);
  saveCart();
  renderCart();
}

function clearCart() {
  cart = {};
  saveCart();
  renderCart();
  updateCartCount();
}

function formatCartBadge(total) {
  if (total === 0) return '';
  if (total >= 10000) return '$' + Math.round(total / 1000) + 'k';
  if (total >= 1000)  return '$' + (total / 1000).toFixed(1).replace('.0', '') + 'k';
  return '$' + Math.round(total);
}

function updateCartCount() {
  const { grandTotal } = calcCartPricing();
  const isEmpty = Object.keys(cart).length === 0;
  CART_DOM.count.hidden = isEmpty;
  if (!isEmpty) CART_DOM.count.textContent = formatCartBadge(grandTotal);
}

const TIER_LABEL = { str_promo: 'Straven', unico: 'Precio', liq: '🔥 Liquidación', mayoreo: 'Mayoreo', mayoreo_bf: 'Mayoreo Buen Fin', dist: 'Distribuidor', caja: 'Precio Caja',
  str_pub: 'Straven Público', str_d1: 'Straven 1 docena', str_d2: 'Straven 2 docenas',
  str_d3: 'Straven 3 docenas', str_paq: 'Straven Paquete' };
const TIER_COLOR = { str_promo: '#E8261C', unico: '#0B6BEF', liq: '#f97316', mayoreo: '#f59e0b', mayoreo_bf: '#ef4444', dist: '#22c55e', caja: '#93c5fd',
  str_pub: '#c084fc', str_d1: '#c084fc', str_d2: '#c084fc', str_d3: '#c084fc', str_paq: '#c084fc' };

function renderCart() {
  const entries = Object.values(cart);
  CART_DOM.empty.hidden  = entries.length > 0;
  CART_DOM.footer.hidden = entries.length === 0;

  CART_DOM.items.querySelectorAll('.cart-item, .cart-tier-banner').forEach(el => el.remove());

  if (!entries.length) {
    if (CART_DOM.payOnline) CART_DOM.payOnline.disabled = false;
    if (CART_DOM.payNote)   CART_DOM.payNote.hidden = true;
    return;
  }

  const { priced, grandTotal, distActive, totalMayoreo, vmtopPriced, strPriced, stravenQty, stravenLvl } = calcCartPricing();

  // Pago en línea solo permitido si TODO el carrito está a precio Mayoreo de VMTOP.
  // Precio Distribuidor, Precio Caja o juguetes Straven se coordinan por WhatsApp.
  const hasStraven    = strPriced.length > 0;
  const onlineBlocked = hasStraven || priced.some(item => item.tier === 'dist' || item.tier === 'caja');
  if (CART_DOM.payOnline) CART_DOM.payOnline.disabled = onlineBlocked;
  if (CART_DOM.payNote) {
    CART_DOM.payNote.hidden = !onlineBlocked;
    CART_DOM.payNote.textContent = hasStraven
      ? '⚠️ Tu pedido incluye juguetes Straven. Estos pedidos se coordinan por WhatsApp; el pago en línea solo está disponible para productos VMTOP a precio Mayoreo.'
      : '⚠️ Tu pedido incluye precio Distribuidor o Precio Caja. Estos pedidos se coordinan por WhatsApp; el pago en línea solo está disponible para precio Mayoreo.';
  }

  // Banner de nivel de precio activo (VMTOP)
  if (vmtopPriced.length) {
    const remaining = DIST_THRESHOLD - totalMayoreo;
    const banner = document.createElement('div');
    banner.className = 'cart-tier-banner';
    if (distActive) {
      banner.innerHTML = `<span class="tier-badge tier-dist">✦ Precio Distribuidor activo</span>`;
    } else {
      banner.innerHTML = `<span class="tier-badge tier-mayoreo">Mayoreo · faltan ${fmtShort(remaining)} para Distribuidor</span>`;
    }
    CART_DOM.items.appendChild(banner);
  }

  // Banner Buen Fin
  if (BF_ACTIVE && vmtopPriced.length) {
    const bfb = document.createElement('div');
    bfb.className = 'cart-tier-banner';
    bfb.innerHTML = distActive
      ? `<span class="tier-badge tier-bf">🔥 Buen Fin · Distribuidor: envío gratis + 5% pagando en efectivo</span>`
      : `<span class="tier-badge tier-bf">🔥 Buen Fin · Mayoreo -${BUEN_FIN.pct}% aplicado · +3% adicional pagando en efectivo</span>`;
    CART_DOM.items.appendChild(bfb);
  }

  // Banner Liquidación
  if (vmtopPriced.some(i => i.tier === 'liq')) {
    const lb = document.createElement('div');
    lb.className = 'cart-tier-banner';
    lb.innerHTML = `<span class="tier-badge tier-liq">🔥 Liquidación: precio único por pieza · no aplica 3% en efectivo ni otras promociones</span>`;
    CART_DOM.items.appendChild(lb);
  }

  // Banner Straven (docenas)
  if (hasStraven) {
    const b = document.createElement('div');
    b.className = 'cart-tier-banner';
    const next = STRAVEN_INFO.descuentos.find(t => stravenQty < t.min_piezas);
    const cur  = stravenLvl ? STRAVEN_INFO.descuentos[stravenLvl - 1] : null;
    b.innerHTML = STRAVEN_PROMO ? `<span class="tier-badge tier-straven">Juguetes Straven · descuento de temporada aplicado (no aplica descuento por docena ni 3% en efectivo)</span>` : stravenQty === 0 ? `<span class="tier-badge tier-straven">Juguetes Straven · paquetes surtidos</span>` : `<span class="tier-badge tier-straven">Juguetes Straven · ${stravenQty} pzas${cur ? ` · ✦ ${escHtml(cur.etiqueta)} (-${cur.porcentaje}%)` : ''}${next ? ` · faltan ${next.min_piezas - stravenQty} para -${next.porcentaje}%` : ''}</span>`;
    CART_DOM.items.appendChild(b);
  }

  const frag = document.createDocumentFragment();
  priced.forEach(item => {
    const div = document.createElement('div');
    div.className = 'cart-item';
    div.innerHTML = `
      ${item.imagen
        ? `<img class="cart-item-img" src="img/${escHtml(item.imagen)}" alt="${escHtml(item.nombre)}" />`
        : `<div class="cart-item-img-placeholder">📦</div>`}
      <div class="cart-item-info">
        <span class="cart-item-sku">${escHtml(item.sku)}</span>
        <span class="cart-item-name">${escHtml(item.nombre)}</span>
        <span class="cart-item-price">
          <span class="cart-tier-label" style="color:${TIER_COLOR[item.tier]}">${TIER_LABEL[item.tier]}</span>
          ${item.descuento > 0
            ? `<del class="cart-orig-price">${fmtShort(item.originalUnitPrice)}</del><span class="cart-disc-badge">-${item.descuento}%</span> `
            : ''}${fmtShort(item.unitPrice)}/${item.paquete ? 'paquete' : 'pza'} · <strong>${fmtShort(item.lineTotal)}</strong>
        </span>
      </div>
      <div class="cart-item-controls">
        <div class="qty-wrap">
          <button class="qty-btn" data-sku="${escHtml(item.sku)}" data-delta="-1">−</button>
          <span class="qty-value">${item.qty}${(item.inventario >= 0) ? `<span class="qty-stock-max">/${item.inventario}</span>` : ''}</span>
          <button class="qty-btn" data-sku="${escHtml(item.sku)}" data-delta="1" ${(item.inventario >= 0 && item.qty >= item.inventario) ? 'disabled' : ''}>+</button>
        </div>
        <button class="cart-item-remove" data-sku="${escHtml(item.sku)}" aria-label="Eliminar">🗑</button>
      </div>`;
    frag.appendChild(div);
  });
  CART_DOM.items.appendChild(frag);

  // Totales
  const totalQty = Object.values(cart).reduce((s, i) => s + i.qty, 0);
  CART_DOM.totalItems.textContent = `${totalQty} artículo${totalQty !== 1 ? 's' : ''}`;

  // Mostrar total en footer: suma de los productos agregados.
  // El envío ya no se desglosa aquí visualmente (sigue calculándose y
  // cobrándose normal en el pago — ver calcShipping() en buildOrderPayload/PayPal).
  let totalEl = CART_DOM.footer.querySelector('.cart-grand-total');
  if (!totalEl) {
    totalEl = document.createElement('div');
    totalEl.className = 'cart-grand-total';
    CART_DOM.footer.querySelector('.cart-summary').appendChild(totalEl);
  }
  CART_DOM.footer.querySelector('.cart-shipping-row')?.remove();
  totalEl.innerHTML = `<span>Total</span><span>${fmtShort(grandTotal)}</span>`;

  // Listeners
  CART_DOM.items.querySelectorAll('.qty-btn').forEach(btn => {
    btn.addEventListener('click', () => updateQty(btn.dataset.sku, +btn.dataset.delta));
  });
  CART_DOM.items.querySelectorAll('.cart-item-remove').forEach(btn => {
    btn.addEventListener('click', () => removeFromCart(btn.dataset.sku));
  });
}

function openCart()  {
  CART_DOM.panel.classList.add('open');
  CART_DOM.backdrop.classList.add('visible');
  document.body.style.overflow = 'hidden';
  document.body.classList.add('cart-open');
}
function closeCart() {
  CART_DOM.panel.classList.remove('open');
  CART_DOM.backdrop.classList.remove('visible');
  document.body.style.overflow = '';
  document.body.classList.remove('cart-open');
}

function sendWhatsApp() {
  const entries = Object.values(cart);
  if (!entries.length) return;

  const nameInput  = $('customerName');
  const emailInput = $('customerEmail');
  const phoneInput = $('customerPhone');
  const name  = nameInput.value.trim();
  const email = emailInput?.value.trim() || '';
  const phone = phoneInput?.value.trim() || '';

  if (!name) {
    nameInput.classList.add('error');
    nameInput.focus();
    nameInput.placeholder = 'Por favor escribe tu nombre';
    return;
  }
  nameInput.classList.remove('error');

  const { grandTotal, distActive, vmtopPriced, strPriced, vmtopTotal, stravenTotal } = calcCartPricing();
  const tierName = distActive
    ? (BF_ACTIVE ? 'Distribuidor · Buen Fin: envío gratis + 5% en efectivo' : 'Distribuidor')
    : (BF_ACTIVE ? `Mayoreo Buen Fin -${BUEN_FIN.pct}%` : 'Mayoreo');

  const line = (i) => `• ${i.sku} — ${i.nombre} x${i.qty} (${TIER_LABEL[i.tier]}: ${fmtShort(i.lineTotal)})`;
  const blocks = [];
  if (vmtopPriced.length) blocks.push(`*VMTOP* (precio ${tierName}):\n${vmtopPriced.map(line).join('\n')}\nSubtotal VMTOP: ${fmtShort(vmtopTotal)}`);
  if ([...vmtopPriced, ...strPriced].some(i => promoPct(i) > 0)) blocks.push('🎁 Los productos con descuento de temporada (Navidad, Juguetes, Straven) no son válidos con 3% pagando en efectivo ni otras promociones.');
  if (vmtopPriced.some(i => i.tier === 'liq')) blocks.push('🔥 Los productos en Liquidación tienen precio único: no aplica 3% pagando en efectivo ni otras promociones.');
  if (strPriced.length)   blocks.push(`*Juguetes Straven* (precios Straven):\n${strPriced.map(line).join('\n')}\nSubtotal Straven: ${fmtShort(stravenTotal)}`);

  const contacto = [email && `Email: ${email}`, phone && `Tel: ${phone}`].filter(Boolean).join(' | ');
  const msg = `¡Hola! Mi nombre es ${name}${contacto ? ` (${contacto})` : ''} y quiero realizar el siguiente pedido:\n\n${blocks.join('\n\n')}\n\nTotal: ${fmtShort(grandTotal)}\n\nQuedo en espera de confirmación. 😊`;
  const url = `https://api.whatsapp.com/send?phone=${WA_PEDIDOS}&text=${encodeURIComponent(msg)}`;
  closeCheckoutPopup();
  // El carrito ya NO se vacía automáticamente al enviar el pedido por WhatsApp
  // (decisión de negocio: el cliente puede querer ver/repetir su pedido).
  window.open(url, '_blank');

  // Registrar el pedido en la hoja de Google (no bloquea al cliente)
  if (typeof ORDERS_API !== 'undefined' && ORDERS_API) {
    ordersApi('whatsapp', { order: buildOrderPayload(getFormData()) }, { keepalive: true })
      .catch(err => console.error('No se pudo registrar el pedido de WhatsApp:', err));
  }
}

// Inicializar carrito con datos guardados
updateCartCount();
renderCart();

// Eventos del carrito
CART_DOM.btn.addEventListener('click', openCart);
CART_DOM.close.addEventListener('click', closeCart);
CART_DOM.backdrop.addEventListener('click', closeCart);
CART_DOM.whatsapp.addEventListener('click', sendWhatsApp);
CART_DOM.clear.addEventListener('click', () => { if (confirm('¿Vaciar el carrito?')) clearCart(); });

/* ─── Popup de cantidad (móvil) ──────────────────────────────────── */
const QTY_DOM = {
  overlay:  $('qtyPopupOverlay'),
  popup:    $('qtyPopup'),
  product:  $('qtyPopupProduct'),
  input:    $('qtyPopupInput'),
  minus:    $('qtyPopupMinus'),
  plus:     $('qtyPopupPlus'),
  addCaja:  $('btnAddCaja'),
  cancel:   $('qtyPopupCancel'),
  confirm:  $('qtyPopupConfirm'),
};

let qtyPopupProduct   = null; // producto actual en el popup
let qtyPopupInventario = -1;  // límite de inventario del popup abierto (-1 = sin límite)

function isMobile() { return window.innerWidth <= 768; }

function openQtyPopup(p) {
  document.body.classList.add('qty-popup-open');
  const baseP = p;
  if (isStraven(p) && p.opciones) p = stravenVariant(p, 0);
  qtyPopupProduct = p;
  const sku        = getField(p, 'sku', 'SKU') ?? '';
  const name       = getField(p, 'nombre', 'Nombre', 'NOMBRE') ?? '';
  const img        = (getField(p, 'imagen', 'Imagen', 'IMAGEN', 'image', 'img') ?? '').toLowerCase();
  const pMay       = getField(p, 'precio_mayoreo', 'PrecioMayoreo', 'Precio Mayoreo');
  const piezas     = parseInt(getField(p, 'piezas_caja', 'PiezasCaja', 'Piezas por Caja', 'piezas') ?? 0);
  const inventario = parseInt(getField(p, 'inventario', 'Inventario', 'INVENTARIO') ?? -1);

  // Guardar límite de inventario en variable de módulo (no depender del DOM)
  qtyPopupInventario = inventario;

  // Qty actual en carrito (si ya existe)
  const existing = cart[sku];
  const initQty  = existing ? Math.min(existing.qty, inventario >= 0 ? inventario : Infinity) : 1;
  QTY_DOM.input.value = initQty;
  QTY_DOM.input.min   = 1;

  // Badge de stock
  const stockBadge = inventario > 0
    ? `<span class="qty-popup-stock">${inventario} disponibles</span>`
    : inventario === 0
      ? `<span class="qty-popup-stock qty-popup-stock--out">Sin stock</span>`
      : '';

  // Info del producto
  QTY_DOM.product.innerHTML = `
    ${img
      ? `<img class="qty-popup-img" src="img/${escHtml(img)}" alt="${escHtml(name)}" />`
      : `<div class="qty-popup-img-placeholder">📦</div>`}
    <div class="qty-popup-info">
      <span class="qty-popup-sku">${escHtml(sku)}</span>
      <span class="qty-popup-name">${escHtml(name)}</span>
      <span class="qty-popup-price">${isStraven(p)
        ? (p.paquete ? (baseP.opciones ? 'Elige el paquete:' : `${pv(p.precio_paquete, STRAVEN_PROMO, fmtShort)} / paquete`) : (STRAVEN_PROMO ? `<del class="promo-antes">${fmtShort(p.precio_publico)}</del> ${fmtShort(strPrecio(p))} / pza · -${promoPct(p)}%` : `${fmtShort(p.precio_publico)} / pza · descuento por docena`))
        : isLiq(p) ? `${fmtShort(liqPrice(p))} / pza · 🔥 Liquidación`
        : isUnico(p) ? `${pv(p.precio_unico, promoPct(p), fmtShort)} / pza`
        : promoPct(p) ? `<del class="promo-antes">${fmtShort(promoMayAntes(p))}</del> ${fmtShort(promoMayPrecio(p))} / pza · -${promoPct(p)}%`
        : (BF_ACTIVE ? `<del class="bf-antes">${fmtShort(pMay)}</del> ${fmtShort(bfPrice(pMay))} / pza · Buen Fin` : `${fmtShort(pMay)} / pza`)}</span>
      ${stockBadge}
    </div>
    ${(isStraven(baseP) && baseP.opciones) ? stravenOptionsHtml(baseP, 'qtyPaqOpt') : ''}`;
  if (isStraven(baseP) && baseP.opciones) {
    QTY_DOM.product.querySelectorAll('input[name="qtyPaqOpt"]').forEach(r =>
      r.addEventListener('change', () => { qtyPopupProduct = stravenVariant(baseP, +r.value); }));
    // el nombre mostrado es el del paquete, no el de la variante
    const nm = QTY_DOM.product.querySelector('.qty-popup-name'); if (nm) nm.textContent = baseP.nombre;
    const sk = QTY_DOM.product.querySelector('.qty-popup-sku');  if (sk) sk.textContent = baseP.sku;
  }

  // Botón de caja — limitar al inventario disponible (no aplica a Straven)
  if (piezas && !isStraven(p)) {
    const cajaCap = inventario >= 0 ? Math.min(piezas, inventario) : piezas;
    QTY_DOM.addCaja.textContent = `📦 Agregar caja completa (${cajaCap} pzas)`;
    QTY_DOM.addCaja.hidden  = cajaCap === 0;
    QTY_DOM.addCaja.onclick = () => { QTY_DOM.input.value = cajaCap; };
  } else {
    QTY_DOM.addCaja.hidden = true;
  }

  QTY_DOM.popup.hidden = false;
  requestAnimationFrame(() => {
    QTY_DOM.overlay.classList.add('visible');
    QTY_DOM.popup.classList.add('open');
  });
  QTY_DOM.input.focus();
}

function closeQtyPopup() {
  QTY_DOM.overlay.classList.remove('visible');
  QTY_DOM.popup.classList.remove('open');
  document.body.classList.remove('qty-popup-open');
  setTimeout(() => { QTY_DOM.popup.hidden = true; qtyPopupProduct = null; }, 280);
}

function confirmQtyPopup() {
  if (!qtyPopupProduct) return;
  const inventario = parseInt(getField(qtyPopupProduct, 'inventario', 'Inventario', 'INVENTARIO') ?? -1);
  let qty = Math.max(1, parseInt(QTY_DOM.input.value) || 1);
  if (inventario >= 0) qty = Math.min(qty, inventario);

  const sku = getField(qtyPopupProduct, 'sku', 'SKU') ?? 'SIN-SKU';

  // Agregar/actualizar directamente con la cantidad elegida
  addToCart(qtyPopupProduct);               // asegura que el item exista con todos los campos
  if (cart[sku]) cart[sku].qty = qty;       // sobreescribir con la cantidad elegida
  saveCart(); renderCart(); updateCartCount();

  closeQtyPopup();
  openCart();
}

// Controles +/-
QTY_DOM.minus.addEventListener('click', () => {
  QTY_DOM.input.value = Math.max(1, (parseInt(QTY_DOM.input.value) || 1) - 1);
});
QTY_DOM.plus.addEventListener('click', () => {
  const newVal = (parseInt(QTY_DOM.input.value) || 1) + 1;
  QTY_DOM.input.value = qtyPopupInventario >= 0 ? Math.min(newVal, qtyPopupInventario) : newVal;
});
// Bloquear escritura manual mayor al inventario
QTY_DOM.input.addEventListener('input', () => {
  if (qtyPopupInventario < 0) return;
  const val = parseInt(QTY_DOM.input.value);
  if (isNaN(val) || val < 1)  { QTY_DOM.input.value = 1; return; }
  if (val > qtyPopupInventario) QTY_DOM.input.value = qtyPopupInventario;
});
QTY_DOM.cancel.addEventListener('click',  closeQtyPopup);
QTY_DOM.confirm.addEventListener('click', confirmQtyPopup);
QTY_DOM.overlay.addEventListener('click', closeQtyPopup);

/* ─── PDF ────────────────────────────────────────────────────────── */
/* Los botones de PDF (btnPdf / btnPdfMobile) ahora son enlaces <a>
   directos a catalogo.html, que tiene su propio botón de descarga. */

/* ─── Menú móvil (panel lateral) ────────────────────────────────── */
const hamburgerBtn       = $('hamburgerBtn');
const mobileMenuPanel    = $('mobileMenu');
const mobileMenuBackdrop = $('mobileMenuBackdrop');
const mobileMenuClose    = $('mobileMenuClose');

function openMobileMenu() {
  mobileMenuPanel.classList.add('open');
  mobileMenuBackdrop.classList.add('visible');
  hamburgerBtn.classList.add('open');
  hamburgerBtn.setAttribute('aria-expanded', 'true');
  document.body.style.overflow = 'hidden';
}
function closeMobileMenu() {
  mobileMenuPanel.classList.remove('open');
  mobileMenuBackdrop.classList.remove('visible');
  hamburgerBtn.classList.remove('open');
  hamburgerBtn.setAttribute('aria-expanded', 'false');
  document.body.style.overflow = '';
}

hamburgerBtn?.addEventListener('click', () => {
  mobileMenuPanel.classList.contains('open') ? closeMobileMenu() : openMobileMenu();
});
mobileMenuClose?.addEventListener('click', closeMobileMenu);
mobileMenuBackdrop?.addEventListener('click', closeMobileMenu);

/* ─── Checkout popup ─────────────────────────────────────────────── */
/* URL de la implementación de Google Apps Script (termina en /exec).
   Mientras esté vacía, el botón de pago en línea se oculta y solo
   queda el pedido por WhatsApp. */
const ORDERS_API   = 'https://script.google.com/macros/s/AKfycbxBTEoV0RR8f9KqcBzA7vdkIkFHJUu_SS8DvbaVv6ekHycifFCHL_IqR2e6vs2AXn0gXQ/exec';
/* ⚠️ Reemplaza con tu Client ID LIVE de PayPal (panel.paypal.com → Apps) */
const PP_CLIENT_ID = 'BAAbBL15yk9Eur-y5AW9O48tpwryAGS6TvPahyOXo3L9t20IXyluYPHO5CWTSjPw70GL3LOQbQfAkJBO2U';

const checkoutOverlay = $('checkoutOverlay');
const checkoutPopup   = $('checkoutPopup');

let checkoutMode          = 'online'; // 'online' | 'whatsapp'
let paypalButtonsRendered = false;

/* ── Abrir / cerrar popup ─────────────────────────────────────────── */
function openCheckoutPopup(mode = 'online') {
  if (!Object.keys(cart).length) return;
  checkoutMode = mode;
  resetToFormStep();           // siempre vuelve al paso del formulario
  checkoutPopup.hidden = false;
  requestAnimationFrame(() => {
    checkoutOverlay.classList.add('visible');
    checkoutPopup.classList.add('open');
  });
  $('customerName')?.focus();
}

function closeCheckoutPopup() {
  checkoutOverlay.classList.remove('visible');
  checkoutPopup.classList.remove('open');
  setTimeout(() => { checkoutPopup.hidden = true; }, 240);
}

/* ── Pasos del popup ─────────────────────────────────────────────── */
function resetToFormStep() {
  $('checkoutFooterNormal').hidden = false;
  $('paypalSection').hidden        = true;
  // Limpiar botones PayPal para que se re-rendericen con el total actual
  const container = $('paypal-button-container');
  if (container) container.innerHTML = '';
  paypalButtonsRendered = false;
  const btn = $('checkoutPopupConfirm');
  btn.disabled = false;
  btn.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" width="16" height="16">
    <rect x="1" y="4" width="22" height="16" rx="2" ry="2"/><line x1="1" y1="10" x2="23" y2="10"/>
  </svg> Proceder al pago`;
}

function showPayPalStep(totalStr) {
  $('checkoutFooterNormal').hidden = true;
  $('paypalSection').hidden        = false;
  $('paypalTotalDisplay').textContent = `$${totalStr} MXN`;
}

/* ── Validar formulario ──────────────────────────────────────────── */
function validateCheckoutForm() {
  const fields = [
    { el: $('customerName'),  val: $('customerName')?.value.trim()  },
    { el: $('customerEmail'), val: $('customerEmail')?.value.trim() },
    { el: $('customerPhone'), val: $('customerPhone')?.value.trim() },
    { el: $('customerCity'),  val: $('customerCity')?.value.trim()  },
  ];
  let valid = true;
  fields.forEach(({ el, val }) => {
    if (!el) return;
    if (!val) { el.classList.add('error'); if (valid) { el.focus(); valid = false; } }
    else el.classList.remove('error');
  });
  return valid;
}

function getFormData() {
  return {
    name:    $('customerName')?.value.trim()    || '',
    email:   $('customerEmail')?.value.trim()   || '',
    phone:   $('customerPhone')?.value.trim()   || '',
    address: $('customerAddress')?.value.trim() || '',
    city:    $('customerCity')?.value.trim()    || '',
    zip:     $('customerZip')?.value.trim()     || '',
  };
}

/* ── Datos del pedido (para PayPal y la hoja de Google) ──────────── */
function buildOrderPayload(formData) {
  const { priced, grandTotal, distActive } = calcCartPricing();
  const shipping = calcShipping(grandTotal);
  return {
    customer: formData,
    items: priced.map(item => ({
      sku:       String(item.sku).toUpperCase(),
      name:      item.nombre || String(item.sku).toUpperCase(),
      qty:       item.qty,
      unitPrice: Number(item.unitPrice.toFixed(2)),
      lineTotal: Number(item.lineTotal.toFixed(2)),
      tier:      TIER_LABEL[item.tier] || item.tier,
    })),
    subtotal: Number(grandTotal.toFixed(2)),
    shipping,
    total:    Number((grandTotal + shipping).toFixed(2)),
    tier:     distActive ? 'Distribuidor' : 'Mayoreo',
  };
}

/* ── Llamada al script de Google ─────────────────────────────────────
   Se envía como text/plain para evitar la verificación CORS previa,
   que Google Apps Script no admite. */
async function ordersApi(action, payload, opts = {}) {
  const res = await fetch(ORDERS_API, {
    method:  'POST',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body:    JSON.stringify({ action, ...payload }),
    ...opts,
  });
  return res.json();
}

/* ── Cargar SDK de PayPal dinámicamente ──────────────────────────── */
function loadPayPalSDK() {
  return new Promise((resolve, reject) => {
    if (window.paypal) { resolve(); return; }
    const s = document.createElement('script');
    s.src = `https://www.paypal.com/sdk/js?client-id=${PP_CLIENT_ID}&currency=MXN&locale=es_MX&components=buttons&disable-funding=credit,paylater,venmo`;
    s.onload  = resolve;
    s.onerror = reject;
    document.head.appendChild(s);
  });
}

/* ── Inicializar botones PayPal (solo la primera vez) ────────────── */
async function initPayPalButtons() {
  await loadPayPalSDK();
  if (paypalButtonsRendered) return;

  paypal.Buttons({
    style: {
      layout: 'vertical',
      color:  'gold',
      shape:  'rect',
      label:  'pay',
      height: 48,
    },

    /* 1. Crear orden en PayPal (vía Google Apps Script) */
    createOrder: async () => {
      const order = buildOrderPayload(getFormData());
      const data  = await ordersApi('create', { amount: order.total.toFixed(2), order });
      if (data.error || !data.id) throw new Error(data.error || 'Sin ID de orden');
      return data.id;
    },

    /* 2. Capturar pago aprobado (el script guarda el pedido en la hoja y avisa por correo) */
    onApprove: async (data) => {
      let captureId = null;
      let folio     = '';
      try {
        const formData = getFormData();
        const capData  = await ordersApi('capture', {
          orderID: data.orderID,
          order:   buildOrderPayload(formData),
        });
        if (capData.declined) {
          // El banco o PayPal rechazó la tarjeta: no hubo cargo
          resetToFormStep();
          alert('❌ Tu banco rechazó el pago. No se realizó ningún cargo.\n\nIntenta con otra tarjeta, paga con tu cuenta PayPal o envíanos tu pedido por WhatsApp.');
          return;
        }
        if (capData.pending) {
          // PayPal está revisando el cobro: aún no es un pago confirmado
          closeCheckoutPopup();
          alert(`⏳ Tu pago quedó en revisión por PayPal.\n\n${capData.folio ? `Folio: ${capData.folio}\n` : ''}Te avisaremos cuando se confirme. Si tienes dudas, escríbenos por WhatsApp.`);
          return;
        }
        if (!capData.success) throw new Error(JSON.stringify(capData));
        captureId = capData.captureId;
        folio     = capData.folio || '';

        // Paso 3: Confirmar éxito al usuario
        // El carrito ya NO se vacía automáticamente tras el pago (decisión de
        // negocio: el cliente puede querer ver/repetir su pedido).
        closeCheckoutPopup();
        alert(`✅ ¡Pago recibido! Tu pedido ha sido confirmado.\n\n${folio ? `Folio: ${folio}\n` : ''}ID de pago PayPal: ${captureId}\n\nTe contactaremos para coordinar la entrega.`);

      } catch (e) {
        console.error('PayPal onApprove error:', e);
        if (captureId) {
          // El pago SÍ fue cobrado pero falló algo después — no decirle que hubo error de pago
          closeCheckoutPopup();
          alert(`✅ ¡Pago procesado exitosamente!\nID de confirmación: ${captureId}\n\nGuarda este ID y envíanos mensaje por WhatsApp para confirmar tu entrega.`);
        } else {
          // El cobro NO se realizó
          alert('No se pudo completar el pago.\n\nSi ves un cargo en tu tarjeta, envíanos mensaje por WhatsApp para confirmarlo. Si no, intenta de nuevo o envíanos tu pedido por WhatsApp.');
        }
      }
    },

    onCancel: () => {
      /* Usuario canceló en la ventana de PayPal — no hace nada, permanece en el popup */
    },

    onError: (err) => {
      console.error('PayPal SDK error:', err);
      alert('Error al conectar con PayPal. Por favor intenta de nuevo o elige otro método.');
    },

  }).render('#paypal-button-container');

  paypalButtonsRendered = true;
}

/* ── Mostrar botones PayPal al validar formulario ────────────────── */
async function proceedToPayPal() {
  if (!validateCheckoutForm()) return;

  const btn = $('checkoutPopupConfirm');
  btn.disabled    = true;
  btn.textContent = '⏳ Cargando...';

  try {
    const { grandTotal } = calcCartPricing();
    const total = (grandTotal + calcShipping(grandTotal)).toFixed(2);
    await initPayPalButtons();
    showPayPalStep(Number(total).toLocaleString('es-MX', { minimumFractionDigits: 2 }));
  } catch (e) {
    console.error(e);
    btn.disabled    = false;
    btn.textContent = 'Proceder al pago';
    alert('No se pudo cargar PayPal. Verifica tu conexión e intenta de nuevo.');
  }
}

/* ── Event listeners ─────────────────────────────────────────────── */
if (!ORDERS_API && CART_DOM.payOnline) CART_DOM.payOnline.style.display = 'none';
$('btnPayOnline')?.addEventListener('click', () => {
  // Seguridad adicional: el botón ya está disabled en este caso (ver renderCart),
  // pero se valida de nuevo para evitar pagos en línea con precio Distribuidor/Caja.
  const { priced } = calcCartPricing();
  if (priced.some(item => item.tier === 'dist' || item.tier === 'caja' || isStraven(item))) return;
  openCheckoutPopup('online');
});
CART_DOM.whatsapp?.removeEventListener('click', sendWhatsApp);
CART_DOM.whatsapp?.addEventListener('click', () => openCheckoutPopup('whatsapp'));
$('checkoutPopupClose')?.addEventListener('click', closeCheckoutPopup);
$('checkoutPopupCancel')?.addEventListener('click', closeCheckoutPopup);
$('checkoutOverlay')?.addEventListener('click', closeCheckoutPopup);
$('paypalBackBtn')?.addEventListener('click', resetToFormStep);
$('checkoutPopupConfirm')?.addEventListener('click', () => {
  if (checkoutMode === 'whatsapp') sendWhatsApp();
  else proceedToPayPal();
});

/* ─── Banner Slider ──────────────────────────────────────────────── */
(function () {
  const slides = document.querySelectorAll('.banner-slide');
  const dots   = document.querySelectorAll('.banner-dot');
  if (!slides.length) return;

  let current = 0;
  let timer   = null;

  function goTo(index) {
    slides[current].classList.remove('active');
    dots[current].classList.remove('active');
    current = (index + slides.length) % slides.length;
    slides[current].classList.add('active');
    dots[current].classList.add('active');
  }

  function startAuto() {
    timer = setInterval(() => goTo(current + 1), 4000);
  }

  function resetAuto() {
    clearInterval(timer);
    startAuto();
  }

  dots.forEach(dot => {
    dot.addEventListener('click', () => {
      goTo(parseInt(dot.dataset.index));
      resetAuto();
    });
  });

  document.getElementById('bannerPrev')?.addEventListener('click', () => { goTo(current - 1); resetAuto(); });
  document.getElementById('bannerNext')?.addEventListener('click', () => { goTo(current + 1); resetAuto(); });

  startAuto();
})();

/* ─── Botón volver arriba ────────────────────────────────────────── */
(function () {
  const btn = document.getElementById('fabTop');
  if (!btn) return;
  window.addEventListener('scroll', () => {
    btn.hidden = window.scrollY < 300;
  }, { passive: true });
  btn.addEventListener('click', () => window.scrollTo({ top: 0, behavior: 'smooth' }));
})();

/* ─── Arranque ───────────────────────────────────────────────────── */
loadData();
