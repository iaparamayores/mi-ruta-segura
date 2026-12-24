const CACHE_NAME = 'ruta-segura-v2';
const SUPABASE_URL = 'https://vqezdcdalprvjdtdrqzx.supabase.co';

function scopeFile(name) {
  return new URL(name, self.registration.scope).href;
}

function base64ToUint8Array(base64String) {
  const padding = '='.repeat((4 - base64String.length % 4) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = atob(base64);
  const outputArray = new Uint8Array(rawData.length);
  for (let i = 0; i < rawData.length; ++i) outputArray[i] = rawData.charCodeAt(i);
  return outputArray;
}

function uint8ArrayToBase64Url(arrayBuffer) {
  const bytes = new Uint8Array(arrayBuffer);
  let binary = '';
  bytes.forEach(byte => { binary += String.fromCharCode(byte); });
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

async function obtenerClaveVapid() {
  const response = await fetch(`${SUPABASE_URL}/functions/v1/push-init`, { cache: 'no-store' });
  if (!response.ok) throw new Error(`push-init respondió ${response.status}`);
  const data = await response.json();
  if (!data.publicKey) throw new Error('push-init no devolvió publicKey');
  return data.publicKey;
}

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE_NAME);
    const urls = [scopeFile('./'), scopeFile('./index.html'), scopeFile('./icon-192.png'), scopeFile('./icon-512.png')];
    await Promise.all(urls.map(url => cache.add(url).catch(error => console.warn('No se pudo cachear', url, error.message))));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter(key => key !== CACHE_NAME).map(key => caches.delete(key)));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', event => {
  if (event.request.method !== 'GET') return;
  const requestUrl = new URL(event.request.url);
  if (requestUrl.origin !== self.location.origin) return;

  // HTML: primero red para evitar que GitHub sirva una versión vieja.
  if (event.request.mode === 'navigate' || requestUrl.pathname.endsWith('.html')) {
    event.respondWith((async () => {
      try {
        const fresh = await fetch(event.request);
        const cache = await caches.open(CACHE_NAME);
        cache.put(event.request, fresh.clone()).catch(() => {});
        return fresh;
      } catch (error) {
        return (await caches.match(event.request)) || (await caches.match(scopeFile('./index.html')));
      }
    })());
    return;
  }

  event.respondWith(caches.match(event.request).then(cached => cached || fetch(event.request)));
});

self.addEventListener('push', event => {
  event.waitUntil((async () => {
    let data = {};
    try { data = event.data ? event.data.json() : {}; }
    catch (_) { data = { body: event.data ? event.data.text() : '' }; }

    const title = data.title || data.titulo || 'Ruta Segura';
    const body = data.body || data.mensaje || data.message || 'Tenés una nueva alerta.';
    const payloadData = data.data || {};
    const url = payloadData.url || data.url || scopeFile('./');

    await self.registration.showNotification(title, {
      body,
      icon: scopeFile('./icon-192.png'),
      badge: scopeFile('./icon-192.png'),
      vibrate: [250, 120, 250],
      tag: payloadData.alert_id || data.alert_id || `ruta-${Date.now()}`,
      renotify: true,
      data: { ...payloadData, url },
      actions: [{ action: 'abrir', title: 'Abrir Ruta Segura' }]
    });
  })());
});

self.addEventListener('notificationclick', event => {
  event.notification.close();
  event.waitUntil((async () => {
    const targetUrl = event.notification.data?.url || scopeFile('./');
    const windows = await clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const client of windows) {
      if ('focus' in client) {
        try { await client.navigate(targetUrl); } catch (_) {}
        return client.focus();
      }
    }
    if (clients.openWindow) return clients.openWindow(targetUrl);
  })());
});

self.addEventListener('message', event => {
  if (event.data?.type === 'SKIP_WAITING') self.skipWaiting();
  // El ID se entrega a la página para que la renovación se guarde con RLS desde el cliente.
  if (event.data?.type === 'SET_USER_ID') {
    self.__rutaUserId = event.data.userId || null;
  }
});

self.addEventListener('pushsubscriptionchange', event => {
  event.waitUntil((async () => {
    try {
      const publicKey = await obtenerClaveVapid();
      const registration = await self.registration;
      const subscription = await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: base64ToUint8Array(publicKey)
      });
      const json = subscription.toJSON();
      const normalized = {
        endpoint: json.endpoint,
        keys: {
          p256dh: uint8ArrayToBase64Url(subscription.getKey('p256dh')),
          auth: uint8ArrayToBase64Url(subscription.getKey('auth'))
        }
      };
      const windows = await clients.matchAll({ type: 'window', includeUncontrolled: true });
      windows.forEach(client => client.postMessage({ type: 'PUSH_SUBSCRIPTION_UPDATED', subscription: normalized }));
    } catch (error) {
      console.error('[SW-RS] No se pudo renovar la suscripción:', error);
    }
  })());
});
