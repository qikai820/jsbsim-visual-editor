import records from './productPhotos.json';

// Built-in IDs are unique across packs. Imported packs cannot claim those IDs
// or make the catalog fetch arbitrary remote images.
const byId = new Map();
const scope = { product: '产品图', series: '系列图', reference: '同类参考' };
for (const { ids, file, label, source, match, render } of records) {
  let caption = scope[match];
  if (render === true) caption = '厂家渲染图';
  if (render === false) caption = '实物图';
  const photo = { url: '/workshop-photos/' + file, label, source, match, caption };
  for (const id of ids) byId.set(id, photo);
}

const localPhotos = new Map();
const photoKey = (part) => JSON.stringify([part.id, part.vendor, part.model, part.kind]);
let database;

function openPhotos() {
  database ??= new Promise((resolve, reject) => {
    const request = indexedDB.open('workshop-product-photos', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('photos');
    request.onerror = () => reject(request.error);
    request.onsuccess = () => resolve(request.result);
  });
  return database;
}

export function productPhoto(part) {
  return localPhotos.get(photoKey(part)) ?? byId.get(part.id);
}

function replaceLocal(key, file) {
  const previous = localPhotos.get(key);
  if (previous) URL.revokeObjectURL(previous.url);
  localPhotos.delete(key);
  if (file) {
    const [, vendor, model] = JSON.parse(key);
    localPhotos.set(key, {
      url: URL.createObjectURL(file),
      match: 'local',
      label: vendor + ' ' + model,
      caption: '本机实拍',
    });
  }
}

export async function loadLocalPhotos() {
  const db = await openPhotos();
  return new Promise((resolve, reject) => {
    const request = db.transaction('photos').objectStore('photos').openCursor();
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const cursor = request.result;
      if (!cursor) return resolve(localPhotos.size);
      replaceLocal(cursor.key, cursor.value);
      cursor.continue();
    };
  });
}

export async function saveLocalPhoto(part, file) {
  if (file) {
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type) || file.size > 12 * 1024 * 1024)
      throw Error('请选择 12 MB 以内的 JPG、PNG 或 WebP 图片');
    const probe = new Image();
    probe.src = URL.createObjectURL(file);
    try {
      await probe.decode();
    } catch {
      throw Error('图片无法读取，原图已保留');
    } finally {
      URL.revokeObjectURL(probe.src);
    }
  }
  const key = photoKey(part);
  const db = await openPhotos();
  await new Promise((resolve, reject) => {
    const tx = db.transaction('photos', 'readwrite');
    tx.oncomplete = resolve;
    tx.onabort = () => reject(tx.error);
    const store = tx.objectStore('photos');
    if (file) store.put(file.slice(0, file.size, file.type), key);
    else store.delete(key);
  });
  replaceLocal(key, file);
}

export function mountPhoto(button, photo) {
  const image = button.querySelector('img');
  image.onerror = () => {
    button.disabled = true;
    button.textContent = '图片读取失败';
  };
  button.onclick = () => {
    const dialog = document.getElementById('photo-dialog');
    const large = dialog.querySelector('img');
    large.src = photo.url;
    large.alt = photo.label;
    dialog.querySelector('b').textContent = photo.caption + ' · ' + photo.label;
    const link = dialog.querySelector('a');
    link.hidden = !photo.source;
    if (photo.source) link.href = photo.source;
    else link.removeAttribute('href');
    dialog.querySelector('button').onclick = () => dialog.close();
    dialog.onclick = (event) => {
      if (event.target === dialog || event.target === large) dialog.close();
    };
    dialog.showModal();
  };
}
