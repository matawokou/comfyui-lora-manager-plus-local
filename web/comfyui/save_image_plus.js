// Save Image Plus (LoraManager): one compact DOM card in place of the widget
// stack. Self-contained - no import from the AusBoss pack. The standard
// widgets stay the source of truth and keep their serialized order; the card
// only reads and writes them. The output picture is drawn by ComfyUI's own
// preview panel below the card.

import { app } from "../../scripts/app.js";

const NODE_CLASS = "Save Image Plus (LoraManager)";
const EXT_NAME = "LoraManager.SaveImagePlus";
const WIDGET_NAME = "lm_save_image_plus_card";
const CSS_ID = "lm-save-image-plus-css";
const NODE_MIN_WIDTH = 340;
const CARD_HEIGHT = 288;
const WRAPPER_INSET = 16;
const BRAND = "#00b4aa";
const FONT = `-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif`;
const MONO = `ui-monospace,SFMono-Regular,Menlo,Consolas,monospace`;

// Hidden widgets stay in node.widgets (serialization by position is kept),
// but they no longer draw or take layout space.
const HIDDEN = [
  "filename_prefix", "format", "save_metadata", "exact_name", "on_existing",
  "output_dir", "caption", "name_counter", "name_date", "name_time", "name_size",
  "name_batch", "autosave", "civitai_info", "preview", "step_preview",
  "filename", "caption_text",
];
const OPTIONAL_SLOTS = ["output_dir", "filename", "caption_text", "caption"];

const FORMAT_LABELS = { png: "PNG", jpeg: "JPG", "webp lossless": "WebP", "jxl lossless": "JXL" };
const FORMAT_EXTENSIONS = { png: "png", jpeg: "jpg", "webp lossless": "webp", "jxl lossless": "jxl" };
const TAGS = [
  { key: "name_counter", label: "Counter", title: "Append the next free five-digit number. On is collision-safe." },
  { key: "name_date", label: "Date", title: "Append the local save date as YYYY-MM-DD." },
  { key: "name_time", label: "Time", title: "Append the local save time as HH-mm-ss." },
  { key: "name_size", label: "Size", title: "Append the image dimensions as WIDTHxHEIGHT." },
  { key: "name_batch", label: "Batch #", title: "For a batch, append b001, b002... so each frame's position is visible." },
];
const NAME_TITLE = "The local filename; subfolders allowed. Name tags are appended. Ignored when exact_name is set or filename is linked.";

