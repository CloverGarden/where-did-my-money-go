/* Phase 7 (Step A): real Split & debts between friends (Supabase, see supabase/07_split.sql).
   - You pick FRIENDS (people who follow each other) or add a guest by name.
   - Each person owes you a share. They tap "I paid", you tap "Confirm". The status changes, no money moves.
   - The other person gets a notification when: they are added, they are told "I paid", and a payment is confirmed.
   This file loads AFTER app.js. With real login it takes over the Split screens; in demo mode the old local
   version in app.js keeps working exactly as before. */
let splitDebts = [], splitDetailData = null, splitDetailId = null, splitSaving = false;

function splitRealOn(){ try{ return !!(AUTH_REAL && cloudUserId); }catch(e){ return false; } }
function splitErr(err){
  const m = String((err && err.message) || ''), l = m.toLowerCase();
  if(l.indexOf('schema cache') !== -1 || l.indexOf('does not exist') !== -1 || l.indexOf('could not find') !== -1)
    return 'Split is not set up yet. Run supabase/07_split.sql in Supabase first.';
  if(l.indexOf('fetch') !== -1 || l.indexOf('network') !== -1) return 'Cannot reach the server. Please check your internet.';
  if(m && m.length < 140 && l.indexOf('violates') === -1 && l.indexOf('permission') === -1 && l.indexOf('function') === -1) return m;
  return 'Something went wrong. Please try again.';
}
function splitNote(text){ return '<div class="card outline"><p style="font-size:13px;color:var(--text-secondary);margin:0;">' + esc(text) + '</p></div>'; }
function splitAvatar(o){
  const th = teamTheme({team_short:o.team_short, team_theme:o.team_theme}), name = o.name || '?';
  const photo = !!(o.avatar_version && o.id);
  const cls = 'avatar-sm' + (photo ? ' has-img' : '') + (th ? ' has-team team-' + th : '');
  const sty = photo ? ' style="background-image:url(\'' + esc(avatarUrl(o.id, o.avatar_version)) + '\')"' : '';
  return '<span class="' + cls + '"' + sty + '>' + esc(name.charAt(0).toUpperCase()) + '</span>';
}
function splitStatusTag(status){
  if(status === 'paid') return '<span class="tag need">Paid</span>';
  if(status === 'claimed') return '<span class="tag need">Says paid</span>';
  return '<span class="tag want">Unpaid</span>';
}

/* ---------------- the Split screen: two lists and the net total ---------------- */
const _renderDebts = window.renderDebts;
window.renderDebts = function(){ if(splitRealOn()) return splitPaintLists(); return _renderDebts(); };

