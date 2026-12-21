'use strict';
const C = window.PracticeCore;
const $ = (id) => document.getElementById(id);

let songs = [];
let folders = []; // 並び順がそのまま画面の表示順
let song = null; // 今開いている曲
let player = null;
let playerReady = false;
let loadedId = null; // プレーヤーに読み込んだ動画
let freshCue = false; // 読み込んだばかりで、まだ一度も再生していない
let looping = false; // 区間を繰り返しているかどうか
let lastLoopId = null; // Q キーで戻すための、直前に選んでいた区間
let repsDone = 0;
let prevTime = null;
let ignoreUntil = 0; // 位置を飛ばした直後は終点の判定をしない
let waitTimer = null;
let history = [];
let dragging = null;
let view = { from: 0, to: 1 };

const prefs = JSON.parse(localStorage.getItem('repeatly-prefs') || '{}');
const savePrefs = () => localStorage.setItem('repeatly-prefs', JSON.stringify(prefs));

const loop = () => (song ? song.loops.find((l) => l.id === song.selectedId) || null : null);
const loopIndex = () => (song ? song.loops.findIndex((l) => l.id === song.selectedId) : -1);
const speed = () => (loop() ? loop().speed : song ? song.speed : 1);
const state = () => (playerReady && loadedId ? player.getPlayerState() : -1);
const isPlaying = () => state() === 1 || state() === 3;
const isCued = () => state() === 5 || state() === -1;
const duration = () => (playerReady && loadedId ? player.getDuration() || 0 : 0);
const position = () => (playerReady && loadedId ? player.getCurrentTime() || 0 : 0);

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

// ---- 線画のアイコン ----
const ICONS = {
  close: 'M6 6l12 12M18 6L6 18',
  star: 'M12 3.5l2.6 5.4 5.9.8-4.3 4.1 1.1 5.9L12 16.9l-5.3 2.8 1.1-5.9-4.3-4.1 5.9-.8z',
  folder: 'M3 6.5a1.5 1.5 0 0 1 1.5-1.5H9l2 2.5h8.5A1.5 1.5 0 0 1 21 9v8.5a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 17.5z',
  right: 'M9 6l6 6-6 6',
  down: 'M6 9l6 6 6-6',
  up: 'M6 15l6-6 6 6',
  refresh: 'M20 12a8 8 0 1 1-2.4-5.7M20 3.5V7h-3.5',
  plus: 'M12 5v14M5 12h14',
  edit: 'M4 20l4-1L19 8l-3-3L5 16zM14.5 6.5l3 3',
};
function icon(name, filled = false) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('class', filled ? 'icon filled' : 'icon');
  const path = document.createElementNS(ns, 'path');
  path.setAttribute('d', ICONS[name]);
  svg.append(path);
  return svg;
}

let toastTimer = null;
function toast(message, action) {
  const box = $('toast');
  box.replaceChildren(el('span', '', message));
  if (action) {
    const button = el('button', '', action.label);
    button.onclick = () => { box.classList.add('hidden'); action.run(); };
    box.append(button);
  }
  box.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => box.classList.add('hidden'), action ? 6000 : 2200);
}

// ---- 保存 ----
const api = (path, method = 'GET', body) => window.localApi(path, method, body);

const saveFailed = () => toast('保存できませんでした。アプリを開き直してください');

// 同じ曲の保存が続くときは、順番を守って送る
let saving = Promise.resolve();
function save(target = song, create = false) {
  if (!target) return saving;
  const body = JSON.parse(JSON.stringify(target));
  saving = saving.then(() => api(`/api/song/${body.id}${create ? '?create=1' : ''}`, 'PUT', body)).catch(saveFailed);
  return saving;
}

async function refresh() {
  await saving;
  const data = await api('/api/library');
  folders = data.folders;
  // 開いている曲は画面側の内容を優先し、一覧だけ入れ替える
  songs = data.songs.map((s) => (song && s.id === song.id ? Object.assign(song, { folderId: s.folderId, aspect: s.aspect }) : s));
  renderList();
  applyFrame();
}

// ---- 曲の切り替え ----
function openSong(target) {
  cancelWait();
  song = target;
  history = [];
  repsDone = 0;
  lastLoopId = null;
  looping = C.isComplete(loop());
  song.openedAt = Date.now();
  prefs.last = song.id;
  savePrefs();
  save();
  cue();
  renderList();
  render();
}

// 再生する直前の状態にする（勝手には鳴らさない）
function cue() {
  if (!playerReady || !song) return;
  prevTime = null;
  loadedId = song.id;
  freshCue = true;
  $('error').classList.add('hidden');
  player.cueVideoById({ videoId: song.id, startSeconds: C.isComplete(loop()) ? loop().start : 0 });
}

// 動画の枠を曲の縦横比に合わせる
function applyFrame() {
  const box = $('playerBox');
  box.style.setProperty('--ar', String(song?.aspect || 16 / 9));
}

async function addFromText(text) {
  const listId = C.parsePlaylistId(text);
  if (listId && !C.parseVideoId(text)) return toast('プレイリストの一括追加はできません。動画の URL を1つずつ追加してください');
  if (!C.parseVideoId(text)) return toast('YouTube の動画の URL ではありません');
  try {
    const result = await api('/api/add', 'POST', { url: text });
    await refresh();
    openSong(songs.find((s) => s.id === result.song.id));
    toast(result.added ? '追加しました' : '登録済みの曲を開きました');
  } catch (e) {
    toast(e.message || '追加できませんでした');
  }
}

