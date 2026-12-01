import { app } from "../../scripts/app.js";
import { api } from "../../scripts/api.js";
import { chainCallback, getAllGraphNodes, getWidgetByName } from "./utils.js";

// 无可见参数（预览模式）时标签行的默认起始高度（标题栏 + 输入槽的估算值）
const LiteGraphFallbackTop = 64;

/**
 * Format a date string using the given pattern (e.g. "yyyy-MM-dd").
 * Supports: yyyy, yy, MM, M, dd, d, hh, h, mm, m, ss, s
 */
function formatDate(text, date) {
  const pad = (n, len) => n.toString().padStart(len, "0");
  // Order matters: longer patterns first to avoid partial substring matches.
  // The original ComfyUI frontend uses the same ordered-alternation approach.
  return text
    .replace(/yyyy/g, () => date.getFullYear().toString())
    .replace(/yy/g, () => pad(date.getFullYear() % 100, 2))
    .replace(/MM/g, () => pad(date.getMonth() + 1, 2))
    .replace(/M/g, () => (date.getMonth() + 1).toString())
    .replace(/dd/g, () => pad(date.getDate(), 2))
    .replace(/d/g, () => date.getDate().toString())
    .replace(/hh/g, () => pad(date.getHours(), 2))
    .replace(/h/g, () => date.getHours().toString())
    .replace(/mm/g, () => pad(date.getMinutes(), 2))
    .replace(/m/g, () => date.getMinutes().toString())
    .replace(/ss/g, () => pad(date.getSeconds(), 2))
    .replace(/s/g, () => date.getSeconds().toString());
}

/**
 * Resolve %NodeTitle.WidgetName% placeholders in a string using the current graph.
 *
 * Patterns supported:
 *   %NodeTitle.WidgetName%  – widget value from a node (by title or "Node name for S&R")
 *   %date:format%           – current date/time formatted (e.g. %date:yyyy-MM-dd%)
 *   %width%, %height%       – left as-is, handled by the backend
 *
 * All other %text% patterns are passed through unchanged (they may be handled by
 * the backend's format_filename, e.g. %seed%, %model%, %pprompt%).
 */