let splitTabName = 'active';
function splitTab(name){
  splitTabName = name;
  document.getElementById('split-tab-active').classList.toggle('selected', name === 'active');
  document.getElementById('split-tab-history').classList.toggle('selected', name === 'history');
  document.getElementById('split-active').style.display = name === 'active' ? '' : 'none';
  document.getElementById('split-history').style.display = name === 'history' ? '' : 'none';
}
function splitOnShow(){
  const real = splitRealOn();
  const settle = document.getElementById('split-settle-all');
  if(settle) settle.style.display = real ? 'none' : '';
  document.getElementById('split-tabs').style.display = real ? 'flex' : 'none';
  if(real){ splitTab(splitTabName); splitRefresh(); }
  else { splitTab('active'); _renderDebts(); }
}
/* hours left before another reminder is allowed (12 hours between reminders for one debt) */
function splitCooldownHours(iso){
  if(!iso) return 0;
  const left = 12 - (Date.now() - new Date(iso).getTime()) / 3600000;
  return left > 0 ? Math.ceil(left) : 0;
}
async function splitRefresh(){
  if(!splitDebts.length){
    document.getElementById('debts-owed-list').innerHTML = splitNote('Loading...');
    document.getElementById('debts-you-owe-list').innerHTML = '';
  }
  let res; try{ res = await sb.rpc('list_debts'); }catch(e){ res = {error:e}; }
  if(res.error){
    document.getElementById('debts-owed-list').innerHTML = splitNote(splitErr(res.error));
    document.getElementById('debts-you-owe-list').innerHTML = '';
    return;
  }
  splitDebts = res.data || [];
  splitPaintLists();
}
function splitRow(d){
  const id = Number(d.member_id), who = d.other_name || 'Someone';
  const o = {id:d.other_id, name:who, avatar_version:d.other_avatar_version, team_short:d.team_short, team_theme:d.team_theme};
  let right;
  if(d.direction === 'owed_to_you'){
    if(d.status === 'claimed'){
      right = '<button class="follow-btn" onclick="event.stopPropagation();splitAction(\'confirm\',' + id + ')">Confirm</button>';
    } else {
      // Remind is always here while a debt is unpaid. A friend gets a notification; a guest gets a message to copy.
      const wait = d.other_id ? splitCooldownHours(d.last_reminded_at) : 0;
      right = wait > 0
        ? '<button class="follow-btn on" onclick="event.stopPropagation();showToast(\'You can remind again in ' + wait + ' hour(s).\')">Remind in ' + wait + 'h</button>'
        : '<button class="follow-btn" onclick="event.stopPropagation();splitOpenRemind(' + id + ')">Remind</button>';
    }
  } else {
    right = d.status === 'claimed'
      ? '<span class="tag need">Waiting</span>'
      : '<button class="follow-btn" onclick="event.stopPropagation();splitAction(\'claim\',' + id + ')">I paid</button>';
  }
  return '<div class="card outline person-row" style="cursor:pointer;" onclick="openSplitDetail(' + Number(d.split_id) + ')">'
    + splitAvatar(o)
    + '<div class="person-meta"><p class="person-name">' + esc(who) + (d.other_id ? '' : ' <span style="font-weight:400;color:var(--text-muted);">(guest)</span>') + '</p>'
    + '<p class="person-sub">' + esc(d.title) + ' \u00b7 ' + esc(formatRp(d.amount)) + splitStatusTag(d.status) + '</p></div>'
    + right + '</div>';
}
/* ---------------- By friend: one net number per person, and settle everything with them ---------------- */
let splitFriendGroups = {}, splitFriendList = [];
function splitGroupByPerson(open){
  const groups = {};
  open.forEach(function(d){
    const key = d.other_id || ('g:' + String(d.other_name || '').toLowerCase());
    const g = groups[key] || (groups[key] = {key:key, id:d.other_id, name:d.other_name || 'Someone', avatar_version:d.other_avatar_version,
      team_short:d.team_short, team_theme:d.team_theme, owed:0, owe:0, nOwed:0, nOwe:0});
    if(d.direction === 'owed_to_you'){ g.owed += Number(d.amount); g.nOwed++; } else { g.owe += Number(d.amount); g.nOwe++; }
  });
  return groups;
}
function splitPaintByFriend(open){
  splitFriendGroups = splitGroupByPerson(open);
  const list = Object.keys(splitFriendGroups).map(function(k){ return splitFriendGroups[k]; })
    .sort(function(a, b){ return Math.abs(b.owed - b.owe) - Math.abs(a.owed - a.owe); });
  splitFriendList = list;                                   // buttons point at the position in this list, so names never go into code
  document.getElementById('split-by-friend-wrap').style.display = list.length ? 'block' : 'none';
  document.getElementById('split-by-friend').innerHTML = list.map(function(g, idx){
    const net = g.owed - g.owe, n = g.nOwed + g.nOwe;
    const text = net > 0 ? '<span style="color:var(--teal-dark);">owes you ' + esc(formatRp(net)) + '</span>'
      : (net < 0 ? '<span style="color:var(--coral-dark);">you owe ' + esc(formatRp(-net)) + '</span>' : 'even');
    let label;
    if(g.nOwed && g.nOwe) label = 'Settle up';
    else if(g.nOwed) label = 'Mark all paid';
    else label = 'I paid all';
    return '<div class="card outline person-row">' + splitAvatar({id:g.id, name:g.name, avatar_version:g.avatar_version, team_short:g.team_short, team_theme:g.team_theme})
      + '<div class="person-meta" style="cursor:default;"><p class="person-name">' + esc(g.name) + (g.id ? '' : ' <span style="font-weight:400;color:var(--text-muted);">(guest)</span>') + '</p>'
      + '<p class="person-sub">' + text + ' \u00b7 ' + n + (n === 1 ? ' open debt' : ' open debts') + '</p></div>'
      + '<button class="follow-btn on" onclick="splitSettleGroup(' + idx + ')">' + label + '</button></div>';
  }).join('');
}
function splitSettleGroup(idx){
  const g = splitFriendList[idx]; if(!g) return;
  let cfg;
  if(g.nOwed && g.nOwe){
    cfg = {title:'Settle up with ' + g.name + '?',
      message:'This marks ' + formatRp(g.owed) + ' (' + g.nOwed + (g.nOwed === 1 ? ' debt' : ' debts') + ') they owe you as paid, and tells ' + g.name + ' you paid your ' + formatRp(g.owe) + '. They will be asked to confirm that part. Only do this if you really settled.',
      confirmText:'Settle up', cancelText:'Not yet', tone:'warn', icon:'coins'};
  } else if(g.nOwed){
    cfg = {title:'Mark all paid?', message:'Mark ' + formatRp(g.owed) + ' (' + g.nOwed + (g.nOwed === 1 ? ' debt' : ' debts') + ') from ' + g.name + ' as paid. Only do this if you got the money.',
      confirmText:'Mark all paid', cancelText:'Not yet', tone:'warn', icon:'coins'};
  } else {
    cfg = {title:'Tell ' + g.name + ' you paid?', message:'You owe ' + formatRp(g.owe) + ' (' + g.nOwe + (g.nOwe === 1 ? ' debt' : ' debts') + '). ' + g.name + ' gets one notification and confirms it.',
      confirmText:'Yes, I paid', cancelText:'Not yet', tone:'info', icon:'coins'};
  }
  askConfirm(cfg, async function(){
    let res;
    try{ res = g.id ? await sb.rpc('settle_with_friend', {p_friend:g.id}) : await sb.rpc('settle_with_guest', {p_guest_name:g.name}); }
    catch(e){ res = {error:e}; }
    if(res.error){ showToast(splitErr(res.error)); return; }
    const r = res.data || {};
    const done = Number(r.confirmed || 0) + Number(r.claimed || 0);
    showToast(done ? 'Settled with ' + g.name : 'Nothing to settle');
    splitRefresh();
  });
}