async function removeSong(target) {
  try {
    await saving;
    await api(`/api/song/${target.id}`, 'DELETE');
  } catch {
    return saveFailed();
  }
  songs = songs.filter((s) => s !== target);
  if (song === target) {
    stopLoop();
    song = null;
    loadedId = null;
    if (playerReady) player.stopVideo();
  }
  renderList();
  render();
  toast(`削除しました：${target.title}`, {
    label: '元に戻す',
    run: () => { songs.push(target); save(target, true).then(renderList); },
  });
}

// ---- 再生とループ ----
function seek(t) {
  prevTime = null;
  ignoreUntil = performance.now() + 250;
  player.seekTo(t, true);
}

function cancelWait() {
  clearInterval(waitTimer);
  waitTimer = null;
  $('count').classList.add('hidden');
}

function playAfterWait(seconds) {
  cancelWait();
  if (!seconds) return player.playVideo();
  player.pauseVideo();
  let left = seconds;
  $('count').textContent = left;
  $('count').classList.remove('hidden');
  waitTimer = setInterval(() => {
    left -= 1;
    if (left > 0) {
      $('count').textContent = left;
      return;
    }
    cancelWait();
    player.playVideo();
  }, 1000);
}

const ready = () => {
  if (playerReady && song && loadedId === song.id) return true;
  toast(song ? '動画の準備中です' : '先に曲を選んでください');
  return false;
};

function startLoop() {
  if (!ready()) return;
  if (!C.isComplete(loop())) return toast('始点と終点の両方を指定してください');
  looping = true;
  repsDone = 0;
  player.setPlaybackRate(loop().speed);
  seek(loop().start);
  playAfterWait(loop().wait);
  render();
}

function stopLoop() {
  cancelWait();
  looping = false;
  repsDone = 0;
}

// 区間の選択を解除して、通常の再生に戻す
function deselect() {
  if (!song) return;
  lastLoopId = song.selectedId;
  song.selectedId = null;
  stopLoop();
  if (playerReady && loadedId) player.setPlaybackRate(song.speed);
  save();
  render();
}

// 区間ボタン：押すと繰り返し、もう一度押すと解除
function selectLoop(l) {
  if (song.selectedId === l.id) return deselect();
  song.selectedId = l.id;
  save();
  if (C.isComplete(l)) return startLoop();
  stopLoop();
  if (playerReady) player.setPlaybackRate(l.speed);
  render();
}

function toggleLoop() {
  if (!song) return;
  if (loop()) return deselect();
  const l = song.loops.find((x) => x.id === lastLoopId) || song.loops[0];
  if (l) selectLoop(l);
  else toast('区間がまだありません（「始点」ボタンで指定）');
}

function togglePlay() {
  if (!ready()) return;
  if (waitTimer) {
    cancelWait();
    player.playVideo();
  } else if (isPlaying()) player.pauseVideo();
  else player.playVideo();
}

function restart() {
  if (!ready()) return;
  const l = loop();
  if (l && C.isComplete(l)) return startLoop();
  seek(l && l.start !== null ? l.start : 0);
  player.playVideo();
}

function skip(delta) {
  if (!ready() || isCued()) return;
  const l = loop();
  let to = C.clamp(position() + delta, 0, duration());
  // 繰り返し中に早送りで終点を越えたら、区間の頭へ戻す（区間の外へ抜けたままにしない）
  if (looping && C.isComplete(l) && delta > 0 && position() < l.end && to >= l.end) to = l.start;
  seek(to);
}

function reachEnd() {
  const l = loop();
  repsDone += 1;
  if (l.repeat && repsDone >= l.repeat) {
    player.pauseVideo();
    player.setPlaybackRate(l.speed);
    seek(l.start);
    repsDone = 0;
    toast(`${l.repeat}回 再生しました（「頭出し」でもう一度）`);
  } else {
    if (l.speedUp) player.setPlaybackRate(C.roundSpeed(Math.min(Math.max(1, l.speed), player.getPlaybackRate() + 0.05)));
    seek(l.start);
    playAfterWait(l.wait);
  }
  renderStatus();
}

// 自然に再生して終点を通過したときだけ頭に戻す
function tick() {
  const now = $('now');
  const t = position();
  const span = view.to - view.from;
  if (span > 0) now.style.left = `${C.clamp(((t - view.from) / span) * 100, 0, 100)}%`;

  const l = loop();
  if (!looping || !C.isComplete(l) || waitTimer || performance.now() < ignoreUntil || state() !== 1) {
    prevTime = null;
    return;
  }
  const end = duration() ? Math.min(l.end, duration() - 0.1) : l.end;
  const crossed = prevTime !== null && prevTime < end && t >= end && t - prevTime < 2.5;
  prevTime = t;
  if (crossed) reachEnd();
}

let lastState = -1;
function onStateChange(event) {
  const s = event.data;
  if (s === 1) {
    if (waitTimer) cancelWait();
    // 再生開始時に、覚えている速度を反映する
    // 曲を開いて最初の再生は、直前の状態に関係なく必ず反映する（読み込み中を挟むと反映されないことがあった）
    if (freshCue || (lastState !== 2 && lastState !== 3)) player.setPlaybackRate(speed());
    freshCue = false;
    if (duration()) renderTrack();
  }
  // 区間の終わりが動画の最後にある場合
  const l = loop();
  if (s === 0 && looping && C.isComplete(l) && l.end >= duration() - 1) reachEnd();
  lastState = s;
}

