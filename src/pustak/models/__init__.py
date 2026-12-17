from __future__ import annotations

from importlib import import_module

from pustak.models.base import REGISTRY, Recommender, register

__all__ = ["REGISTRY", "register", "get_model"]

_MODULES = {
    "toppop": "toppop",
    "itemknn": "itemknn",
    "rp3beta": "rp3beta",
    "ials": "ials",
    "ease": "ease",
    "sansa": "sansa_model",
    "sasrec": "sasrec",
    "textknn-base": "textknn",
    "textknn-finetuned": "textknn",
    "pustak-hybrid": "hybrid",
}


def get_model(name: str) -> type[Recommender]:
    """Return the registered class, loading its module on first use."""
    if name not in REGISTRY:
        if name not in _MODULES:
            raise KeyError(f"unknown recommender {name!r}")
        import_module(f".{_MODULES[name]}", __name__)
    return REGISTRY[name]
