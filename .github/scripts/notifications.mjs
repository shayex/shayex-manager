// Shayex Manager · envoi des notifications sur le téléphone (idée 143).
// Lancé toutes les heures par .github/workflows/notifications.yml.
// L'app enregistre dans Supabase (table app_data) :
//   push_subs : les téléphones abonnés de chaque compte
//   push_plan : les alertes prévues (date, titre, texte)
// Ce script envoie les alertes arrivées à échéance et note ce qui est parti
// dans push_sent, pour ne jamais envoyer deux fois la même.
import webpush from 'web-push';

const URL_ = (process.env.SUPABASE_URL || '').replace(/\/$/, '');
const KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || '';
const VAPID_PUBLIC = process.env.VAPID_PUBLIC_KEY || '';
const VAPID_PRIVATE = process.env.VAPID_PRIVATE_KEY || '';
const SUBJECT = process.env.VAPID_SUBJECT || 'https://shayex.github.io/shayex-manager/';
const WINDOW_MS = 36 * 3600 * 1000; // une alerte en retard de plus de 36 h n'est plus envoyée
const MAX_PER_RUN = 4;              // au-delà, un résumé « + N autres alertes »
const KEEP_SENT_MS = 60 * 86400 * 1000;

if (!URL_ || !KEY || !VAPID_PUBLIC || !VAPID_PRIVATE) {
  console.log('Secrets manquants (SUPABASE_SERVICE_ROLE_KEY ou VAPID_PRIVATE_KEY) : rien à envoyer.');
  process.exit(0);
}
webpush.setVapidDetails(SUBJECT, VAPID_PUBLIC, VAPID_PRIVATE);

const H = { apikey: KEY, Authorization: 'Bearer ' + KEY, 'Content-Type': 'application/json' };
async function rows(query) {
  const r = await fetch(URL_ + '/rest/v1/app_data?' + query, { headers: H });
  if (!r.ok) throw new Error('Supabase ' + r.status + ' ' + (await r.text()));
  return r.json();
}
async function upsert(userId, key, value) {
  const r = await fetch(URL_ + '/rest/v1/app_data?on_conflict=user_id,key', {
    method: 'POST',
    headers: { ...H, Prefer: 'resolution=merge-duplicates,return=minimal' },
    body: JSON.stringify({ user_id: userId, key, value }),
  });
  if (!r.ok) throw new Error('Supabase upsert ' + r.status + ' ' + (await r.text()));
}

const now = Date.now();
const subsRows = await rows('select=user_id,value&key=eq.push_subs');
let sentTotal = 0;
for (const row of subsRows) {
  const userId = row.user_id;
  let subs = Array.isArray(row.value) ? row.value.filter(s => s && s.endpoint && s.keys) : [];
  if (!subs.length) continue;
  const data = await rows('select=key,value&user_id=eq.' + encodeURIComponent(userId) + '&key=in.(push_plan,push_sent)');
  const plan = (data.find(d => d.key === 'push_plan') || {}).value || {};
  const sent = Object.assign({}, ((data.find(d => d.key === 'push_sent') || {}).value || {}).ids || {});
  const due = (Array.isArray(plan.items) ? plan.items : []).filter(it => {
    const t = Date.parse(it.at);
    return it.id && !sent[it.id] && t <= now && now - t <= WINDOW_MS;
  });
  if (!due.length) continue;

  const msgs = due.slice(0, MAX_PER_RUN).map(it => ({ title: it.title, body: it.body, tag: it.id, url: it.url || './' }));
  if (due.length > MAX_PER_RUN) {
    const rest = due.length - MAX_PER_RUN + 1;
    msgs[MAX_PER_RUN - 1] = { title: 'Shayex · ' + rest + ' autres alertes', body: due.slice(MAX_PER_RUN - 1).map(it => it.title).join(' · ').slice(0, 220), tag: 'v14-more', url: './' };
  }

  const dead = new Set();
  let delivered = false;
  for (const m of msgs) {
    for (const s of subs) {
      if (dead.has(s.endpoint)) continue;
      try {
        await webpush.sendNotification({ endpoint: s.endpoint, keys: s.keys }, JSON.stringify(m), { TTL: 6 * 3600, urgency: 'normal' });
        delivered = true;
      } catch (e) {
        if (e.statusCode === 404 || e.statusCode === 410) dead.add(s.endpoint);
        else console.log('Échec d\'envoi (' + (s.device || 'appareil') + ') : ' + (e.statusCode || e.message));
      }
    }
  }
  if (delivered || dead.size) {
    due.forEach(it => { sent[it.id] = new Date(now).toISOString(); });
    for (const k of Object.keys(sent)) if (now - Date.parse(sent[k]) > KEEP_SENT_MS) delete sent[k];
    await upsert(userId, 'push_sent', { ids: sent, updatedAt: new Date(now).toISOString() });
    sentTotal += msgs.length;
  }
  if (dead.size) {
    subs = subs.filter(s => !dead.has(s.endpoint));
    await upsert(userId, 'push_subs', subs);
  }
}
console.log('Notifications envoyées : ' + sentTotal);