const ERRORS = {
  2: '動画を読み込めませんでした。',
  5: '動画を再生できませんでした。',
  100: 'この動画は削除されたか、非公開になっています。',
  101: 'この動画は、投稿者の設定で他のアプリでは再生できません。',
  150: 'この動画は、投稿者の設定で他のアプリでは再生できません。',
};

function onError(event) {
  const link = el('a', '', 'YouTube で開く');
  link.href = `https://www.youtube.com/watch?v=${loadedId}`;
  link.target = '_blank';
  link.rel = 'noreferrer';
  $('error').replaceChildren(el('div', '', ERRORS[event.data] || `再生できませんでした（コード ${event.data}）`), link);
  $('error').classList.remove('hidden');
}

window.onYouTubeIframeAPIReady = () => {
  player = new YT.Player('player', {
    width: '100%',
    height: '100%',
    playerVars: { rel: 0, playsinline: 1, origin: location.origin },
    events: {
      onReady: () => { playerReady = true; cue(); render(); },
      onStateChange,
      onError,
    },
  });
};

// ---- 区間の編集 ----
function snapshot() {
  history.push(JSON.stringify({ loops: song.loops, selectedId: song.selectedId, speed: song.speed }));
  if (history.length > 50) history.shift();
}

function undo() {
  if (!song || !history.length) return toast('元に戻せる操作はありません');
  Object.assign(song, JSON.parse(history.pop()));
  cancelWait();
  looping = C.isComplete(loop());
  if (playerReady && loadedId) player.setPlaybackRate(speed());
  save();
  renderList();
  render();
  toast('元に戻しました');
}

function addLoop() {
  if (!song) return null;
  if (song.loops.length >= C.MAX_LOOPS) {
    toast(`区間は ${C.MAX_LOOPS} 個までです`);
    return null;
  }
  snapshot();
  const l = C.createLoop(speed());
  song.loops.push(l);
  song.selectedId = l.id;
  stopLoop();
  save();
  renderList();
  render();
  toast(`区間 ${song.loops.length} を追加（始点 → 終点の順に指定）`);
  return l;
}

// which: 'start' か 'end'。time を省くと今の再生位置
function setPoint(which, time) {
  if (!ready()) return;
  const fromNow = time === undefined;
  if (fromNow && isCued()) return toast('再生が始まってから押してください（広告の間は使えません）');
  const max = duration() || Infinity;
  const t = Math.round(C.clamp(fromNow ? position() : time, 0, max) * 100) / 100;
  let l = loop();
  if (which === 'end') {
    if (!l || l.start === null) return toast('先に「始点」を指定してください');
    if (t - l.start < C.MIN_LENGTH) return toast('終点は始点より後ろにしてください');
  }
  if (!l) l = addLoop();
  if (!l) return;
  const wasComplete = C.isComplete(l);
  snapshot();
  l[which] = t;
  if (which === 'start' && l.end !== null && l.end - t < C.MIN_LENGTH) l.end = null;
  if (!C.isComplete(l)) stopLoop();
  save();
  renderList();
  if (which === 'end' && fromNow && (!wasComplete || looping)) return startLoop();
  if (C.isComplete(l)) looping = true;
  render();
  if (fromNow) {
    const name = which === 'start' ? '始点' : '終点';
    toast(wasComplete ? `区間 ${loopIndex() + 1} の${name}を ${C.formatTime(t)} に変更` : `${name}：${C.formatTime(t)}`);
  }
}

function deleteLoop() {
  if (!loop()) return;
  snapshot();
  song.loops.splice(loopIndex(), 1);
  song.selectedId = null;
  stopLoop();
  save();
  renderList();
  render();
  toast('区間を削除しました', { label: '元に戻す', run: undo });
}

function setSpeed(value, keepHistory = true) {
  if (!song) return;
  const v = C.roundSpeed(value);
  const l = loop();
  if (keepHistory) snapshot();
  if (l) l.speed = v;
  else song.speed = v;
  if (playerReady && loadedId) player.setPlaybackRate(v);
  renderSpeed();
}

function changeLoop(name, value) {
  const l = loop();
  if (!l) return;
  snapshot();
  l[name] = value;
  if (name === 'repeat') repsDone = 0;
  save();
  render();
}

// ---- 右側の一覧（フォルダー階層） ----
const DRAG_TYPE = 'application/x-practice';
let dragItem = null; // ドラッグ中のもの { song: ID } か { folder: ID }

const childFolders = (parent) => folders.filter((f) => f.parent === parent);
const folderOf = (s) => (folders.some((f) => f.id === s.folderId) ? s.folderId : null);
const isInside = (id, ancestor) => {
  for (let f = folders.find((x) => x.id === id); f; f = folders.find((x) => x.id === f.parent)) if (f.id === ancestor) return true;
  return false;
};
const countSongs = (id) => songs.filter((s) => isInside(folderOf(s), id)).length;

function sortSongs(items) {
  const sort = $('sort').value;
  const rank = (s) => s.order ?? -1; // 順番を決めていない曲（追加したばかり）は上に
  return items.sort((a, b) => {
    if (sort === 'title') return a.title.localeCompare(b.title, 'ja');
    if (sort === 'opened') return b.openedAt - a.openedAt;
    if (sort === 'manual' && rank(a) !== rank(b)) return rank(a) - rank(b);
    return b.addedAt - a.addedAt;
  });
}

