"""Tests for @file mention resolution in user prompts."""

from __future__ import annotations

import tempfile
from pathlib import Path

from ling_agent import (
    MAX_FILE_MENTIONS,
    Workspace,
    format_referenced_files,
    resolve_file_mentions,
)


def _write(path: Path, text: str = "content") -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf-8")
    return path


def test_resolve_file_mentions_filters_non_files_emails_and_code() -> None:
    with tempfile.TemporaryDirectory() as temp:
        root = Path(temp)
        workspace_root = root / "workspace"
        workspace_root.mkdir()
        workspace = Workspace(workspace_root)
        app = _write(workspace_root / "src" / "app.ts", "export {}\n")
        notes = _write(workspace_root / "docs" / "my notes.md", "# Notes\n")
        plain = _write(workspace_root / "notes.txt", "hello\n")
        outside = _write(root / "outside.txt", "secret\n")

        text = (
            "请检查 @src/app.ts，以及 @\"docs/my notes.md\"。\n"
            "再看 @notes.txt. 重复 @src/app.ts。\n"
            "邮箱 user@example.com 不是文件。\n"
            "行内代码 `@src/app.ts` 和代码块不算：\n"
            "```text\n@notes.txt\n```\n"
            "不存在的 @missing.ts、逃逸 @../outside.txt、绝对 @"
            f"{outside}。\n"
        )
        files = resolve_file_mentions(workspace, text)
        assert [file.relative_path for file in files] == [
            "src/app.ts",
            "docs/my notes.md",
            "notes.txt",
        ]
        assert files[0].absolute_path == app.resolve()
        assert files[1].absolute_path == notes.resolve()
        assert files[2].absolute_path == plain.resolve()


def test_resolve_file_mentions_supports_absolute_and_relative_paths() -> None:
    with tempfile.TemporaryDirectory() as temp:
        root = Path(temp)
        workspace_root = root / "workspace"
        workspace_root.mkdir()
        workspace = Workspace(workspace_root)
        plain = _write(workspace_root / "nested" / "file.txt")
        spaced = _write(workspace_root / "nested" / "file with spaces.txt")
        files = resolve_file_mentions(
            workspace,
            "@./nested/file.txt",
        )
        assert [entry.relative_path for entry in files] == [
            "nested/file.txt",
        ]
        quoted = resolve_file_mentions(
            workspace,
            f'@"nested/file with spaces.txt" @"{spaced}"',
        )
        assert [entry.relative_path for entry in quoted] == [
            "nested/file with spaces.txt",
        ]
        absolute = resolve_file_mentions(workspace, f"@{plain}")
        assert [entry.relative_path for entry in absolute] == [
            "nested/file.txt",
        ]


def test_resolve_file_mentions_caps_and_formats_context() -> None:
    with tempfile.TemporaryDirectory() as temp:
        root = Path(temp)
        workspace = Workspace(root)
        for index in range(MAX_FILE_MENTIONS + 2):
            _write(root / f"file-{index}.txt")
        text = " ".join(f"@file-{index}.txt" for index in range(MAX_FILE_MENTIONS + 2))
        files = resolve_file_mentions(workspace, text)
        assert len(files) == MAX_FILE_MENTIONS
        assert files[0].relative_path == "file-0.txt"
        rendered = format_referenced_files(files)
        assert rendered.startswith(
            "Referenced files (read text with read_file; use "
            "extract_document_text for PDF/DOCX/PPTX):"
        )
        assert "- file-0.txt (" in rendered
        assert str((root / "file-0.txt").resolve()) in rendered
        assert format_referenced_files(()) == ""