/* ---------------- History: paid and cancelled ---------------- */
function splitHistRow(d){
  const who = d.other_name || 'Someone';
  const o = {id:d.other_id, name:who, avatar_version:d.other_avatar_version, team_short:d.team_short, team_theme:d.team_theme};
  const cancelled = !!d.split_cancelled && d.status !== 'paid';
  const day = new Date(cancelled ? d.created_at : (d.paid_at || d.created_at)).toLocaleDateString('en-US', {month:'short', day:'numeric'});
  const line = d.direction === 'owed_to_you' ? (cancelled ? 'Split cancelled' : 'Paid you') : (cancelled ? 'Split cancelled' : 'You paid');
  return '<div class="card outline person-row" style="cursor:pointer;" onclick="openSplitDetail(' + Number(d.split_id) + ')">'
    + splitAvatar(o)
    + '<div class="person-meta"><p class="person-name">' + esc(who) + '</p>'
    + '<p class="person-sub">' + esc(d.title) + ' \u00b7 ' + esc(formatRp(d.amount)) + '<span class="tag ' + (cancelled ? 'want' : 'need') + '">' + (cancelled ? 'Cancelled' : 'Paid') + '</span></p></div>'
    + '<span style="font-size:11px;color:var(--text-muted);text-align:right;flex-shrink:0;">' + esc(line) + '<br>' + esc(day) + '</span></div>';
}
function splitPaintHistory(){
  const box = document.getElementById('split-history');
  const done = splitDebts.filter(function(d){ return d.status === 'paid' || d.split_cancelled; })
    .sort(function(a, b){ return new Date(b.paid_at || b.created_at) - new Date(a.paid_at || a.created_at); });
  box.innerHTML = done.length ? done.map(splitHistRow).join('') : splitNote('Nothing here yet. Paid and cancelled debts will show up here.');
}

function splitPaintLists(){
  splitPaintHistory();
  const open = splitDebts.filter(function(d){ return d.status !== 'paid' && !d.split_cancelled; });
  splitPaintByFriend(open);
  const owed = open.filter(function(d){ return d.direction === 'owed_to_you'; });
  const owe = open.filter(function(d){ return d.direction === 'you_owe'; });
  document.getElementById('debts-owed-list').innerHTML = owed.length ? owed.map(splitRow).join('') : splitNote('No one owes you money.');
  document.getElementById('debts-you-owe-list').innerHTML = owe.length ? owe.map(splitRow).join('') : splitNote("You don't owe anyone right now.");
  const sum = function(a){ return a.reduce(function(s, d){ return s + Number(d.amount); }, 0); };
  const net = sum(owed) - sum(owe);
  const card = document.getElementById('split-net-card'), lab = document.getElementById('split-net-label'), amt = document.getElementById('split-net-amount');
  const paint = function(bg, col, text, value){ card.style.background = bg; lab.style.color = col; amt.style.color = col; lab.textContent = text; amt.textContent = value; };
  if(net > 0) paint('var(--teal-bg)', 'var(--teal-dark)', "You're owed overall", formatRp(net));
  else if(net < 0) paint('var(--coral-bg)', 'var(--coral-dark)', 'You owe overall', formatRp(-net));
  else paint('var(--surface-2)', 'var(--text-secondary)', 'All settled up', 'Rp0');
}

