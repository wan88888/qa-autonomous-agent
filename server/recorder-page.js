// Executed in the isolated Chromium page, never in the workbench.
({ origin, binding, sensitive, risky, sandbox, credential }) => {
  if (window.top !== window || location.origin !== origin) return;
  const send = window[binding];
  const secret = new RegExp(sensitive, 'i'),
    unsafe = new RegExp(risky, 'i');
  const norm = (text) => (text || '').replace(/\s+/g, ' ').trim();
  const attr = (key, value) => '[' + key + '="' + CSS.escape(value) + '"]';
  function identify(el, action = false) {
    const unique = (css) => document.querySelectorAll(css).length === 1;
    if (action && el.matches('[role=option]')) {
      const name = norm(el.getAttribute('aria-label') || el.innerText);
      if (name && name.length <= 180 && !secret.test(name)) return { by: 'option', target: name };
    }
    for (const [name, by] of [
      ['data-testid', 'testId'],
      ['data-test', 'css'],
      ['data-qa', 'css'],
      ['id', 'id'],
      ['name', 'name'],
      ['placeholder', 'placeholder'],
    ]) {
      const v = el.getAttribute(name);
      if (!v || v.length > 180 || secret.test(v) || !unique(attr(name, v))) continue;
      if (name === 'id' && /(:r\w+:|\d{5,}|^el-id-)/.test(v)) continue;
      return { by, target: by === 'css' ? attr(name, v) : v };
    }
    const aria = el.getAttribute('aria-label');
    if (aria && !secret.test(aria) && unique(attr('aria-label', aria))) return { by: 'label', target: aria };
    const label = norm(el.labels?.[0]?.innerText);
    if (
      label &&
      !secret.test(label) &&
      [...document.querySelectorAll('label')].filter((l) => norm(l.innerText) === label).length === 1
    )
      return { by: 'label', target: label };
    const name = norm(el.innerText);
    if (
      action &&
      name &&
      name.length <= 80 &&
      !secret.test(name) &&
      el.matches('button,a,[role=button],[role=tab]') &&
      [...document.querySelectorAll('button,a,[role=button],[role=tab]')].filter(
        (n) => norm(n.innerText) === name,
      ).length === 1 &&
      (!el.firstElementChild ||
        (el.children.length === 1 &&
          el.firstElementChild.matches('span') &&
          !el.firstElementChild.firstElementChild &&
          norm(el.firstElementChild.innerText) === name))
    )
      return { by: 'text', target: name };
    // Avoid using assertion text as the selector: a changed value must be observable.
    const parts = [];
    for (let node = el; node && node !== document.documentElement; node = node.parentElement) {
      if (
        node.id &&
        !secret.test(node.id) &&
        !/(\d{5,}|^el-id-)/.test(node.id) &&
        unique('#' + CSS.escape(node.id))
      ) {
        parts.unshift('#' + CSS.escape(node.id));
        break;
      }
      const tag = node.localName;
      const same = [...node.parentElement.children].filter((n) => n.localName === tag);
      parts.unshift(same.length === 1 ? tag : tag + ':nth-of-type(' + (same.indexOf(node) + 1) + ')');
      if (unique(parts.join(' > '))) break;
    }
    return { by: 'css', target: parts.join(' > ') };
  }
  function privateField(el) {
    return (
      el.matches('input[type=password],input[type=file],input[type=hidden],[contenteditable=true]') ||
      secret.test(
        ['type', 'name', 'id', 'placeholder', 'autocomplete', 'aria-label']
          .map((k) => el.getAttribute(k))
          .join(' ') +
          ' ' +
          (el.labels?.[0]?.innerText || ''),
      )
    );
  }
  let mode = '',
    paused = false,
    ended = false,
    serial = 0;
  const host = document.createElement('div');
  host.setAttribute('data-qa-recorder', '');
  host.style.cssText =
    'all:initial!important;position:fixed!important;right:16px!important;bottom:16px!important;z-index:2147483647!important;display:block!important';
  const shadow = host.attachShadow({ mode: 'open' });
  shadow.innerHTML = `<style>
    *{box-sizing:border-box;font:13px system-ui,sans-serif;color:white}
    section{background:#23223c;border:1px solid #595674;box-shadow:0 6px 28px #1113;border-radius:13px;padding:10px;max-width:calc(100vw - 32px)}
    div{display:flex;align-items:center;gap:7px;flex-wrap:wrap}
    b{font-weight:600;margin:0 5px}
    i{display:inline-block;width:8px;height:8px;border-radius:100%;background:#ff7081;margin-right:6px}
    [hidden]{display:none!important}input{background:#35344e;border:1px solid #7b75a3;padding:6px;width:270px} #requests{max-width:320px}
    button,select{cursor:pointer;border-radius:7px;border:1px solid #615c80;background:#383652;padding:7px 9px}
    button:hover,select:hover,button.active{background:#60519a}
    option{background:white;color:#303047}button.end{background:#7555da;border-color:#7555da}
    p{font-size:12px;margin:8px 4px 1px;color:#ddd7fa;max-width:490px;overflow-wrap:anywhere}
    aside{pointer-events:none;position:fixed;border:2px solid #8360fa;border-radius:4px;background:#7955e422;display:none}
  </style><aside></aside><section><div>
  <b><i></i>QA Lab</b>
  <select aria-label="断言类型"><optgroup label="页面断言"><option value="visible">元素可见</option><option value="equals">文字等于</option><option value="contains">文字包含</option><option value="value">输入值等于</option><option value="checked">已勾选</option><option value="unchecked">未勾选</option><option value="url">当前地址</option><option value="title">页面标题</option><option value="column">表格整列</option><option value="http">接口状态</option><option value="noWrites">无写请求</option><option value="order">后发查询先返回</option></optgroup><optgroup label="操作"><option value="hover">悬停元素</option><option value="goto">打开站内地址</option><option value="slowNext">延后下次查询响应</option>${credential ? '<option value="credential">填入隔离密码</option>' : ''}</optgroup></select>
  <button id="pick">选取元素</button><button id="pause">暂停</button><button id="move" title="切换位置">↕</button><button class="end">完成录制</button>
  </div><div><select hidden id="requests" aria-label="选择接口"></select><input hidden id="path" placeholder="/站内路径"></div><p>录制中 · 仅使用测试数据，请勿输入密码、密钥或个人信息</p></section>`;
  const get = (sel) => shadow.querySelector(sel);
  const hint = (text) => {
    get('p').textContent = text;
  };
  const box = get('aside'),
    picker = get('#pick'),
    select = get('select');
  function reset() {
    mode = '';
    box.style.display = 'none';
    picker.classList.remove('active');
    get('#requests').hidden = select.value !== 'http';
    get('#path').hidden = select.value !== 'goto';
    picker.textContent = ['title', 'url', 'noWrites', 'http', 'order'].includes(select.value)
      ? '添加断言'
      : ['goto', 'slowNext', 'credential'].includes(select.value)
        ? '执行操作'
        : '选取元素';
  }
  function emit(step) {
    if (ended || paused) return;
    const ticket = ++serial;
    send({ step })
      .then((reply) => {
        if (ticket === serial) hint(reply.notice || '已录制 ' + reply.count + ' 步 · 可继续操作或添加断言');
      })
      .catch(() => hint('工作台已断开，请返回用例库'));
  }
  function pause(value) {
    paused = value;
    reset();
    get('#pause').textContent = paused ? '继续' : '暂停';
    get('i').style.background = paused ? '#eeba59' : '#ff7081';
    picker.disabled = paused;
    hint(paused ? '已暂停 · 期间的操作不会保存' : '录制中 · 请只输入测试数据');
  }
  get('#pause').onclick = () => {
    pause(!paused);
    send({ paused });
  };
  get('#move').onclick = () => {
    const top = host.style.top === '16px';
    host.style.setProperty('top', top ? 'auto' : '16px', 'important');
    host.style.setProperty('bottom', top ? '16px' : 'auto', 'important');
  };
  get('.end').onclick = () => {
    ended = true;
    reset();
    hint('已完成，请返回工作台检查步骤');
    send({ done: true });
  };
  select.onchange = async () => {
    reset();
    if (select.value === 'http') {
      const r = await send({ statuses: true });
      get('#requests').replaceChildren(...(r.statuses || []).map((t) => new Option(t, t)));
      if (!r.statuses?.length) hint('当前还没有可记录的同源接口响应');
    }
  };
  picker.onclick = async () => {
    if (mode) {
      reset();
      hint('已取消选取');
      return;
    }
    if (ended || paused) return;
    if (select.value === 'goto') {
      const path = get('#path').value;
      if (
        !/^\/(?![\/\\])/.test(path) ||
        secret.test(path) ||
        unsafe.test(path) ||
        new URL(path, location.href).origin !== origin
      ) {
        hint('请填写安全的站内路径');
        return;
      }
      const r = await send({ step: { op: 'goto', value: path } });
      if (!r.notice && !r.paused) location.assign(path);
      else hint(r.notice || '请先继续录制');
      return;
    }
    if (select.value === 'http') {
      if (get('#requests').value) emit({ op: 'http', value: get('#requests').value });
      return;
    }
    if (['noWrites', 'slowNext', 'order', 'credential'].includes(select.value)) {
      emit({ op: select.value });
      return;
    }
    if (select.value === 'url') {
      emit({ op: 'url', value: location.pathname + location.search + location.hash });
      return;
    }
    if (select.value === 'title') {
      emit({ op: 'title', value: document.title });
      return;
    }
    mode = select.value;
    picker.textContent = '取消选取';
    picker.classList.add('active');
    hint('点击目标元素添加断言，不会触发页面点击。按 Esc 取消。');
  };
  const mount = () => {
    if (sandbox) hint('隔离副本 · 仅可写入已授权的测试接口');
    document.documentElement.appendChild(host);
    send({ ready: true }).then((r) => {
      if (r.paused) pause(true);
      if (r.notice) hint(r.notice);
    });
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mount, { once: true });
  else mount();
  const outside = (e) => !e.composedPath().includes(host) && e.isTrusted && e.target instanceof Element;
  const stop = (e) => {
    e.preventDefault();
    e.stopImmediatePropagation();
  };
  window.addEventListener(
    'pointermove',
    (e) => {
      if (!mode || !outside(e)) return;
      const b = e.target.getBoundingClientRect();
      Object.assign(box.style, {
        display: 'block',
        left: b.left + 'px',
        top: b.top + 'px',
        width: b.width + 'px',
        height: b.height + 'px',
      });
    },
    true,
  );
  for (const type of ['pointerdown', 'pointerup', 'mousedown', 'mouseup'])
    window.addEventListener(
      type,
      (e) => {
        if (mode && outside(e)) stop(e);
      },
      true,
    );
  window.addEventListener(
    'click',
    (e) => {
      if (!outside(e) || ended || paused) return;
      if (mode) {
        stop(e);
        const op = mode,
          el = e.target;
        reset();
        if (el.matches('iframe,canvas') || el.shadowRoot) {
          hint('暂不支持嵌套页面、画布或自定义组件内部元素');
          return;
        }
        if (privateField(el)) {
          hint('已跳过敏感字段');
          return;
        }
        if (op === 'column') {
          const cell = el.closest('td'),
            tbody = cell?.closest('tbody');
          if (!cell || !tbody) {
            hint('请选择表格中的数据单元格');
            return;
          }
          const part = ' > tr > td:nth-of-type(' + (cell.cellIndex + 1) + ')';
          const root = identify(tbody);
          const target = root.by === 'css' ? root.target + part : 'tbody' + part;
          const cells = Array.from(document.querySelectorAll(target));
          if (!cells.includes(cell) || cells.some((c) => c.closest('tbody') !== tbody)) {
            hint('请选择独立表格列');
            return;
          }
          const value = cells.map((c) => norm(c.innerText)).join(' ｜ ');
          if (!value || secret.test(value) || value.length > 1024) {
            hint('请选取较短且不含敏感信息的一列');
            return;
          }
          emit({ op, by: 'css', target, value });
          return;
        }
        let step = { op, ...identify(el) };
        if (['equals', 'contains'].includes(op)) {
          step.value = norm(el.innerText || el.textContent);
          if (!step.value || step.value.length > 1024 || secret.test(step.value)) {
            hint('请选择较短的非敏感文字');
            return;
          }
        }
        if (op === 'value') {
          if (!el.matches('input,select,textarea')) {
            hint('请选择输入框或下拉框');
            return;
          }
          step.value = el.value;
        }
        if (['checked', 'unchecked'].includes(op) && !el.matches('input[type=checkbox],input[type=radio]')) {
          hint('请选择复选框或单选框');
          return;
        }
        emit(step);
        return;
      }
      const el =
        e.target.closest(
          'button,a,input,select,textarea,label,[role=button],[role=link],[role=tab],[role=option],[role=menuitem]',
        ) ||
        e.target.closest('svg')?.parentElement ||
        e.target;
      if (el.matches('label') && el.control) return;
      if (el.matches('canvas,iframe') || el.shadowRoot) {
        hint('暂不支持录制此类元素');
        return;
      }
      if (privateField(el)) {
        if (el.matches('input[type=file]')) stop(e);
        hint('已跳过敏感字段');
        return;
      }
      if (el.matches('input:not([type=button],[type=submit],[role=combobox]),select,option,textarea')) return;
      if (
        el.matches('a[download],a[target=_blank]') ||
        (!sandbox &&
          unsafe.test(
            norm(el.innerText).slice(0, 100) +
              ' ' +
              (el.getAttribute('href') || '') +
              ' ' +
              (el.getAttribute('aria-label') || ''),
          ))
      ) {
        stop(e);
        hint('请使用同页、只读操作，已阻止本次点击');
        return;
      }
      if (e.detail === 0 && el.matches('button[type=submit],form button:not([type]),input[type=submit]'))
        return;
      emit({ op: 'click', ...identify(el, true) });
    },
    true,
  );
  for (const type of ['input', 'change'])
    window.addEventListener(
      type,
      (e) => {
        if (!outside(e) || mode || paused || ended) return;
        const el = e.target;
        if (!el.matches('input,textarea,select') || privateField(el)) return;
        if (el.matches('select,input[type=checkbox],input[type=radio]')) {
          if (type !== 'change') return;
          if (el.matches('select')) emit({ op: 'select', ...identify(el), value: el.value });
          else emit({ op: el.checked ? 'check' : 'uncheck', ...identify(el) });
        } else if (type === 'input' && !e.isComposing) emit({ op: 'fill', ...identify(el), value: el.value });
      },
      true,
    );
  window.addEventListener(
    'compositionend',
    (e) => {
      if (!outside(e) || mode || paused || ended) return;
      const el = e.target;
      if (el.matches('input,textarea') && !privateField(el))
        emit({ op: 'fill', ...identify(el), value: el.value });
    },
    true,
  );
  window.addEventListener(
    'keydown',
    (e) => {
      if (e.key === 'Escape' && mode) {
        stop(e);
        reset();
        hint('已取消选取');
        return;
      }
      if (!outside(e) || mode || paused || ended || e.isComposing || e.key !== 'Enter') return;
      if (e.target.matches('input') && !privateField(e.target)) emit({ op: 'enter', ...identify(e.target) });
    },
    true,
  );
};
