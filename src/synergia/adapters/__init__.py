"""Robot adapters. The core never imports this package; adapters may import the core."""
from .registry import make_adapter

__all__ = ["make_adapter"]
