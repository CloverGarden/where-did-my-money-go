/* Phase 6: notifications (bell on Home + inbox screen), saved in Supabase (supabase/06_notifications.sql).
   Today the database makes one kind: "follow". Split requests and debt reminders ("split", "debt") will use the same
   table later, and this screen already knows how to show them.
   Needs real login. In demo mode the inbox only explains that. */
let notifItems = [], notifTimer = null;

function notifUid(){ return peopleUid(); }
function notifSetupText(err){
  const m = String((err && err.message) || '').toLowerCase();
  if(m.indexOf('notifications') !== -1 || m.indexOf('does not exist') !== -1 || m.indexOf('schema cache') !== -1)
    return 'Notifications are not set up yet. Run supabase/06_notifications.sql in Supabase first.';
  if(m.indexOf('fetch') !== -1 || m.indexOf('network') !== -1) return 'Cannot reach the server. Please check your internet.';
  return 'Could not load notifications. Please try again.';
}

/* ---- the red number on the bell ---- */
function notifPaintBadge(n){
  const b = document.getElementById('notif-badge'); if(!b) return;
  if(!(n > 0)){ b.style.display = 'none'; return; }
  b.textContent = n > 9 ? '9+' : String(n);
  b.style.display = 'flex';
}
async function notifRefreshCount(){
  const uid = notifUid();
  if(!uid){ notifPaintBadge(0); return; }
  let res;
  try{ res = await sb.from('notifications').select('id', {count:'exact', head:true}).eq('user_id', uid).is('read_at', null); }
  catch(e){ return; }
  if(res.error || res.count == null){ notifPaintBadge(0); return; }
  notifPaintBadge(res.count);
}
/* check again every minute while the app is open, and when the person comes back to the tab */
function notifStartPolling(){
  if(notifTimer) return;
  notifTimer = setInterval(function(){ if(!document.hidden) notifRefreshCount(); }, 60000);
  document.addEventListener('visibilitychange', function(){ if(!document.hidden) notifRefreshCount(); });
}

/* ---- the inbox screen ---- */
function openInbox(){ show('inbox'); }
function inboxNote(text){ return '<div class="card outline"><p style="font-size:13px;color:var(--text-secondary);margin:0;">' + esc(text) + '</p></div>'; }
function notifAgo(iso){
  const s = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 1000));
  if(s < 60) return 'now';
  if(s < 3600) return Math.floor(s / 60) + 'm';
  if(s < 86400) return Math.floor(s / 3600) + 'h';
  if(s < 7 * 86400) return Math.floor(s / 86400) + 'd';
  return new Date(iso).toLocaleDateString('en-US', {month:'short', day:'numeric'});
}
function notifText(n){
  const name = n.actor_name || 'Someone';
  if(n.kind === 'follow') return '<b>' + esc(name) + '</b> started following you';
  return '<b>' + esc(n.title || 'Notification') + '</b>' + (n.body ? '<br>' + esc(n.body) : '');
}
function notifLeading(n){
  if(n.actor_id){
    const p = {id:n.actor_id, avatar_version:n.actor_avatar_version, team_short:n.team_short, team_theme:n.team_theme};
    const th = teamTheme(p), name = n.actor_name || '?';
    const cls = 'avatar-sm' + (n.actor_avatar_version ? ' has-img' : '') + (th ? ' has-team team-' + th : '');
    const sty = n.actor_avatar_version ? ' style="background-image:url(\'' + esc(avatarUrl(n.actor_id, n.actor_avatar_version)) + '\')"' : '';
    return '<span class="' + cls + '"' + sty + '>' + esc(name.charAt(0).toUpperCase()) + '</span>';
  }
  const ico = n.kind === 'split' ? 'swap' : (n.kind === 'debt' ? 'receipt' : 'bell');
  return '<span class="notif-ico">' + icon(ico) + '</span>';
}
function notifRow(n){
  const unread = !n.read_at;
  return '<div class="card outline notif-item' + (unread ? ' unread' : '') + '" onclick="notifOpen(' + Number(n.id) + ')">'
    + notifLeading(n)
    + '<div class="notif-main"><p class="notif-text">' + notifText(n) + '</p><p class="notif-time">' + esc(notifAgo(n.created_at)) + '</p></div>'
    + (unread ? '<span class="notif-dot"></span>' : '') + '</div>';
}
async function inboxOnShow(){
  const box = document.getElementById('inbox-list'), actions = document.getElementById('inbox-actions');
  actions.style.display = 'none';
  if(!notifUid()){
    box.innerHTML = inboxNote('Sign in with a real account to get notifications.');
    return;
  }
  box.innerHTML = inboxNote('Loading...');
  let res; try{ res = await sb.rpc('list_notifications', {max_rows:50}); }catch(e){ res = {error:e}; }
  if(currentScreen !== 'inbox') return;
  if(res.error){ box.innerHTML = inboxNote(notifSetupText(res.error)); return; }
  notifItems = res.data || [];
  if(!notifItems.length){
    box.innerHTML = inboxNote('No notifications yet. New followers, split requests and debt reminders will show up here.');
    notifPaintBadge(0);
    return;
  }
  actions.style.display = 'flex';
  box.innerHTML = notifItems.map(notifRow).join('');
  notifPaintBadge(notifItems.filter(function(n){ return !n.read_at; }).length);
}

