(() => {
'use strict';
const desktop = window.desktop;
const main = document.querySelector('#main');
const nav = document.querySelector('#nav');
const sidebar = document.querySelector('#server-sidebar');
const layout = document.querySelector('#layout');
const topActions = document.querySelector('#top-actions');
const dialog = document.querySelector('#dialog');
const notice = document.querySelector('#notice');

const pages = {
  servers: 'Серверы', overview: 'Сервер', console: 'Консоль', logs: 'Журнал',
  options: 'Настройки сервера', software: 'ПО сервера', mods: 'Modrinth',
  files: 'Файлы', players: 'Игроки', billing: 'Кредиты', settings: 'Приложение',
};
const sectionIcons = {
  overview: 'layout-dashboard', console: 'terminal', logs: 'scroll-text',
  options: 'sliders-horizontal', software: 'layers', mods: 'puzzle',
  files: 'folder', players: 'users', billing: 'coins', settings: 'settings',
};
const actionIcons = {
  'Запустить': 'play', 'Остановить': 'square', 'Перезапустить': 'rotate-cw',
  'Копировать': 'copy', 'Скопировать': 'copy', 'Обновить': 'refresh-cw',
  'Создать сервер': 'plus', 'Новая папка': 'plus', 'Найти': 'search',
  'Загрузить файл': 'upload', 'Скачать': 'download', 'Удалить сервер': 'trash',
};
const serverPages = ['overview', 'console', 'logs', 'options', 'software', 'mods', 'files', 'players'];
const statuses = ['Выключен', 'Работает', 'Запускается', 'Останавливается', 'Перезапускается',
  'Сохраняется', 'Загружается', 'Сбой', 'В очереди', 'Переносится', 'Подготовка'];

let page = 'servers';
let account;
let connected = false;
let server;
let filePath = '';
let noticeTimer;
let view;
let live;
let polling = false;
let mutation = false;

const enc = encodeURIComponent;
const api = (path, method = 'GET', body, mode) => desktop.api(method, path, body, mode);
const serverRoute = (s, route = '') => '/servers/' + enc(s.id) + (route ? '/' + route : '');
const fileRoute = (s, type, path) => serverRoute(s, 'files/' + type + '/' +
  (path ? path.split('/').map(enc).join('/') + '/' : ''));
const open = url => desktop.external(url);
const statusText = s => statuses[s.status] ?? 'Неизвестное состояние';
const offline = s => [0, 7].includes(s.status);

function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (key === 'class') node.className = value;
    else if (key === 'text') node.textContent = value;
    else if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
    else if (key in node) node[key] = value;
    else node.setAttribute(key, value);
  }
  for (const child of children.flat(Infinity)) {
    if (child != null) node.append(child instanceof Node ? child : String(child));
  }
  return node;
}

const p = (text, className = '') => el('p', { text, class: className });
const row = (...children) => el('div', { class: 'row' }, children);
const card = (...children) => el('section', { class: 'card' }, children);
const label = (text, control) => el('label', {}, text, control);
const input = (placeholder, value = '', props = {}) => el('input', { placeholder, value, ...props });
const title = text => el('h2', { text });
const pre = text => el('pre', { text, class: 'terminal' });
const key = item => typeof item === 'string' ? item : (item.name ?? item.id ?? JSON.stringify(item));

function select(options, value) {
  const control = el('select', {}, options.map(([id, text]) => el('option', { value: id, text })));
  if (value != null) control.value = value;
  return control;
}

function message(text, error = false) {
  clearTimeout(noticeTimer);
  notice.className = error ? 'error' : '';
  notice.textContent = text;
  notice.hidden = false;
  noticeTimer = setTimeout(() => { notice.hidden = true; }, error ? 10000 : 4200);
}

function errorText(error) {
  return String(error?.message ?? error).replace(/^Error invoking remote method '[^']+': Error: /, '');
}

function icon(name) {
  const namespace = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(namespace, 'svg');
  svg.setAttribute('class', 'button-icon');
  svg.setAttribute('aria-hidden', 'true');
  const use = document.createElementNS(namespace, 'use');
  use.setAttribute('href', '#icon-' + name);
  svg.append(use);
  return svg;
}

function button(text, action, className = '', disabled = false, iconName = actionIcons[text]) {
  const external = text.endsWith(' ↗');
  const name = iconName ?? (external ? 'external-link' : null);
  const control = el('button', { type: 'button', class: className, disabled },
    name && icon(name), el('span', { text: external ? text.slice(0, -2) : text }));
  control.addEventListener('click', async () => {
    control.disabled = true;
    try { await action(); }
    catch (error) { message(errorText(error), true); }
    finally { control.disabled = disabled; }
  });
  return control;
}