function applyTextReplacements(value) {
  if (!value || typeof value !== "string" || !value.includes("%")) {
    return value;
  }

  // Collect all nodes from the entire graph hierarchy (including subgraphs)
  const allNodes = getAllGraphNodes(app.graph);

  return value.replace(/%([^%]+)%/g, function (match, text) {
    const split = text.split(".");
    if (split.length !== 2) {
      // Handle %date:format% patterns
      if (split[0].startsWith("date:")) {
        return formatDate(split[0].substring(5), new Date());
      }

      // %width% and %height% are left for the backend to handle
      if (text !== "width" && text !== "height") {
        console.warn(
          "[Save Image (LoraManager)] Unknown placeholder: %" + text + "%"
        );
      }
      return match;
    }

    // Try finding the node by its "Node name for S&R" property first
    let nodes = allNodes
      .filter((n) => n.node.properties?.["Node name for S&R"] === split[0])
      .map((n) => n.node);

    // Fall back to matching by node title
    if (!nodes.length) {
      nodes = allNodes
        .filter((n) => n.node.title === split[0])
        .map((n) => n.node);
    }

    if (!nodes.length) {
      console.warn(
        "[Save Image (LoraManager)] Node not found: " + split[0]
      );
      return match;
    }

    if (nodes.length > 1) {
      console.warn(
        "[Save Image (LoraManager)] Multiple nodes matched '" +
          split[0] +
          "', using first match"
      );
    }

    const node = nodes[0];
    const widget = node.widgets?.find((w) => w.name === split[1]);
    if (!widget) {
      console.warn(
        "[Save Image (LoraManager)] Widget '" +
          split[1] +
          "' not found on node " +
          split[0]
      );
      return match;
    }

    // Sanitize the value: replace characters invalid for filenames
    // eslint-disable-next-line no-control-regex
    return ((widget.value ?? "") + "").replaceAll(
      /[/?<>\\:*|"\x00-\x1F\x7F]/g,
      "_"
    );
  });
}

app.registerExtension({
  name: "LoraManager.SaveImageExtraOutput",

  async beforeRegisterNodeDef(nodeType, nodeData) {
    if (nodeData.name !== "Save Image (LoraManager)") {
      return;
    }

    // --- 顶部标签页：保存 | 预览 | PNG | JPG | WEBP | 设置 ---
    const TAB_DEFS = [
      { id: "save", label: "保存" },
      { id: "preview", label: "预览" },
      { id: "png", label: "PNG" },
      { id: "jpg", label: "JPG" },
      { id: "webp", label: "WEBP" },
      { id: "settings", label: "设置" }
    ];
    const FORMAT_TABS = { png: "png", jpg: "jpeg", webp: "webp" };
    const SETTINGS_WIDGETS = [
      "filename_prefix",
      "quality",
      "embed_workflow",
      "save_with_metadata",
      "add_loras_to_prompt",
      "add_counter_to_filename",
      "save_as_recipe",
      "lossless_webp"
    ];
    const ALWAYS_HIDDEN = ["webp_method", "jpeg_subsampling"];

    // 输出预览不再用前端 DOM 方案（hideOutputImages）：DOM 图片与节点高度互相撑，
    // 经 ResizeObserver 形成无限增长死循环。预览改由本扩展直接画在画布上，高度可控
    chainCallback(nodeType.prototype, "onNodeCreated", function () {
      const node = this;
      node.hideOutputImages = true;
      node.__lmImgs = null;

      const onExecutedImgs = (event) => {
        const d = event.detail;
        if (d.node !== node.id || !d.output?.images?.length) return;
        node.__lmImgs = d.output.images.map((src) => {
          const img = new Image();
          img.onload = () => node.graph?.setDirtyCanvas(true, true);
          img.src = api.apiURL("view?" + new URLSearchParams(src));
          return img;
        });
        if (node.graph) node.graph.setDirtyCanvas(true, true);
      };
      api.addEventListener("executed", onExecutedImgs);
      const origOnRemoved = node.onRemoved;
      node.onRemoved = function () {
        api.removeEventListener("executed", onExecutedImgs);
        return origOnRemoved?.apply(this, arguments);
      };

      // 永久隐藏：格式由标签页控制，细分参数暂不开放
      for (const name of ALWAYS_HIDDEN.concat(["file_format"])) {
        const w = getWidgetByName(node, name);
        if (w) w.hidden = true;
      }

      // 视图状态：save（保存参数）/ preview（纯预览）/ settings（设置面板）
      if (!node.properties.lmView) node.properties.lmView = "save";
      const applyView = () => {
        const view = node.properties.lmView || "save";
        const setVis = (name, vis) => {
          const w = getWidgetByName(node, name);
          if (w) w.hidden = !vis;
        };
        // 文件名、文件夹与全部开关参数统一在「设置」面板显示
        for (const name of SETTINGS_WIDGETS) setVis(name, view === "settings");
        if (node.graph) node.graph.setDirtyCanvas(true, true);
      };
      node.__lmApplyView = applyView;
      applyView();

      if (node.size && node.size[0] > 340) {
        node.size[0] = 340;
      }


      // Find the filename_prefix widget
      const widget = getWidgetByName(this, "filename_prefix");
      if (!widget) {
        console.warn(
          "[Save Image (LoraManager)] filename_prefix widget not found"
        );
        return;
      }

      // Override serialization to resolve %NodeTitle.WidgetName% placeholders
      widget.serializeValue = () => {
        return applyTextReplacements(widget.value);
      };

      // --- Conditional widget visibility for webp_method / jpeg_subsampling ---
      const formatWidget = getWidgetByName(this, "file_format");
      const webpMethodWidget = getWidgetByName(this, "webp_method");
      const jpegSubWidget = getWidgetByName(this, "jpeg_subsampling");

      const embedWorkflowWidget = getWidgetByName(this, "embed_workflow");
      const losslessWebpWidget = getWidgetByName(this, "lossless_webp");

      function updateFormatConditional() {
        // 永久隐藏：格式细分参数
        if (webpMethodWidget) {
          webpMethodWidget.disabled = true;
          webpMethodWidget.hidden = true;
        }
        if (jpegSubWidget) {
          jpegSubWidget.disabled = true;
          jpegSubWidget.hidden = true;
        }
        // JPG 后端不支持嵌入工作流 → 置灰；无损 WebP 仅 webp 格式生效
        const fmt = String(
          (formatWidget && formatWidget.value) || "png"
        ).toLowerCase();
        if (embedWorkflowWidget) {
          embedWorkflowWidget.disabled = fmt === "jpeg" || fmt === "jpg";
        }
        if (losslessWebpWidget) {
          losslessWebpWidget.disabled = fmt !== "webp";
        }
      }

      // Set initial state
      updateFormatConditional();

      // Watch for format changes
      if (formatWidget) {
        const origCallback = formatWidget.callback;
        formatWidget.callback = function (value) {
          origCallback?.call(this, value);
          updateFormatConditional();
        };
      }
    });

    // --- 标签行绘制：画在参数行下方，当前项琥珀高亮 ---
    const TAB_ROW_HEIGHT = 26;
    chainCallback(nodeType.prototype, "onDrawBackground", function (ctx) {
      const node = this;
      const view = node.properties.lmView || "save";
      const formatWidget = getWidgetByName(node, "file_format");
      const fmt = String(
        (formatWidget && formatWidget.value) || "png"
      ).toLowerCase();
      const fmtId = fmt === "jpeg" ? "jpg" : fmt;
      const visible = (node.widgets || []).filter((w) => !w.hidden);
      // 标签行画在最后一个可见参数之下，避免压住参数行
      let bottomY = LiteGraphFallbackTop;
      for (const w of visible) {
        if (w.last_y != null) {
          bottomY = Math.max(bottomY, w.last_y + (w.computedHeight || 24));
        }
      }
      const baseY = bottomY + 6;
      const width = node.size[0];
      const colW = width / TAB_DEFS.length;
      node.__lmTabTop = baseY;
      node.__lmTabHit = { y0: baseY, y1: baseY + TAB_ROW_HEIGHT };

      ctx.save();
      for (let i = 0; i < TAB_DEFS.length; i++) {
        const tab = TAB_DEFS[i];
        const x0 = i * colW;
        // 高亮规则：当前视图标签亮；「保存/设置」视图下当前格式也亮（格式在此有意义）；
        // 「预览」视图和「点了格式标签」时只亮一个
        let selected = tab.id === view;
        if (
          tab.id === fmtId &&
          !selected &&
          (view === "save" || view === "settings")
        ) {
          selected = true;
        }
        ctx.fillStyle = selected ? "#e8a03c" : "#3a3a44";
        ctx.fillRect(x0 + 1, baseY, colW - 2, TAB_ROW_HEIGHT);
        ctx.fillStyle = selected ? "#26201a" : "#9a9aa2";
        ctx.font = "12px Arial, sans-serif";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(tab.label, x0 + colW / 2, baseY + TAB_ROW_HEIGHT / 2);
      }
      ctx.restore();

      // 版本标记：用于确认浏览器加载的是最新前端代码
      ctx.save();
      ctx.fillStyle = "#7fdb7f";
      ctx.font = "10px Arial, sans-serif";
      ctx.textAlign = "right";
      ctx.textBaseline = "top";
      ctx.fillText("v4", width - 3, baseY + TAB_ROW_HEIGHT + 2);
      ctx.restore();

      // 画输出预览图（最后一张）：等比缩放，高度上限 220
      const imgs = node.__lmImgs;
      const img = imgs && imgs.length ? imgs[imgs.length - 1] : null;
      if (img && img.naturalWidth && img.naturalHeight) {
        const drawY = baseY + TAB_ROW_HEIGHT + 4;
        const maxW = width - 12;
        const maxH = 220;
        const scale = Math.min(
          maxW / img.naturalWidth,
          maxH / img.naturalHeight
        );
        const dw = img.naturalWidth * scale;
        const dh = img.naturalHeight * scale;
        try {
          ctx.drawImage(img, (width - dw) / 2, drawY, dw, dh);
        } catch (e) {
          /* 图片未就绪时忽略 */
        }
        const bottom = drawY + dh + 6;
        if (node.size[1] < bottom) node.size[1] = bottom;
      }

      // 只保证下限：标签行（和预览图）可见。上限不逐帧干预，
      // （逐帧钳制会阻止手动拉伸，且与前端 ResizeObserver 冲突导致越压越长）
      const need = baseY + TAB_ROW_HEIGHT + 6;
      if (node.size[1] < need) node.size[1] = need;
    });

    // --- 标签点击：event, pos(节点局部坐标), canvas；返回 true 拦截拖拽 ---
    chainCallback(nodeType.prototype, "onMouseDown", function (event, pos) {
      const node = this;
      const hit = node.__lmTabHit;
      if (!hit) return false;
      const localY = pos[1];
      if (localY < hit.y0 || localY > hit.y1) return false;
      const width = node.size[0];
      const localX = Math.max(0, Math.min(pos[0], width - 0.01));
      const index = Math.floor(localX / (width / TAB_DEFS.length));
      const tab = TAB_DEFS[Math.min(TAB_DEFS.length - 1, Math.max(0, index))];

      if (tab.id === "save" || tab.id === "preview" || tab.id === "settings") {
        node.properties.lmView = tab.id;
        if (node.__lmApplyView) node.__lmApplyView();
      } else {
        // 格式标签：改格式，同时把它作为当前视图（高亮跟着走，一次只亮一个）
        const formatWidget = getWidgetByName(node, "file_format");
        if (formatWidget) {
          formatWidget.value = FORMAT_TABS[tab.id] || "png";
          if (typeof formatWidget.callback === "function") {
            formatWidget.callback.call(formatWidget, formatWidget.value);
          }
        }
        node.properties.lmView = tab.id;
        if (node.__lmApplyView) node.__lmApplyView();
      }
      if (node.graph) node.graph.setDirtyCanvas(true, true);
      return true;
    });
  },
});