function ensureCss() {
  if (document.getElementById(CSS_ID)) return;
  const style = document.createElement("style");
  style.id = CSS_ID;
  style.textContent = `
.lm-save{box-sizing:border-box;width:100%;height:100%;display:flex;flex-direction:column;gap:5px;padding:7px 9px;overflow:hidden;border:1px solid rgba(0,180,170,.22);border-radius:8px;background:rgba(0,0,0,.28);font:12px/1.3 ${FONT};color:#c8dddd;pointer-events:none}
.lm-save-cap{height:14px;flex:none;color:#5f7674;font-size:9.5px;letter-spacing:.12em;text-transform:uppercase;user-select:none}
.lm-save-row{display:flex;align-items:center;gap:6px;flex:none;height:26px;pointer-events:auto}
.lm-save .lm-card-seg.lm-save-format{height:28px;flex:none;pointer-events:auto}
.lm-save .lm-save-format button{font-size:11.5px}
.lm-card-seg{display:grid;grid-auto-flow:column;grid-auto-columns:1fr;width:100%;height:24px;padding:2px;box-sizing:border-box;border:1px solid transparent;border-radius:6px;background:#171b1e;pointer-events:auto}
.lm-card-seg button{min-width:0;border:none;border-radius:4px;padding:0 2px;background:transparent;color:#8ba3a1;font:600 11px/1 ${FONT};cursor:pointer;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.lm-card-seg button:hover{color:#fff}
.lm-card-seg button.on{background:${BRAND};color:#04201d}
.lm-card-seg.lm-card-bool button.on:first-child{background:#2b3238;color:#c8dddd}
.lm-save-tag{flex:none;color:${BRAND};font-size:11px;padding:0 4px;user-select:none}
.lm-save-preview{flex:none;padding:6px 9px;border:1px solid #2a3437;border-radius:6px;background:#0b0f10;font-family:${MONO};overflow:hidden;pointer-events:auto}
.lm-save-preview .folder{color:#5f7674;font-size:10px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.lm-save-preview .name{color:#d8ecea;font-size:12px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;margin-top:2px}
.lm-save-preview.saved .name{color:${BRAND}}
.lm-save-settings{display:flex;flex-direction:column;gap:6px;flex:none}
.lm-save-settings[hidden]{display:none}
.lm-save-toggle{height:22px;flex:none;padding:0 9px;border:1px solid #3a4047;border-radius:5px;background:transparent;color:#8ba3a1;font:600 10.5px/1 ${FONT};cursor:pointer;pointer-events:auto}
.lm-save-toggle:hover{color:#fff;border-color:${BRAND}}
.lm-save-toggle.on{background:rgba(0,180,170,.16);border-color:${BRAND};color:${BRAND}}
.lm-save-chips{display:flex;flex-wrap:wrap;gap:5px;flex:none;pointer-events:auto}
.lm-save-chip{height:22px;padding:0 9px;border:1px solid #3a4047;border-radius:6px;background:transparent;color:#8ba3a1;font:600 10.5px/1 ${FONT};cursor:pointer;white-space:nowrap}
.lm-save-chip:hover{color:#fff;border-color:${BRAND}}
.lm-save-chip.on{background:${BRAND};border-color:${BRAND};color:#04201d}
.lm-save-chips.off .lm-save-chip{opacity:.4;pointer-events:none}
.lm-save-embed-label{flex:none;color:#8ba3a1;font-size:11px;white-space:nowrap;user-select:none}
.lm-save-half{display:flex;align-items:center;gap:6px;flex:1 1 auto;min-width:0}
.lm-save-half .lm-card-seg{flex:1 1 0;min-width:0}
.lm-save-switches{gap:8px}
.lm-save-switches .lm-card-seg{height:22px}
.lm-save-half.embed{flex-grow:1.5}
.lm-save-mini{display:flex;align-items:center;gap:5px;flex:none;pointer-events:auto}
.lm-save-mini-label{color:#8ba3a1;font-size:10.5px;white-space:nowrap;user-select:none}
.lm-save-mini-toggle{position:relative;width:30px;height:17px;flex:none;padding:0;border:1px solid #3a4047;border-radius:9px;background:#242a2f;cursor:pointer;transition:background .12s,border-color .12s}
.lm-save-mini-toggle::after{content:"";position:absolute;top:2px;left:2px;width:11px;height:11px;border-radius:50%;background:#8ba3a1;transition:left .12s,background .12s}
.lm-save-mini-toggle:hover{border-color:${BRAND}}
.lm-save-mini-toggle.on{border-color:${BRAND};background:rgba(0,180,170,.28)}
.lm-save-mini-toggle.on::after{left:15px;background:${BRAND}}
.lm-card-text{flex:1 1 auto;min-width:0;height:24px;padding:0 8px;border:1px solid #3a4047;border-radius:5px;background:#171b1e;color:#d8ecea;font:12px/1 ${MONO};pointer-events:auto}
.lm-card-text:focus{outline:none;border-color:${BRAND}}
.lm-card-btn{height:24px;flex:none;padding:0 8px;border:1px solid #3a4047;border-radius:5px;background:transparent;color:#8ba3a1;font:600 10.5px/1 ${FONT};cursor:pointer;pointer-events:auto}
.lm-card-btn:hover{color:#fff;border-color:${BRAND}}
`;
  document.head.append(style);
}

const el = (tag, className = "", text) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
};

function widget(node, name) {
  return node.widgets?.find((item) => item.name === name) ?? null;
}
function value(node, name, fallback) {
  const target = widget(node, name);
  return target ? target.value : fallback;
}
function setValue(node, name, next) {
  const target = widget(node, name);
  if (!target || target.value === next) return false;
  target.value = next;
  target.callback?.(next, app.canvas, node);
  node.graph?.setDirtyCanvas?.(true, true);
  return true;
}
function hideWidget(w) {
  if (!w || w.__lmHidden) return;
  w.__lmHidden = true;
  w.__lmStash = { computeSize: w.computeSize, computeLayoutSize: w.computeLayoutSize, draw: w.draw, hidden: w.hidden };
  w.hidden = true;
  if (w.options) w.options.hidden = true;
  w.computeSize = () => [0, -4];
  w.computeLayoutSize = () => ({ minWidth: 0, minHeight: 0 });
  w.draw = () => {};
}
function chainCallback(object, property, callback) {
  const original = object[property];
  object[property] = function (...args) {
    const result = original?.apply(this, args);
    callback.apply(this, args);
    return result;
  };
}
function keepKeyInField(event) {
  if (["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Backspace", "Delete"].includes(event.key)) {
    event.stopPropagation();
  }
}

