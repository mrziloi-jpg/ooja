// One delegated listener for every page: add-to-cart, size pickers, wishlist hearts, cart badges, promo bar.
import { addToCart, getWish, loadCart, openDrawer, subscribe, toggleWish } from './store';

const FA = '۰۱۲۳۴۵۶۷۸۹';
const fa = (n: number | string) => String(n).replace(/[0-9]/g, (d) => FA[Number(d)]);
const money = (n: number) => fa(String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, '٬')) + ' تومان';

document.addEventListener('click', async (e) => {
  const t = e.target as HTMLElement;

  const size = t.closest<HTMLButtonElement>('[data-size]');
  if (size) {
    const card = size.closest('[data-product]')!;
    card.querySelectorAll('[data-size]').forEach((b) => b.setAttribute('aria-pressed', String(b === size)));
    const add = card.querySelector<HTMLButtonElement>('[data-add]');
    if (add) add.dataset.add = size.dataset.size;
    const price = Number(size.dataset.price), was = Number(size.dataset.compare) || 0;
    const label = card.querySelector('[data-price-label]');
    if (label) label.textContent = money(price);
    // Struck-through "price before discount" and the percent, only for sizes that are on sale.
    const off = was > price ? Math.round((1 - price / was) * 100) : 0;
    const wasEl = card.querySelector<HTMLElement>('[data-compare-label]'), offEl = card.querySelector<HTMLElement>('[data-off-label]');
    if (wasEl) { wasEl.hidden = !off; wasEl.textContent = off ? money(was) : ''; }
    if (offEl) { offEl.hidden = !off; offEl.textContent = off ? fa(off) + '٪' + (offEl.dataset.suffix ?? '') : ''; }
    return;
  }

  const add = t.closest<HTMLButtonElement>('[data-add]');
  if (add) {
    const qtyEl = add.closest('[data-product]')?.querySelector<HTMLInputElement>('[data-qty]');
    const qty = qtyEl ? Number(qtyEl.value) || 1 : 1;
    const original = add.innerHTML;
    add.disabled = true;
    try {
      await addToCart([{ variantId: Number(add.dataset.add), qty }], `${add.dataset.name} به سبد اضافه شد`);
      add.classList.add('done');
      add.textContent = 'به سبد اضافه شد ✓';
      setTimeout(() => { add.classList.remove('done'); add.innerHTML = original; }, 2200);
    } catch {
      add.innerHTML = original;
      alert('افزودن به سبد انجام نشد. لطفاً دوباره تلاش کنید.');
    } finally {
      add.disabled = false;
    }
    return;
  }

  const wish = t.closest<HTMLButtonElement>('[data-wish]');
  if (wish) {
    const on = toggleWish(Number(wish.dataset.wish));
    // Persist for logged-in customers (the server ignores guests); failures just leave the local copy.
    fetch('/api/wishlist', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ productId: Number(wish.dataset.wish), on }) }).catch(() => {});
    document.querySelectorAll(`[data-wish="${wish.dataset.wish}"]`).forEach((b) => b.setAttribute('aria-pressed', String(on)));
    renderWishCount();
    return;
  }

  const alertBtn = t.closest<HTMLButtonElement>('[data-alert]');
  if (alertBtn) {
    const res = await fetch('/api/wishlist', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ productId: Number(alertBtn.dataset.alert), on: true, alert: true }) });
    // 204 = not logged in; the SMS needs a verified phone, so log in first and come back.
    if (res.status === 204) location.href = `/login?next=${encodeURIComponent(location.pathname)}`;
    else if (res.ok) { alertBtn.disabled = true; alertBtn.textContent = 'موجود شد، پیامک می‌گیرید ✓'; }
    return;
  }

  if (t.closest('[data-open-cart]')) {
    e.preventDefault();
    openDrawer();
  }
});

function renderWishCount() {
  const w = getWish();
  document.querySelectorAll<HTMLElement>('[data-wish-count]').forEach((el) => {
    el.textContent = fa(w.length);
    el.hidden = w.length === 0;
  });
  w.forEach((id) => document.querySelectorAll(`[data-wish="${id}"]`).forEach((b) => b.setAttribute('aria-pressed', 'true')));
}