/* ---------------- "I paid" and "Confirm" ---------------- */
function splitFindMember(id){
  const d = splitDebts.find(function(x){ return Number(x.member_id) === id; });
  if(d) return {who:d.other_name || 'Someone', amount:Number(d.amount), title:d.title, status:d.status, direction:d.direction, guest:!d.other_id};
  if(splitDetailData){
    const m = (splitDetailData.members || []).find(function(x){ return Number(x.member_id) === id; });
    if(m) return {who:m.name || 'Someone', amount:Number(m.amount), title:splitDetailData.title, status:m.status,
                  direction:splitDetailData.i_am_creator ? 'owed_to_you' : 'you_owe', creator:(splitDetailData.creator || {}).name, guest:!!m.guest};
  }
  return null;
}
function splitAction(kind, memberId){
  const d = splitFindMember(memberId); if(!d) return;
  const money = formatRp(d.amount);
  let cfg;
  if(kind === 'claim'){
    cfg = {title:'Tell ' + (d.creator || d.who) + ' you paid?', message:money + ' for "' + d.title + '". They will get a notification and can confirm it.',
           confirmText:'Yes, I paid', cancelText:'Not yet', tone:'info', icon:'coins'};
  } else if(d.status === 'claimed'){
    cfg = {title:'Confirm payment?', message:d.who + ' says they paid ' + money + ' for "' + d.title + '".',
           confirmText:'Confirm', cancelText:'Not yet', tone:'info', icon:'coins'};
  } else {
    cfg = {title:'Mark as paid?', message:d.who + ' has not said they paid. Only mark ' + money + ' as paid if you got the money.',
           confirmText:'Mark paid', cancelText:'Cancel', tone:'warn', icon:'alert'};
  }
  askConfirm(cfg, async function(){
    let res;
    try{ res = await sb.rpc(kind === 'claim' ? 'claim_paid' : 'confirm_paid', {p_member_id:memberId}); }catch(e){ res = {error:e}; }
    if(res.error){ showToast(splitErr(res.error)); return; }
    showToast(kind === 'claim' ? 'Sent. They will be asked to confirm.' : 'Marked as paid');
    if(currentScreen === 'split-detail' && splitDetailId) openSplitDetail(splitDetailId, true);
    splitRefresh();
  });
}

