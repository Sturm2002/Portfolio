import { host, useQuery, queryClient, Button, ROUTES_AREA, SIDEBAR_NAV_AREA } from '@hermes/plugin-sdk';
import { useState } from 'react';
import { jsx, jsxs } from 'react/jsx-runtime';

const key = ['kleinanzeigen-scout'];
function foundTime(item) {
  const value = item.first_discovered_at;
  if (typeof value !== 'string' || !/(?:Z|[+-]\d\d:\d\d)$/.test(value)) return null;
  const time = Date.parse(value);
  return Number.isFinite(time) ? time : null;
}
function sortListings(items) {
  return [...items].sort((a, b) => {
    const ta = foundTime(a), tb = foundTime(b);
    return ta === null ? (tb === null ? 0 : 1) : tb === null ? -1 : tb - ta;
  });
}
function Page({ ctx }) {
  const [error, setError] = useState('');
  const query = useQuery({ queryKey: key, refetchInterval: 15000, queryFn: async () => {
    const s = await ctx.files.readText('data', 'listings.json');
    let snapshot = { listings: [], checked_at: null };
    if (s.ok) snapshot = JSON.parse(s.text);
    const dir = await ctx.files.list('data', 'ratings');
    const ratings = {};
    if (dir.ok) for (const entry of dir.entries || []) {
      if (!/^\d+\.json$/.test(entry.name)) continue;
      const result = await ctx.files.readText('data', `ratings/${entry.name}`);
      if (result.ok) { try { const r = JSON.parse(result.text); if (Number.isInteger(r.rating) && r.rating >= 0 && r.rating <= 5) ratings[entry.name.slice(0,-5)] = r.rating; } catch (_) {} }
    }
    return { snapshot, ratings };
  } });
  async function rate(item, rating) {
    setError('');
    const data = JSON.stringify({ id: item.id, title: item.title, url: item.url, rating, updated_at: new Date().toISOString() }, null, 2);
    const result = await ctx.files.writeText('data', `ratings/${item.id}.json`, data);
    if (!result.ok) { setError(`Bewertung nicht gespeichert: ${result.error || 'Dateifehler'}`); return; }
    const check = await ctx.files.readText('data', `ratings/${item.id}.json`);
    if (!check.ok || check.text !== data) { setError('Bewertung konnte nicht überprüft werden.'); return; }
    await queryClient.invalidateQueries({ queryKey: key });
  }
  const snapshot = query.data?.snapshot;
  const items = sortListings((snapshot?.listings || []).filter(x => /^\d+$/.test(String(x.id)) && /^https:\/\/www\.kleinanzeigen\.de\//.test(x.url || '')));
  return jsxs('main', { className: 'h-full overflow-auto p-5 space-y-4 text-sm text-(--ui-text-primary)', children: [
    jsx('h1', { className: 'text-xl font-semibold', children: 'Kleinanzeigen-Scout' }),
    jsx('p', { children: '0 = vollkommen uninteressant · 5 = perfekt · Unbewertet ist keine Null. Bewertungen lassen sich jederzeit ändern.' }),
    jsx('p', { className: 'text-(--ui-text-secondary)', children: `Letzter gespeicherter Suchstand: ${snapshot?.checked_at || 'noch keiner'} — ${snapshot?.scope || 'historische Momentaufnahme'}; Verfügbarkeit vor Abholung erneut prüfen.` }),
    error && jsx('p', { role: 'alert', children: error }),
    query.isError && jsx('p', { role: 'alert', children: `Daten konnten nicht geladen werden: ${String(query.error)}` }),
    !items.length && jsx('p', { children: 'Noch keine gespeicherten Treffer. Der nächste Scout-Lauf füllt dieses Panel.' }),
    ...items.map(item => jsxs('article', { className: 'border-b border-(--ui-stroke-secondary) py-3 space-y-2', children: [
      jsx('strong', { children: item.title }),
      jsx('p', { children: [item.price, item.location, item.usefulness].filter(Boolean).join(' · ') }),
      jsx('p', { className: 'text-(--ui-text-secondary)', children: `Erstmals vom Scout importiert: ${foundTime(item) === null ? 'unbekannt' : new Date(foundTime(item)).toLocaleString('de-DE')}` }),
      jsx('p', { className: 'text-(--ui-text-secondary)', children: `${item.current_in_snapshot === false ? 'Historisch – im letzten Suchstand nicht erneut verifiziert' : 'Im letzten gespeicherten Suchstand einzeln geprüft'}; letzte Einzelprüfung: ${item.checked_at || 'unbekannt'}. Verfügbarkeit ungeprüft bis zur erneuten Kontrolle.` }),
      jsx(Button, { variant: 'outline', onClick: () => ctx.os.openExternal(item.url), children: 'Anzeige öffnen' }),
      jsx('p', { children: query.data?.ratings[item.id] === undefined ? 'Unbewertet' : `Bewertung: ${query.data.ratings[item.id]} / 5` }),
      jsx('div', { className: 'flex flex-wrap gap-1', children: [0,1,2,3,4,5].map(n => jsx(Button, { variant: query.data?.ratings[item.id] === n ? 'secondary' : 'outline', 'aria-label': `${n} Sterne für ${item.title}`, 'aria-pressed': query.data?.ratings[item.id] === n, onClick: () => rate(item, n), children: `${n} ★` }, n)) }),
    ] }, item.id)),
  ] });
}
export default { id: 'kleinanzeigen-scout', name: 'Kleinanzeigen-Scout', register(ctx) {
  ctx.register({ id: 'page', area: ROUTES_AREA, data: { path: '/kleinanzeigen-scout' }, render: () => jsx(Page, { ctx }) });
  ctx.register({ id: 'nav', area: SIDEBAR_NAV_AREA, data: { path: '/kleinanzeigen-scout', label: 'Kleinanzeigen-Scout', codicon: 'search' } });
} };
