// 曲と区間は、この端末のブラウザー内（localStorage）だけに保存する。外部との通信は YouTube だけ
'use strict';
(() => {
  const C = window.PracticeCore;
  const KEY = 'repeatly-data';

  // 読めないとき（内容が壊れているなど）は例外にして、空のデータで上書きしない
  function load() {
    const json = JSON.parse(localStorage.getItem(KEY) || '{}');
    return { songs: (json.songs || []).map(C.sanitizeSong).filter(Boolean), folders: C.sanitizeFolders(json.folders || []) };
  }
  function change(edit) {
    const db = load();
    const result = edit(db);
    localStorage.setItem(KEY, JSON.stringify(db));
    return result;
  }

  async function videoInfo(id) {
    try {
      const url = `https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(`https://www.youtube.com/watch?v=${id}`)}`;
      const res = await fetch(url);
      if (!res.ok) return {};
      const json = await res.json();
      return { title: json.title, channel: json.author_name, aspect: json.width / json.height || null };
    } catch {
      return {};
    }
  }

  async function addSong(text) {
    const id = C.parseVideoId(text);
    if (!id) throw new Error('YouTube の動画の URL ではありません');
    const found = load().songs.find((s) => s.id === id);
    if (found) return { song: found, added: false };
    const info = await videoInfo(id);
    if (!info.title) throw new Error('曲の情報を取得できませんでした（通信の状態か、動画の公開設定を確認してください）');
    return change((db) => {
      const again = db.songs.find((s) => s.id === id);
      if (again) return { song: again, added: false };
      const song = C.sanitizeSong({ id, ...info, addedAt: Date.now() });
      db.songs.push(song);
      return { song, added: true };
    });
  }

  // 書き出したファイルを読み込む。同じ曲はファイルの内容にし、今ある他の曲は残す
  window.backup = {
    export: () => JSON.stringify({ app: 'repeatly', ...load() }, null, 2),
    import(text) {
      const json = JSON.parse(text);
      if (json.app !== 'repeatly' || !Array.isArray(json.songs)) throw new Error('not a backup');
      const songs = json.songs.map(C.sanitizeSong).filter(Boolean);
      const folders = C.sanitizeFolders(json.folders || []);
      change((db) => {
        const songIds = new Set(songs.map((s) => s.id));
        const folderIds = new Set(folders.map((f) => f.id));
        db.songs = db.songs.filter((s) => !songIds.has(s.id)).concat(songs);
        db.folders = C.sanitizeFolders(db.folders.filter((f) => !folderIds.has(f.id)).concat(folders));
      });
      return songs.length;
    },
  };

  window.localApi = async (path, method = 'GET', body) => {
    const url = new URL(path, 'https://app.invalid');
    const route = url.pathname;

    if (route === '/api/library') return load();
    if (route === '/api/add') return addSong(body.url);
    if (route === '/api/order') {
      return change((db) => {
        const folderId = db.folders.some((f) => f.id === body.folderId) ? body.folderId : null;
        body.ids.forEach((id, i) => {
          const found = db.songs.find((s) => s.id === id);
          if (found) Object.assign(found, { folderId, order: i });
        });
        return { ok: true };
      });
    }
    if (route === '/api/folders') {
      return change((db) => {
        db.folders = C.sanitizeFolders(body.folders);
        return { ok: true };
      });
    }
    const id = route.match(/^\/api\/song\/([\w-]{11})$/)?.[1];
    if (id) {
      return change((db) => {
        const at = db.songs.findIndex((s) => s.id === id);
        if (method === 'DELETE') {
          if (at >= 0) db.songs.splice(at, 1);
          return { ok: true };
        }
        const song = C.sanitizeSong(body);
        if (!song || song.id !== id) throw new Error('bad song');
        // 削除した曲が、遅れて届いた保存で復活しないようにする
        if (at < 0 && url.searchParams.get('create') !== '1') throw new Error('not found');
        if (at < 0) db.songs.push(song);
        else {
          song.aspect ??= db.songs[at].aspect;
          db.songs[at] = song;
        }
        return { ok: true };
      });
    }
    throw new Error('not found');
  };

  // 空き容量が少ないときに、ブラウザーが勝手に消さないように頼む（聞き入れられないこともある）
  navigator.storage?.persist?.();
})();