/* ---------------- one split in detail ---------------- */
let splitSkipReload = false;
/* coming back to this screen (for example after a reminder or an edit) loads the fresh data */
function splitDetailOnShow(){
  if(splitSkipReload){ splitSkipReload = false; return; }
  if(splitRealOn() && splitDetailId) openSplitDetail(splitDetailId, true);
}
function sdMsg(text){ const el = document.getElementById('sd-msg'); el.textContent = text || ''; el.style.display = text ? 'block' : 'none'; }
async function openSplitDetail(id, stay){
  splitDetailId = Number(id);
  sdMsg('');
  if(!stay){
    document.getElementById('sd-head').innerHTML = '<p style="font-size:13px;color:var(--text-secondary);margin:0;">Loading...</p>';
    document.getElementById('sd-members').innerHTML = '';
    document.getElementById('sd-actions').innerHTML = '';
    splitSkipReload = true;                                  // show() would load it again; we load it right below
    show('split-detail');
  }
  let res; try{ res = await sb.rpc('get_split', {p_split_id:splitDetailId}); }catch(e){ res = {error:e}; }
  if(currentScreen !== 'split-detail') return;
  if(res.error || !res.data){ sdMsg(splitErr(res.error)); return; }
  splitDetailData = res.data;
  splitPaintDetail(res.data);
}
function splitPaintDetail(d){
  const c = d.creator || {};
  const when = new Date(d.created_at).toLocaleDateString('en-US', {month:'short', day:'numeric', year:'numeric'});
  const members = d.members || [];
  const mine = members.find(function(m){ return m.mine; });
  const share = d.i_am_creator ? Number(d.creator_share) : (mine ? Number(mine.amount) : 0);
  document.getElementById('sd-head').innerHTML =
    '<p class="heading" style="font-size:17px;margin:0;">' + esc(d.title) + '</p>'
    + '<p style="font-size:12px;color:var(--text-secondary);margin:4px 0 10px;">' + esc(when) + ' \u00b7 split ' + (d.method === 'equal' ? 'equally' : 'with custom shares') + '</p>'
    + '<div class="row" style="margin-bottom:6px;"><span style="font-size:12px;color:var(--text-secondary);">Total</span><span style="font-size:14px;font-weight:600;">' + esc(formatRp(d.total)) + '</span></div>'
    + '<div class="row" style="margin-bottom:6px;"><span style="font-size:12px;color:var(--text-secondary);">Paid by</span><span style="font-size:13px;">' + (d.i_am_creator ? 'You' : esc(c.name || 'Someone')) + '</span></div>'
    + '<div class="row"><span style="font-size:12px;color:var(--text-secondary);">' + (d.i_am_creator ? 'Your share' : 'You owe') + '</span><span style="font-size:13px;font-weight:600;">' + esc(formatRp(share)) + '</span></div>'
    + (d.cancelled_at ? '<p style="margin:10px 0 0;"><span class="tag want">Cancelled</span> <span style="font-size:12px;color:var(--text-secondary);">Nobody owes anything for this split.</span></p>' : '');
  const cancelled = !!d.cancelled_at;
  document.getElementById('sd-members').innerHTML = members.map(function(m){
    const id = Number(m.member_id);
    let right = '';
    if(!cancelled && d.i_am_creator && m.status !== 'paid'){
      if(m.status === 'claimed'){
        right = '<button class="follow-btn" onclick="splitAction(\'confirm\',' + id + ')">Confirm</button>';
      } else {
        const wait = m.guest ? 0 : splitCooldownHours(m.last_reminded_at);
        const remind = wait > 0
          ? '<button class="follow-btn on" onclick="showToast(\'You can remind again in ' + wait + ' hour(s).\')">Remind in ' + wait + 'h</button>'
          : '<button class="follow-btn" onclick="splitOpenRemind(' + id + ')">Remind</button>';
        right = '<div style="display:flex;flex-direction:column;gap:6px;align-items:flex-end;">' + remind
          + '<button class="follow-btn on" onclick="splitAction(\'confirm\',' + id + ')">Mark paid</button></div>';
      }
    } else if(!cancelled && m.mine && m.status === 'unpaid'){
      right = '<button class="follow-btn" onclick="splitAction(\'claim\',' + id + ')">I paid</button>';
    }
    const o = {id:m.user_id, name:m.name, avatar_version:m.avatar_version, team_short:m.team_short, team_theme:m.team_theme};
    return '<div class="card outline person-row">' + splitAvatar(o)
      + '<div class="person-meta"><p class="person-name">' + esc(m.name || 'Someone') + (m.mine ? ' (you)' : '') + (m.guest ? ' <span style="font-weight:400;color:var(--text-muted);">(guest)</span>' : '') + '</p>'
      + '<p class="person-sub">' + esc(formatRp(m.amount)) + splitStatusTag(m.status) + '</p></div>' + right + '</div>';
  }).join('') || splitNote('No one else in this split.');

  // edit and cancel: only the person who paid, and only while nobody has paid or said they paid
  const canChange = d.i_am_creator && !cancelled && members.length > 0 && members.every(function(m){ return m.status === 'unpaid'; });
  document.getElementById('sd-actions').innerHTML = canChange
    ? '<div class="grid-2" style="margin-top:8px;"><button class="btn" onclick="splitStartEdit()">Edit split</button>'
      + '<button class="btn" style="color:var(--coral-dark);border-color:var(--coral);" onclick="splitCancel()">Cancel split</button></div>'
      + '<p style="font-size:11px;color:var(--text-secondary);margin:8px 0 0;">You can edit or cancel until someone pays. They get a notification.</p>'
    : (d.i_am_creator && !cancelled && members.some(function(m){ return m.status !== 'unpaid'; })
        ? '<p style="font-size:11px;color:var(--text-secondary);margin:8px 0 0;">Someone already paid, so this split can no longer be edited or cancelled.</p>' : '');
}

/* ---------------- cancel and edit (before anyone pays) ---------------- */
function splitCancel(){
  const d = splitDetailData; if(!d) return;
  askConfirm({
    title: 'Cancel this split?', message: 'Everyone in "' + d.title + '" will be told they no longer owe anything. It moves to History.',
    confirmText: 'Cancel split', cancelText: 'Keep it', tone: 'warn', icon: 'alert'
  }, async function(){
    let res; try{ res = await sb.rpc('cancel_split', {p_split_id:Number(d.id)}); }catch(e){ res = {error:e}; }
    if(res.error){ showToast(splitErr(res.error)); return; }
    showToast('Split cancelled');
    splitRefresh();
    doGoBack('split');
  });
}
let splitEditPending = null, splitEditing = null;
function splitStartEdit(){
  if(!splitDetailData) return;
  splitEditPending = splitDetailData;                        // splitCreateOnShow() picks this up
  show('split-create');
}

