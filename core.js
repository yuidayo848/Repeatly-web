// 画面とサーバーの両方で使う部品（時間の表示、YouTube の URL の読み取り、保存データの点検）
(function (root) {
  'use strict';

  const MIN_LENGTH = 0.3;
  const MAX_LOOPS = 9;
  const REPEATS = [0, 1, 2, 3, 5, 10, 20]; // 0 は無限
  const WAITS = [0, 1, 2, 3, 5];
  const MIN_SPEED = 0.25;
  const MAX_SPEED = 2;

  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  const roundSpeed = (v) => Math.round(clamp(v, MIN_SPEED, MAX_SPEED) * 100) / 100;

  function formatTime(sec) {
    if (sec === null || sec === undefined || !isFinite(sec)) return '--:--';
    const tenths = Math.round(Math.max(0, sec) * 10);
    const h = Math.floor(tenths / 36000);
    const m = Math.floor((tenths % 36000) / 600);
    const s = ((tenths % 600) / 10).toFixed(1).padStart(4, '0');
    return h ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`;
  }

  function parseTime(text) {
    const t = String(text)
      .replace(/[０-９：．]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
      .trim();
    if (!/^(\d+:){0,2}\d+(\.\d+)?$/.test(t)) return null;
    return t.split(':').reduce((acc, part) => acc * 60 + Number(part), 0);
  }

  // YouTube の URL（または動画ID）から動画ID を取り出す。違えば null
  function parseVideoId(text) {
    let t = String(text || '').trim();
    if (/^[\w-]{11}$/.test(t)) return t;
    // 「曲名 https://…」のように文章が付いていたら、URL の部分だけを使う
    if (/\s/.test(t)) t = (t.match(/https?:\/\/\S+/) || [t])[0];
    let url;
    try {
      url = new URL(/^https?:\/\//i.test(t) ? t : `https://${t}`);
    } catch {
      return null;
    }
    const host = url.hostname.replace(/^(www|m|music)\./, '');
    let id = null;
    if (host === 'youtu.be') id = url.pathname.slice(1).split('/')[0];
    else if (host === 'youtube.com' || host === 'youtube-nocookie.com') {
      id = url.pathname === '/watch' ? url.searchParams.get('v') : (url.pathname.match(/^\/(?:shorts|live|embed)\/([^/]+)/) || [])[1];
    }
    return id && /^[\w-]{11}$/.test(id) ? id : null;
  }

  // プレイリストのページの URL からプレイリストID を取り出す（動画ページの URL は対象外）
  function parsePlaylistId(text) {
    let url;
    try {
      url = new URL(String(text || '').trim());
    } catch {
      return null;
    }
    if (url.hostname.replace(/^(www|m|music)\./, '') !== 'youtube.com' || url.pathname !== '/playlist') return null;
    const id = url.searchParams.get('list');
    return id && /^[\w-]{10,60}$/.test(id) ? id : null;
  }

  // フォルダーの一覧を整える。行き先のない親や、親子が輪になった状態は一番上の階層へ戻す
  function sanitizeFolders(raw) {
    const folders = (Array.isArray(raw) ? raw : []).filter((f) => f && typeof f.id === 'string' && /^[\w-]{1,30}$/.test(f.id)).map((f) => ({
      id: f.id,
      name: text(f.name, 60) || '名前なし',
      parent: typeof f.parent === 'string' ? f.parent : null,
      listId: typeof f.listId === 'string' && /^[\w-]{10,60}$/.test(f.listId) ? f.listId : null,
    }));
    const byId = new Map(folders.map((f) => [f.id, f]));
    for (const folder of folders) {
      const seen = new Set([folder.id]);
      for (let p = folder.parent; p !== null; p = byId.get(p).parent) {
        if (!byId.has(p) || seen.has(p)) {
          folder.parent = null;
          break;
        }
        seen.add(p);
      }
    }
    return folders;
  }

  const isComplete = (loop) =>
    !!loop && loop.start !== null && loop.end !== null && loop.end - loop.start >= MIN_LENGTH - 1e-6;

  const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);

  const createLoop = (speed) => ({ id: newId(), name: '', start: null, end: null, repeat: 0, speed: speed || 1, wait: 0, speedUp: false });

  const num = (v) => (typeof v === 'number' && isFinite(v) && v >= 0 ? v : null);
  const speedOr1 = (v) => (typeof v === 'number' && isFinite(v) ? roundSpeed(v) : 1);
  const text = (v, max) => (typeof v === 'string' ? v.slice(0, max) : '');

  function sanitizeSong(raw) {
    if (!raw || typeof raw !== 'object' || !/^[\w-]{11}$/.test(raw.id || '')) return null;
    const loops = (Array.isArray(raw.loops) ? raw.loops : []).slice(0, MAX_LOOPS).filter((l) => l && typeof l === 'object').map((l) => ({
      id: text(l.id, 30) || newId(),
      name: text(l.name, 40),
      start: num(l.start),
      end: num(l.end),
      repeat: REPEATS.includes(l.repeat) ? l.repeat : 0,
      speed: speedOr1(l.speed),
      wait: WAITS.includes(l.wait) ? l.wait : 0,
      speedUp: l.speedUp === true,
    }));
    return {
      id: raw.id,
      title: text(raw.title, 200) || raw.id,
      channel: text(raw.channel, 100),
      speed: speedOr1(raw.speed),
      star: raw.star === true,
      aspect: typeof raw.aspect === 'number' && raw.aspect > 0.3 && raw.aspect < 4 ? raw.aspect : null, // 動画の横÷縦
      folderId: typeof raw.folderId === 'string' ? raw.folderId.slice(0, 30) : null,
      addedAt: num(raw.addedAt) ?? Date.now(),
      order: num(raw.order), // 自分で並べた順番。null は未指定（新しい曲として上に出る）
      openedAt: num(raw.openedAt) ?? 0,
      // null は「どの区間も選んでいない」
      selectedId: raw.selectedId === null ? null : loops.some((l) => l.id === raw.selectedId) ? raw.selectedId : (loops[0]?.id ?? null),
      loops,
    };
  }

  const api = {
    MIN_LENGTH, MAX_LOOPS, REPEATS, WAITS, MIN_SPEED, MAX_SPEED,
    clamp, roundSpeed, formatTime, parseTime, parseVideoId, parsePlaylistId, isComplete, newId, createLoop, sanitizeSong, sanitizeFolders,
  };
  root.PracticeCore = api;
  if (typeof module !== 'undefined') module.exports = api;
})(globalThis);
