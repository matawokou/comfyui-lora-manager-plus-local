"""Save Image Plus (LoraManager).

A compact save node whose widget set matches the AusBoss Save Image card, so
the browser card can drive it one-for-one. The save logic is self-contained
(no dependency on the AusBoss pack): naming and encoding are inlined here,
and the generation metadata comes from LoraManager's own collector, so the
file keeps the prompt, workflow and Civitai resource fingerprints this pack
is good at.

Image in, image out: the input batch is returned unchanged so the node can
be wired into a chain after saving.
"""

from __future__ import annotations

import os
import re
from datetime import datetime
from pathlib import Path, PureWindowsPath
from typing import Any

import folder_paths  # pyright: ignore[reportMissingImports]
import torch
from PIL import Image

from ..metadata_collector import get_metadata
from ..metadata_collector.metadata_processor import MetadataProcessor
from .save_image import SaveImageLM

IMAGE_FORMATS = ("png", "jpeg", "webp lossless", "jxl lossless")
FORMAT_EXTENSIONS = {"png": "png", "jpeg": "jpg", "webp lossless": "webp", "jxl lossless": "jxl"}
IMAGE_EXTENSIONS = {".avif", ".bmp", ".gif", ".heic", ".heif", ".j2k", ".jp2", ".jpe", ".jpeg", ".jpf", ".jpg", ".jxl", ".pbm", ".pgm", ".png", ".ppm", ".tif", ".tiff", ".webp"}
EXISTING_POLICIES = ("overwrite", "skip", "error")
COUNTER_WIDTH = 5
BATCH_WIDTH = 3
OUTPUT_DIR_RULE = (
    "Save Image Plus saves only inside ComfyUI's output folder: output_dir takes a "
    "subfolder name such as sets/portraits, or stays empty for the output folder itself."
)


def step_preview_available() -> bool:
    """Step pictures need a non-none preview method on the server."""
    try:
        import comfy.cli_args as cli_args

        method = getattr(cli_args.args, "preview_method", None)
        return method not in (None, "", "none")
    except Exception:
        return False


def strip_image_extension(name: str) -> str:
    text = str(name or "").strip()
    suffix = Path(text).suffix.lower()
    if suffix in IMAGE_EXTENSIONS:
        return text[: -len(suffix)]
    return text


def sanitize_relative(name: str, source: str) -> str:
    """A widget value is attacker-controlled: keep it a safe relative subpath."""
    text = str(name or "").strip().replace("\\", "/")
    if not text:
        return ""
    if ":" in text or PureWindowsPath(text).drive or text.startswith("/"):
        raise ValueError(f"{source} must be a relative name, not a rooted path.")
    parts = [part for part in text.split("/") if part not in ("", ".")]
    if any(part == ".." for part in parts):
        raise ValueError(f"{source} may not contain '..'.")
    return "/".join(parts)


def resolve_output_root(output_dir: str, default_root: str | Path) -> Path:
    text = str(output_dir or "").strip()
    default = Path(default_root)
    if not text:
        return default
    written = text.replace("\\", "/")
    parts = [part for part in written.split("/") if part not in ("", ".")]
    if written.startswith(("/", "~")) or ":" in written or PureWindowsPath(text).drive or ".." in parts:
        raise ValueError(OUTPUT_DIR_RULE)
    if not parts:
        return default
    root = default.resolve()
    resolved = (root / "/".join(parts)).resolve()
    if resolved != root and root not in resolved.parents:
        raise ValueError(OUTPUT_DIR_RULE)
    return resolved


def require_output_path(path: Path, output_root: Path) -> Path:
    root = output_root.resolve()
    resolved = path.resolve()
    if root not in resolved.parents and resolved != root:
        raise ValueError("Save destination must stay inside ComfyUI's output folder.")
    return path


def fill_name_tokens(text: str, now: datetime, width: int, height: int) -> str:
    text = str(text or "")
    if "%" not in text:
        return text
    # ComfyUI-style date token: %date:hhmmss%, %date:yyyyMMdd%, etc.
    # ComfyUI uses yyyy/MM/dd/hh/mm/ss, which are not Python strftime codes.
    def _expand_date(match: re.Match) -> str:
        pattern = match.group(1)
        pattern = (pattern.replace("yyyy", "%Y").replace("MM", "%m")
                          .replace("dd", "%d").replace("hh", "%H")
                          .replace("mm", "%M").replace("ss", "%S"))
        return now.strftime(pattern)

    text = re.sub(r"%date:([^%]+)%", _expand_date, text)
    values = {
        "width": str(int(width)), "height": str(int(height)),
        "year": f"{now.year:04d}", "month": f"{now.month:02d}", "day": f"{now.day:02d}",
        "hour": f"{now.hour:02d}", "minute": f"{now.minute:02d}", "second": f"{now.second:02d}",
    }
    for name, value in values.items():
        text = text.replace(f"%{name}%", value)
    return text


