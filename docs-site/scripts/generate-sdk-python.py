#!/usr/bin/env python3
"""Generate Mintlify MDX SDK reference pages from python/alibi_sdk source (AST)."""

from __future__ import annotations

import ast
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
PKG = ROOT / "python" / "alibi_sdk" / "alibi_sdk"
OUT = Path(__file__).resolve().parents[1] / "sdk" / "python"

# Public modules to document (relative to alibi_sdk package).
MODULES = [
    ("__init__", "Package exports"),
    ("core", "Middleware"),
    ("client", "Control plane client"),
    ("context", "Span context"),
    ("plugin", "Plugin contract"),
    ("sandbox", "Sandbox binding"),
    ("backoff", "Retry / backoff"),
    ("offline_queue", "Offline queue"),
    ("observability", "Metrics & spans"),
    ("redaction", "Secret / PII redaction"),
    ("plugins", "Plugin factories"),
    ("plugins.sql", "Postgres plugin"),
    ("plugins.redis_plugin", "Redis plugin"),
    ("plugins.sqlalchemy_plugin", "SQLAlchemy plugin"),
    ("plugins.kafka_plugin", "Kafka plugin"),
    ("plugins.s3_plugin", "S3 plugin"),
    ("plugins.queue_plugin", "Queue plugin"),
]


def module_path(mod: str) -> Path:
    if mod == "__init__":
        return PKG / "__init__.py"
    parts = mod.split(".")
    candidate = PKG.joinpath(*parts[:-1], f"{parts[-1]}.py") if len(parts) > 1 else PKG / f"{mod}.py"
    if candidate.exists():
        return candidate
    # Package directory (e.g. plugins/__init__.py)
    pkg_init = PKG.joinpath(*parts, "__init__.py")
    if pkg_init.exists():
        return pkg_init
    return candidate


def slug_for(mod: str) -> str:
    if mod == "__init__":
        return "index"
    return mod.replace(".", "/")


def unparse_ann(node: ast.AST | None) -> str:
    if node is None:
        return ""
    try:
        return ast.unparse(node)
    except Exception:  # noqa: BLE001
        return ""


def format_args(args: ast.arguments) -> str:
    parts: list[str] = []
    pos = list(args.posonlyargs) + list(args.args)
    defaults = list(args.defaults)
    # Defaults apply to the last N positional args
    def_start = len(pos) - len(defaults)
    for i, a in enumerate(pos):
        name = a.arg
        if name == "self":
            continue
        ann = unparse_ann(a.annotation)
        chunk = f"{name}: {ann}" if ann else name
        if i >= def_start:
            d = defaults[i - def_start]
            chunk += f" = {ast.unparse(d)}"
        parts.append(chunk)
    if args.vararg:
        v = args.vararg
        ann = unparse_ann(v.annotation)
        parts.append(f"*{v.arg}: {ann}" if ann else f"*{v.arg}")
    for a, d in zip(args.kwonlyargs, args.kw_defaults):
        ann = unparse_ann(a.annotation)
        chunk = f"{a.arg}: {ann}" if ann else a.arg
        if d is not None:
            chunk += f" = {ast.unparse(d)}"
        parts.append(chunk)
    if args.kwarg:
        k = args.kwarg
        ann = unparse_ann(k.annotation)
        parts.append(f"**{k.arg}: {ann}" if ann else f"**{k.arg}")
    return ", ".join(parts)


def docstring(node: ast.AST) -> str:
    raw = ast.get_docstring(node) or ""
    return raw.strip()


def is_public(name: str) -> bool:
    # Include constructors; hide other dunders and private names.
    if name == "__init__":
        return True
    return not name.startswith("_")


def mdx_escape(text: str) -> str:
    """Mintlify MDX treats `{` as JSX outside fenced code."""
    return text.replace("{", "\\{").replace("}", "\\}")