/* ---------------- reminder (the existing tone screen, now really sent) ---------------- */
let splitRemindId = null, splitRemindWho = '', splitReminding = false, splitRemindGuest = false;
/* copy text to the clipboard; falls back to an old method when the page is not a secure page */
async function splitCopyText(text){
  try{ if(navigator.clipboard && window.isSecureContext){ await navigator.clipboard.writeText(text); return true; } }catch(e){}
  try{
    const ta = document.createElement('textarea'); ta.value = text; ta.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0;';
    document.body.appendChild(ta); ta.select();
    const ok = document.execCommand('copy'); document.body.removeChild(ta); return !!ok;
  }catch(e){ return false; }
}
function splitOpenRemind(memberId){
  const d = splitFindMember(memberId); if(!d) return;
  splitRemindId = memberId; splitRemindWho = d.who; splitRemindGuest = !!d.guest;
  const sendBtn = document.getElementById('rem-send-btn');
  if(sendBtn) sendBtn.textContent = splitRemindGuest ? 'Copy message' : 'Send reminder';
  document.getElementById('rem-person').textContent = splitRemindGuest
    ? d.who + ' is a guest and has no app. Pick a tone and copy the message to send it yourself.' : '';
  const amt = formatRp(d.amount), what = d.title.toLowerCase();
  if(!splitRemindGuest) document.getElementById('rem-person').textContent = 'Choose a tone for ' + d.who;
  document.getElementById('rem-friendly-msg').textContent = 'Hey! Just a small reminder about the ' + amt + ' from ' + what + '.';
  document.getElementById('rem-casual-msg').textContent = "Hey, don't forget the " + amt + ' from ' + what + ' ya!';
  document.getElementById('rem-direct-msg').textContent = 'Reminder: ' + amt + ' for ' + what + ' is still pending.';
  setToneSelection('friendly');
  show('reminder');
}
const _sendReminder = window.sendReminder;
window.sendReminder = async function(){
  if(!splitRealOn() || !splitRemindId) return _sendReminder();
  if(splitReminding) return;
  if(splitRemindGuest){                                      // a guest has no app: copy the message so it can be sent by chat
    const msg = document.getElementById('rem-' + reminderTone + '-msg').textContent;
    const ok = await splitCopyText(msg);
    showToast(ok ? 'Message copied. Paste it in your chat with ' + splitRemindWho + '.' : msg);
    if(ok){ splitRemindId = null; doGoBack('split'); }
    return;
  }
  splitReminding = true;
  let res; try{ res = await sb.rpc('remind_debt', {p_member_id:splitRemindId, p_tone:reminderTone}); }catch(e){ res = {error:e}; }
  splitReminding = false;
  if(res.error){ showToast(splitErr(res.error)); return; }
  showToast('Reminder sent to ' + splitRemindWho);
  splitRemindId = null;
  splitRefresh();
  doGoBack('split');
};