def name_stem(base: str, flags: dict, now: datetime, width: int, height: int) -> str:
    parts = [base]
    if flags.get("date"):
        parts.append(now.strftime("%Y-%m-%d"))
    if flags.get("time"):
        parts.append(now.strftime("%H-%M-%S"))
    if flags.get("size"):
        parts.append(f"{int(width)}x{int(height)}")
    return "_".join(parts)


def counter_pattern(stem: str) -> re.Pattern:
    return re.compile(
        rf"^{re.escape(stem)}_(\d{{{COUNTER_WIDTH},}})(?:_b\d{{{BATCH_WIDTH},}})?\.[A-Za-z0-9]+$"
    )


def next_free_counter(existing_names, stem: str) -> int:
    pattern = counter_pattern(stem)
    highest = 0
    for name in existing_names:
        match = pattern.match(str(name))
        if match:
            highest = max(highest, int(match.group(1)))
    return highest + 1


def plan_exact_names(base: str, extension: str, count: int) -> list[str]:
    if count <= 0:
        return []
    if count == 1:
        return [f"{base}.{extension}"]
    width = max(3, len(str(count)))
    return [f"{base}_{index:0{width}}.{extension}" for index in range(1, count + 1)]


def plan_local_names(
    stem: str, extension: str, count: int, *, counter: bool, batch: bool, next_counter: int = 1
) -> list[str]:
    if count <= 0:
        return []
    names = []
    for index in range(count):
        parts = [stem]
        if counter:
            number = next_counter if batch else next_counter + index
            parts.append(f"{number:0{COUNTER_WIDTH}}")
        if batch and count > 1:
            parts.append(f"b{index + 1:0{BATCH_WIDTH}}")
        elif not counter and count > 1:
            parts.append(f"{index + 1:0{max(3, len(str(count)))}}")
        names.append("_".join(parts) + f".{extension}")
    return names


def existing_action(exists: bool, policy: str) -> str:
    if not exists:
        return "write"
    if policy == "skip":
        return "skip"
    if policy == "error":
        raise FileExistsError("Save destination already exists. Change the name or counter.")
    return "write"


def frame_to_pil(frame: torch.Tensor) -> Image.Image:
    return Image.fromarray(
        (255.0 * frame.cpu().numpy()).clip(0, 255).astype("uint8"), mode="RGB"
    )


def png_info(metadata: dict | None):
    if not metadata:
        return None
    from PIL.PngImagePlugin import PngInfo

    info = PngInfo()
    for key, value in metadata.items():
        info.add_text(str(key), str(value))
    return info


EXIF_MODEL = 0x0110
EXIF_MAKE = 0x010F
EXIF_IFD = 0x8769
EXIF_USER_COMMENT = 0x9286


def exif_bytes(metadata: dict | None) -> bytes | None:
    if not metadata:
        return None
    exif = Image.Exif()
    rest = dict(metadata)
    prompt = rest.pop("prompt", None)
    parameters = rest.pop("parameters", None)
    if prompt is not None:
        exif[EXIF_MODEL] = "prompt:" + str(prompt)
    for tag, (key, value) in zip(range(EXIF_MAKE, 0, -1), rest.items()):
        exif[tag] = f"{key}:{value}"
    if parameters:
        exif.get_ifd(EXIF_IFD)[EXIF_USER_COMMENT] = b"UNICODE\0" + str(parameters).encode("utf-16-be")
    return exif.tobytes()