// 曲を、指定のフォルダーの中の好きな位置へ。place は一覧（移す曲を除く）から挿入位置を返す
function placeSong(id, folderId, place) {
  const moving = songs.find((s) => s.id === id);
  if (!moving) return;
  // 今見えている並びをもとに、順番を付け直す
  const list = sortSongs(songs.filter((s) => s !== moving && folderOf(s) === folderId));
  list.splice(place(list), 0, moving);
  list.forEach((s, i) => Object.assign(s, { folderId, order: i }));
  const body = { folderId, ids: list.map((s) => s.id) };
  saving = saving.then(() => api('/api/order', 'PUT', body)).catch(saveFailed);
  if ($('sort').value !== 'manual') {
    $('sort').value = prefs.sort = 'manual';
    savePrefs();
    toast('並び順を「自分で並べた順」に切り替えました');
  }
  if (folderId) setCollapsed(folderId, false);
  renderList();
}

function saveFolders() {
  const body = JSON.parse(JSON.stringify({ folders }));
  saving = saving.then(() => api('/api/folders', 'PUT', body)).catch(saveFailed);
  return saving;
}

function setCollapsed(id, value) {
  prefs.collapsed = { ...prefs.collapsed, [id]: value };
  savePrefs();
}

function createFolder(parent = null) {
  const name = prompt('フォルダーの名前', '')?.trim();
  if (!name) return;
  folders.push({ id: C.newId(), name: name.slice(0, 60), parent, listId: null });
  if (parent) setCollapsed(parent, false);
  saveFolders();
  renderList();
}

function renameFolder(folder) {
  const name = prompt('新しい名前', folder.name)?.trim();
  if (!name) return;
  folder.name = name.slice(0, 60);
  saveFolders();
  renderList();
}

// 中の曲とフォルダーは消さずに、1つ上の階層へ移す
function deleteFolder(folder) {
  if (!confirm(`フォルダー「${folder.name}」を削除しますか？\n中の曲は消えず、1つ上の階層に移ります。`)) return;
  for (const s of songs.filter((x) => x.folderId === folder.id)) {
    s.folderId = folder.parent;
    save(s);
  }
  for (const f of folders) if (f.parent === folder.id) f.parent = folder.parent;
  folders = folders.filter((f) => f !== folder);
  saveFolders();
  renderList();
}

function moveSong(id, target) {
  const s = songs.find((x) => x.id === id);
  if (!s || folderOf(s) === target) return;
  s.folderId = target;
  s.order = null; // 移った先では一番上に出る
  save(s);
  if (target) setCollapsed(target, false);
  renderList();
}

// フォルダーを移す。where は 'before' / 'after'（target の前後）か 'into'（target の中。null は一番上の階層）
function moveFolder(id, target, where) {
  const moving = folders.find((f) => f.id === id);
  const targetFolder = folders.find((f) => f.id === target);
  if (!moving || moving === targetFolder) return;
  const parent = where === 'into' ? target : targetFolder.parent;
  if (parent && isInside(parent, id)) return toast('そのフォルダーの中には移せません');
  folders.splice(folders.indexOf(moving), 1);
  moving.parent = parent;
  if (where === 'into') folders.push(moving);
  else folders.splice(folders.indexOf(targetFolder) + (where === 'after' ? 1 : 0), 0, moving);
  if (where === 'into' && target) setCollapsed(target, false);
  saveFolders();
  renderList();
}

function shiftFolder(folder, step) {
  const siblings = childFolders(folder.parent);
  const other = siblings[siblings.indexOf(folder) + step];
  if (other) moveFolder(folder.id, other.id, step < 0 ? 'before' : 'after');
}

// step は -1（上へ）、1（下へ）、-Infinity（一番上へ）
function shiftSong(s, step) {
  const folderId = folderOf(s);
  const at = sortSongs(songs.filter((x) => folderOf(x) === folderId)).indexOf(s);
  placeSong(s.id, folderId, (list) => C.clamp(at + step, 0, list.length));
}

function askDestination(s) {
  const buttons = [];
  for (const [label, step] of [['一番上へ', -Infinity], ['1つ上へ', -1], ['1つ下へ', 1]]) {
    const button = el('button', '', label);
    button.onclick = () => { $('move').close(); shiftSong(s, step); };
    buttons.push(button);
  }
  buttons.push(el('p', 'muted', 'フォルダーへ移動'));
  const add = (id, label) => {
    const button = el('button', '', label);
    button.disabled = folderOf(s) === id;
    button.onclick = () => { $('move').close(); moveSong(s.id, id); };
    buttons.push(button);
  };
  add(null, '（一番上の階層）');
  const walk = (parent, depth) => childFolders(parent).forEach((f) => {
    add(f.id, `${'　'.repeat(depth)}${f.name}`);
    walk(f.id, depth + 1);
  });
  walk(null, 0);
  if (!folders.length) buttons.push(el('p', 'muted', 'フォルダーがまだありません。「＋ 新しいフォルダー」で作れます。'));
  $('moveList').replaceChildren(...buttons);
  $('move').showModal();
}

function iconButton(name, title, run, className = '', filled = false) {
  const button = el('button', className);
  button.append(icon(name, filled));
  button.title = title;
  button.onclick = (e) => { e.stopPropagation(); run(); };
  return button;
}