function ask(heading, body, caption = 'Подтвердить', dangerous = false) {
  if (dialog.open) return Promise.resolve(false);
  return new Promise(resolve => {
    dialog.replaceChildren(title(heading), typeof body === 'string' ? p(body) : body,
      row(button('Отмена', () => dialog.close('no')),
        button(caption, () => dialog.close('yes'), dangerous ? 'danger' : 'primary')));
    dialog.returnValue = 'no';
    dialog.addEventListener('close', () => resolve(dialog.returnValue === 'yes'), { once: true });
    dialog.showModal();
    dialog.querySelector('button').focus();
  });
}

function form(action, ...children) {
  const formNode = el('form', { class: 'stack' }, children);
  formNode.addEventListener('submit', async event => {
    event.preventDefault();
    const submit = formNode.querySelector('button[type=submit]');
    submit.disabled = true;
    try { await action(); }
    catch (error) { message(errorText(error), true); }
    finally { submit.disabled = false; }
  });
  return formNode;
}
const submit = text => el('button', { type: 'submit', class: 'primary' },
  actionIcons[text] && icon(actionIcons[text]), el('span', { text }));

const serverNavigation = new Map(serverPages.map(id => [id, button(pages[id], () => go(id), '', false, sectionIcons[id])]));
const back = button('К серверам', () => go('servers'), 'back-button', false, 'arrow-left');
const billing = button(pages.billing, () => go('billing'), '', false, sectionIcons.billing);
const settings = button(pages.settings, () => go('settings'), '', false, sectionIcons.settings);
const website = button('Сайт exaroton ↗', () => open('https://exaroton.com/'));
const accountSummary = el('span', { class: 'muted account-summary' });
nav.append(back, ...serverNavigation.values());
topActions.append(accountSummary, billing, settings, website);

function navigation() {
  const showSidebar = connected && Boolean(server);
  sidebar.hidden = !showSidebar;
  layout.classList.toggle('with-sidebar', showSidebar);
  accountSummary.hidden = !account;
  accountSummary.textContent = account ? account.name + ' · ' + account.credits + ' кредитов' : '';
  billing.hidden = !connected;
  settings.hidden = !connected;
  for (const [id, control] of [...serverNavigation, ['billing', billing], ['settings', settings]]) {
    if (page === id) control.setAttribute('aria-current', 'page');
    else control.removeAttribute('aria-current');
  }
}

function go(next) {
  if (next === 'servers') {
    server = null;
    filePath = '';
  } else if (page !== next && next === 'files') {
    filePath = '';
  }
  const changed = page !== next || next === 'overview';
  page = next;
  render(true, changed);
  main.focus({ preventScroll: true });
  window.scrollTo(0, 0);
}

function refresh() { render(false); }

async function render(restartStream = true, animate = false) {
  const current = page;
  const s = server;
  navigation();
  live = null;
  if (restartStream) {
    desktop.stream(serverPages.includes(current) ? s?.id : null, current, s?.status === 1)
      .catch(error => message(errorText(error), true));
  }
  const frame = el('div', { class: animate ? 'page-enter' : '' }, el('h1', { text: current === 'overview' ? s.name : pages[current] }));
  if (serverPages.includes(current) && current !== 'overview') frame.append(p(s.address ?? s.name, 'muted'));
  view = frame;
  main.replaceChildren(frame);
  try { await screens[current](frame, s); }
  catch (error) {
    frame.append(card(p(errorText(error), 'error'), button('Повторить', refresh)));
  }
}

async function selectServer(entry) {
  server = entry;
  filePath = '';
  go('overview');
}

function updateServer(next) {
  if (!server || next?.id !== server.id) return;
  server = { ...server, ...next };
  live?.status?.(server);
}

function cleanLog(text) {
  return String(text ?? '').replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '').replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '');
}

desktop.onStream(({ id, event }) => {
  if (id !== server?.id) return;
  if (event.stream === 'status') updateServer(event.data);
  else live?.event?.(event);
});

setInterval(async () => {
  if (!connected || !server || !serverPages.includes(page) || polling) return;
  polling = true;
  try {
    updateServer(await api(serverRoute(server)));
  } catch { /* keep the last known status if a poll fails */ } finally { polling = false; }
}, 12000);

async function mutate(action) {
  if (mutation) throw new Error('Дождись завершения текущей операции');
  mutation = true;
  try { return await action(); }
  finally { mutation = false; }
}

