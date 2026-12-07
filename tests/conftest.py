import pytest

from synergia.catalogue import load_catalogue
from synergia.scene import load_scene


@pytest.fixture(scope="session")
def cat():
    return load_catalogue()


@pytest.fixture
def scene(cat):
    return lambda name: load_scene(name, cat)