function makeDraggable(node, item) {
  node.draggable = matchMedia('(pointer: fine)').matches;
  node.addEventListener('dragstart', (e) => {
    e.dataTransfer.setData(DRAG_TYPE, JSON.stringify(item));
    dragItem = item;
    // フォルダーを並べ替えるときは曲を一時的に隠して、行き先を選びやすくする
    if (item.folder) setTimeout(() => $('songs').classList.add('sorting'));
  });
  node.addEventListener('dragend', () => {
    dragItem = null;
    $('songs').classList.remove('sorting');
    clearDropMarks();
  });
}

const DROP_CLASSES = ['drop', 'drop-before', 'drop-after'];
const clearDropMarks = () => document.querySelectorAll('.drop, .drop-before, .drop-after').forEach((n) => n.classList.remove(...DROP_CLASSES));

// where(event) は、その場所に落としたときの動き（'before' / 'after' / 'into'）
function makeDropTarget(node, where, run) {
  node.addEventListener('dragover', (e) => {
    if (!e.dataTransfer.types.includes(DRAG_TYPE)) return;
    e.preventDefault();
    e.stopPropagation();
    clearDropMarks();
    const w = where(e);
    node.classList.add(w === 'into' ? 'drop' : `drop-${w}`);
  });
  node.addEventListener('dragleave', () => node.classList.remove(...DROP_CLASSES));
  node.addEventListener('drop', (e) => {
    clearDropMarks();
    const data = e.dataTransfer.getData(DRAG_TYPE);
    if (!data) return;
    const w = where(e); // 曲を再表示すると位置がずれるので、先に判定する
    e.preventDefault();
    e.stopPropagation();
    $('songs').classList.remove('sorting');
    run(JSON.parse(data), w);
  });
}

function songItem(s, depth, note) {
  const item = el('div', s === song ? 'song current' : 'song');
  item.title = s.title;
  item.style.marginLeft = `${depth * 14}px`;
  const img = el('img');
  img.src = `https://i.ytimg.com/vi/${s.id}/mqdefault.jpg`;
  img.alt = '';
  img.loading = 'lazy';
  img.draggable = false;
  const info = el('div', 'info');
  info.append(el('div', 'name', s.title), el('div', 'muted', [note, s.channel, s.loops.length ? `区間 ${s.loops.length}` : ''].filter(Boolean).join(' ・ ')));
  const side = el('div', 'side');
  side.append(
    iconButton('star', s.star ? 'お気に入りから外す' : 'お気に入りに入れる', () => toggleStar(s), s.star ? 'star on' : 'star', s.star),
    iconButton('folder', '並べ替え・フォルダーへ移動', () => askDestination(s)),
    iconButton('close', '一覧から削除', () => removeSong(s)));
  item.append(img, info, side);
  item.onclick = () => { if (s !== song) openSong(s); };
  makeDraggable(item, { song: s.id });
  // 曲の上半分に落とすと前へ、下半分なら後ろへ（検索中は並べ替えない）
  makeDropTarget(item, (e) => {
    const r = item.getBoundingClientRect();
    return e.clientY < r.top + r.height / 2 ? 'before' : 'after';
  }, (data, where) => {
    if (!data.song || data.song === s.id) return;
    if ($('search').value.trim()) return toast('並べ替えは、検索欄を空にしてから行ってください');
    placeSong(data.song, folderOf(s), (list) => list.indexOf(s) + (where === 'after' ? 1 : 0));
  });
  return item;
}

function toggleStar(s) {
  s.star = !s.star;
  save(s);
  renderList();
}

function renderFavorites() {
  $('showAll').classList.toggle('active', !prefs.favorites);
  $('showFavorites').classList.toggle('active', !!prefs.favorites);
  $('showFavorites').textContent = `お気に入り（${songs.filter((s) => s.star).length}）`;
  const button = $('starCurrent');
  button.classList.toggle('hidden', !song);
  button.classList.toggle('on', !!song?.star);
  button.replaceChildren(icon('star', !!song?.star));
  button.title = 'お気に入り';
  button.setAttribute('aria-label', 'お気に入り');
  button.classList.add('iconOnly');
  button.setAttribute('aria-pressed', String(!!song?.star));
}

function setFavoritesView(value) {
  prefs.favorites = value;
  savePrefs();
  renderList();
  $('songs').scrollTop = 0;
}

function folderRow(folder, depth, forceOpen = false) {
  const closed = !forceOpen && !!prefs.collapsed?.[folder.id];
  const row = el('div', 'folder');
  row.style.marginLeft = `${depth * 14}px`;
  row.title = folder.name;
  const count = forceOpen ? songs.filter((s) => s.star && isInside(folderOf(s), folder.id)).length : countSongs(folder.id);
  row.append(icon(closed ? 'right' : 'down'), icon('folder'), el('span', 'name', `${folder.name}（${count}）`));
  row.append(
    iconButton('up', '上へ', () => shiftFolder(folder, -1)),
    iconButton('down', '下へ', () => shiftFolder(folder, 1)),
    iconButton('plus', 'この中にフォルダーを作る', () => createFolder(folder.id)),
    iconButton('edit', '名前を変える', () => renameFolder(folder)),
    iconButton('close', 'フォルダーを削除（曲は残ります）', () => deleteFolder(folder)));
  row.onclick = () => { setCollapsed(folder.id, !closed); renderList(); };
  makeDraggable(row, { folder: folder.id });
  // フォルダーは、上の方に落とすと前へ、下の方なら後ろへ、真ん中なら中へ。曲は中へ
  makeDropTarget(row, (e) => {
    if (!dragItem?.folder) return 'into';
    const r = row.getBoundingClientRect();
    const y = (e.clientY - r.top) / r.height;
    return y < 0.35 ? 'before' : y > 0.65 ? 'after' : 'into';
  }, (data, where) => (data.song ? placeSong(data.song, folder.id, () => 0) : moveFolder(data.folder, folder.id, where)));
  return row;
}