const pad = (n, width) => String(n).padStart(width, "0");
function localDate(now) { return `${now.getFullYear()}-${pad(now.getMonth() + 1, 2)}-${pad(now.getDate(), 2)}`; }
function localTime(now) { return `${pad(now.getHours(), 2)}-${pad(now.getMinutes(), 2)}-${pad(now.getSeconds(), 2)}`; }
function stripExtension(name) { return String(name ?? "").replace(/\.(avif|bmp|gif|jpe?g|jxl|png|tiff?|webp)$/i, ""); }
function namingMode(values) {
  if (values.filenameLinked) return "linked";
  if (String(values.exact_name ?? "").trim()) return "exact";
  return "local";
}
function previewFolder(values) {
  const folder = String(values.output_dir ?? "").trim().replace(/\\/g, "/");
  const prefix = String(values.filename_prefix ?? "").trim().replace(/\\/g, "/");
  const mode = namingMode(values);
  const prefixFolder = mode === "local" ? prefix.split("/").filter((p) => p && p !== ".").slice(0, -1).join("/") : "";
  if (/^(\/|~)/.test(folder) || folder.includes(":") || folder.split("/").includes("..")) {
    return "Not saved: use a subfolder of ComfyUI/output";
  }
  const segments = ["ComfyUI/output", folder.replace(/^\/+|\/+$/g, "")];
  if (prefixFolder) segments.push(prefixFolder);
  return segments.filter(Boolean).join("/") + "/";
}
function previewName(values, now = new Date()) {
  const ext = FORMAT_EXTENSIONS[values.format] ?? "png";
  const mode = namingMode(values);
  if (mode === "linked") return `{{filename}}.${ext}`;
  if (mode === "exact") return `${stripExtension(String(values.exact_name).trim())}.${ext}`;
  const prefix = String(values.filename_prefix ?? "").trim().replace(/\\/g, "/");
  const base = prefix.split("/").filter((p) => p && p !== ".").pop() || "image";
  const parts = [base];
  if (values.name_date) parts.push(localDate(now));
  if (values.name_time) parts.push(localTime(now));
  if (values.name_size) parts.push("WxH");
  if (values.name_counter) parts.push("#####");
  if (values.name_batch) parts.push("b###");
  return `${parts.join("_")}.${ext}`;
}

function textField(state, name, placeholder, title) {
  const input = el("input", "lm-card-text");
  input.type = "text";
  input.placeholder = placeholder;
  input.title = title;
  input.spellcheck = false;
  const target = () => input.dataset.target || name;
  const commit = () => {
    if (input.disabled) return;
    if (setValue(state.node, target(), input.value.trim())) state.savedPath = null;
    state.refresh();
  };
  input.addEventListener("change", commit);
  input.addEventListener("blur", commit);
  input.addEventListener("keydown", (event) => {
    keepKeyInField(event);
    if (event.key === "Enter") input.blur();
    if (event.key === "Escape") { input.value = String(value(state.node, target(), "")); input.blur(); }
  });
  return input;
}