async function settingsScreen(frame) {
  if (connected) {
    frame.append(card(title('Аккаунт exaroton'), p(account?.name ?? 'Подключён'), button('Отключить', async () => {
      if (mutation) throw new Error('Сначала дождись завершения операции на сервере');
      await desktop.disconnect();
      connected = false;
      account = server = null;
      go('settings');
    })));
  } else {
    const token = input('Токен API', '', { type: 'password', required: true, autocomplete: 'off' });
    frame.append(card(title('Подключить exaroton'), form(async () => {
      account = await desktop.connect(token.value.trim());
      token.value = '';
      connected = true;
      go('servers');
    }, label('Токен API exaroton', token),
    p('Токен сохраняется локально и удаляется при отключении аккаунта.', 'muted'),
    row(submit('Подключить'), button('Получить токен ↗', () => open('https://exaroton.com/account/'))))));
  }
  const appearance = getAppearance();
  const mode = select([['dark', 'Тёмная'], ['light', 'Светлая'], ['system', 'Как в системе']], appearance.mode);
  const accent = input('', appearance.accent, { type: 'color' });
  const background = input('', appearance.background || defaultBackground(), { type: 'color' });
  function change(values) { localStorage.setItem('appearance', JSON.stringify({ ...getAppearance(), ...values })); applyAppearance(); }
  mode.addEventListener('change', () => { change({ mode: mode.value }); if (!getAppearance().background) background.value = defaultBackground(); });
  accent.addEventListener('input', () => change({ accent: accent.value }));
  background.addEventListener('input', () => change({ background: background.value }));
  frame.append(card(title('Внешний вид'), row(label('Тема', mode), label('Акцент', accent), label('Фон', background)),
    el('hr'), button('Сбросить цвета', () => { change({ accent: defaultAccent, background: '' }); refresh(); })));
}

