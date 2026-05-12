const baseUrl = process.argv[2]?.replace(/\/$/, '');
const pageUrl = process.argv[3];

if (!baseUrl || !pageUrl) {
  console.error('Uso: npm run inspect:cdp -- <chrome-cdp-url> <page-url>');
  process.exit(1);
}

const target = await fetch(`${baseUrl}/json/new`, {
  method: 'PUT'
}).then((response) => response.json());

const socket = new WebSocket(target.webSocketDebuggerUrl);
let nextId = 1;
const pending = new Map();

socket.addEventListener('message', (event) => {
  const payload = JSON.parse(event.data);
  if (!payload.id || !pending.has(payload.id)) return;

  const { resolve, reject } = pending.get(payload.id);
  pending.delete(payload.id);

  if (payload.error) {
    reject(new Error(payload.error.message));
  } else {
    resolve(payload.result);
  }
});

await new Promise((resolve, reject) => {
  socket.addEventListener('open', resolve, { once: true });
  socket.addEventListener('error', reject, { once: true });
});

function send(method, params = {}) {
  const id = nextId;
  nextId += 1;

  socket.send(JSON.stringify({ id, method, params }));
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
  });
}

await send('Page.enable');
await send('Page.navigate', { url: pageUrl });

for (let index = 0; index < 45; index += 1) {
  const readyState = await send('Runtime.evaluate', {
    expression: 'document.readyState',
    returnByValue: true
  });

  if (readyState.result.value === 'complete') break;
  await new Promise((resolve) => setTimeout(resolve, 1000));
}

const result = await send('Runtime.evaluate', {
  expression: `(() => ({
    title: document.title,
    h1: document.querySelector('h1')?.innerText ?? null,
    url: location.href,
    bodyStart: document.body?.innerText.slice(0, 800) ?? '',
    links: [...document.querySelectorAll('a[href]')]
      .slice(0, 60)
      .map((a) => ({ text: a.innerText, href: a.getAttribute('href') })),
    tables: [...document.querySelectorAll('table')]
      .map((table) => ({
        id: table.id,
        caption: table.querySelector('caption')?.innerText ?? '',
        headers: [...table.querySelectorAll('thead th')]
          .slice(0, 12)
          .map((th) => th.innerText),
        linkCount: table.querySelectorAll('a[href]').length
      }))
      .filter((table) => table.linkCount > 0)
  }))()`,
  returnByValue: true
});

console.log(JSON.stringify(result.result.value, null, 2));

socket.close();
await fetch(`${baseUrl}/json/close/${target.id}`).catch(() => null);