function renderList() {
  const list = $('songs');
  const words = $('search').value.toLowerCase().split(/\s+/).filter(Boolean);
  const items = [];
  if (words.length) {
    // 検索中はフォルダーに関係なく並べる
    const hit = songs.filter((s) => !prefs.favorites || s.star).filter((s) => {
      const text = `${s.title} ${s.channel} ${s.loops.map((l) => l.name).join(' ')}`.toLowerCase();
      return words.every((w) => text.includes(w));
    });
    items.push(...sortSongs(hit).map((s) => songItem(s, 0, folders.find((f) => f.id === s.folderId)?.name)));
    if (!hit.length) items.push(el('p', 'muted', '見つかりません。'));
  } else {
    // お気に入り表示では、お気に入りの曲と、その曲があるフォルダーだけを出す（開閉に関係なく全部開く）
    const only = !!prefs.favorites;
    const shown = only ? songs.filter((s) => s.star) : songs;
    const walk = (parent, depth) => {
      for (const f of childFolders(parent)) {
        if (only && !shown.some((s) => isInside(folderOf(s), f.id))) continue;
        items.push(folderRow(f, depth, only));
        if (only || !prefs.collapsed?.[f.id]) walk(f.id, depth + 1);
      }
      items.push(...sortSongs(shown.filter((s) => folderOf(s) === parent)).map((s) => songItem(s, depth)));
    };
    walk(null, 0);
    if (!items.length) items.push(el('p', 'muted', only ? 'お気に入りはまだありません。「すべて」に切り替えて、曲の星を押してください。' : 'まだ曲がありません。上の欄に YouTube の URL を貼り付けて追加します。'));
  }
  renderFavorites();
  const top = list.scrollTop;
  list.replaceChildren(...items);
  list.scrollTop = top;
}

// ---- 描画 ----
const setValue = (input, value) => { if (document.activeElement !== input) input.value = value; };

function renderSpeed() {
  const v = speed();
  $('speedValue').textContent = `${v.toFixed(2)}倍`;
}

function renderStatus() {
  const l = loop();
  $('loopStatus').textContent = looping && l ? (l.repeat ? `${repsDone + 1}/${l.repeat}回目` : `${repsDone + 1}周目`) : '';
}

// 区間の前後を拡大して表示する
function renderTrack() {
  const l = loop();
  if (!l || dragging === 'start' || dragging === 'end') return;
  const total = duration();
  let from = 0;
  let to = total;
  if (l.start !== null) {
    const end = l.end ?? l.start + 15;
    const pad = Math.max(3, (end - l.start) * 0.4);
    from = Math.max(0, l.start - pad);
    to = total ? Math.min(total, end + pad) : end + pad;
  }
  view = { from, to };
  const span = to - from;
  const pct = (t) => (span > 0 ? C.clamp(((t - from) / span) * 100, 0, 100) : 0);
  $('range').style.display = C.isComplete(l) ? '' : 'none';
  if (C.isComplete(l)) {
    $('range').style.left = `${pct(l.start)}%`;
    $('range').style.width = `${pct(l.end) - pct(l.start)}%`;
  }
  for (const handle of document.querySelectorAll('.handle')) {
    const value = l[handle.dataset.handle];
    handle.classList.toggle('hidden', value === null);
    if (value !== null) handle.style.left = `${pct(value)}%`;
  }
  $('trackFrom').textContent = C.formatTime(from);
  $('trackTo').textContent = span > 0 ? C.formatTime(to) : '';
}

// ボタンは作り直さず中身だけ更新する（入力欄から直接ボタンを押しても、クリックが失われないように）
const chipButtons = [];
const addButton = el('button', '', '＋ 区間を追加');
addButton.id = 'addLoop';
addButton.onclick = addLoop;

function renderChips(current) {
  const box = $('chips');
  if (!addButton.parentElement) box.prepend(addButton);
  while (chipButtons.length < song.loops.length) {
    const i = chipButtons.length;
    const button = el('button');
    button.onclick = () => { if (song.loops[i]) selectLoop(song.loops[i]); };
    chipButtons.push(button);
    box.insertBefore(button, addButton);
  }
  while (chipButtons.length > song.loops.length) chipButtons.pop().remove();
  song.loops.forEach((item, i) => {
    const button = chipButtons[i];
    button.textContent = item.name ? `${i + 1}　${item.name}` : String(i + 1);
    button.className = item === current ? (looping ? 'selected playing' : 'selected') : '';
    button.title = `${C.formatTime(item.start)}〜${C.formatTime(item.end)}${item === current ? '。もう一度押すと解除' : ''}`;
  });
  addButton.classList.toggle('hidden', song.loops.length >= C.MAX_LOOPS);
}

