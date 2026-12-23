// 番剧编辑弹窗「删除与记录」标签页：二次确认后经插件路由删除番剧，并清理整理记录。
const ELEMENT = 'ab-plugin-organized-records';

const TEXT = {
  'zh-CN': {
    title: '删除番剧与整理记录',
    loading: '正在读取番剧信息…',
    warning:
      '将删除这条规则、它的种子和已下载文件，以及对应的整理记录。此操作无法撤销。',
    remove: '删除番剧与整理记录',
    confirmHint: '确定要执行删除吗？',
    cancel: '取消',
    confirm: '确认删除',
    deleting: '删除中…',
    done: (n) => `已删除，清理了 ${n} 条整理记录`,
    failed: '删除失败',
    loadFailed: '无法读取番剧信息',
  },
  'en-US': {
    title: 'Delete bangumi and records',
    loading: 'Loading bangumi info…',
    warning:
      'This deletes the rule, its torrents and downloaded files, and its organized records. This cannot be undone.',
    remove: 'Delete bangumi and records',
    confirmHint: 'Are you sure you want to delete?',
    cancel: 'Cancel',
    confirm: 'Confirm delete',
    deleting: 'Deleting…',
    done: (n) => `Deleted, ${n} organized record(s) removed`,
    failed: 'Delete failed',
    loadFailed: 'Could not load the bangumi',
  },
};

const TEMPLATE = `
  <style>
    :host { display: block; }
    .panel {
      display: flex; flex-direction: column; gap: 12px;
      padding: 14px; border: 1px solid var(--ab-color-border);
      border-radius: var(--ab-radius-md); background: var(--ab-color-surface-2);
      color: var(--ab-color-text); font-family: var(--ab-font-family);
      text-align: left;
    }
    h3 { margin: 0; font-size: 14px; font-weight: 600; color: var(--ab-color-text); }
    p { margin: 0; font-size: 13px; line-height: 1.6; overflow-wrap: anywhere; }
    .name {
      padding: 8px 10px; border-radius: var(--ab-radius-sm);
      background: var(--ab-color-surface); font-size: 13px; font-weight: 600;
    }
    .warning { color: var(--ab-color-text-secondary); }
    .actions {
      display: flex; flex-wrap: wrap; align-items: center;
      justify-content: flex-end; gap: 8px; padding-top: 4px;
    }
    .confirm-hint {
      margin-right: auto; font-size: 12px; font-weight: 500;
      color: var(--ab-color-danger);
    }
    button {
      box-sizing: border-box;
      display: inline-flex; align-items: center; justify-content: center;
      height: 30px; padding: 0 12px;
      border: 1px solid var(--ab-color-border); border-radius: var(--ab-radius-sm);
      background: var(--ab-color-surface); color: var(--ab-color-text);
      font-family: inherit; font-size: 13px; font-weight: 500;
      white-space: nowrap; cursor: pointer;
      transition: background-color var(--ab-transition-fast), color var(--ab-transition-fast), border-color var(--ab-transition-fast);
    }
    button:hover:not(:disabled) { background: var(--ab-color-surface-hover); }
    button:focus-visible { outline: 2px solid var(--ab-color-primary); outline-offset: 2px; }
    button:disabled { opacity: 0.45; cursor: not-allowed; }
    .danger { color: var(--ab-color-danger); border-color: var(--ab-color-danger); }
    .danger:hover:not(:disabled) { background: var(--ab-color-danger); color: #fff; }
    .danger:focus-visible { outline-color: var(--ab-color-danger); }
    .danger-solid { background: var(--ab-color-danger); border-color: var(--ab-color-danger); color: #fff; }
    .danger-solid:hover:not(:disabled) { filter: brightness(0.92); background: var(--ab-color-danger); }
    [hidden] { display: none !important; }
  </style>
  <div class="panel">
    <h3 class="title"></h3>
    <p class="name"></p>
    <p class="warning"></p>
    <div class="actions">
      <button type="button" class="remove danger"></button>
      <span class="confirm-hint" hidden></span>
      <button type="button" class="cancel" hidden></button>
      <button type="button" class="confirm danger-solid" hidden></button>
    </div>
  </div>
`;