/* ---------------- New split: pick friends or guests ---------------- */
function scError(text){ const el = document.getElementById('sc-error'); if(el){ el.textContent = text || ''; el.style.display = text ? 'block' : 'none'; } }
function splitChip(label, o){
  const b = document.createElement('button');
  b.className = 'chip' + (o.selected ? ' selected' : '');
  b.textContent = label;
  b.dataset.value = o.name;
  if(o.id) b.dataset.id = o.id;
  if(o.guest) b.dataset.guest = '1';
  if(o.fixed) b.dataset.fixed = 'true';
  b.onclick = function(){ toggleParticipant(b); };
  return b;
}
async function splitCreateOnShow(){
  const edit = splitEditPending; splitEditPending = null; splitEditing = edit;   // edit mode only when "Edit split" opened this screen
  const heading = document.getElementById('sc-heading'), saveBtn = document.querySelector('#s-split-create .btn.primary');
  if(!splitRealOn()){ if(heading) heading.textContent = 'New split'; return; }
  if(heading) heading.textContent = edit ? 'Edit split' : 'New split';
  if(saveBtn) saveBtn.textContent = edit ? 'Save changes' : 'Save split';
  splitMethod = edit ? edit.method : 'equal';
  document.getElementById('sc-m-equal').classList.toggle('selected', splitMethod === 'equal');
  document.getElementById('sc-m-custom').classList.toggle('selected', splitMethod === 'custom');
  document.getElementById('sc-title').value = edit ? edit.title : '';
  document.getElementById('sc-total').value = edit ? formatRp(edit.total) : '';
  document.getElementById('sc-guest-name').value = '';
  document.getElementById('sc-custom-amounts').style.display = 'none';
  document.getElementById('sc-custom-amounts').innerHTML = '';
  scError('');
  const box = document.getElementById('sc-participants'), note = document.getElementById('sc-friends-note');
  box.innerHTML = '';
  box.appendChild(splitChip('You', {name:'You', selected:true, fixed:true}));
  document.getElementById('sc-guest-row').style.display = 'block';
  note.textContent = 'Loading your friends...'; note.style.display = 'block';
  updateSplitPreview();
  let res; try{ res = await sb.rpc('list_friends'); }catch(e){ res = {error:e}; }
  if(currentScreen !== 'split-create') return;
  if(res.error){ note.textContent = splitErr(res.error); return; }
  (res.data || []).forEach(function(f){ box.appendChild(splitChip(f.display_name || f.username || 'Friend', {name:f.display_name || f.username || 'Friend', id:f.id})); });
  note.textContent = (res.data || []).length
    ? 'Tap your friends to add them. Friends are people who follow each other.'
    : 'You have no friends yet. Friends are people who follow each other: use Find people. You can still add a guest by name.';
  if(edit){                                                   // put the saved people and shares back in
    (edit.members || []).forEach(function(m){
      if(m.user_id){
        let chip = Array.prototype.find.call(box.querySelectorAll('.chip'), function(c){ return c.dataset.id === m.user_id; });
        if(!chip){ chip = splitChip(m.name || 'Friend', {name:m.name || 'Friend', id:m.user_id}); box.appendChild(chip); }
        chip.classList.add('selected');
      } else {
        box.appendChild(splitChip((m.name || 'Guest') + ' (guest)', {name:m.name || 'Guest', guest:true, selected:true}));
      }
    });
    if(splitMethod === 'custom'){
      renderSplitAmounts();
      Array.prototype.forEach.call(document.querySelectorAll('#sc-custom-amounts input'), function(i){
        const m = (edit.members || []).find(function(x){ return (x.user_id || ('g:' + x.name)) === i.dataset.key; });
        if(m) i.value = formatRp(m.amount);
      });
    }
    note.textContent = 'Editing: you can change the name, total, people and shares until someone pays.';
  }
  updateSplitPreview();
}
function splitAddGuest(){
  const input = document.getElementById('sc-guest-name'), name = input.value.trim().replace(/\s+/g, ' ');
  if(!name){ scError('Type the guest name first.'); return; }
  if(name.length > 40){ scError('Guest names can be up to 40 characters.'); return; }
  const taken = Array.prototype.some.call(document.querySelectorAll('#sc-participants .chip'), function(c){ return c.dataset.value.toLowerCase() === name.toLowerCase(); });
  if(taken){ scError('That name is already in the list.'); return; }
  scError('');
  document.getElementById('sc-participants').appendChild(splitChip(name + ' (guest)', {name:name, guest:true, selected:true}));
  input.value = '';
  renderSplitAmounts();
}
function splitSelected(){
  return Array.prototype.filter.call(document.querySelectorAll('#sc-participants .chip.selected'), function(c){ return c.dataset.fixed !== 'true'; })
    .map(function(c){ return {key:c.dataset.id || ('g:' + c.dataset.value), id:c.dataset.id || null, guest:c.dataset.guest ? c.dataset.value : null, label:c.dataset.value}; });
}

const _renderSplitAmounts = window.renderSplitAmounts;
window.renderSplitAmounts = function(){
  if(!splitRealOn()) return _renderSplitAmounts();
  scError('');
  const box = document.getElementById('sc-custom-amounts');
  if(splitMethod === 'equal'){ box.style.display = 'none'; box.innerHTML = ''; updateSplitPreview(); return; }
  const kept = {};                                           // keep what was already typed when people are added or removed
  Array.prototype.forEach.call(box.querySelectorAll('input'), function(i){ kept[i.dataset.key] = i.value; });
  const sel = splitSelected(), total = parseRp(document.getElementById('sc-total').value);
  const each = Math.floor(total / (sel.length + 1));
  box.style.display = 'block';
  box.innerHTML = '';
  if(!sel.length){ box.innerHTML = '<p style="font-size:12px;color:var(--text-secondary);margin:0 0 8px;">Pick a friend or add a guest to set custom shares.</p>'; updateSplitPreview(); return; }
  sel.forEach(function(s){
    const row = document.createElement('div'); row.className = 'row'; row.style.marginBottom = '8px';
    const label = document.createElement('span'); label.style.fontSize = '13px'; label.textContent = s.label + ' owes';
    const input = document.createElement('input'); input.className = 'input rp-input'; input.dataset.key = s.key;
    input.style.cssText = 'width:140px;height:34px;text-align:right;'; input.inputMode = 'numeric';
    input.value = kept[s.key] !== undefined ? kept[s.key] : formatRp(each);
    input.oninput = function(){ formatRpInput(input); updateSplitPreview(); };
    row.appendChild(label); row.appendChild(input); box.appendChild(row);
  });
  updateSplitPreview();
};

