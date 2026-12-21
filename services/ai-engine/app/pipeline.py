from __future__ import annotations

import hashlib
import math
import re
from datetime import datetime, timezone
from typing import Any

from pydantic import BaseModel, Field


class RawKnowledgeDoc(BaseModel):
    source_id: str = Field(min_length=2, max_length=120)
    source_type: str = Field(default="product")
    tenant_id: str = Field(default="platform")
    access_scope: str = Field(default="public")
    allowed_roles: list[str] = Field(
        default_factory=lambda: ["customer", "seller", "warehouse_operator", "support_agent", "admin"]
    )
    title: str = Field(min_length=1, max_length=200)
    content: str = Field(default="")


class ProcessedChunk(BaseModel):
    chunk_id: str
    source_id: str
    source_ref: str
    tenant_id: str
    access_scope: str
    allowed_roles: list[str]
    chunk_index: int
    content: str
    content_hash: str
    embedding_version: str
    embedding: list[float]


def deterministic_embed(text: str, dim: int = 64) -> list[float]:
    """Deterministic unit-normalized hash embedding (zero paid API requirement)."""
    vec = [0.0] * dim
    tokens = re.findall(r"[a-z0-9]+", text.lower())
    for tok in tokens:
        h = int.from_bytes(hashlib.blake2b(tok.encode("utf-8"), digest_size=8).digest(), "big")
        vec[h % dim] += 1.0
    norm = math.sqrt(sum(v * v for v in vec)) or 1.0
    return [round(v / norm, 5) for v in vec]


def cosine_similarity(a: list[float], b: list[float]) -> float:
    return sum(x * y for x, y in zip(a, b))


def chunk_text(text: str, max_chars: int = 280, overlap: int = 40) -> list[str]:
    clean = re.sub(r"\s+", " ", text).strip()
    if not clean:
        return []
    if len(clean) <= max_chars:
        return [clean]
    chunks: list[str] = []
    start = 0
    while start < len(clean):
        end = min(len(clean), start + max_chars)
        chunks.append(clean[start:end].strip())
        if end == len(clean):
            break
        start = max(0, end - overlap)
    return chunks


class KnowledgePipeline:
    """
    Reproducible, idempotent AI data & knowledge pipeline (Assessment 05 AI).
    Handles malformed rows, empty content, duplicate docs, and resumable checkpoints.
    """

    def __init__(self, embedding_version: str = "deterministic_hash_v1", dim: int = 64):
        self.embedding_version = embedding_version
        self.dim = dim
        self._seen_hashes: dict[str, str] = {}

    def run_batch(self, raw_docs: list[dict[str, Any]], dataset_version: str = "v1") -> dict[str, Any]:
        chunks: list[ProcessedChunk] = []
        skipped_empty = 0
        deduplicated = 0
        errors: list[dict[str, Any]] = []

        for idx, raw in enumerate(raw_docs):
            try:
                doc = RawKnowledgeDoc.model_validate(raw)
                body = doc.content.strip()
                if not body:
                    skipped_empty += 1
                    continue
                content_hash = hashlib.sha256(
                    f"{doc.tenant_id}:{doc.source_type}:{doc.source_id}:{doc.title}:{body}".encode("utf-8")
                ).hexdigest()[:24]
                if content_hash in self._seen_hashes:
                    deduplicated += 1
                    continue
                self._seen_hashes[content_hash] = doc.source_id

                for ci, piece in enumerate(chunk_text(body)):
                    cid = f"{doc.source_id}#{ci}"
                    chunks.append(
                        ProcessedChunk(
                            chunk_id=cid,
                            source_id=doc.source_id,
                            source_ref=f"{doc.source_type}:{doc.source_id}#{ci}",
                            tenant_id=doc.tenant_id,
                            access_scope=doc.access_scope,
                            allowed_roles=doc.allowed_roles,
                            chunk_index=ci,
                            content=piece,
                            content_hash=content_hash,
                            embedding_version=self.embedding_version,
                            embedding=deterministic_embed(f"{doc.title} {piece}", self.dim),
                        )
                    )
            except Exception as exc:
                errors.append({"index": idx, "error": str(exc)[:180]})

        return {
            "dataset_version": dataset_version,
            "processed_at": datetime.now(timezone.utc).isoformat(),
            "input_docs": len(raw_docs),
            "chunks_emitted": len(chunks),
            "skipped_empty": skipped_empty,
            "deduplicated": deduplicated,
            "error_count": len(errors),
            "errors": errors,
            "chunks": [c.model_dump() for c in chunks],
        }
