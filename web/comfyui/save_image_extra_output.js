import { app } from "../../scripts/app.js";
import { api } from "../../scripts/api.js";
import { chainCallback, getAllGraphNodes, getWidgetByName } from "./utils.js";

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

    // ===== 预览 Widget（参考 xzg 最终输出图片节点的成熟模式）=====
    // 要点：1) hideOutputImages 停用前端 DOM 图片区——DOM 图片与节点高度经
    // ResizeObserver 互相撑，形成无限增长死循环；2) 预览做成 custom widget，
    // 用 computeLayoutSize 向前端声明布局契约（前端按契约分配空间、不回写内容高度），
    // draw() 里画标签行与预览图，全程不修改 node.size，高度天然稳定。
    const TAB_ROW_HEIGHT = 24;
    const PREVIEW_MIN_H = 180;

    class LmSavePreviewWidget {
      constructor(name, node) {
        this.type = "custom";
        this.name = name;
        this.node = node;
        this._value = { images: [] };
        this.options = { serialize: false };
        // Nodes 2.0 布局契约：声明最小空间，前端据此分配，不回写内容高度
        this.computeLayoutSize = () => ({ minHeight: PREVIEW_MIN_H, minWidth: 0 });
      }

      get value() {
        return this._value;
      }
      set value(v) {
        this._value.images = Array.isArray(v) ? v : v?.images || [];
      }

      _ensureImg(imgData) {
        if (!imgData || (imgData.img && imgData.img.naturalWidth)) return;
        if (imgData._loading) return;
        imgData._loading = true;
        const img = new Image();
        img.onload = () => {
          this.node.graph?.setDirtyCanvas(true, true);
          this.triggerDraw?.();
        };
        img.src = imgData.url;
        imgData.img = img;
      }

      setImages(descs) {
        this._value.images = descs || [];
        if (this._value.images.length) {
          // 只预加载最后一张（当前显示的）
          this._ensureImg(this._value.images[this._value.images.length - 1]);
        }
        this.node.graph?.setDirtyCanvas(true, true);
        this.triggerDraw?.();
      }

      computeSize(width) {
        const ns = this.node.size;
        const h =
          Array.isArray(ns) && isFinite(ns[1]) ? ns[1] : PREVIEW_MIN_H + 40;
        return [typeof width === "number" ? width : 270, h];
      }

      draw(ctx, node, width, y) {
        const view = node.properties.lmView || "save";
        const formatWidget = getWidgetByName(node, "file_format");
        const fmt = String(
          (formatWidget && formatWidget.value) || "png"
        ).toLowerCase();
        const fmtId = fmt === "jpeg" ? "jpg" : fmt;

        // ── 标签行（画在本 widget 区域顶部）──
        const colW = width / TAB_DEFS.length;
        node.__lmTabHit = { y0: y, y1: y + TAB_ROW_HEIGHT };
        ctx.save();
        for (let i = 0; i < TAB_DEFS.length; i++) {
          const tab = TAB_DEFS[i];
          const x0 = i * colW;
          // 高亮规则：当前视图亮；「保存/设置」视图下当前格式也亮；其余单亮
          let selected = tab.id === view;
          if (
            tab.id === fmtId &&
            !selected &&
            (view === "save" || view === "settings")
          ) {
            selected = true;
          }
          ctx.fillStyle = selected ? "#e8a03c" : "#3a3a44";
          ctx.fillRect(x0 + 1, y, colW - 2, TAB_ROW_HEIGHT);
          ctx.fillStyle = selected ? "#26201a" : "#9a9aa2";
          ctx.font = "12px Arial, sans-serif";
          ctx.textAlign = "center";
          ctx.textBaseline = "middle";
          ctx.fillText(tab.label, x0 + colW / 2, y + TAB_ROW_HEIGHT / 2);
        }
        // 版本标记：确认浏览器加载的是最新前端代码
        ctx.fillStyle = "#7fdb7f";
        ctx.font = "10px Arial, sans-serif";
        ctx.textAlign = "right";
        ctx.textBaseline = "top";
        ctx.fillText("v5", width - 3, y + TAB_ROW_HEIGHT + 2);
        ctx.restore();

        // ── 预览区：填满标签行以下的剩余空间，全程不修改 node.size ──
        const areaTop = y + TAB_ROW_HEIGHT + 6;
        const areaH = Math.max(60, (node.size?.[1] || 300) - areaTop - 10);
        const areaW = width - 12;
        const imgs = this._value.images;
        const imgData = imgs.length ? imgs[imgs.length - 1] : null;
        this._ensureImg(imgData);
        ctx.save();
        ctx.fillStyle = "#1f1f1f";
        ctx.fillRect(6, areaTop, areaW, areaH);
        if (imgData?.img?.naturalWidth && imgData.img.naturalHeight) {
          const scale = Math.min(
            areaW / imgData.img.naturalWidth,
            areaH / imgData.img.naturalHeight
          );
          const dw = imgData.img.naturalWidth * scale;
          const dh = imgData.img.naturalHeight * scale;
          try {
            ctx.drawImage(
              imgData.img,
              6 + (areaW - dw) / 2,
              areaTop + (areaH - dh) / 2,
              dw,
              dh
            );
          } catch (e) {
            /* 图片未就绪时忽略 */
          }
        } else {
          ctx.fillStyle = "#666";
          ctx.font = "12px Arial, sans-serif";
          ctx.textAlign = "center";
          ctx.textBaseline = "middle";
          ctx.fillText("输出预览区（生成后显示）", width / 2, areaTop + areaH / 2);
        }
        ctx.restore();
      }
    }

    chainCallback(nodeType.prototype, "onNodeCreated", function () {
      const node = this;
      // 停用前端 DOM 图片区（死循环根源），预览走上方自绘 widget
      node.hideOutputImages = true;

      const previewWidget = new LmSavePreviewWidget("lm_preview", node);
      node.addCustomWidget(previewWidget);

      // xzg 同款防御：前端会把 widget.width 写成面板侧行宽，导致绘制区溢出/随面板抖动。
      // 锁成只读访问器，始终跟随节点实际宽度。
      Object.defineProperty(previewWidget, "width", {
        configurable: true,
        get() {
          return node.size?.[0] || 340;
        },
        set(_) {},
      });
      // 确保预览 widget 排在 widgets 数组最后（其余参数在上）
      if (node.widgets) {
        node.widgets = [
          ...node.widgets.filter((w) => w !== previewWidget),
          previewWidget,
        ];
      }

      node.__lmPreviewWidget = previewWidget;

      const onExecutedImgs = (event) => {
        const d = event.detail;
        if (d.node !== node.id || !d.output?.images?.length) return;
        previewWidget.setImages(
          d.output.images.map((src) => ({
            url: api.apiURL("view?" + new URLSearchParams(src)),
            name: src.filename,
          }))
        );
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

    // 关键防御（照抄 xzg）：前端在节点有 ui.images 后会偷偷追加 $$canvas-image-preview
    // 虚拟 widget 并回写 this.imgs，hideOutputImages 只在创建时设一次挡不住——
    // 每帧清掉，才不会在自定义预览之上叠一个由 ResizeObserver 撑高的 DOM 图片。
    chainCallback(nodeType.prototype, "onDrawBackground", function () {
      const node = this;
      if (node.imgs && node.imgs.length) node.imgs = [];
      if (node.widgets) {
        const vi = node.widgets.findIndex(
          (w) => w && w.name === "$$canvas-image-preview"
        );
        if (vi >= 0) {
          const w = node.widgets[vi];
          if (w && typeof w.onRemove === "function") {
            try {
              w.onRemove();
            } catch (e) {
              /* ignore */
            }
          }
          node.widgets.splice(vi, 1);
        }
      }
    });

    // configure（工作流加载）后前端可能重置 hideOutputImages，再关一次
    chainCallback(nodeType.prototype, "onConfigure", function () {
      this.hideOutputImages = true;
    });

    // --- 标签点击：event, pos(节点局部坐标), canvas；返回 true 拦截拖拽 ---
    // 命中区 __lmTabHit 由预览 widget 的 draw() 在绘制时记录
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
