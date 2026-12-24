import os
import requests
import numpy as np
from dotenv import load_dotenv

load_dotenv()

JINA_URL = "https://api.jina.ai/v1/embeddings"


def _get_jina_headers():
    api_key = os.getenv("JINA_API_KEY")
    if not api_key:
        raise RuntimeError("JINA_API_KEY is not configured.")
    return {
        "Authorization": f"Bearer {api_key}",
        "Content-Type": "application/json",
    }


def _normalize(vectors):
    norms = np.linalg.norm(
        vectors,
        axis=1,
        keepdims=True
    )

    return vectors / np.maximum(
        norms,
        1e-12
    )


def embed_texts(texts):
    if not texts:
        return np.zeros((0, 1024), dtype=np.float32)

    response = requests.post(
        JINA_URL,
        headers=_get_jina_headers(),
        json={
            "model": "jina-embeddings-v3",
            "task": "retrieval.passage",
            "input": texts
        },
        timeout=60
    )

    response.raise_for_status()
    data = response.json()

    embeddings = np.array(
        [item["embedding"] for item in data["data"]],
        dtype=np.float32
    )

    return _normalize(embeddings)


def embed_query(question):
    response = requests.post(
        JINA_URL,
        headers=_get_jina_headers(),
        json={
            "model": "jina-embeddings-v3",
            "task": "retrieval.query",
            "input": [question]
        },
        timeout=60
    )

    response.raise_for_status()
    data = response.json()

    vector = np.array(
        [data["data"][0]["embedding"]],
        dtype=np.float32
    )

    return _normalize(vector)