function buildCard(node) {
  ensureCss();
  const root = el("div", "lm-save");
  const state = { node, root, savedPath: null, alive: true };
  node.__lmSaveImagePlus = state;
  for (const name of HIDDEN) {
    const target = widget(node, name);
    if (!target) continue;
    hideWidget(target);
    if (target.element) target.element.style.display = "none";
  }

  // Settings toggle and its folded panel (folder / filename / path / tags).
  const settingsToggle = el("button", "lm-save-toggle", "设置");
  settingsToggle.type = "button";
  settingsToggle.title = "Show or hide the folder, filename, path preview and name tags";
  const settings = el("div", "lm-save-settings");
  settings.hidden = true;
  settingsToggle.addEventListener("click", () => {
    settings.hidden = !settings.hidden;
    settingsToggle.classList.toggle("on", !settings.hidden);
    state.refresh();
    node.setDirtyCanvas?.(true, true);
  });
  root.append(settings);

  settings.append(el("div", "lm-save-cap", "Folder"));
  const folderRow = el("div", "lm-save-row");
  const folder = textField(state, "output_dir", "ComfyUI/output", "Subfolder of ComfyUI/output, e.g. sets/portraits. Empty saves to the output folder itself.");
  folderRow.append(folder);
  settings.append(folderRow);

  settings.append(el("div", "lm-save-cap", "Filename"));
  const nameRow = el("div", "lm-save-row");
  const nameField = textField(state, "filename_prefix", "image", NAME_TITLE);
  const nameTag = el("span", "lm-save-tag", "");
  nameRow.append(nameField, nameTag);
  settings.append(nameRow);

  settings.append(el("div", "lm-save-cap", "Path preview"));
  const preview = el("div", "lm-save-preview");
  const previewFolderLine = el("div", "folder");
  const previewNameLine = el("div", "name");
  preview.append(previewFolderLine, previewNameLine);
  preview.title = "The name this save will produce; after a run, the first file it actually wrote.";
  settings.append(preview);

  const chips = el("div", "lm-save-chips");
  const chipButtons = new Map();
  for (const tag of TAGS) {
    const chip = el("button", "lm-save-chip", tag.label);
    chip.type = "button"; chip.title = tag.title;
    chip.addEventListener("click", () => {
      setValue(node, tag.key, !Boolean(value(node, tag.key, false)));
      state.refresh();
    });
    chips.append(chip); chipButtons.set(tag.key, chip);
  }
  settings.append(chips);

  // Format row.
  const seg = el("div", "lm-card-seg lm-save-format");
  const formatButtons = new Map();
  for (const [key, label] of Object.entries(FORMAT_LABELS)) {
    const button = el("button", "", label);
    button.type = "button";
    button.title = key === "jpeg" ? "Smallest universal format (quality 95). No alpha; parameters ride in EXIF." : key;
    button.addEventListener("click", () => { setValue(node, "format", key); state.savedPath = null; state.refresh(); });
    seg.append(button); formatButtons.set(key, button);
  }
  root.append(seg);

  // Embed / Auto save / preview toggles / settings, all on one row.
  const embedRow = el("div", "lm-save-row");
  const embedSeg = el("div", "lm-card-seg lm-card-bool");
  embedSeg.setAttribute("role", "radiogroup");
  const embedButtons = new Map();
  const embedChoices = [
    ["off", "Off", false, false],
    ["on", "On", true, false],
    ["civitai", "Civitai", true, true],
  ];
  for (const [key, text, embed, civitai] of embedChoices) {
    const button = el("button", "", text);
    button.type = "button";
    button.addEventListener("click", () => {
      setValue(node, "save_metadata", embed);
      setValue(node, "civitai_info", civitai);
      state.refresh();
    });
    embedSeg.append(button); embedButtons.set(key, button);
  }
  const embedHalf = el("div", "lm-save-half embed");
  embedHalf.append(el("span", "lm-save-embed-label", "Embed"), embedSeg);
  embedRow.classList.add("lm-save-switches");
  embedRow.append(embedHalf);

  const autoHalf = el("div", "lm-save-half");
  const autoSeg = el("div", "lm-card-seg lm-card-bool");
  const autoButtons = new Map();
  for (const [on, text] of [[false, "Off"], [true, "On"]]) {
    const button = el("button", "", text);
    button.type = "button";
    button.title = "On: save every run. Off: only show pictures on the node.";
    button.addEventListener("click", () => { setValue(node, "autosave", on); state.savedPath = null; state.refresh(); });
    autoSeg.append(button); autoButtons.set(on, button);
  }
  autoHalf.append(el("span", "lm-save-embed-label", "Auto save"), autoSeg);
  embedRow.append(autoHalf);

  const miniToggles = new Map();
  for (const [name, label, title] of [
    ["step_preview", "预览步骤", "Show step pictures while generating (display only)."],
    ["preview", "预览", "Show the saved image on the node (display only)."],
  ]) {
    const mini = el("div", "lm-save-mini");
    const toggle = el("button", "lm-save-mini-toggle");
    toggle.type = "button"; toggle.title = title;
    toggle.addEventListener("click", () => { setValue(node, name, !Boolean(value(node, name, false))); state.refresh(); });
    mini.append(el("span", "lm-save-mini-label", label), toggle);
    embedRow.append(mini);
    miniToggles.set(name, toggle);
  }
  embedRow.append(settingsToggle);
  root.append(embedRow);

  root.addEventListener("pointerdown", (event) => {
    if (event.target.closest("button,input,select")) event.stopPropagation();
  });

  state.refresh = () => {
    if (!state.alive) return;
    const values = {};
    for (const name of HIDDEN) values[name] = value(node, name, undefined);
    values.filenameLinked = Boolean(node.inputs?.some((i) => i?.name === "filename" && i.link != null));
    for (const [name, toggle] of miniToggles) toggle.classList.toggle("on", Boolean(values[name]));
    const mode = namingMode(values);
    if (document.activeElement !== folder) folder.value = String(values.output_dir ?? "");
    nameRow.classList.toggle("linked", mode === "linked");
    nameField.disabled = mode === "linked";
    if (mode === "linked") {
      nameField.value = "{{filename}}"; nameTag.textContent = "linked";
    } else if (mode === "exact") {
      if (document.activeElement !== nameField) nameField.value = String(values.exact_name ?? "");
      nameTag.textContent = "exact";
    } else {
      if (document.activeElement !== nameField) nameField.value = String(values.filename_prefix ?? "");
      nameTag.textContent = "";
    }
    nameField.dataset.target = mode === "exact" ? "exact_name" : "filename_prefix";
    if (state.savedPath) {
      const slash = state.savedPath.lastIndexOf("/");
      previewFolderLine.textContent = slash >= 0 ? `ComfyUI/output/${state.savedPath.slice(0, slash + 1)}` : "ComfyUI/output/";
      previewNameLine.textContent = state.savedPath.slice(slash + 1);
      preview.classList.add("saved");
    } else {
      previewFolderLine.textContent = previewFolder(values);
      previewNameLine.textContent = previewName(values);
      preview.classList.remove("saved");
    }
    const chipsEnabled = mode === "local";
    chips.classList.toggle("off", !chipsEnabled);
    for (const [key, chip] of chipButtons) chip.classList.toggle("on", Boolean(values[key]));
    for (const [key, button] of formatButtons) button.classList.toggle("on", values.format === key);
    const embed = !values.save_metadata ? "off" : values.civitai_info ? "civitai" : "on";
    for (const [key, button] of embedButtons) button.classList.toggle("on", key === embed);
    const auto = values.autosave !== false;
    for (const [on, button] of autoButtons) button.classList.toggle("on", on === auto);
  };

  const domWidget = node.addDOMWidget(WIDGET_NAME, WIDGET_NAME, root, {
    serialize: false,
    hideOnZoom: false,
    getMinHeight: () => CARD_HEIGHT + WRAPPER_INSET,
  });
  domWidget.serialize = false;
  // Fixed contract: the output preview panel uses node.computeSize() as its
  // floor. A dynamic height here makes the node balloon after a run.
  domWidget.computeSize = (width) => [
    Math.max(NODE_MIN_WIDTH, Number(width || node.size?.[0] || NODE_MIN_WIDTH)),
    CARD_HEIGHT + WRAPPER_INSET,
  ];
  domWidget.options.minNodeSize = [NODE_MIN_WIDTH, 120];

  for (const name of HIDDEN) {
    const target = widget(node, name);
    if (target) chainCallback(target, "callback", () => state.refresh());
  }

  const sanitizeInputs = () => {
    if (!Array.isArray(node.inputs)) return;
    const keep = node.inputs.filter((input) => {
      if (input.name === "images") return true;
      if (OPTIONAL_SLOTS.includes(input.name)) return input.link != null;
      return true;
    });
    if (keep.length !== node.inputs.length) {
      node.inputs = keep;
      node.setDirtyCanvas?.(true, true);
    }
  };
  node.__lmSanitizeInputs = sanitizeInputs;
  sanitizeInputs();
  setTimeout(sanitizeInputs, 0);

  chainCallback(node, "onConfigure", () => queueMicrotask(() => {
    for (const name of HIDDEN) { const target = widget(node, name); if (target) { hideWidget(target); if (target.element) target.element.style.display = "none"; } }
    sanitizeInputs();
    state.savedPath = null; state.refresh();
  }));
  chainCallback(node, "onConnectionsChange", () => queueMicrotask(() => { sanitizeInputs(); state.refresh(); }));
  chainCallback(node, "onExecuted", (output) => {
    const saved = output?.ausboss_saved_path?.[0];
    state.savedPath = typeof saved === "string" && saved ? saved : null;
    state.refresh();
  });
  chainCallback(node, "onRemoved", () => { state.alive = false; });
  state.refresh();
  node.setSize?.([Math.max(node.size?.[0] || 0, NODE_MIN_WIDTH), node.computeSize?.()[1] || CARD_HEIGHT]);
  return state;
}

app.registerExtension({
  name: EXT_NAME,
  beforeRegisterNodeDef(nodeType, nodeData) {
    if (nodeData?.name !== NODE_CLASS) return;
    chainCallback(nodeType.prototype, "onNodeCreated", function () {
      if (this.__lmSaveImagePlus) return;
      buildCard(this);
    });
  },
});
