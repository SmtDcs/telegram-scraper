"""Offline AI engines: speech-to-text, embeddings and OCR on the CPU, with no API key or quota.

They come from the optional extra (`uv sync --extra local` / `pip install "tgscrape[local]"`).
Every function imports its library lazily, so the base install never needs them, and models
are downloaded once into `<DATA_DIR>/models` on first use.
"""

from __future__ import annotations

import importlib.util
import logging
import threading
from pathlib import Path
from typing import Any

EMBED_MODEL = "sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2"
EMBED_TAG = "local:paraphrase-multilingual-MiniLM-L12-v2"  # stored in message_embeddings.model
EMBED_DIMS = 384

_lock = threading.Lock()
_whisper: dict[str, Any] = {}
_embedder: Any = None
_ocr: Any = None


def _has(module: str) -> bool:
    try:
        return importlib.util.find_spec(module) is not None
    except (ImportError, ValueError):
        return False


def has_whisper() -> bool:
    return _has("faster_whisper")


def has_embeddings() -> bool:
    return _has("fastembed")


def has_ocr() -> bool:
    return _has("rapidocr") and _has("onnxruntime")


def status() -> dict[str, bool]:
    return {"transcribe": has_whisper(), "embeddings": has_embeddings(), "ocr": has_ocr()}


def transcribe(path: Path, models_dir: Path, model_size: str = "small") -> str:
    """Speech to text with faster-whisper (CPU, int8). Language is detected per file."""
    import av  # type: ignore
    from faster_whisper import WhisperModel  # type: ignore

    with av.open(str(path)) as container:  # GIF-style videos have no audio track: nothing to say
        if not container.streams.audio:
            return ""

    with _lock:
        model = _whisper.get(model_size)
        if model is None:
            model = WhisperModel(
                model_size,
                device="cpu",
                compute_type="int8",
                download_root=str(models_dir / "whisper"),
            )
            _whisper[model_size] = model
    segments, _info = model.transcribe(str(path), vad_filter=True, beam_size=5)
    return " ".join(seg.text.strip() for seg in segments).strip()


def embed(texts: list[str], models_dir: Path) -> list[list[float]]:
    """Multilingual sentence embeddings (384 dims). Inputs past ~128 tokens are truncated."""
    global _embedder
    from fastembed import TextEmbedding  # type: ignore

    with _lock:
        if _embedder is None:
            _embedder = TextEmbedding(EMBED_MODEL, cache_dir=str(models_dir / "fastembed"))
        model = _embedder
    return [[float(x) for x in vec] for vec in model.embed(texts)]


def ocr(path: Path) -> str:
    """Read text from an image with RapidOCR (ONNX, PP-OCRv6 Turkish recogniser)."""
    global _ocr
    from rapidocr import RapidOCR  # type: ignore

    with _lock:
        if _ocr is None:
            _ocr = _build_ocr(RapidOCR)
        engine = _ocr
    result = engine(str(path))
    txts = getattr(result, "txts", None) or ()
    return "\n".join(t for t in txts if t and t.strip()).strip()


def _build_ocr(rapid_cls: Any) -> Any:
    logging.getLogger("RapidOCR").setLevel(logging.WARNING)  # it logs every model load at INFO
    # PP-OCRv6's multilingual recogniser has a Turkish dictionary ("tr"); it also reads English.
    try:
        return rapid_cls(params={"Rec.lang_type": "tr"})
    except Exception:
        return rapid_cls()