const defaultAccent = '#2d81ff';
const defaultBackground = () => document.documentElement.dataset.theme === 'light' ? '#f2f1ee' : '#121316';
const systemTheme = matchMedia('(prefers-color-scheme: light)');
function getAppearance() {
  try { return { mode: 'dark', accent: defaultAccent, ...JSON.parse(localStorage.getItem('appearance')) }; }
  catch { return { mode: 'dark', accent: defaultAccent }; }
}
function applyAppearance() {
  const { mode, accent, background } = getAppearance();
  const root = document.documentElement;
  root.dataset.theme = mode === 'system' ? (systemTheme.matches ? 'light' : 'dark') : mode;
  const color = /^#[0-9a-f]{6}$/i.test(accent) ? accent : defaultAccent;
  const [r, g, b] = color.slice(1).match(/../g).map(hex => {
    const channel = parseInt(hex, 16) / 255;
    return channel <= .04045 ? channel / 12.92 : ((channel + .055) / 1.055) ** 2.4;
  });
  root.style.setProperty('--accent', color);
  root.style.setProperty('--on-accent', .2126 * r + .7152 * g + .0722 * b > .179 ? '#111' : '#fff');
  if (/^#[0-9a-f]{6}$/i.test(background)) root.style.setProperty('--bg', background);
  else root.style.removeProperty('--bg');
}
systemTheme.addEventListener('change', applyAppearance);

function asArray(value, message) {
  if (!Array.isArray(value)) throw new Error(message);
  return value;
}

async function serversScreen(frame) {
  const results = asArray(await api('/servers/'), 'exaroton вернул некорректный список серверов');
  const create = button('Создать сервер', async () => {
    const name = input('Имя сервера');
    const type = select(['vanilla', 'fabric', 'forge', 'neoforge', 'paper', 'bedrock'].map(x => [x, x]));
    const region = select([['', 'Автоматически'], ['eu', 'Европа'], ['na', 'Северная Америка']]);
    const layout = el('div', { class: 'stack' }, label('Имя сервера', name), label('ПО', type), label('Регион', region));
    if (!await ask('Создать сервер', layout, 'Создать')) return;
    const newServer = await mutate(() => api('/servers/', 'POST', {
      ...(name.value.trim() ? { name: name.value.trim() } : {}),
      softwareType: type.value, ...(region.value ? { region: region.value } : {}),
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    }));
    if (frame === view) selectServer(newServer);
  }, 'primary');
  frame.append(el('div', { class: 'row bar' }, create, button('Обновить', refresh)));
  if (!results.length) frame.append(card(p('На аккаунте пока нет серверов.', 'muted')));
  for (const entry of results) {
    frame.append(card(el('div', { class: 'row spread' },
      el('div', { class: 'grow' }, title(entry.name), p(entry.address, 'muted'),
        p([entry.software?.name, entry.software?.version, statusText(entry), entry.shared && 'Общий доступ'].filter(Boolean).join(' · '))),
      button('Открыть', () => selectServer(entry), 'primary'))));
  }
}

function overviewScreen(frame, s) {
  const status = el('strong');
  const address = el('span');
  const serverSoftware = el('span');
  const players = el('span');
  const motd = el('span');
  const metrics = p('Статистика доступна после запуска.', 'muted');
  const values = new Map();
  const controls = row();
  let previousStatus;
  function update(next) {
    status.textContent = statusText(next);
    status.className = next.status === 1 ? 'success' : 'muted';
    address.textContent = next.address ?? '—';
    serverSoftware.textContent = [next.software?.name, next.software?.version].filter(Boolean).join(' ') || '—';
    players.textContent = (next.players?.count ?? 0) + ' / ' + (next.players?.max ?? '—');
    motd.textContent = next.motd ?? '—';
    if (previousStatus === next.status) return;
    previousStatus = next.status;
    if (next.status !== 1) {
      values.clear();
      metrics.textContent = 'Статистика доступна после запуска.';
    }
    const command = (caption, route, disabled, method, body, style) =>
      button(caption, async () => {
        await mutate(() => api(serverRoute(s, route), method, body));
        message('Команда отправлена');
        updateServer(await api(serverRoute(s)));
      }, style, disabled);
    controls.replaceChildren(command('Запустить', 'start/', !offline(next), 'GET', null, 'primary'),
      command('Остановить', 'stop/', next.status !== 1),
      command('Перезапустить', 'restart/', next.status !== 1),
      ...(s.shared ? [command('Запустить за свои кредиты', 'start/', !offline(next), 'POST', { useOwnCredits: true })] : []),
      command('Продлить на 5 минут', 'extend-time/', next.status !== 1, 'POST', { time: 300 }));
  }
  update(s);
  live = {
    status: update,
    event(event) {
      if (!event.data || event.type !== event.stream || server?.status !== 1) return;
      if (event.stream === 'tick') values.set('Тик', Number(event.data.averageTickTime).toFixed(1) + ' мс');
      if (event.stream === 'stats') values.set('Память', Number(event.data.memory?.percent).toFixed(1) + '%');
      if (event.stream === 'heap') values.set('Куча Java', Math.round(event.data.usage / 1048576) + ' МиБ');
      if (values.size) metrics.textContent = [...values].map(([name, value]) => name + ' · ' + value).join('   |   ');
    },
  };
  frame.append(card(el('div', { class: 'row spread bar' }, row(address, button('Копировать', () => desktop.copy(address.textContent))), status),
    controls), card(title('Сведения'),
    el('div', { class: 'stack' }, row('ПО', serverSoftware), row('Игроки', players), row('MOTD', motd)), metrics),
    card(title('На сайте exaroton'), row(
      button('Резервные копии ↗', () => open('https://exaroton.com/backups/')),
      button('Общий доступ ↗', () => open('https://exaroton.com/access/')))));
  if (!s.shared) {
    frame.append(card(title('Удаление сервера'), p('Сервер и его файлы будут удалены безвозвратно.', 'muted'),
      button('Удалить сервер', async () => {
        const current = await api(serverRoute(s));
        if (!offline(current)) throw new Error('Сначала останови сервер');
        const confirmation = input(s.name);
        if (!await ask('Удалить ' + s.name + '?', label('Введи имя сервера для подтверждения', confirmation), 'Удалить', true)) return;
        if (confirmation.value !== s.name) throw new Error('Имя сервера не совпадает');
        await mutate(() => api(serverRoute(s), 'DELETE'));
        if (server?.id === s.id) server = null;
        go('servers');
      }, 'danger')));
  }
}

function consoleScreen(frame, s) {
  const terminal = pre('');
  terminal.tabIndex = 0;
  terminal.setAttribute('aria-label', 'Вывод консоли');
  const command = input('Введите команду', '', { required: true, className: 'grow', 'aria-label': 'Команда' });
  const send = submit('Отправить');
  const status = p('', 'status-note');
  let lines = [];
  function update(next) {
    command.disabled = send.disabled = next.status !== 1;
    status.textContent = next.status === 1 ? 'Ожидание вывода сервера…' : 'Консоль доступна после запуска.';
  }
  update(s);
  live = { status(next) {
    if (command.disabled === (next.status === 1)) update(next);
  }, event(event) {
    if (event.type === 'retry') status.textContent = 'Соединение потеряно. Переподключение…';
    if (event.type === 'ready') lines = [];
    if (event.stream !== 'console') return;
    if (event.type === 'started') status.textContent = 'Прямое подключение';
    if (event.type !== 'line') return;
    const atBottom = terminal.scrollHeight - terminal.scrollTop - terminal.clientHeight < 24;
    lines.push(cleanLog(event.data).slice(0, 4000));
    if (lines.length > 1000) lines.shift();
    terminal.textContent = lines.join('\n');
    if (atBottom) terminal.scrollTop = terminal.scrollHeight;
  } };
  frame.append(card(status, terminal, form(async () => {
    const text = command.value.trim().replace(/^\//, '');
    if (!text) return;
    await api(serverRoute(s, 'command/'), 'POST', { command: text });
    command.value = '';
    command.focus();
  }, row(command, send))));
}

async function logsScreen(frame, s) {
  const logs = await api(serverRoute(s, 'logs/'));
  const content = cleanLog(logs?.content);
  frame.append(card(pre(content || 'Журнал пуст'), row(
    button('Обновить', refresh), button('Скопировать', () => desktop.copy(content)),
    button('Опубликовать на mclo.gs', async () => {
      if (!await ask('Опубликовать журнал?', 'Журнал станет доступен всем, у кого есть ссылка.', 'Опубликовать')) return;
      const result = await api(serverRoute(s, 'logs/share/'));
      await desktop.copy(result.url);
      message('Ссылка скопирована: ' + result.url);
    }))));
}

function configEditor(frame, s, path) {
  return async () => {
    const route = fileRoute(s, 'config', path);
    const options = asArray(await api(route), 'Не удалось прочитать настройки файла');
    const fields = new Map();
    const controls = options.map(option => {
      let control;
      const values = option.options;
      if (option.type === 'multiselect') {
        const selected = new Set((Array.isArray(option.value) ? option.value : []).map(String));
        control = el('select', { multiple: true },
          (Array.isArray(values) ? values : []).map(value =>
            el('option', { value: String(value), text: String(value), selected: selected.has(String(value)) })));
      } else if (Array.isArray(values) && values.length) {
        control = select(values.map(value => [String(value), String(value)]), String(option.value));
      } else if (typeof option.value === 'boolean') {
        control = el('input', { type: 'checkbox', checked: option.value });
      } else {
        control = input('', option.value ?? '', typeof option.value === 'number' ?
          { type: 'number', min: option.min ?? '', max: option.max ?? '', step: option.step ?? 'any' } : {});
      }
      fields.set(option.key, [option.value, control]);
      return label(option.label ?? option.key, control);
    });
    frame.replaceChildren(card(title(path), form(async () => {
      const changes = {};
      for (const [key, [previous, field]] of fields) {
        const value = field.type === 'checkbox' ? field.checked :
          field.multiple ? [...field.selectedOptions].map(item => item.value) :
          field.type === 'number' ? field.valueAsNumber : field.value;
        if (typeof value === 'number' && !Number.isFinite(value)) throw new Error('Введи значение для ' + key);
        const previousText = Array.isArray(previous) ? previous.map(String).join('\0') : String(previous);
        const nextText = Array.isArray(value) ? value.map(String).join('\0') : String(value);
        if (nextText !== previousText) Object.defineProperty(changes, key, { value, enumerable: true });
      }
      if (Object.keys(changes).length) await mutate(() => api(route, 'POST', changes));
      message('Настройки сохранены');
    }, controls, submit('Сохранить'))));
  };
}

async function optionsScreen(frame, s) {
  const results = await Promise.allSettled([
    api(serverRoute(s, 'options/ram/')), api(serverRoute(s, 'options/motd/')),
  ]);
  const fields = [['ram', 'Оперативная память, ГБ', 'ram'], ['motd', 'MOTD', 'motd']];
  for (const [index, [route, heading, key]] of fields.entries()) {
    const result = results[index];
    if (result.status === 'rejected') {
      frame.append(card(title(heading), p(errorText(result.reason), 'error')));
      continue;
    }
    const field = input('', result.value?.[key] ?? result.value ?? '', key === 'ram' ?
      { type: 'number', min: 2, max: 16, required: true, step: 'any' } : {});
    frame.append(card(form(async () => {
      await mutate(() => api(serverRoute(s, 'options/' + route + '/'), 'POST',
        { [key]: key === 'ram' ? field.valueAsNumber : field.value }));
      message('Сохранено');
    }, label(heading, field), submit('Сохранить'))));
  }
  const config = el('div');
  frame.append(card(button('Открыть server.properties', configEditor(config, s, 'server.properties'))), config);
}

async function softwareScreen(frame, s) {
  const filter = input('Поиск по названию, типу и версии', '', { className: 'grow', 'aria-label': 'Фильтр серверного ПО' });
  const items = asArray(await api('/software'), 'exaroton вернул некорректный список ПО');
  const results = el('div');
  let limit = 40;
  function show() {
    const query = filter.value.trim().toLowerCase();
    const filtered = items.filter(item => [item.name, item.type, item.version, item.launcher].join(' ').toLowerCase().includes(query));
    results.replaceChildren(...filtered.slice(0, limit).map(item => el('div', { class: 'row spread entry' },
      el('span', { class: 'grow', text: [item.name, item.version, item.launcher].filter(Boolean).join(' · ') }),
      button(item.id === s.software?.id ? 'Установлено' : 'Установить', async () => {
        if (!offline(await api(serverRoute(s)))) throw new Error('Сначала останови сервер');
        const route = serverRoute(s, 'software/' + enc(item.id) + '/');
        const details = await api(route);
        const reinstall = details.reinstall === true || details.requiresReinstall === true;
        const warning = reinstall
          ? 'Переустановка удалит все файлы сервера, включая миры. Продолжить?'
          : 'Установить ' + item.name + ' ' + item.version + '?';
        if (!await ask('Установка ПО', warning, 'Установить', reinstall)) return;
        await mutate(() => api(route, 'POST', { reinstall }));
        updateServer(await api(serverRoute(s)));
        message('Запрос установки отправлен');
        if (frame === view) refresh();
      }, '', item.id === s.software?.id))),
      ...(filtered.length > limit ? [button('Показать ещё', () => { limit += 40; show(); })] : []));
    if (!filtered.length) results.append(p('Ничего не найдено', 'muted'));
  }
  filter.addEventListener('input', () => { limit = 40; show(); });
  frame.append(card(el('div', { class: 'row bar' }, filter), results));
  show();
}

async function playersScreen(frame, s) {
  const lists = asArray(await api(serverRoute(s, 'playerlists/')), 'Не удалось прочитать списки игроков');
  const listSelect = select(lists.map(item => [key(item), item.label ?? key(item)]));
  const content = el('div');
  if (!lists.length) return frame.append(card(p('На этом сервере нет доступных списков.')));
  let generation = 0;
  async function load() {
    const request = ++generation;
    const route = serverRoute(s, 'playerlists/' + enc(listSelect.value) + '/');
    content.replaceChildren(p('Загрузка…', 'muted'));
    try {
      const items = asArray(await api(route), 'Не удалось прочитать записи списка');
      if (request !== generation) return;
      const player = input('Имя игрока или запись', '', { required: true, 'aria-label': 'Новая запись' });
      content.replaceChildren(form(async () => {
        if (!player.value.trim()) return;
        await mutate(() => api(route, 'PUT', { entries: [player.value.trim()] }));
        await load();
      }, row(player, submit('Добавить'))), ...items.map(item =>
        el('div', { class: 'row spread entry' }, el('span', { class: 'grow', text: key(item) }),
          button('Убрать', async () => {
            await mutate(() => api(route, 'DELETE', { entries: [key(item)] }));
            await load();
          }))));
      if (!items.length) content.append(p('Список пуст.', 'muted'));
    } catch (error) {
      if (request === generation) content.replaceChildren(p(errorText(error), 'error'), button('Повторить', load));
    }
  }
  listSelect.addEventListener('change', load);
  const online = p('');
  function update(next) {
    online.textContent = (next.players?.list ?? []).join(', ') || 'Нет данных об игроках';
  }
  update(s);
  if (frame === view) live = { status: update };
  frame.append(card(title('Сейчас на сервере'), online), card(label('Список игроков', listSelect), el('hr'), content));
  await load();
}

async function filesScreen(frame, s) {
  const path = filePath;
  const info = await api(fileRoute(s, 'info', path));
  const editor = el('div');
  const route = fileRoute(s, 'data', path);
  function browse(next) { filePath = next; refresh(); }
  const actions = row();
  if (path) actions.append(button('На уровень вверх', () => browse(path.split('/').slice(0, -1).join('/'))));
  actions.append(button('Обновить', refresh), button('Загрузить файл', async () => {
    if (await mutate(() => desktop.upload(route)) && frame === view) refresh();
  }), button('Новая папка', async () => {
    const field = input('Имя папки');
    if (!await ask('Новая папка', label('Имя', field), 'Создать')) return;
    const name = field.value.trim();
    if (!name || /[\\/\x00-\x1f]/.test(name) || ['.', '..'].includes(name)) throw new Error('Неверное имя папки');
    await mutate(() => api(route + enc(name) + '/', 'PUT', null, 'directory'));
    if (frame === view) refresh();
  }));
  const listing = card(title('/' + path), actions);
  const entries = [...asArray(info.children ?? [], 'Не удалось прочитать каталог')].sort((a, b) =>
    Number(b.isDirectory) - Number(a.isDirectory) || String(a.name ?? '').localeCompare(String(b.name ?? '')));
  for (const item of entries) {
    const itemPath = path ? path + '/' + item.name : item.name;
    const destination = fileRoute(s, 'data', itemPath);
    const buttons = [];
    if (item.isDirectory) buttons.push(button('Открыть', () => browse(itemPath)));
    if (item.isConfigFile) buttons.push(button('Настроить', configEditor(editor, s, itemPath)));
    if (item.isTextFile && item.isReadable) buttons.push(button(item.isWritable ? 'Править' : 'Читать', async () => {
      const text = await api(destination, 'GET', null, 'text_read');
      const field = el('textarea', { value: text, readOnly: !item.isWritable, 'aria-label': item.name });
      const contents = item.isWritable ? form(async () => {
        await mutate(() => api(destination, 'PUT', field.value, 'text_write'));
        message('Файл сохранён');
      }, field, submit('Сохранить')) : field;
      editor.replaceChildren(card(title(itemPath), contents));
      editor.scrollIntoView({ block: 'nearest' });
    }));
    if (!item.isDirectory && item.isReadable) buttons.push(button('Скачать', () => desktop.download(destination, item.name)));
    if (item.isWritable) buttons.push(button('Удалить', async () => {
      if (!await ask('Удалить /' + itemPath + '?', item.isDirectory ? 'Папка и её содержимое будут удалены.' : 'Файл будет удалён.', 'Удалить', true)) return;
      await mutate(() => api(destination, 'DELETE'));
      if (frame === view) refresh();
    }, 'danger'));
    listing.append(el('div', { class: 'row entry' }, el('span', {
      class: 'grow', text: item.name + (item.isDirectory ? '/' : ''),
    }), buttons));
  }
  if (!entries.length) listing.append(p('Папка пуста.', 'muted'));
  frame.append(listing, editor);
}

async function modsScreen(frame, s) {
  const target = ModCatalog.target(s.software);
  if (!target) {
    frame.append(card(p('Каталог поддерживает Fabric, Forge, NeoForge, Quilt, Paper, Purpur и Spigot.'),
      button('Выбрать ПО сервера', () => go('software'))));
    return;
  }
  const search = input('Название мода или плагина', '', { className: 'grow', 'aria-label': 'Поиск Modrinth' });
  const results = el('div');
  const installed = el('div');
  frame.append(card(p(s.software.name + ' · Minecraft ' + target.game + ' · /' + target.directory, 'muted'),
    form(() => find(0), row(search, submit('Найти'))), results),
  card(title('Файлы в /' + target.directory), installed, row(button('Обновить список', listInstalled),
    button('Открыть папку', () => {
      page = 'files';
      filePath = target.directory;
      render(true, true);
      main.focus({ preventScroll: true });
      window.scrollTo(0, 0);
    }))));
  let request = 0;
  async function listInstalled() {
    installed.replaceChildren(p('Загрузка…', 'muted'));
    try {
      const info = await api(fileRoute(s, 'info', target.directory));
      const names = asArray(info.children ?? [], 'Не удалось прочитать каталог')
        .filter(item => !item.isDirectory && /\.jar$/i.test(item.name)).map(item => item.name);
      installed.replaceChildren(names.length ? el('ul', {}, names.map(name => el('li', { text: name }))) : p('JAR-файлов нет.', 'muted'));
    } catch (error) {
      installed.replaceChildren(p(errorText(error), 'error'));
    }
  }
  async function install(hit) {
    const choices = await ModCatalog.versions(desktop.modrinth, hit.project_id, target);
    if (!choices.length) throw new Error('Совместимых версий с JAR нет');
    const preferred = choices.find(version => version.version_type === 'release') ?? choices[0];
    const selection = select(choices.map(version => [version.id, version.version_number + ' · ' + version.version_type]), preferred.id);
    if (!await ask(hit.title, label('Версия', selection), 'Проверить зависимости')) return;
    const version = choices.find(item => item.id === selection.value);
    const plan = await ModCatalog.plan(desktop.modrinth, version, target);
    if (frame !== view) return;
    const review = el('div', {}, p('Файлы будут загружены в /' + target.directory + ' на ' + s.name + '.'),
      el('ul', {}, plan.map(({ title, file }) => el('li', { text: title + ' · ' + file.filename }))));
    if (!await ask('Установить из Modrinth?', review, 'Установить')) return;
    await mutate(async () => {
      const current = await api(serverRoute(s));
      if (!offline(current)) throw new Error('Сначала останови сервер');
      if (current.software?.id !== s.software?.id || current.software?.version !== s.software?.version) {
        throw new Error('ПО сервера изменилось. Обнови страницу.');
      }
      const done = [];
      try {
        for (const { file } of plan) {
          message('Установка ' + file.filename);
          await desktop.install(s.id, target.directory, file);
          done.push(file.filename);
        }
      } catch (error) {
        if (done.length) throw new Error('Обработано: ' + done.join(', ') + '. ' + errorText(error), { cause: error });
        throw error;
      } finally { await listInstalled(); }
    });
    message('Установка завершена');
  }
  async function find(offset, query = search.value.trim()) {
    const sequence = ++request;
    results.replaceChildren(p('Поиск…', 'muted'));
    try {
      const data = await desktop.modrinth(ModCatalog.searchPath(query, target, offset));
      if (request !== sequence) return;
      const hits = asArray(data?.hits, 'Modrinth вернул некорректный результат поиска');
      results.replaceChildren(...hits.map(hit => el('div', { class: 'entry' },
        el('div', { class: 'row spread' }, el('strong', { text: hit.title, class: 'grow' }),
          button('Страница ↗', () => open('https://modrinth.com/' + enc(hit.project_type) + '/' + enc(hit.slug))),
          button('Выбрать версию', () => install(hit), 'primary')),
        p(hit.description, 'muted'))));
      if (!data.hits.length) results.append(p('Ничего не найдено.', 'muted'));
      results.append(row(
        button('Назад', () => find(offset - 12, query), '', offset === 0),
        button('Дальше', () => find(offset + 12, query), '', offset + 12 >= (data.total_hits ?? 0))));
    } catch (error) {
      if (request === sequence) results.replaceChildren(p(errorText(error), 'error'));
    }
  }
  await Promise.all([find(0), listInstalled()]);
}

async function billingScreen(frame) {
  const result = await api('/account/');
  if (frame === view) {
    account = result;
    navigation();
  }
  frame.append(card(title(result.name), p(result.credits + ' кредитов · лимит серверов ' + result.maxServers),
    row(button('Обновить', refresh), button('Платежи на exaroton ↗', () => open('https://exaroton.com/credits/')))));
  const pools = asArray(await api('/billing/pools/'), 'Не удалось прочитать общие пулы');
  const listing = card(title('Общие пулы'));
  if (!pools.length) listing.append(p('Нет общих пулов.', 'muted'));
  for (const pool of pools) {
    const details = el('div');
    const route = '/billing/pools/' + enc(pool.id);
    listing.append(el('div', { class: 'entry' }, el('div', { class: 'row spread' },
      el('span', { class: 'grow', text: pool.name + ' · ' + pool.credits + ' кредитов' }),
      button('Подробнее', async () => {
        const [info, members, servers] = await Promise.all([
          api(route), api(route + '/members/'), api(route + '/servers/'),
        ]);
        details.replaceChildren(p('Твоя доля в кредитах: ' + (info.ownCredits ?? '—')),
          p('Участники: ' + members.map(key).join(', ')), p('Серверы: ' + servers.map(key).join(', ')));
      })), details));
  }
  frame.append(listing);
}

const screens = {
  settings: settingsScreen, servers: serversScreen, overview: overviewScreen, console: consoleScreen,
  logs: logsScreen, options: optionsScreen, software: softwareScreen, players: playersScreen,
  files: filesScreen, mods: modsScreen, billing: billingScreen,
};

async function start() {
  applyAppearance();
  if (!desktop) {
    main.replaceChildren(p('Не удалось загрузить модуль приложения.', 'error'));
    return;
  }
  try {
    connected = (await desktop.auth()).connected;
    if (connected) account = await api('/account/');
  } catch (error) { message(errorText(error), true); }
  go(connected && account ? 'servers' : 'settings');
}
start();

})();