function render() {
  const has = !!song;
  $('controls').classList.toggle('hidden', !has);
  $('empty').classList.toggle('hidden', has);
  $('songTitle').textContent = has ? song.title : '';
  renderFavorites();
  applyFrame();
  document.title = has ? `${song.title} - Repeatly` : 'Repeatly';
  if (!has) {
    $('error').classList.add('hidden');
    return;
  }
  const l = loop();
  renderChips(l);
  renderStatus();
  $('guide').classList.toggle('hidden', song.loops.some(C.isComplete));
  $('editor').classList.toggle('hidden', !l);
  renderSpeed();
  if (!l) return;
  for (const which of ['start', 'end']) {
    const row = document.querySelector(`[data-point=${which}]`);
    setValue(row.querySelector('.time'), l[which] === null ? '' : C.formatTime(l[which]));
    for (const button of row.querySelectorAll('[data-nudge]')) button.disabled = l[which] === null;
  }
  $('repeat').value = l.repeat;
  $('wait').value = l.wait;
  $('speedUp').checked = l.speedUp;
  setValue($('loopName'), l.name);
  renderTrack();
}

// ---- 画面の操作 ----
function fillSelect(select, values, format) {
  select.replaceChildren(...values.map((v) => {
    const option = el('option', '', format(v));
    option.value = v;
    return option;
  }));
}
fillSelect($('repeat'), C.REPEATS, (n) => (n ? `${n}回で停止` : '無限'));
fillSelect($('wait'), C.WAITS, (n) => (n ? `${n}秒` : 'なし'));

$('pointA').onclick = () => setPoint('start');
$('pointB').onclick = () => setPoint('end');
$('exportBtn').onclick = () => {
  const link = el('a');
  link.href = URL.createObjectURL(new Blob([window.backup.export()], { type: 'application/json' }));
  link.download = `repeatly-${new Date().toLocaleDateString('sv-SE')}.json`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 10000);
};
$('importBtn').onclick = () => $('importFile').click();
$('importFile').onchange = async (e) => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file || !confirm('読み込みますか？\n同じ曲は、ファイルの内容に置き換わります。今ある他の曲は残ります。')) return;
  try {
    await saving;
    const count = window.backup.import(await file.text());
    stopLoop();
    song = null;
    loadedId = null;
    if (playerReady) player.stopVideo();
    await refresh();
    render();
    toast(`${count}曲を読み込みました`);
  } catch {
    toast('Repeatly で書き出したファイルではありません');
  }
};
$('restartBtn').onclick = restart;
$('backBtn').onclick = () => skip(-5);
$('forwardBtn').onclick = () => skip(5);
$('slower').onclick = () => { setSpeed(speed() - 0.05); save(); };
$('faster').onclick = () => { setSpeed(speed() + 0.05); save(); };
$('speedValue').onclick = () => { setSpeed(1); save(); };

for (const row of document.querySelectorAll('[data-point]')) {
  const which = row.dataset.point;
  for (const button of row.querySelectorAll('[data-nudge]')) {
    button.onclick = () => setPoint(which, loop()[which] + Number(button.dataset.nudge));
  }
    row.querySelector('.time').onchange = (e) => {
    const t = C.parseTime(e.target.value);
    e.target.blur();
    if (t === null) { toast('1:23.5 の形で入力してください'); render(); } else setPoint(which, t);
  };
}

$('repeat').onchange = (e) => { e.target.blur(); changeLoop('repeat', Number(e.target.value)); };
$('wait').onchange = (e) => { e.target.blur(); changeLoop('wait', Number(e.target.value)); };
$('speedUp').onchange = (e) => { e.target.blur(); changeLoop('speedUp', e.target.checked); };
$('loopName').onfocus = () => { if (song) snapshot(); };
$('loopName').oninput = (e) => { const l = loop(); if (l) { l.name = e.target.value.trim(); renderChips(l); save(); } };
$('loopName').onchange = () => { renderList(); render(); };
$('deleteLoop').onclick = deleteLoop;

// バーの A・B はドラッグで移動、何もない所はその位置へ移動
const track = $('track');
const timeAt = (x) => {
  const r = track.getBoundingClientRect();
  return view.from + C.clamp((x - r.left) / r.width, 0, 1) * (view.to - view.from);
};
let dragTime = null;
track.addEventListener('pointerdown', (e) => {
  if (!loop() || view.to <= view.from) return;
  const which = e.target.dataset.handle;
  if (!which) {
    if (ready() && !isCued()) seek(timeAt(e.clientX));
    return;
  }
  dragging = which;
  dragTime = null;
  track.setPointerCapture(e.pointerId);
});
track.addEventListener('pointermove', (e) => {
  if (dragging !== 'start' && dragging !== 'end') return;
  dragTime = timeAt(e.clientX);
  const handle = track.querySelector(`[data-handle=${dragging}]`);
  handle.style.left = `${((dragTime - view.from) / (view.to - view.from)) * 100}%`;
  toast(C.formatTime(dragTime));
});
const endDrag = () => {
  if (dragging !== 'start' && dragging !== 'end') return;
  const which = dragging;
  dragging = null;
  if (dragTime !== null) setPoint(which, dragTime);
  render();
};
track.addEventListener('pointerup', endDrag);
track.addEventListener('pointercancel', endDrag);

