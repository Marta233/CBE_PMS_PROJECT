"""Sentence-embedding model + FAISS index for BSC documents."""
from __future__ import annotations

import logging
from functools import lru_cache
from pathlib import Path

from langchain_community.vectorstores import FAISS
from langchain_core.documents import Document
from langchain_huggingface import HuggingFaceEmbeddings

logger = logging.getLogger("pms.retrieval")

# BGE models retrieve better when the query (not the passage) carries this instruction.
BGE_QUERY_PREFIX = "Represent this sentence for searching relevant passages: "


@lru_cache(maxsize=2)
def _embeddings(model_name: str) -> HuggingFaceEmbeddings:
    """Load the embedding model once per process; index reloads reuse it."""
    logger.info("Loading embedding model %s", model_name)
    is_bge = "bge" in model_name.lower()
    return HuggingFaceEmbeddings(
        model_name=model_name,
        encode_kwargs={"normalize_embeddings": True} if is_bge else {},
    )


class PMSVectorStore:
    def __init__(self, embedding_model: str, index_path: Path):
        self.index_path = Path(index_path)
        self._bge_query_prefix = BGE_QUERY_PREFIX if "bge" in embedding_model.lower() else ""
        self.embeddings = _embeddings(embedding_model)
        self.vectorstore: FAISS | None = None

    def create_vectorstore(self, documents: list[Document]) -> FAISS:
        logger.info("Embedding %d documents", len(documents))
        self.vectorstore = FAISS.from_documents(documents, self.embeddings)
        return self.vectorstore

    def save_vectorstore(self) -> None:
        if self.vectorstore is None:
            raise ValueError("Vectorstore not initialized")
        self.vectorstore.save_local(str(self.index_path))

    def load_vectorstore(self) -> FAISS:
        # The index is written only by this application's own ingest step.
        self.vectorstore = FAISS.load_local(
            str(self.index_path), self.embeddings, allow_dangerous_deserialization=True,
        )
        return self.vectorstore