def render_function(fn: ast.FunctionDef | ast.AsyncFunctionDef, *, indent: int = 0) -> str:
    prefix = "async def" if isinstance(fn, ast.AsyncFunctionDef) else "def"
    ret = unparse_ann(fn.returns)
    sig = f"{prefix} {fn.name}({format_args(fn.args)})"
    if ret:
        sig += f" -> {ret}"
    lines = [f"{'#' * (3 + indent)} `{fn.name}`", "", "```python", sig, "```", ""]
    doc = docstring(fn)
    if doc:
        lines.extend([doc, ""])
    # Parameters table from annotations
    rows: list[str] = []
    for a in list(fn.args.args) + list(fn.args.kwonlyargs):
        if a.arg == "self":
            continue
        ann = mdx_escape(unparse_ann(a.annotation) or "—")
        rows.append(f"| `{a.arg}` | `{ann}` |")
    if rows:
        lines.extend(["**Parameters**", "", "| Name | Type |", "|------|------|", *rows, ""])
    if ret:
        lines.extend(["**Returns**", "", f"`{mdx_escape(ret)}`", ""])
    return "\n".join(lines)


def render_class(cls: ast.ClassDef) -> str:
    lines = [f"## `{cls.name}`", ""]
    doc = docstring(cls)
    if doc:
        lines.extend([doc, ""])
    # Bases
    bases = [unparse_ann(b) for b in cls.bases]
    if bases:
        lines.extend([f"**Bases:** {', '.join(f'`{b}`' for b in bases if b)}", ""])
    # Class / instance attrs from AnnAssign in body
    fields: list[str] = []
    for stmt in cls.body:
        if isinstance(stmt, ast.AnnAssign) and isinstance(stmt.target, ast.Name):
            if not is_public(stmt.target.id):
                continue
            ann = mdx_escape(unparse_ann(stmt.annotation) or "—")
            fields.append(f"| `{stmt.target.id}` | `{ann}` |")
        if isinstance(stmt, ast.Assign):
            for t in stmt.targets:
                if isinstance(t, ast.Name) and is_public(t.id) and t.id != "name":
                    fields.append(f"| `{t.id}` | — |")
    if fields:
        # dedupe
        seen = set()
        uniq = []
        for f in fields:
            if f not in seen:
                seen.add(f)
                uniq.append(f)
        lines.extend(["**Attributes**", "", "| Name | Type |", "|------|------|", *uniq, ""])

    for stmt in cls.body:
        if isinstance(stmt, (ast.FunctionDef, ast.AsyncFunctionDef)) and is_public(stmt.name):
            lines.append(render_function(stmt, indent=1))
    return "\n".join(lines)


