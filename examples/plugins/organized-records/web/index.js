// 番剧卡片上的「删除」按钮：确认后经插件路由删除番剧，并清理整理记录。
const ELEMENT = 'ab-plugin-organized-records';

const TEXT = {
  'zh-CN': {
    remove: '删除',
    title: '删除番剧与整理记录？',
    warning: '将删除这条规则及其对应的整理记录。此操作无法撤销。',
    deleteFiles: '同时删除种子和已下载文件',
    fileWarning:
      '注意：同一保存目录下其它规则的种子和文件也会被删除，但其它规则的整理记录不会一并清理。',
    cancel: '取消',
    confirm: '确认删除',
    deleting: '删除中…',
    done: (n) => `已删除，清理了 ${n} 条整理记录`,
    failed: '删除失败',
    loadFailed: '无法读取番剧信息',
  },
  'en-US': {
    remove: 'Delete',
    title: 'Delete bangumi and records?',
    warning: 'This deletes the rule and its organized records. This cannot be undone.',
    deleteFiles: 'Also delete torrents and downloaded files',
    fileWarning:
      'Warning: torrents and files of other rules in the same save folder will also be deleted, while their organized records will remain.',
    cancel: 'Cancel',
    confirm: 'Delete',
    deleting: 'Deleting…',
    done: (n) => `Deleted, ${n} organized record(s) removed`,
    failed: 'Delete failed',
    loadFailed: 'Could not load the bangumi',
  },
};

const TEMPLATE = `
  <style>
    button {
      padding: 4px 10px; border: 1px solid var(--ab-color-border);
      border-radius: var(--ab-radius-sm); background: var(--ab-color-surface);
      color: var(--ab-color-text); font: inherit; font-size: 12px; cursor: pointer;
    }
    button:focus-visible { outline: 2px solid var(--ab-color-primary); outline-offset: 2px; }
    button:disabled { opacity: 0.6; cursor: default; }
    .danger { color: var(--ab-color-danger); border-color: var(--ab-color-danger); }
    dialog {
      box-sizing: border-box; width: min(400px, calc(100vw - 32px)); padding: 20px;
      border: 1px solid var(--ab-color-border); border-radius: var(--ab-radius-md);
      background: var(--ab-color-surface); color: var(--ab-color-text);
      font-family: var(--ab-font-family); text-align: left;
    }
    dialog::backdrop { background: rgb(0 0 0 / 50%); }
    h2 { margin: 0 0 12px; font-size: 16px; }
    p { margin: 0 0 12px; font-size: 13px; line-height: 1.6; overflow-wrap: anywhere; }
    .name { font-weight: 600; }
    .option {
      display: flex; align-items: center; gap: 8px;
      margin: 0 0 8px; font-size: 13px; cursor: pointer; user-select: none;
    }
    .option input { margin: 0; accent-color: var(--ab-color-danger); cursor: pointer; }
    .option input:disabled { cursor: default; }
    .file-warning { color: var(--ab-color-danger); font-size: 12px; }
    .actions { display: flex; justify-content: flex-end; gap: 8px; margin-top: 16px; }
  </style>
  <button type="button" class="open danger"></button>
  <dialog aria-labelledby="title">
    <h2 id="title"></h2>
    <p class="name"></p>
    <p class="warning"></p>
    <label class="option">
      <input type="checkbox" class="delete-files" />
      <span class="delete-files-label"></span>
    </label>
    <p class="file-warning" hidden></p>
    <div class="actions">
      <button type="button" class="cancel" autofocus></button>
      <button type="button" class="confirm danger"></button>
    </div>
  </dialog>
`;

class OrganizedRecordsDelete extends HTMLElement {
  connectedCallback() {
    this.session = (this.session ?? 0) + 1;
    this.locale = this.host.i18n.locale;
    this.text = TEXT[this.locale] ?? TEXT['en-US'];
    this.busy = false;
    this.reloadTimer = null;
    const root = this.shadowRoot ?? this.attachShadow({ mode: 'open' });
    root.innerHTML = TEMPLATE;
    const find = (selector) => root.querySelector(selector);
    this.openButton = find('.open');
    this.dialog = find('dialog');
    this.nameLine = find('.name');
    this.deleteFilesInput = find('.delete-files');
    this.fileWarning = find('.file-warning');
    this.cancelButton = find('.cancel');
    this.confirmButton = find('.confirm');

    this.openButton.textContent = this.text.remove;
    find('h2').textContent = this.text.title;
    find('.warning').textContent = this.text.warning;
    find('.delete-files-label').textContent = this.text.deleteFiles;
    this.fileWarning.textContent = this.text.fileWarning;
    this.cancelButton.textContent = this.text.cancel;
    this.confirmButton.textContent = this.text.confirm;

    this.openButton.addEventListener('click', () => this.ask());
    this.deleteFilesInput.addEventListener('change', () => {
      this.fileWarning.hidden = !this.deleteFilesInput.checked;
    });
    this.cancelButton.addEventListener('click', () => this.dialog.close());
    this.confirmButton.addEventListener('click', () => this.confirmDelete());
    // 删除进行中不允许按 Esc 关闭
    this.dialog.addEventListener('cancel', (event) => {
      if (this.busy) event.preventDefault();
    });
  }

  disconnectedCallback() {
    this.session = (this.session ?? 0) + 1;
    if (this.reloadTimer !== null) {
      clearTimeout(this.reloadTimer);
      this.reloadTimer = null;
    }
  }

  async ask() {
    // 一张卡片可能合并了多条规则，确认框写明实际要删的是哪一条
    const session = this.session;
    this.openButton.disabled = true;
    try {
      const id = this.context.bangumiId;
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
      this.deleteFilesInput.checked = false;
      this.fileWarning.hidden = true;
      this.dialog.showModal();
    } catch {
      if (this.isConnected && this.session === session) {
        this.host.toast(this.text.loadFailed, 'error');
      }
    } finally {
      if (this.isConnected && this.session === session) {
        this.openButton.disabled = false;
      }
    }
  }

  async confirmDelete() {
    if (this.busy) return;
    const session = this.session;
    const deleteFiles = Boolean(this.deleteFilesInput.checked);
    this.setBusy(true);
    try {
      const result = await this.host.api.delete(
        `bangumi/${this.context.bangumiId}?file=${deleteFiles ? 'true' : 'false'}`
      );
      const deleted = result?.deleted_records ?? 0;
      this.host.toast(this.text.done(deleted), 'info');
      if (!this.isConnected || this.session !== session) return;
      this.dialog.close();
      this.openButton.disabled = true;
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
    this.deleteFilesInput.disabled = busy;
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