subscribe((s) => {
  if (!s.cart) return;
  document.querySelectorAll<HTMLElement>('[data-cart-count]').forEach((el) => {
    el.textContent = fa(s.cart!.count);
    el.hidden = s.cart!.count === 0;
  });
});

// Promo bar rotation
const promo = document.querySelector<HTMLElement>('[data-promos]');
if (promo) {
  const list: string[] = JSON.parse(promo.dataset.promos!);
  let i = 0;
  const show = (d: number) => { i = (i + d + list.length) % list.length; promo.textContent = list[i]; };
  let timer = setInterval(() => show(1), 5000);
  document.querySelectorAll<HTMLElement>('[data-promo-step]').forEach((b) => b.addEventListener('click', () => {
    clearInterval(timer);
    show(Number(b.dataset.promoStep));
    timer = setInterval(() => show(1), 5000);
  }));
}

// Mobile menu
const menuBtn = document.querySelector<HTMLButtonElement>('[data-menu-toggle]');
const menu = document.getElementById('mobile-menu');
menuBtn?.addEventListener('click', () => {
  const open = menu!.hidden;
  menu!.hidden = !open;
  menuBtn.setAttribute('aria-expanded', String(open));
});

// Carousels: [data-car] tracks with optional arrows ([data-car-prev]/[data-car-next]="<id>") and a
// progress bar ([data-cbar]="<id>"). Pages are RTL, so scrollLeft runs from 0 down to negative values.
document.querySelectorAll<HTMLElement>('[data-car]').forEach((track) => {
  const id = track.id;
  const bar = document.querySelector<HTMLElement>(`[data-cbar="${id}"]`);
  const thumb = bar?.querySelector('span');
  const update = () => {
    const max = track.scrollWidth - track.clientWidth;
    if (bar) bar.hidden = max <= 2;
    if (!thumb || max <= 2) return;
    const w = (track.clientWidth / track.scrollWidth) * 100;
    thumb.style.width = `${w}%`;
    thumb.style.right = `${(Math.min(1, Math.abs(track.scrollLeft) / max)) * (100 - w)}%`;
  };
  const step = () => Math.max(track.clientWidth * 0.8, 200);
  document.querySelector(`[data-car-next="${id}"]`)?.addEventListener('click', () => track.scrollBy({ left: -step(), behavior: 'smooth' }));
  document.querySelector(`[data-car-prev="${id}"]`)?.addEventListener('click', () => track.scrollBy({ left: step(), behavior: 'smooth' }));
  track.addEventListener('scroll', update, { passive: true });
  addEventListener('resize', update);
  update();
});

// Mobile hero slider: dots follow the swipe; tapping a dot jumps to its slide.
document.querySelectorAll<HTMLElement>('[data-mh]').forEach((track) => {
  const dots = [...document.querySelectorAll<HTMLButtonElement>(`[data-mh-dot="${track.id}"]`)];
  const current = () => Math.round(Math.abs(track.scrollLeft) / Math.max(1, track.clientWidth));
  track.addEventListener('scroll', () => { const i = current(); dots.forEach((d, j) => d.setAttribute('aria-selected', String(i === j))); }, { passive: true });
  dots.forEach((d, j) => d.addEventListener('click', () => track.scrollTo({ left: -j * track.clientWidth, behavior: 'smooth' })));
});

// Filter forms submit themselves on change (works without JS via the submit button).
document.querySelectorAll<HTMLFormElement>('form[data-autosubmit]').forEach((f) => {
  f.addEventListener('change', () => f.requestSubmit());
});

// First-touch campaign attribution (influencer links, Instagram ads, Torob) saved with the order.
(() => {
  const p = new URLSearchParams(location.search);
  const keys = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'ref'];
  if (!keys.some((k) => p.has(k))) return;
  try {
    const prev = JSON.parse(localStorage.getItem('utm') || 'null');
    if (prev && Date.now() - prev.at < 30 * 86400_000) return;
    const utm: Record<string, string> = { at: String(Date.now()), landing: location.pathname };
    keys.forEach((k) => { const v = p.get(k); if (v) utm[k] = v.slice(0, 100); });
    localStorage.setItem('utm', JSON.stringify(utm));
  } catch {}
})();

renderWishCount();
// Load the cart after first paint so it never blocks rendering.
if ('requestIdleCallback' in window) requestIdleCallback(() => loadCart());
else setTimeout(loadCart, 200);