/* what each selected person owes: [{key, id, guest, label, amount}] */
function splitShares(){
  const sel = splitSelected(), total = parseRp(document.getElementById('sc-total').value);
  if(splitMethod === 'equal'){
    const each = Math.floor(total / (sel.length + 1));
    return sel.map(function(s){ return Object.assign({amount:each}, s); });
  }
  const typed = {};
  Array.prototype.forEach.call(document.querySelectorAll('#sc-custom-amounts input'), function(i){ typed[i.dataset.key] = parseRp(i.value); });
  return sel.map(function(s){ return Object.assign({amount:typed[s.key] || 0}, s); });
}
const _updateSplitPreview = window.updateSplitPreview;
window.updateSplitPreview = function(){
  if(!splitRealOn()) return _updateSplitPreview();
  const preview = document.getElementById('sc-preview'), total = parseRp(document.getElementById('sc-total').value);
  const shares = splitShares(), sum = shares.reduce(function(s, x){ return s + x.amount; }, 0);
  const mineLeft = total - sum;
  let html;
  if(!shares.length) html = '<p style="font-size:13px;margin:0;">Pick at least one friend or add a guest.</p>';
  else if(splitMethod === 'equal') html = '<div class="row"><span style="font-size:13px;">Each person owes you</span><span style="font-size:13px;font-weight:500;">' + formatRp(shares[0].amount) + '</span></div>'
    + '<p style="font-size:11px;color:var(--text-secondary);margin:6px 0 0;">You cover ' + formatRp(Math.max(0, mineLeft)) + ' yourself.</p>';
  else html = '<div class="row"><span style="font-size:13px;">Others owe you</span><span style="font-size:13px;font-weight:500;">' + formatRp(sum) + ' of ' + formatRp(total) + '</span></div>'
    + '<p style="font-size:11px;color:' + (mineLeft < 0 ? 'var(--coral-dark)' : 'var(--text-secondary)') + ';margin:6px 0 0;">'
    + (mineLeft < 0 ? 'Over by ' + formatRp(-mineLeft) : 'You cover ' + formatRp(mineLeft) + ' yourself.') + '</p>';
  preview.innerHTML = html;
};

const _saveSplit = window.saveSplit;
window.saveSplit = async function(){
  if(!splitRealOn()) return _saveSplit();
  if(splitSaving) return;
  const title = document.getElementById('sc-title').value.trim() || 'Split bill';
  const total = parseRp(document.getElementById('sc-total').value);
  const shares = splitShares();
  if(!(total > 0)){ scError('Enter the total amount.'); return; }
  if(!shares.length){ scError('Pick at least one friend, or add a guest.'); return; }
  if(shares.some(function(s){ return !(s.amount > 0); })){ scError(splitMethod === 'equal' ? 'The total is too small for this many people.' : 'Every person needs a share above Rp0.'); return; }
  const sum = shares.reduce(function(s, x){ return s + x.amount; }, 0);
  if(sum > total){ scError('The shares add up to more than the total.'); return; }
  scError('');
  const btn = document.querySelector('#s-split-create .btn.primary'); splitSaving = true;
  if(btn){ btn.disabled = true; btn.textContent = 'Saving...'; }
  const members = shares.map(function(s){ return s.id ? {user_id:s.id, amount:s.amount} : {guest_name:s.guest, amount:s.amount}; });
  const editing = splitEditing;
  let res;
  try{
    res = editing
      ? await sb.rpc('edit_split', {p_split_id:Number(editing.id), p_title:title, p_total:total, p_method:splitMethod, p_members:members})
      : await sb.rpc('create_split', {p_title:title, p_total:total, p_method:splitMethod, p_members:members});
  }catch(e){ res = {error:e}; }
  splitSaving = false;
  if(btn){ btn.disabled = false; btn.textContent = editing ? 'Save changes' : 'Save split'; }
  if(res.error){ scError(splitErr(res.error)); return; }
  const told = shares.filter(function(s){ return s.id; }).length;
  ['sc-title', 'sc-total'].forEach(function(id){ document.getElementById(id).value = ''; });   // clean form: no discard warning
  splitEditing = null;
  showToast(editing ? 'Split updated. Changes were sent to your friends.' : 'Split saved' + (told ? '. ' + told + (told === 1 ? ' friend' : ' friends') + ' notified.' : '.'));
  doGoBack('split');
};