def encode_image(path: Path, frame: torch.Tensor, format_name: str, metadata: dict | None) -> None:
    image = frame_to_pil(frame)
    if format_name == "png":
        image.save(path, format="PNG", pnginfo=png_info(metadata), compress_level=4)
        return
    if format_name == "jpeg":
        kwargs: dict[str, Any] = {"format": "JPEG", "quality": 95, "optimize": True}
        exif = exif_bytes(metadata)
        if exif is not None:
            kwargs["exif"] = exif
        image.save(path, **kwargs)
        return
    if format_name == "webp lossless":
        kwargs = {"format": "WEBP", "lossless": True, "quality": 100, "method": 4}
        exif = exif_bytes(metadata)
        if exif is not None:
            kwargs["exif"] = exif
        image.save(path, **kwargs)
        return
    if format_name == "jxl lossless":
        kwargs = {"format": "JXL", "lossless": True}
        exif = exif_bytes(metadata)
        if exif is not None:
            kwargs["exif"] = exif
        try:
            image.save(path, **kwargs)
        except TypeError:
            kwargs.pop("exif", None)
            image.save(path, **kwargs)
        return
    raise ValueError(f"Unsupported format: {format_name}")


class SaveImagePlusLM(SaveImageLM):
    NAME = "Save Image Plus (LoraManager)"
    CATEGORY = "Lora Manager/utils"
    DESCRIPTION = "Compact save node: prompt + workflow + Civitai metadata, image in and image out."

    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "images": ("IMAGE", {"tooltip": "BHWC batch; every frame is saved and passed through."}),
                "filename_prefix": (
                    "STRING",
                    {"default": "image", "tooltip": "Local filename, optional subfolders. Name tags are appended. Ignored when exact_name or the filename input is set."},
                ),
                "format": (
                    list(IMAGE_FORMATS),
                    {"default": "png", "tooltip": "png keeps alpha and the workflow; jpeg is small and universal; webp lossless keeps alpha; jxl lossless is smallest (needs pillow-jxl-plugin)."},
                ),
                "save_metadata": (
                    "BOOLEAN",
                    {"default": True, "tooltip": "Embed the prompt and workflow in the file (PNG text chunks, EXIF for the others). Off writes a clean image."},
                ),
            },
            "optional": {
                "exact_name": ("STRING", {"default": "", "tooltip": "Save under exactly this name, no tags. A batch gets _001, _002... A linked filename input takes precedence."}),
                "on_existing": (list(EXISTING_POLICIES), {"default": "overwrite", "tooltip": "What to do when the destination exists: overwrite, skip, or stop with an error."}),
                "output_dir": ("STRING", {"default": "", "tooltip": "Subfolder of ComfyUI/output, e.g. sets/portraits. Must stay inside the output folder."}),
                "caption": ("STRING", {"default": "", "multiline": True, "tooltip": "Write this text as a UTF-8 .txt sidecar with the same basename. caption_text input takes precedence."}),
                "filename": ("STRING", {"forceInput": True, "tooltip": "Exact filename from upstream. Extension is replaced; no tags are added."}),
                "caption_text": ("STRING", {"forceInput": True, "tooltip": "Caption from upstream, saved as a .txt beside the image."}),
                "name_counter": ("BOOLEAN", {"default": True, "tooltip": "Append the next free five-digit number. On is collision-safe."}),
                "name_date": ("BOOLEAN", {"default": False, "tooltip": "Append the local date as YYYY-MM-DD."}),
                "name_time": ("BOOLEAN", {"default": False, "tooltip": "Append the local time as HH-MM-SS."}),
                "name_size": ("BOOLEAN", {"default": False, "tooltip": "Append the image size as WIDTHxHEIGHT."}),
                "name_batch": ("BOOLEAN", {"default": False, "tooltip": "For a batch, append b001, b002... so each frame's position is visible."}),
                "preview": ("BOOLEAN", {"default": True, "tooltip": "Show the saved image on the node. Display only: the file is saved either way."}),
                "step_preview": ("BOOLEAN", {"default": False, "tooltip": "Show step pictures while generating (requires a live preview method; display only)."}),
                "autosave": ("BOOLEAN", {"default": True, "tooltip": "On: save every run. Off: only keep pictures on the node until you save them."}),
                "civitai_info": ("BOOLEAN", {"default": False, "tooltip": "Also write the Civitai-style prompt and model/LoRA fingerprints. Works with LoraManager's metadata collector."}),
            },
            "hidden": {"prompt": "PROMPT", "extra_pnginfo": "EXTRA_PNGINFO", "unique_id": "UNIQUE_ID"},
        }

    RETURN_TYPES = ("IMAGE",)
    RETURN_NAMES = ("images",)
    OUTPUT_NODE = True
    FUNCTION = "save"

    def save(
        self, images, filename_prefix="image", format="png", save_metadata=True,
        exact_name="", on_existing="overwrite", output_dir="", caption="",
        filename=None, caption_text=None, name_counter=True, name_date=False,
        name_time=False, name_size=False, name_batch=False, preview=True,
        step_preview=False, autosave=True, civitai_info=False,
        prompt=None, extra_pnginfo=None, unique_id=None,
    ):
        count = len(images)
        extension = FORMAT_EXTENSIONS.get(format, "png")
        output_root = resolve_output_root(output_dir, folder_paths.get_output_directory())
        output_root.mkdir(parents=True, exist_ok=True)

        # Upstream filename beats exact_name, which beats the local prefix.
        linked = str(filename or "").strip()
        linked_mode = filename is not None and linked != ""
        if linked_mode:
            base = sanitize_relative(strip_image_extension(linked), "Save Image Plus: filename")
        else:
            exact = sanitize_relative(strip_image_extension(exact_name), "Save Image Plus: exact_name")
            base = exact if exact else ""

        # LoraManager metadata: prompt, workflow and Civitai fingerprints.
        metadata: dict[str, Any] = {}
        if save_metadata:
            raw = get_metadata(unique_id) if unique_id is not None else get_metadata()
            info = MetadataProcessor.to_dict(raw, unique_id)
            try:
                params = self.format_metadata(info, True) if civitai_info else self.format_metadata(info, False)
            except Exception:
                params = self.format_metadata(info, False)
            if params:
                metadata["parameters"] = params
            workflow = None
            if extra_pnginfo and isinstance(extra_pnginfo, dict):
                workflow = extra_pnginfo.get("workflow")
            if workflow is not None:
                import json
                metadata["workflow"] = json.dumps(workflow, ensure_ascii=False)
            if info.get("prompt"):
                metadata["prompt"] = str(info["prompt"])

        # Plan destinations.
        now = datetime.now()
        first_frame = images[0]
        height, width = int(first_frame.shape[0]), int(first_frame.shape[1])
        if base:
            names = plan_exact_names(base, extension, count)
            stem = base
        else:
            # Expand ComfyUI-style tokens (e.g. %date:hhmmss%) before path
            # validation so the colon inside the token is not mistaken for a
            # Windows drive letter by sanitize_relative().
            expanded_prefix = fill_name_tokens(filename_prefix, now, width, height)
            prefix = sanitize_relative(expanded_prefix, "Save Image Plus: filename_prefix") or "image"
            folder_part, leaf = prefix.rsplit("/", 1) if "/" in prefix else ("", prefix)
            stem = fill_name_tokens(name_stem(
                leaf,
                {"date": name_date, "time": name_time, "size": name_size},
                now, width, height,
            ), now, width, height)
            if folder_part:
                stem = f"{folder_part}/{stem}"
            existing = list(output_root.glob(f"{Path(stem).name}_*.{extension}"))
            names = plan_local_names(
                stem, extension, count,
                counter=bool(name_counter), batch=bool(name_batch),
                next_counter=next_free_counter(existing, Path(stem).name),
            )

        previews: list[dict] = []
        saved_paths: list[str] = []
        held: list[str] = []
        import shutil
        import tempfile

        for index, frame in enumerate(images):
            relative = Path(names[index])
            destination = require_output_path(output_root / relative, output_root)
            destination.parent.mkdir(parents=True, exist_ok=True)
            if not autosave:
                # Keep the picture in temp so the card can preview and save later.
                temp_root = Path(tempfile.gettempdir()) / "loramanager_save_plus"
                temp_root.mkdir(parents=True, exist_ok=True)
                token = f"{unique_id or 'node'}_{index:04d}_{os.getpid()}"
                destination = require_output_path(temp_root / f"{token}.{extension}", temp_root)
                held.append(token)
            if existing_action(destination.exists(), on_existing) == "skip":
                continue
            encode_image(destination, frame, format, metadata if save_metadata else None)

            caption_value = caption_text if caption_text is not None else caption
            if caption_value:
                destination.with_suffix(".txt").write_text(str(caption_value), encoding="utf-8")

            previews.append({
                "filename": destination.name,
                "subfolder": "" if destination.parent == output_root else str(destination.parent.relative_to(output_root)),
                "type": "output" if autosave else "temp",
            })
            saved_paths.append(str(destination.relative_to(output_root)) if autosave else destination.name)

        ui: dict[str, Any] = {
            "images": previews if preview else [],
            "ausboss_saved_path": saved_paths[:1],
            "ausboss_held": held,
        }
        if step_preview:
            ui["ausboss_step_preview"] = bool(step_preview_available())
        return {"ui": ui, "result": (images,)}