$('search').oninput = renderList;
$('showAll').onclick = () => setFavoritesView(false);
$('showFavorites').onclick = () => setFavoritesView(true);
$('starCurrent').onclick = () => { if (song) toggleStar(song); };
$('newFolder').onclick = () => createFolder();
$('closeMove').onclick = () => $('move').close();
// 何もない所に落とすと、一番上の階層の末尾へ
makeDropTarget($('songs'), () => 'into', (data) => (data.song ? moveSong(data.song, null) : moveFolder(data.folder, null, 'into')));
$('sort').value = prefs.sort || 'manual';
$('sort').onchange = (e) => { prefs.sort = e.target.value; savePrefs(); renderList(); e.target.blur(); };

function toggleWide() {
  prefs.wide = document.body.classList.toggle('wide');
  savePrefs();
  labelWide();
}
function labelWide() {
  const text = prefs.wide ? '一覧を表示' : '一覧を隠す';
  $('wideBtn').title = text;
  $('wideBtn').setAttribute('aria-label', text);
}
labelWide();
$('wideBtn').onclick = toggleWide;
if (prefs.wide) toggleWide();

// ---- ダーク／ライトの切り替え ----
function applyTheme() {
  const light = prefs.theme === 'light';
  document.documentElement.classList.toggle('light', light);
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', light ? '#fafafa' : '#0f0f0f');
  $('themeBtn').setAttribute('aria-checked', String(!light));
}
$('themeBtn').onclick = () => {
  prefs.theme = prefs.theme === 'light' ? 'dark' : 'light';
  savePrefs();
  applyTheme();
};
applyTheme();

// ---- 全画面 ----
// ブラウザーの全画面機能が使えなくても広がるように、画面いっぱいの表示は CSS で行う
function setFull(on) {
  document.body.classList.toggle('full', on);
  if (on) document.documentElement.requestFullscreen?.()?.catch(() => {});
  else if (document.fullscreenElement) document.exitFullscreen();
}
$('fsBtn').onclick = () => setFull(true);
$('fsExit').onclick = () => setFull(false);
document.addEventListener('fullscreenchange', () => { if (!document.fullscreenElement) document.body.classList.remove('full'); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') setFull(false); });

$('addForm').onsubmit = (e) => {
  e.preventDefault();
  const text = $('addUrl').value;
  $('addUrl').value = '';
  $('addUrl').blur();
  addFromText(text);
};

const isTyping = (node) => node && (node.tagName === 'TEXTAREA' || node.tagName === 'SELECT' || (node.tagName === 'INPUT' && node.type === 'text'));

document.addEventListener('paste', (e) => {
  if (isTyping(e.target)) return;
  const text = e.clipboardData.getData('text');
  if (C.parseVideoId(text) || C.parsePlaylistId(text)) addFromText(text);
});
document.addEventListener('dragover', (e) => e.preventDefault());
document.addEventListener('drop', (e) => {
  e.preventDefault();
  if (e.dataTransfer.types.includes(DRAG_TYPE)) return;
  const text = e.dataTransfer.getData('text/uri-list') || e.dataTransfer.getData('text');
  if (text) addFromText(text.split('\n')[0]);
});

// ボタンを押しても操作の対象を移さない（Space がボタンの再実行にならないように）
document.addEventListener('mousedown', (e) => {
  const button = e.target.closest('button');
  if (!button) return;
  e.preventDefault();
  if (isTyping(document.activeElement)) document.activeElement.blur();
});

const actions = {
  Space: togglePlay,
  KeyA: () => setPoint('start'),
  KeyB: () => setPoint('end'),
  KeyR: restart,
  KeyQ: toggleLoop,
  KeyN: addLoop,
  KeyS: () => { setSpeed(speed() - 0.05); save(); },
  KeyD: () => { setSpeed(speed() + 0.05); save(); },
  KeyW: () => { setSpeed(1); save(); },
  KeyZ: undo,
  KeyT: toggleWide,
  ArrowLeft: () => skip(-5),
  ArrowRight: () => skip(5),
};

document.addEventListener('keydown', (e) => {
  if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey || $('move').open) return;
  if (isTyping(e.target)) {
    if (e.key === 'Enter' && !e.isComposing && e.target !== $('addUrl')) e.target.blur();
    return;
  }
  let action = actions[e.code];
  const digit = e.code.match(/^(?:Digit|Numpad)([1-9])$/);
  if (digit) action = () => { const l = song?.loops[digit[1] - 1]; if (l) selectLoop(l); };
  if (!action) return;
  e.preventDefault();
  if (!e.repeat || ['KeyS', 'KeyD', 'ArrowLeft', 'ArrowRight'].includes(e.code)) action();
});

// 動画をクリックするとキー操作が YouTube 側に移るので、すぐにアプリへ戻す
setInterval(() => {
  const active = document.activeElement;
  if (active && active.tagName === 'IFRAME' && (!document.fullscreenElement || document.fullscreenElement === document.documentElement)) {
    active.blur();
    window.focus();
  }
}, 300);

// 画面が隠れている（最小化など）と通常のタイマーは1秒間隔に落とされるので、別の処理（Worker）で時間を刻む
const ticker = new Worker(URL.createObjectURL(new Blob(['setInterval(() => postMessage(0), 25)'])));
ticker.onmessage = tick;

// ---- 起動 ----
(async () => {
  try {
    await refresh();
  } catch {
    return toast('データを読み込めませんでした。アプリを開き直してください');
  }
  const last = songs.find((s) => s.id === prefs.last);
  if (last) openSong(last);
  else render();

  // 裏側で曲の情報が増えたときは、一覧を読み直す
})();