def render_module(mod: str, title: str) -> str:
    path = module_path(mod)
    tree = ast.parse(path.read_text(encoding="utf-8"), filename=str(path))
    mod_doc = docstring(tree)

    front_title = {
        "__init__": "Python SDK",
        "core": "alibi_sdk.core",
        "client": "alibi_sdk.client",
        "context": "alibi_sdk.context",
        "plugin": "alibi_sdk.plugin",
        "sandbox": "alibi_sdk.sandbox",
        "backoff": "alibi_sdk.backoff",
        "offline_queue": "alibi_sdk.offline_queue",
        "observability": "alibi_sdk.observability",
        "redaction": "alibi_sdk.redaction",
        "plugins": "alibi_sdk.plugins",
    }.get(mod, f"alibi_sdk.{mod}")

    lines = [
        "---",
        f'title: "{front_title}"',
        f'description: "{title} — generated from python/alibi_sdk source."',
        "---",
        "",
    ]

    if mod == "__init__":
        lines.extend(
            [
                "Alibi is **SDK-first**. This is the **primary** integration surface (extend,",
                "customize, integrate). Generated from `python/alibi_sdk/alibi_sdk` (signatures +",
                "docstrings).",
                "",
                "Control-plane [OpenAPI](/api/overview) is the HTTP contract **underneath** — not the",
                "preferred starting point. Routes live in TypeScript",
                "(`apps/control-plane/src/api/routes.ts`); this SDK **consumes** that API.",
                "",
                "## Install",
                "",
                "```bash",
                'pip install -e "python/alibi_sdk[plugins]"',
                "```",
                "",
                "## Junnu — record a case",
                "",
                "```python",
                "from alibi_sdk import alibi, create_postgres_plugin, create_redis_plugin",
                "",
                "alibi.init(",
                '    project="demo-coffee",',
                "    plugins=[",
                '        create_postgres_plugin(connection_string=DATABASE_URL, schema="alibi_sandbox"),',
                '        create_redis_plugin(url=REDIS_URL, prefix="alibi:", db=1),',
                "    ],",
                ")",
                "app.middleware(\"http\")(alibi.middleware)",
                "",
                "# Control plane (as Junnu) starts a session; sandbox requests carry",
                "# x-alibi-sandbox + x-alibi-session-id while ALIBI_MODE=record.",
                "```",
                "",
                "## Laddu — verify-live",
                "",
                "```python",
                "# Same app binary; control plane verify-live sets ALIBI_MODE=verify",
                "# (or x-alibi-mode) with run/case/sandbox headers for Laddu's check.",
                "# alibi.middleware restores the baseline once per run and diffs steps.",
                "```",
                "",
                "## Modules",
                "",
                "| Module | Contents |",
                "|--------|----------|",
            ]
        )
        for m, t in MODULES:
            if m == "__init__":
                continue
            lines.append(f"| [`alibi_sdk.{m}`](/sdk/python/{slug_for(m)}) | {t} |")
        lines.append("")
        # Also list package exports from __all__
        for node in tree.body:
            if isinstance(node, ast.Assign):
                for t in node.targets:
                    if isinstance(t, ast.Name) and t.id == "__all__" and isinstance(node.value, (ast.List, ast.Tuple)):
                        names = [elt.value for elt in node.value.elts if isinstance(elt, ast.Constant)]
                        lines.extend(["## Package exports (`__all__`)", "", ", ".join(f"`{n}`" for n in names), ""])
        return "\n".join(lines)

    if mod_doc:
        lines.extend([mod_doc, ""])
    lines.extend(
        [
            f"_Source:_ [`python/alibi_sdk/alibi_sdk/{'/'.join(mod.split('.'))}.py`](https://github.com/valid22/alibi-ai/blob/main/python/alibi_sdk/alibi_sdk/{'/'.join(mod.split('.'))}.py)",
            "",
        ]
    )

    # Module-level functions and classes / assignments of interest
    for node in tree.body:
        if isinstance(node, ast.ClassDef) and is_public(node.name):
            lines.append(render_class(node))
        elif isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)) and is_public(node.name):
            lines.append(render_function(node))
        elif isinstance(node, ast.Assign):
            for t in node.targets:
                if isinstance(t, ast.Name) and t.id in ("alibi", "alibi_singleton", "metrics", "REDACTED", "DEFAULT_PII_PATHS"):
                    lines.extend([f"## `{t.id}`", "", "Module-level export.", ""])

    return "\n".join(lines).rstrip() + "\n"


def main() -> int:
    OUT.mkdir(parents=True, exist_ok=True)
    # Clean previous generated pages under sdk/python (keep directory)
    for old in OUT.rglob("*.mdx"):
        old.unlink()
    pages: list[str] = []
    for mod, title in MODULES:
        text = render_module(mod, title)
        slug = slug_for(mod)
        if slug == "index":
            out = OUT / "index.mdx"
            pages.append("sdk/python/index")
        else:
            out = OUT / f"{slug}.mdx"
            out.parent.mkdir(parents=True, exist_ok=True)
            pages.append(f"sdk/python/{slug}")
        out.write_text(text, encoding="utf-8")
        print(f"Wrote {out.relative_to(OUT.parent.parent)}")
    # Write pages manifest for docs.json helpers
    manifest = OUT / "_pages.txt"
    manifest.write_text("\n".join(pages) + "\n", encoding="utf-8")
    print(f"Python SDK pages: {len(pages)}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