class OrganizedRecordsDelete extends HTMLElement {
  connectedCallback() {
    this.session = (this.session ?? 0) + 1;
    this.locale = this.host.i18n.locale;
    this.text = TEXT[this.locale] ?? TEXT['en-US'];
    this.busy = false;
    this.confirming = false;
    this.reloadTimer = null;

    const root = this.shadowRoot ?? this.attachShadow({ mode: 'open' });
    root.innerHTML = TEMPLATE;
    const find = (selector) => root.querySelector(selector);
    this.nameLine = find('.name');
    this.removeButton = find('.remove');
    this.confirmHint = find('.confirm-hint');
    this.cancelButton = find('.cancel');
    this.confirmButton = find('.confirm');

    find('.title').textContent = this.text.title;
    this.nameLine.textContent = this.text.loading;
    find('.warning').textContent = this.text.warning;
    this.removeButton.textContent = this.text.remove;
    this.confirmHint.textContent = this.text.confirmHint;
    this.cancelButton.textContent = this.text.cancel;
    this.confirmButton.textContent = this.text.confirm;

    this.removeButton.addEventListener('click', () => this.setConfirming(true));
    this.cancelButton.addEventListener('click', () => this.setConfirming(false));
    this.confirmButton.addEventListener('click', () => this.confirmDelete());

    this.loadBangumi();
  }

  disconnectedCallback() {
    this.session = (this.session ?? 0) + 1;
    if (this.reloadTimer !== null) {
      clearTimeout(this.reloadTimer);
      this.reloadTimer = null;
    }
  }

  async loadBangumi() {
    const session = this.session;
    const id = this.context.bangumiId;
    try {
      const rule = await this.host.api.get(`/api/v1/bangumi/get/${id}`);
      if (!this.isConnected || this.session !== session) return;
      this.nameLine.textContent = [
        rule.official_title,
        rule.season != null ? `S${rule.season}` : null,
        rule.group_name,
        `ID ${id}`,
      ]
        .filter(Boolean)
        .join(' · ');
    } catch {
      if (!this.isConnected || this.session !== session) return;
      this.nameLine.textContent = `ID ${id}`;
      this.host.toast(this.text.loadFailed, 'error');
    }
  }

  setConfirming(confirming) {
    if (this.busy) return;
    this.confirming = confirming;
    this.removeButton.hidden = confirming;
    this.confirmHint.hidden = !confirming;
    this.cancelButton.hidden = !confirming;
    this.confirmButton.hidden = !confirming;
    if (confirming) this.cancelButton.focus();
  }

  async confirmDelete() {
    if (this.busy) return;
    const session = this.session;
    this.setBusy(true);
    try {
      const result = await this.host.api.delete(
        `bangumi/${this.context.bangumiId}?file=true`
      );
      const deleted = result?.deleted_records ?? 0;
      this.host.toast(this.text.done(deleted), 'info');
      if (!this.isConnected || this.session !== session) return;
      // 宿主没有让插件刷新番剧列表的接口，等提示显示后刷新页面
      this.reloadTimer = setTimeout(() => {
        this.reloadTimer = null;
        if (this.isConnected && this.session === session) location.reload();
      }, 1200);
    } catch (error) {
      const detail =
        error?.detail ||
        (this.locale === 'zh-CN'
          ? error?.msg_zh || error?.msg_en
          : error?.msg_en || error?.msg_zh) ||
        error?.message;
      const reason = detail ? `: ${detail}` : '';
      this.host.toast(this.text.failed + reason, 'error');
      if (this.isConnected && this.session === session) {
        this.setBusy(false);
      } else {
        this.busy = false;
      }
    }
  }

  setBusy(busy) {
    this.busy = busy;
    this.removeButton.disabled = busy;
    this.cancelButton.disabled = busy;
    this.confirmButton.disabled = busy;
    this.confirmButton.textContent = busy
      ? this.text.deleting
      : this.text.confirm;
  }
}

if (!customElements.get(ELEMENT)) {
  customElements.define(ELEMENT, OrganizedRecordsDelete);
}
