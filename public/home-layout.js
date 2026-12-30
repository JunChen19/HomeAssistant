'use strict';
globalThis.NestHome = (() => {
  let catsPaused = false;
  const icons = globalThis.homeIcons;
  const icon = (name, size = 0) =>
    '<svg ' +
    (size ? 'class="icon-' + size + '"' : '') +
    ' viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    (name === 'vacuum'
      ? '<ellipse cx="12" cy="12" rx="9.5" ry="7.5"/><path d="M2.5 11v3a9.5 7 0 0 0 19 0v-3M9 17h6"/><ellipse cx="12" cy="9" rx="2.8" ry="1.8"/>'
      : (icons[name] || icons.Box)
          .map(
            ([tag, attr]) =>
              '<' +
              tag +
              ' ' +
              Object.entries(attr)
                .map(([k, v]) => k + '="' + v + '"')
                .join(' ') +
              ' />',
          )
          .join('')) +
    '</svg>';
  const btn = (fn, sym, label, cls = '', show = false) =>
    '<button data-fn="' +
    fn +
    '" title="' +
    esc(label) +
    '" aria-label="' +
    esc(label) +
    '" class="' +
    cls +
    '">' +
    (sym ? icon(sym) : '') +
    (show ? '<span>' + esc(label) + '</span>' : '') +
    '</button>';
  // Share the same icons, labels and pressed state inside and outside the shadow root.
  function themeSwitch(container, update) {
    container.innerHTML = btn('day', 'Sun', '日间') + btn('night', 'Moon', '夜间');
    const buttons = [...container.querySelectorAll('button')];
    for (const button of buttons) {
      button.value = button.dataset.fn;
      if (!update) button.removeAttribute('data-fn');
      button.addEventListener('click', event => {
        event.stopPropagation();
        NestTheme.set(button.value);
      });
    }
    return NestTheme.subscribe(mode => {
      for (const button of buttons) {
        const selected = mode === button.value;
        button.classList.toggle('active', selected);
        button.setAttribute('aria-pressed', String(selected));
      }
      update?.(mode);
    });
  }

  const seg = (html) => '<div class="seg">' + html + '</div>';
  const status = (d) => (d.flag === 'on' ? 'run' : d.flag === 'warn' ? 'warn' : '');

  function rows(snapshot, stale) {
    const rows = [];
    for (const raw of snapshot.devices) {
      const rules = snapshot.rules.filter((r) => r.device === raw.id);
      const active = rules.filter((r) => r.active);
      const info = homeStatus(raw, rules);
      if (!info.placeable && !active.length) continue;
      const summary = stale ? '状态暂不可确认' : info.summary;
      const labels = active
        .map((r) => r.label + (stale || !r.available ? '（待确认恢复）' : ''))
        .filter((s) => !summary.includes(s));
      const alert = active.length || (!stale && deviceSummary(raw, rules).attention);
      const working = !stale && info.working;
      const flag = alert ? 'warn' : working ? 'on' : stale || !info.online ? 'off' : 'idle';
      const extra = stale ? '' : info.detail;
      const animate =
        raw.petkit?.kind === 'fountain' ? raw.petkit.pump === true : working && raw.roborock?.activity !== 'paused';
      rows.push({
        ...info,
        flag,
        working: animate,
        online: !stale && info.online,
        offline: !stale && info.offline,
        id: 'd' + raw.id,
        device: raw.id,
        name: raw.name,
        area: raw.area,
        raw,
        state: summary,
        extra: [...new Set([...labels, extra])].filter(Boolean).join(' · '),
      });
    }
    return rows;
  }

  function mount(host, snapshot, stale, actions) {
    const shadow = host.attachShadow({ mode: 'open' });
    const $ = (q) => shadow.querySelector(q),
      $$ = (q) => [...shadow.querySelectorAll(q)];
    shadow.innerHTML = `<link rel="stylesheet" href="home-layout.css"><div class="home-root">
<header>
 <div class="brand"><img src="assets/mark.svg" width="42" height="42" alt=""><div><b>栖家</b><small>NEST HUB</small></div></div>
 <nav id="nav" part="navigation" aria-label="主导航"></nav>
 <div class="head-tools"><span class="sample"></span><div class="seg theme" role="group" aria-label="界面模式"></div><button class="mic" data-fn="voice" aria-label="语音助手"><i data-i="Mic"></i></button></div>
</header>
<main>
 <section class="view">
  <div class="info">
   <div class="headline"><div><h1>我的家</h1><div id="stat"></div></div><div class="commands"></div></div>
   <div class="zones"></div>
  </div>
  <div id="canvas" tabindex="0" role="application" aria-label="全屋模型。单指左右拖动或按左右方向键旋转，双指拖动或按住 Shift 拖动平移，滚轮或双指缩放，双击放大。"><div id="points"></div></div>
  <div class="toolbar"></div>
 </section>
 <aside></aside>
</main>
<div class="toast" role="status" hidden></div>
<dialog id="dialog"></dialog>
</div>`;
    // Shadow stylesheets do not block paint, even if the document preloads them.
    const sheet = $('link');
    sheet.addEventListener('load', () => { host.hidden = false; }, { once: true });
    sheet.addEventListener('error', actions.styleError, { once: true });
    const root = $('.home-root');
    const { makeScene, restYaw, restTilt, demoPlan } = NestScene;
    const plan = snapshot.layout.plan || demoPlan(),
      zones = plan.zones;
    const region = (x, z) => NestPlan.region(plan, x, z),
      inside = (x, z) => NestPlan.inside(plan, x, z);
    const all = rows(snapshot, stale);
    const devices = all.filter((d) => d.placeable);
    const signature = JSON.stringify(devices.map((d) => [d.id, d.kind]).sort());
    const initial = NestPlan.presets(plan, devices);
    const warned = () => all.filter((d) => d.flag === 'warn');
    const active = () => devices.filter((d) => d.flag === 'on');
    let zoomLabel,
      editingRevision,
      saving = false,
      disposed = false,
      fallback = false,
      expanded = false;
    const room = (d) => zones[region(d.x, d.z)][0];
    const get = (id) => devices.find((d) => d.id === id);
    const stage = $('#canvas'),
      points = $('#points'),
      dialog = $('dialog');
    const small = () => innerWidth <= 760 && innerHeight > 500;
    const nameIcon = {
      vacuum: 'vacuum',
      dock: 'House',
      litter: 'PawPrint',
      washer: 'WashingMachine',
      dryer: 'Droplets',
      fan: 'Fan',
      feeder: 'PawPrint',
      fountain: 'Droplets',
      tv: 'Monitor',
      ac: 'AirVent',
      doorbell: 'Bell',
      camera: 'Cctv',
      speaker: 'Speaker',
      heater1: 'Heater',
      heater2: 'Heater',
      heater3: 'Heater',
      plug: 'Plug',
    };
    let zone = 0,
      mode = 'status',
      editing = false,
      selected = '',
      current = '',
      lastMode,
      initialView,
      full = false,
      top = false,
      undo = [],
      before,
      toastTimer,
      view,
      hovered = '';
    function positions() {
      return Object.fromEntries(devices.map(({ id, x, y, z, yaw }) => [id, { x, y, z, yaw }]));
    }
    function restore(obj) {
      for (const d of devices) {
        const pos = obj?.[d.id];
        if (pos && [pos.x, pos.z, pos.y, pos.yaw].every(Number.isFinite) && inside(pos.x, pos.z)) {
          Object.assign(d, { x: pos.x, y: pos.y, z: pos.z, yaw: pos.yaw });
          view?.locate(d.id, d);
        }
      }
    }

    function savedPositions(layout) {
      const saved = { ...initial };
      for (const p of layout.positions) if (NestPlan.position(plan, p)) saved['d' + p.device] = p;
      return saved;
    }
    restore(savedPositions(snapshot.layout));
    const photo = (d) => '<span class="photo"><img alt="" src="assets/' + deviceThumbnail(d.raw) + '"></span>';
    $$('[data-i]').forEach((i) => (i.innerHTML = icon(i.dataset.i)));
    function toast(msg) {
      const t = $('.toast');
      t.hidden = false;
      t.textContent = msg;
      clearTimeout(toastTimer);
      toastTimer = setTimeout(() => (t.hidden = true), 2300);
    }
    function row(d, list = false, fn = 'detail') {
      const name = esc(d.name);
      return (
        '<button class="row ' +
        (editing && selected === d.id ? 'chosen' : '') +
        '" data-fn="' +
        fn +
        ':' +
        d.id +
        '">' +
        photo(d) +
        '<span class="row-text"><span class="name">' +
        name +
        '</span><span class="state ' +
        status(d) +
        '">' +
        esc(list ? room(d) + ' · ' + d.state : d.state) +
        '</span>' +
        (d.extra && !editing ? '<span class="more">' + esc(d.extra) + '</span>' : '') +
        '</span><i class="go">' +
        icon(editing ? 'Move' : 'ChevronRight', 16) +
        '</i></button>'
      );
    }
    function records() {
      return (
        snapshot.events
          .slice(0, 3)
          .map((e) => {
            const alarm = ['alarm', 'offline', 'reminder'].includes(e.kind);
            const date = new Date(e.time);
            const time = date.toLocaleTimeString('zh-CN', { hour12: false, hour: '2-digit', minute: '2-digit' });
            const day =
              date.toDateString() === new Date().toDateString()
                ? ''
                : date.getMonth() + 1 + '/' + date.getDate() + ' ';
            return (
              '<div class="trail"><i class="' +
              (alarm ? 'warn' : '') +
              '">' +
              icon(alarm ? 'TriangleAlert' : 'CircleCheck') +
              '</i><div><b>' +
              esc(e.title) +
              '</b><p>' +
              esc(e.message) +
              '</p></div><time>' +
              day +
              time +
              '</time></div>'
            );
          })
          .join('') || '<p class="hint">暂无记录</p>'
      );
    }
    function heading(title, btnText, fn) {
      return (
        '<div class="heading"><h2>' +
        esc(title) +
        '</h2><button class="link" data-fn="' +
        fn +
        '">' +
        btnText +
        icon('ChevronRight') +
        '</button></div>'
      );
    }
    function group(list, label, cls, symbol) {
      if (!list.length) return '';
      return (
        '<div class="section-title ' +
        cls +
        '"><i>' +
        icon(symbol) +
        label +
        '</i><span class="count">' +
        list.length +
        '</span></div>' +
        list.map((d) => row(d)).join('')
      );
    }
    function renderAside() {
      const pane = $('aside');
      if (editing) {
        pane.innerHTML =
          '<section class="list">' +
          heading('设备摆放', '恢复预设', 'default') +
          '<p class="hint">拖动图标，或选中设备后点按地板。保存后同一家庭账号共用。</p>' +
          editInfo() +
          '<div class="scroll">' +
          devices.map((d) => row(d, true, 'choose')).join('') +
          '</div></section>';
        return;
      }
      let title = '设备状态',
        body = '';
      if (zone) {
        const local = devices
          .filter((d) => region(d.x, d.z) === zone)
          .sort((a, b) => Number(b.flag === 'warn') - Number(a.flag === 'warn'));
        title = zones[zone][0] + ' · ' + local.length + ' 台';
        body = local.map((d) => row(d)).join('') || '<p class="hint">还没有摆放设备</p>';
      } else {
        const trouble = warned(),
          running = active();
        body = [group(trouble, '需要关注', 'warn', 'TriangleAlert'), group(running, '正在工作', 'run', 'Activity')]
          .filter(Boolean)
          .join('<div class="sep"></div>');
        if (!body)
          body =
            '<p class="hint">' + (stale ? '暂时无法确认设备异常和运行状态。' : '暂无待处理事项和运行任务') + '</p>';
        const others = devices
          .filter((d) => d.flag === 'idle' || d.flag === 'off')
          .sort((a, b) => Number(b.online) - Number(a.online));
        if (others.length && !stale) {
          body +=
            '<div class="sep"></div>' +
            group(expanded ? others : others.slice(0, 3), '其他设备', 'readings', 'LayoutGrid');
          if (others.length > 3)
            body += btn(
              'expandReadings',
              '',
              expanded ? '收起' : '展开其余 ' + (others.length - 3) + ' 台',
              'link expand',
              true,
            );
        }
      }
      pane.innerHTML =
        '<section class="summary">' +
        heading(title, '全部设备', 'list') +
        body +
        '</section>' +
        '<section class="record">' +
        heading(zone ? '全屋动态' : '最近动态', '全部记录', 'history') +
        records() +
        '</section>';
    }
    function editInfo() {
      let d = get(selected);
      return (
        '<div class="editline">' +
        (d
          ? '<div class="picked"><span>' +
            esc(d.name) +
            '</span><small>' +
            esc(room(d)) +
            '</small></div>' +
            btn('rotate', 'RotateCw', '旋转设备 45°', 'square') +
            btn('height', 'FlipVertical2', '调整设备高度', 'square')
          : '<span class="hint">选择要移动的设备</span>') +
        '</div>'
      );
    }
    function updateEditInfo() {
      if (!editing) return;
      $$('.editline').forEach((e) => (e.outerHTML = editInfo()));
      $$('.list .row').forEach((el) => {
        const d = get(el.dataset.fn.split(':')[1]);
        el.classList.toggle('chosen', d.id === selected);
        el.querySelector('.state').textContent = room(d) + ' · ' + d.state;
      });
      $$('[data-fn=undo]').forEach((b) => (b.disabled = undo.length === 0));
    }
    let catButton = false;
    function catMotion(action) {
      if (editing) return 'editing';
      const state = view.catMotion?.() || 'unavailable';
      if ((action === 'pause' || action === 'resume') && (state === 'paused' || state === 'running')) {
        catsPaused = action === 'pause';
        view.setMode({ catsPaused });
        const button = $('[data-fn=cats]');
        if (button) {
          button.title = catsPaused ? '继续猫咪动画' : '暂停猫咪动画';
          button.setAttribute('aria-label', button.title);
          button.innerHTML = icon(catsPaused ? 'Play' : 'Pause');
        }
        return view.catMotion();
      }
      return state;
    }
    function renderChrome() {
      if (!editing) renderAside();
      root.classList.toggle('edit', editing);
      host.classList.toggle('editing', editing);
      root.classList.toggle('full', full);
      $('#nav').innerHTML =
        btn('home', 'House', '总览', 'active', 1) +
        btn('list', 'LayoutGrid', '设备', '', 1) +
        btn('voice', 'Mic', '语音助手', 'mic') +
        btn('history', 'History', '记录', '', 1) +
        btn('settings', 'Settings2', '设置', '', 1);
      $('h1').textContent = editing ? '编辑布局' : '我的家';
      renderStats();
      $('.commands').innerHTML = editing
        ? btn('cancel', '', '取消', 'bare', 1) + btn('save', 'Check', '保存', 'solid', 1)
        : btn('edit', 'PenLine', '编辑布局', 'bare', 1) +
          btn('full', full ? 'Minimize2' : 'Maximize2', full ? '退出全屏' : '展开全屋', 'square');
      $('.zones').innerHTML = zones
        .map(([n], i) => btn('zone:' + i, i === 0 ? 'House' : '', n, i === zone ? 'active' : '', 1))
        .join('');
      const tab = $('.zones button.active');
      if (tab)
        tab.parentNode.scrollLeft = Math.max(
          0,
          tab.offsetLeft - tab.parentNode.offsetLeft - tab.parentNode.clientWidth / 2 + tab.offsetWidth / 2,
        );
      catButton = ['paused', 'running'].includes(catMotion());
      $('.toolbar').innerHTML =
        '<div class="stripe">' +
        seg(
          btn('iso', 'Box', '立体', top ? '' : 'active', 1) + btn('plan', 'Map', '俯视', top ? 'active' : '', 1),
        ) +
        (editing
          ? btn('undo', 'Undo2', '撤销上次摆放', 'square') + btn('list', 'LayoutGrid', '选择设备', 'square choose')
          : btn(
              'marks',
              mode === 'none' ? 'MapPinOff' : 'MapPin',
              mode === 'all' ? '隐藏全部标记' : mode === 'none' ? '显示动态标记' : '显示全部设备',
              'square ' + (mode === 'all' ? 'active' : ''),
            )) +
        (catButton
          ? btn('cats', catsPaused ? 'Play' : 'Pause', catsPaused ? '继续猫咪动画' : '暂停猫咪动画', 'square')
          : '') +
        '</div><div class="stripe">' +
        seg(btn('minus', 'Minus', '缩小') + '<span class="scale">100%</span>' + btn('plus', 'Plus', '放大')) +
        btn('reset', 'LocateFixed', '回到全屋', 'square') +
        '</div>' +
        (editing ? editInfo() : '');
      zoomLabel = $('.scale');
      if (fallback) {
        for (const button of $$('[data-fn=iso],[data-fn=marks]')) button.disabled = true;
      }
      if (editing) updateEditInfo();
      view?.redraw();
    }
    function marks() {
      points.innerHTML = devices
        .map(
          (d) =>
            '<button class="pin ' +
            status(d) +
            '" data-id="' +
            d.id +
            '" aria-label="' +
            esc(d.name) +
            '，' +
            esc(d.state) +
            '"><b class="spot">' +
            icon(nameIcon[d.kind] || 'Box') +
            '</b><span class="pointer"><i></i><span class="chip">' +
            icon(nameIcon[d.kind] || 'Box') +
            '<span></span></span></span></button>',
        )
        .join('');
      for (const d of devices) {
        d.el = points.querySelector('[data-id="' + d.id + '"]');
        d.label = d.el.querySelector('.chip span');
      }
    }
    function drawPins(centers, p, scale, motion) {
      if (!editing && catButton !== (motion === 'running' || motion === 'paused')) renderChrome();
      const width = stage.clientWidth,
        height = stage.clientHeight;
      const compact = width < 620,
        tiny = height < 285;

      const zoomed = p.zoom > 1.48 || !!zone;
      const prominent = new Set(
        [...warned().filter((d) => d.placeable), ...active()].slice(0, compact ? 3 : 4).map((d) => d.id),
      );
      const used = [];
      const percent = Math.round(100 * p.zoom) + '%';
      if (zoomLabel.textContent !== percent) zoomLabel.textContent = percent;
      for (let d of devices) {
        const [x, y] = centers[d.id],
          hot = !!status(d),
          sel = selected === d.id,
          over = hovered === d.id;
        const highlight =
          (hot && mode === 'status' && !zoomed && !editing && !fallback && prominent.has(d.id)) || over;
        const show =
          highlight ||
          editing ||
          fallback ||
          mode === 'all' ||
          (mode === 'status' && (hot || zoomed || ['tv', 'fan'].includes(d.kind)));
        const el = d.el;
        el.hidden =
          (!sel && zone > 0 && region(d.x, d.z) !== zone) ||
          !show ||
          x < 3 ||
          x > width - 3 ||
          y < 4 ||
          y > height - 4;
        if (el.hidden) continue;
        let style =
          'pin ' +
          status(d) +
          (highlight ? ' label' : editing || fallback || mode === 'all' || zoomed ? ' icon' : ' dotpin') +
          (sel ? ' selected' : '') +
          (d.flag === 'off' ? ' off' : '');
        if (highlight) {
          const label = over || zoomed || !hot ? d.name + ' · ' + d.state : pinLabel(d, compact);
          if (d.label.textContent !== label) d.label.textContent = label;
          const half = Math.min(
            compact ? width * 0.23 : 105,
            (compact ? 20 : 28) +
              Array.from(label).reduce((w, c) => w + (c.charCodeAt(0) > 127 ? 1 : 0.6), 0) * (compact ? 5.5 : 6.5),
          );
          const h = tiny ? 22 : compact ? 26 : 44;
          const boxHeight = compact ? 27 : 36;
          const prefersLeft = x < width * 0.44;
          const choices = [
            [0, h],
            [prefersLeft ? -half : half, h + 8],
            [prefersLeft ? half : -half, h + 8],
            [-(half + 18), -10],
            [half + 18, -10],
            [0, -h - boxHeight],
            [0, h + boxHeight + 12],
          ];
          let dx = 0,
            dy = h;
          const fits = choices.some(([u, v]) => {
            dx = Math.max(half + 4 - x, Math.min(width - x - half - 4, u));
            dy = v;
            const rect = { l: x + dx - half, r: x + dx + half, t: y - dy - boxHeight, b: y - dy };
            if (rect.t < height * 0.045 || rect.b > height * 0.955) return false;
            if (used.some((r) => r.l < rect.r + 6 && r.r > rect.l - 6 && r.t < rect.b + 5 && r.b > rect.t - 5))
              return false;
            if (
              devices.some((o) => {
                if (!prominent.has(o.id) || o === d) return false;
                const [a, b] = centers[o.id];
                return a > rect.l - 10 && a < rect.r + 10 && b > rect.t - 10 && b < rect.b + 10;
              })
            )
              return false;
            used.push(rect);
            return true;
          });
          if (!fits) style = style.replace(' label', ' dotpin');
          el.style.setProperty('--dx', dx + 'px');
          el.style.setProperty('--dy', dy + 'px');
          el.style.setProperty('--len', Math.hypot(dx, dy) + 'px');
          el.style.setProperty('--angle', Math.atan2(-dy, dx) + 'rad');
        }
        if (el.className !== style.trim()) el.className = style.trim();
        el.style.left = x.toFixed(2) + 'px';
        el.style.top = y.toFixed(2) + 'px';
      }
    }
    function renderStats() {
      const online = devices.filter((d) => d.online).length,
        offline = devices.filter((d) => d.offline).length;
      const unknown = devices.length - online - offline;
      const last = snapshot.bridge?.last_ok;
      const time = last
        ? new Date(last).toLocaleTimeString('zh-CN', { hour12: false, hour: '2-digit', minute: '2-digit' })
        : '';
      $('.sample').textContent = stale
        ? '同步异常'
        : !snapshot.layout.plan
          ? '示意户型'
          : time
            ? time + ' 更新'
            : '';
      $('#stat').innerHTML = editing
        ? '拖动设备，或选中后点按地板'
        : stale
          ? '<span class="warn">状态暂不可确认' + (time ? ' · 上次更新 ' + time : '') + '</span>'
          : '<span><b>' +
            devices.length +
            '</b> 台设备</span><i class="separate"></i><span><i class="dot live"></i>' +
            online +
            ' 在线</span><span><i class="dot"></i>' +
            offline +
            ' 离线</span>' +
            (unknown ? '<span>' + unknown + ' 未知</span>' : '');
    }
    function pinLabel(d, compact) {
      const first = d.state.split(' · ')[0];
      const text = compact ? first : d.state;
      if (text === '在线' || text === '状态暂不可确认' || text === '离线') return d.name + ' · ' + text;
      return text;
    }
    function modal(title, content) {
      dialog.innerHTML =
        '<div class="heading"><h2>' +
        esc(title) +
        '</h2>' +
        btn('close', 'X', '关闭') +
        '</div><div class="scroll">' +
        content +
        '</div>';
      if (!dialog.open) dialog.showModal();
    }
    function close() {
      if (dialog.open) dialog.close();
      current = '';
      hovered = '';
      view.redraw();
    }
    function detail(d) {
      if (editing || !d) return;
      current = d.id;
      hovered = '';
      modal(
        '设备状态',
        '<div class="detail">' +
          photo(d) +
          '<div><h2>' +
          esc(d.name) +
          '</h2><p class="mini">' +
          icon('MapPin', 14) +
          esc(room(d)) +
          '</p></div></div><div class="readout"><b class="' +
          status(d) +
          '">' +
          esc(d.state) +
          '</b></div>' +
          (d.extra ? '<p class="hint">' + esc(d.extra) + '</p>' : '') +
          '<div class="pair">' +
          btn('edit:' + d.id, 'Move', '调整位置', 'bare', 1) +
          btn('device:' + d.id, 'ChevronRight', '设备详情', 'solid', 1) +
          '</div>',
      );
    }
    function focusZone(i) {
      zone = i;
      hovered = '';
      view.focus(i);
      renderChrome();
    }
    function choose(id, focus = true) {
      selected = id;
      if (focus) {
        zone = region(get(id).x, get(id).z);
        view.focus(zone, id);
        renderChrome();
      }
      view.setMode({ selected });
      updateEditInfo();
    }
    function edit(id) {
      close();
      if (!devices.length) return toast('目前没有可摆放的设备');
      if (!editing) {
        before = positions();
        lastMode = mode;
        initialView = { p: { ...view.goal }, zone, top, full };
        editingRevision = snapshot.layout.revision;
        window.scrollTo(0, 0);
        editing = true;
        undo = [];
        selected = id || '';
        mode = 'all';
        hovered = '';
        if (small() || innerWidth <= 680) full = true;
        view.setMode({ edit: true });
        renderAside();
        renderChrome();
      }
      if (id) choose(id);
    }
    function leave() {
      restore(savedPositions(snapshot.layout));
      editing = false;
      selected = '';
      mode = lastMode;
      zone = initialView.zone;
      top = initialView.top;
      full = initialView.full;
      view.setMode({ edit: false, selected: '', active: zone });
      view.focus(zone);
      Object.assign(view.goal, initialView.p, { night: Number(NestTheme.get() === 'night') });
      renderChrome();
    }
    function same(a, b) {
      return ['x', 'z', 'y', 'yaw'].every((k) => a[k] === b[k]);
    }
    async function save() {
      const changes = [];
      for (const d of devices) {
        if (same(d, before[d.id])) continue;
        const { device, x, z, y, yaw } = d;
        changes.push(same(d, initial[d.id]) ? { device, reset: true } : { device, x, z, y, yaw });
      }
      if (!changes.length) {
        leave();
        actions.refresh();
        return;
      }
      saving = true;
      root.inert = true;
      try {
        const layout = await actions.save({ revision: editingRevision, changes });
        if (disposed) return;
        snapshot.layout = layout;
        leave();
        actions.refresh();
        toast('布局已保存，同一家庭账号共用');
      } catch (e) {
        if (!disposed) toast(e.message);
      } finally {
        root.inert = false;
        saving = false;
      }
    }
    function remember() {
      undo.push(positions());
      if (undo.length > 60) undo.shift();
    }
    function turn(delta, instant = false) {
      if (fallback || !delta) return;
      const { p, goal } = view;
      // Keep reset within half a turn, even after several full swipes.
      const angle = goal.yaw + delta;
      const turns = Math.round((angle - (top ? 0 : restYaw)) / (2 * Math.PI)) * 2 * Math.PI;
      const yaw = angle - turns;
      p.yaw -= turns;
      if (zone) {
        // A room moves in the projection as the house turns. Keep the user's
        // offset from its centre and pinch scale across the two orientations.
        const { dx, dy, zoom } = goal;
        view.focus(zone);
        const x = dx / zoom - goal.dx / goal.zoom;
        const y = dy / zoom - goal.dy / goal.zoom;
        view.setMode({ yaw });
        goal.dx = (x + goal.dx / goal.zoom) * zoom;
        goal.dy = (y + goal.dy / goal.zoom) * zoom;
        goal.zoom = zoom;
      } else goal.yaw = yaw;
      if (instant) Object.assign(p, { yaw, dx: goal.dx, dy: goal.dy });
      view.redraw();
    }
    function go(fn) {
      if (saving || disposed) return;
      const [key, id] = fn.split(':');
      if (key === 'close') return close();
      if (key === 'expandReadings') {
        expanded = !expanded;
        renderAside();
        return;
      }
      if (key === 'choose') {
        close();
        choose(id);
        return;
      }
      if (key === 'device') {
        close();
        actions.open(Number(id.slice(1)));
        return;
      }
      if (key === 'detail') {
        const d = all.find((d) => d.id === id);
        if (d) actions.open(d.device);
        return;
      }
      if (key === 'edit') return edit(id);
      if (key === 'cats') return catMotion(catsPaused ? 'resume' : 'pause');
      if (key === 'list') {
        if (editing)
          modal(
            '选择设备',
            '<div class="devlist">' + devices.map((d) => row(d, true, 'choose')).join('') + '</div>',
          );
        else actions.tab('设备');
        return;
      }
      if (key === 'history') return actions.tab('记录');
      if (key === 'settings') return actions.tab('设置');
      if (key === 'voice') return actions.voice();
      if (key === 'save') return save();
      if (key === 'cancel') {
        leave();
        actions.refresh();
        return;
      }
      if (key === 'default') {
        remember();
        restore(initial);
        selected = '';
        view.setMode({ selected: '' });
        focusZone(0);
        updateEditInfo();
        return;
      }
      if (key === 'undo') {
        if (undo.length) restore(undo.pop());
        updateEditInfo();
        return;
      }
      if (key === 'rotate' || key === 'height') {
        const d = get(selected);
        if (!d) return;
        remember();
        if (key === 'height') {
          d.y = d.y < 0.3 ? 0.46 : d.y < 0.85 ? 1.12 : 0;
          toast('设备底面高度 ' + Math.round(d.y * 100) + ' 厘米');
        } else d.yaw = (d.yaw + Math.PI / 4) % (2 * Math.PI);
        view.locate(d.id, d);
        updateEditInfo();
        return;
      }
      if (key === 'zone') {
        focusZone(+id);
        return;
      }
      if (key === 'minus' || key === 'plus') {
        view.zoom(key === 'plus' ? 1.26 : 1 / 1.26);
        return;
      }
      if (key === 'reset' || key === 'home') {
        if (dialog.open) close();
        zone = 0;
        top = fallback;
        view.setMode({ reset: true });
        if (key === 'home') window.scrollTo({ top: 0, behavior: 'smooth' });
      }
      if (key === 'marks') {
        hovered = '';
        mode = mode === 'status' ? 'all' : mode === 'all' ? 'none' : 'status';
      }
      if (key === 'plan' || key === 'iso') {
        top = key === 'plan';
        view.setMode({ yaw: top ? 0 : restYaw, tilt: top ? Math.PI / 2 - 0.0001 : restTilt });
      }
      if (key === 'full') {
        full = !full;
        root.classList.toggle('full', full);
        window.scrollTo(0, 0);
      }
      renderChrome();
    }
    shadow.addEventListener('click', (e) => {
      const a = e.target.closest('[data-fn]');
      if (a) go(a.dataset.fn);
    });
    let pressedInDialog = false;
    dialog.addEventListener('pointerdown', () => {
      pressedInDialog = true;
    });
    dialog.addEventListener('click', (e) => {
      // Touch browsers can send the pin's click to the newly opened dialog.
      if (e.detail && !pressedInDialog) return e.stopPropagation();
      pressedInDialog = false;
      if (e.target === dialog) {
        const b = dialog.getBoundingClientRect();
        if (e.clientX < b.left || e.clientX > b.right || e.clientY < b.top || e.clientY > b.bottom) close();
      }
    });
    dialog.addEventListener('close', () => {
      pressedInDialog = false;
      current = '';
      view.redraw();
    });
    shadow.addEventListener('keydown', (e) => {
      if (dialog.open || saving) return;
      if (e.key === 'Escape') {
        if (editing) go('cancel');
        else if (full) go('full');
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.key === 'z' && editing) {
        e.preventDefault();
        go('undo');
        return;
      }
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (!fallback && (e.key === 'ArrowRight' || e.key === 'ArrowLeft')) {
        e.preventDefault();
        return turn(e.key === 'ArrowRight' ? Math.PI / 4 : -Math.PI / 4);
      }
      const a = { '+': 'plus', '=': 'plus', '-': 'minus', 0: 'reset' }[e.key];
      if (a) go(a);
    });

    marks();
    try {
      view = makeScene(stage, drawPins, plan, devices);
    } catch {
      fallback = true;
      top = true;
      root.classList.add('flat');
      stage.setAttribute('aria-label', '平面户型。拖动平移，滚轮或双指缩放，双击放大。');
      view = flatView(stage, drawPins, plan, devices);
      toast('当前浏览器使用平面户型，仍可查看和摆放设备');
    }
    // Start at the saved lighting level. Animate only subsequent changes.
    view.p.night = Number(NestTheme.get() === 'night');
    const unbindTheme = themeSwitch($('.theme'), mode => {
      const night = mode === 'night';
      root.classList.toggle('night', night);
      view.setMode({ night, catsPaused });
    });
    renderChrome();
    // Browse with one finger. Editing changes only our independent placement copy.
    const pointers = new globalThis.Map();
    let drag = null,
      pinch = null,
      prevTap = null;
    function coord(e) {
      const r = stage.getBoundingClientRect();
      return [e.clientX - r.left, e.clientY - r.top];
    }
    function pinchData() {
      const [[x, y], [u, w]] = Array.from(pointers.values());
      return [Math.hypot(u - x, w - y), (u + x) / 2, (w + y) / 2];
    }
    function place(x, y, move) {
      const d = get(selected);
      if (!d) return;
      const p = view.ground(x, y, move ? drag.aim : 0);
      if (!p) return;
      let nx = p.x + (move ? drag.offX : 0),
        nz = p.z + (move ? drag.offZ : 0);
      if (!inside(nx, nz)) return false;
      if (!move || !drag.stored) {
        remember();
        drag.stored = true;
      }
      d.x = nx;
      d.z = nz;
      view.locate(d.id, d);
      return true;
    }
    stage.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || saving) return;
      let [x, y] = coord(e);
      let id = e.target.closest('.pin')?.dataset.id || view.pick(x, y);
      stage.setPointerCapture(e.pointerId);
      if (id && zone && region(get(id).x, get(id).z) !== zone && selected !== id) id = null;
      pointers.set(e.pointerId, [x, y]);
      if (pointers.size >= 2) {
        if (drag?.stored) {
          restore(undo.pop());
          updateEditInfo();
        }
        prevTap = null;
        pinch = pinchData();
        drag = null;
        view.setMode({ drag: false });
        return;
      }
      drag = { x, y, px: x, py: y, id, moved: false };
      if (editing && id) {
        choose(id, false);
        const d = get(id);
        drag.aim = d.y + 0.87 * view.models[id].userData.h;
        const p = view.ground(x, y, drag.aim);
        drag.offX = d.x - p.x;
        drag.offZ = d.z - p.z;
        view.setMode({ drag: true });
      }
    });
    stage.addEventListener('pointermove', (e) => {
      const [x, y] = coord(e);
      if (!pointers.has(e.pointerId)) {
        const id = e.target.closest('.pin')?.dataset.id || '';
        if (e.pointerType === 'mouse' && hovered !== id && !editing) {
          hovered = id && (!status(get(id)) || zone || view.p.zoom > 1.48 || mode === 'all') ? id : '';
          view.redraw();
        }
        return;
      }
      pointers.set(e.pointerId, [x, y]);
      if (pointers.size >= 2 && pinch) {
        const [dis, cx, cy] = pinchData();
        view.zoom(dis / Math.max(1, pinch[0]), cx, cy, true);
        view.pan(cx - pinch[1], cy - pinch[2]);
        pinch = [dis, cx, cy];
        return;
      }
      if (!drag || (Math.hypot(x - drag.x, y - drag.y) < 4 && !drag.moved)) return;
      drag.moved = true;
      prevTap = null;
      hovered = '';
      if (editing && drag.id) drag.valid = place(x, y, true);
      else if (fallback || (e.pointerType === 'mouse' && e.shiftKey)) view.pan(x - drag.px, y - drag.py);
      else turn(((drag.px - x) * Math.PI) / Math.max(1, stage.clientWidth), true);
      drag.px = x;
      drag.py = y;
    });
    function endPointer(e) {
      if (!pointers.delete(e.pointerId)) return;
      if (pinch) {
        pinch = pointers.size >= 2 ? pinchData() : null;
        if (pointers.size === 1) {
          // Rebase on the remaining finger. Lifting it cannot tap or place a device.
          const [[x, y]] = pointers.values();
          drag = { x, y, px: x, py: y, skipTap: true };
        }
        return;
      }
      if (!drag) return;
      const { x, y, id, moved, stored, valid } = drag;
      if (e.type === 'pointerup') {
        if (!moved && !drag.skipTap) {
          if (id && !editing) detail(get(id));
          else if (editing && selected && !id) {
            if (!place(x, y, false)) toast('请选择户型内的地面');
          } else if (!id) {
            const now = performance.now();
            if (prevTap && now - prevTap.t < 330 && Math.hypot(x - prevTap.x, y - prevTap.y) < 28) {
              if (view.goal.zoom > 1.3) focusZone(0);
              else view.zoom(2.12, x, y);
              prevTap = null;
            } else prevTap = { t: now, x, y };
          }
        } else if (editing && id && !valid) {
          if (stored) restore(undo.pop());
          toast('已退回原位，请拖到户型内');
        }
      } else if (stored) restore(undo.pop());
      if (editing) updateEditInfo();
      drag = null;
      view.setMode({ drag: false });
    }
    stage.addEventListener('pointerup', endPointer);
    stage.addEventListener('pointercancel', endPointer);
    stage.addEventListener('lostpointercapture', endPointer);
    stage.addEventListener('pointerleave', () => {
      hovered = '';
      view.redraw();
    });
    stage.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        view.zoom(Math.exp(-Math.max(-180, Math.min(180, e.deltaY)) * (e.ctrlKey ? 0.009 : 0.0024)), ...coord(e));
      },
      { passive: false },
    );
    stage.addEventListener('click', (e) => {
      if (e.detail === 0 && e.target.closest('.pin')) {
        const id = e.target.closest('.pin').dataset.id;
        if (editing) choose(id, false);
        else detail(get(id));
      }
    });
    return {
      catMotion,
      get editing() {
        return editing;
      },
      get host() {
        return host;
      },
      update(next, error) {
        if (editing) return true;
        const fresh = rows(next, error);
        const models = fresh.filter((d) => d.placeable);
        if (
          JSON.stringify(models.map((d) => [d.id, d.kind]).sort()) !== signature ||
          JSON.stringify(next.layout.plan) !== JSON.stringify(snapshot.layout.plan)
        )
          return false;
        if (next.layout.revision !== snapshot.layout.revision) restore(savedPositions(next.layout));
        snapshot = next;
        stale = error;
        all.splice(0, all.length, ...fresh.map((d) => (get(d.id) ? Object.assign(get(d.id), d) : d)));
        for (const d of devices) d.el.setAttribute('aria-label', d.name + '，' + d.state);
        renderStats();
        renderAside();
        view.redraw();
        if (current && dialog.open) detail(get(current));
        return true;
      },
      show(editing) {
        go('reset');
        if (editing) edit();
      },
      back() {
        if (dialog.open) {
          close();
          return true;
        }
        if (editing) {
          go('cancel');
          return true;
        }
        if (full) {
          go('full');
          return true;
        }
        if (zone || Math.abs(view.goal.zoom - 1) > 0.01) {
          go('reset');
          return true;
        }
        return false;
      },
      focusDevice(id) {
        const b = $('[data-fn="detail:d' + id + '"]') || $('[data-id="d' + id + '"]');
        b?.focus({ preventScroll: true });
      },
      dispose() {
        disposed = true;
        unbindTheme();
        clearTimeout(toastTimer);
        view.dispose();
        host.remove();
      },
    };
  }

  // On a WebView without WebGL2 the floor and every point remain editable.
  function flatView(stage, onFrame, plan, devices) {
    const canvas = document.createElement('canvas'),
      ctx = canvas.getContext('2d');
    stage.prepend(canvas);
    const models = Object.fromEntries(devices.map((d) => [d.id, { userData: { h: 0 } }]));
    const p = { zoom: 1, dx: 0, dy: 0, night: 0 };
    const [, x, z, right, bottom] = plan.zones[0];
    let scale = 1,
      ox = 0,
      oz = 0,
      frame = 0;
    function draw() {
      frame = 0;
      const w = stage.clientWidth,
        h = stage.clientHeight;
      if (!w || !h) return;
      canvas.width = w * 2;
      canvas.height = h * 2;
      scale = 0.89 * Math.min(w / (right - x), h / (bottom - z)) * p.zoom;
      ox = w * (0.5 + p.dx) - ((x + right) / 2) * scale;
      oz = h * (0.5 + p.dy) - ((z + bottom) / 2) * scale;
      ctx.setTransform(scale * 2, 0, 0, scale * 2, 2 * ox, 2 * oz);
      ctx.beginPath();
      for (const [a, b] of plan.outline) ctx.lineTo(a, b);
      ctx.closePath();
      ctx.lineWidth = 0.09;
      ctx.fillStyle = p.night ? '#544a39' : '#e6caaa';
      ctx.fill();
      ctx.strokeStyle = p.night ? '#b1977a' : '#977253';
      ctx.stroke();
      for (const [name, a, b, c, d] of plan.commands) {
        if (name !== 'wall') continue;
        ctx.beginPath();
        ctx.moveTo(a, b);
        ctx.lineTo(c, d);
        ctx.stroke();
      }
      onFrame(Object.fromEntries(devices.map((d) => [d.id, [ox + scale * d.x, oz + scale * d.z]])), p, scale);
    }
    function redraw() {
      frame ||= requestAnimationFrame(draw);
    }
    function focus(i, id) {
      const [, a, b, c, d] = plan.zones[i],
        device = devices.find((r) => r.id === id);
      p.zoom = id ? 2.45 : i ? Math.min(3.2, (right - x) / (c - a), (bottom - z) / (d - b)) : 1;
      p.dx = p.dy = 0;
      draw();
      p.dx = (((x + right) / 2 - (device?.x ?? (a + c) / 2)) * scale) / Math.max(stage.clientWidth, 1);
      p.dy = (((z + bottom) / 2 - (device?.z ?? (b + d) / 2)) * scale) / Math.max(stage.clientHeight, 1);
      redraw();
    }
    const observer = new ResizeObserver(redraw);
    observer.observe(stage);
    redraw();
    return {
      models,
      p,
      goal: p,
      focus,
      redraw,
      locate: redraw,
      pick: () => null,
      setMode(opts) {
        if (opts.reset) focus(0);
        if (opts.night !== undefined) p.night = Number(opts.night);
        redraw();
      },
      zoom(f, cx = stage.clientWidth / 2, cy = stage.clientHeight / 2) {
        const k = Math.min(4.35, Math.max(0.73, p.zoom * f)) / p.zoom;
        p.zoom *= k;
        p.dx = p.dx * k + (cx / stage.clientWidth - 0.5) * (1 - k);
        p.dy = p.dy * k + (cy / stage.clientHeight - 0.5) * (1 - k);
        redraw();
      },
      pan(u, v) {
        p.dx += u / stage.clientWidth;
        p.dy += v / stage.clientHeight;
        redraw();
      },
      ground: (x, y) => ({ x: (x - ox) / scale, z: (y - oz) / scale }),
      dispose() {
        observer.disconnect();
        cancelAnimationFrame(frame);
      },
    };
  }
  return { mount, rows, themeSwitch, icon };
})();
