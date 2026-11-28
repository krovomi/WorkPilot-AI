"""How layer folders are named in imports, on the projects that bend the usual layout."""

from __future__ import annotations

from pathlib import Path

from architecture import clean_layers
from architecture.clean_layers import infer_clean_layers


def _write(root: Path, rel: str, content: str = "") -> None:
    path = root / rel
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(content, encoding="utf-8")


def _prefixes(project: Path) -> dict[str, list[str]]:
    return {layer.name: layer.module_prefixes for layer in infer_clean_layers(project)}


def test_a_dotnet_root_namespace_names_the_layer(tmp_path: Path):
    _write(
        tmp_path,
        "src/Shop.Domain/Shop.Domain.csproj",
        "<Project><PropertyGroup><RootNamespace>Acme.Shop.Core</RootNamespace>"
        "</PropertyGroup></Project>",
    )
    _write(tmp_path, "src/Shop.Infrastructure/Shop.Infrastructure.csproj", "<Project/>")

    prefixes = _prefixes(tmp_path)

    assert "Acme.Shop.Core" in prefixes["domain"]
    assert prefixes["infrastructure"] == ["Shop.Infrastructure"]


def test_a_jvm_module_is_named_by_the_package_its_sources_share(tmp_path: Path):
    for rel, package in (
        ("Order.java", "com.acme.shop.domain.order"),
        ("user/User.kt", "com.acme.shop.domain.user"),
        ("Money.java", "com.acme.shop.domain"),
    ):
        lang = "kotlin" if rel.endswith(".kt") else "java"
        _write(tmp_path, f"shop-domain/src/main/{lang}/{rel}", f"package {package};\n")
    _write(
        tmp_path,
        "shop-infrastructure/src/main/java/Db.java",
        "package com.acme.shop.infrastructure;\n",
    )

    prefixes = _prefixes(tmp_path)

    assert prefixes["domain"] == ["com.acme.shop.domain"]


def test_the_package_scan_stops_at_its_limit(tmp_path: Path):
    for index in range(3):
        _write(
            tmp_path,
            f"mod/src/main/java/p{index}/A{index}.java",
            f"package com.acme.p{index};\n",
        )
        _write(
            tmp_path,
            f"mod/src/main/kotlin/k{index}/B{index}.kt",
            "package org.other;\n",
        )

    # Two packages are enough to know the common part: the rest is not read.
    assert clean_layers._jvm_module_package(tmp_path / "mod", limit=2) == "com.acme"


def test_what_cannot_be_listed_or_read_names_nothing(tmp_path: Path):
    assert clean_layers._safe_listdir(tmp_path / "missing") == []
    assert clean_layers._read(tmp_path / "missing.csproj") is None
    assert clean_layers._root_namespace(tmp_path / "missing.csproj") is None


def test_a_composer_file_without_usable_psr4_maps_nothing(tmp_path: Path):
    assert clean_layers._psr4("{broken") == []
    assert clean_layers._psr4('{"autoload": {"psr-4": ["App\\\\"]}}') == []

    _write(tmp_path, "composer.json", '{"autoload": {"psr-4": "src/"}}')
    _write(tmp_path, "src/Domain/User.php", "<?php\n")
    _write(tmp_path, "src/Infrastructure/Db.php", "<?php\n")

    # The layers are still found; only the PHP names are missing.
    assert set(_prefixes(tmp_path)) == {"domain", "infrastructure"}