/* ---- tap, mark read, clear ---- */
async function notifMarkRead(ids){
  const uid = notifUid(); if(!uid || !ids.length) return;
  const iso = new Date().toISOString();
  try{ await sb.from('notifications').update({read_at:iso}).eq('user_id', uid).in('id', ids).is('read_at', null); }catch(e){}
}
async function notifOpen(id){
  const n = notifItems.find(function(x){ return Number(x.id) === id; });
  if(!n) return;
  if(!n.read_at){
    n.read_at = new Date().toISOString();
    notifMarkRead([id]);
    notifPaintBadge(notifItems.filter(function(x){ return !x.read_at; }).length);
  }
  if(n.kind === 'follow' && n.actor_id){
    peopleMap[n.actor_id] = Object.assign(peopleMap[n.actor_id] || {}, {
      id:n.actor_id, display_name:n.actor_name, username:n.actor_username, avatar_version:n.actor_avatar_version,
      team_title:n.team_title, team_short:n.team_short, team_theme:n.team_theme
    });
    openPerson(n.actor_id);                           // the profile page has the Follow back button
  } else if(n.kind === 'split' || n.kind === 'debt'){
    const sid = n.data && Number(n.data.split_id);
    const removed = n.data && n.data.role === 'removed';                      // you can no longer open a split you were removed from
    if(sid && !removed && typeof openSplitDetail === 'function') openSplitDetail(sid);   // opens that exact split
    else show('split');
  } else {
    document.getElementById('inbox-list').innerHTML = notifItems.map(notifRow).join('');
  }
}
async function inboxMarkAll(){
  const uid = notifUid(); if(!uid) return;
  const iso = new Date().toISOString();
  let res; try{ res = await sb.from('notifications').update({read_at:iso}).eq('user_id', uid).is('read_at', null); }catch(e){ res = {error:e}; }
  if(res.error){ showToast('Could not update. Please try again.'); return; }
  notifItems.forEach(function(n){ if(!n.read_at) n.read_at = iso; });
  document.getElementById('inbox-list').innerHTML = notifItems.map(notifRow).join('');
  notifPaintBadge(0);
  showToast('All marked as read');
}
function inboxClearAll(){
  askConfirm({
    title: 'Clear all notifications?', message: 'They will be removed from this list. This cannot be undone.',
    confirmText: 'Clear all', cancelText: 'Keep them', tone: 'warn', icon: 'alert'
  }, async function(){
    const uid = notifUid(); if(!uid) return;
    let res; try{ res = await sb.from('notifications').delete().eq('user_id', uid); }catch(e){ res = {error:e}; }
    if(res.error){ showToast('Could not clear. Please try again.'); return; }
    notifItems = [];
    inboxOnShow();
    showToast('Cleared');
  });
}

notifStartPolling();
