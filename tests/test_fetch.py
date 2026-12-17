from __future__ import annotations

import hashlib
import json
import subprocess
from collections.abc import Iterator
from dataclasses import dataclass, field
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread

import pytest

import pustak.fetch as downloader
from pustak.fetch import user_agent

DATA = bytes(range(256)) * 16
MODIFIED = "Wed, 02 Dec 2026 12:00:00 GMT"
SHA = hashlib.sha256(DATA).hexdigest()
MD5 = hashlib.md5(DATA, usedforsecurity=False).hexdigest()


@dataclass
class Site:
    root: Path
    files: Path
    config: Path
    requests: list[tuple[str, str | None, str | None]] = field(default_factory=list)
    ignore_range: bool = False
    failures: int = 0

    @property
    def raw(self) -> Path:
        return self.root / "raw"

    @property
    def log(self) -> Path:
        return self.raw / "fetch-log.jsonl"

    def fetch(self, name: str = "sample") -> downloader.FetchRecord:
        return downloader.fetch(name, dest=self.raw, sources_path=self.config)


@pytest.fixture
def site(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[Site]:
    files = tmp_path / "served"
    files.mkdir()
    (files / "sample.bin").write_bytes(DATA)
    state = Site(tmp_path, files, tmp_path / "sources.toml")

    class Handler(BaseHTTPRequestHandler):
        def do_GET(self) -> None:
            requested = self.headers.get("Range")
            state.requests.append((self.path, requested, self.headers.get("User-Agent")))
            if state.failures:
                state.failures -= 1
                self.send_error(503)
                return
            path = files / self.path.lstrip("/")
            if not path.is_file():
                self.send_error(404)
                return
            body = path.read_bytes()
            start = 0
            if requested and not state.ignore_range:
                start = int(requested.removeprefix("bytes=").removesuffix("-"))
                if start >= len(body):
                    self.send_error(416)
                    return
                self.send_response(206)
                self.send_header("Content-Range", f"bytes {start}-{len(body) - 1}/{len(body)}")
            else:
                self.send_response(200)
            self.send_header("Content-Length", str(len(body) - start))
            self.send_header("Last-Modified", MODIFIED)
            self.end_headers()
            self.wfile.write(body[start:])

        def log_message(self, format: str, *args: object) -> None:
            pass

    with ThreadingHTTPServer(("localhost", 0), Handler) as server:
        host, port = server.server_address[:2]
        base = f"http://{host}:{port}"
        state.config.write_text(
            f"""\
[client]
user_agent = "fixture"
contact = "default-contact"

[sources.sample]
url = "{base}/sample.bin"
bytes = {len(DATA)}
md5 = "{MD5}"

[sources.ucsd-books]
url = "{base}/sample.bin"
consent = "ucsd"

[sources.goodbooks-10k]
repo = "owner/books"
commit = ""
files = ["a.csv", "b.csv"]
""",
            encoding="utf-8",
        )
        monkeypatch.setattr(downloader, "CONFIG", tmp_path)
        monkeypatch.setattr(downloader, "ROOT", tmp_path)
        monkeypatch.setattr(downloader, "RAW", state.raw)
        monkeypatch.setattr(downloader, "_RAW_GITHUB", base)
        monkeypatch.delenv("PUSTAK_CONTACT", raising=False)
        monkeypatch.setenv("NO_PROXY", "*")
        monkeypatch.setenv("no_proxy", "*")
        thread = Thread(target=server.serve_forever, kwargs={"poll_interval": 0.02})
        thread.start()
        try:
            yield state
        finally:
            server.shutdown()
            thread.join()


def test_ucsd_needs_consent(site: Site) -> None:
    with pytest.raises(downloader.ConsentRequired):
        site.fetch("ucsd-books")
    assert not site.raw.exists()
    assert not site.requests


def test_ucsd_git_destination(site: Site) -> None:
    subprocess.run(["git", "init", "-q"], cwd=site.root, check=True)
    args = ["ucsd-books", "--i-accept-the-ucsd-terms"]
    assert downloader.cli_fetch(args) == 2
    assert not site.requests
    ignore = site.root / ".gitignore"
    ignore.write_text("raw/\n", encoding="utf-8")
    assert downloader.cli_fetch(args) == 0
    path = downloader.raw_path("ucsd-books")
    assert path == site.raw / "ucsd-books" / "sample.bin"
    assert path.read_bytes() == DATA
    subprocess.run(["git", "add", "-f", "--", str(path)], cwd=site.root, check=True)
    assert downloader.cli_fetch(args) == 2
    assert len(site.requests) == 1


def test_checksum_recorded(site: Site) -> None:
    record = site.fetch()
    assert record.path == downloader.raw_path("sample")
    assert record.path.read_bytes() == DATA
    assert (record.bytes, record.sha256, record.last_modified) == (len(DATA), SHA, MODIFIED)
    assert json.loads(site.log.read_text(encoding="utf-8")) == json.loads(record.to_json())


def test_resume_skips_complete_file(site: Site) -> None:
    first = site.fetch()
    assert site.fetch() == first
    assert len(site.requests) == 1
    assert len(site.log.read_text(encoding="utf-8").splitlines()) == 1
    first.path.write_bytes(bytes(len(DATA)))
    assert site.fetch().path.read_bytes() == DATA
    assert len(site.requests) == 2


@pytest.mark.parametrize("ignore_range", [False, True])
def test_resume_from_part(site: Site, ignore_range: bool) -> None:
    site.ignore_range = ignore_range
    part = site.raw / "sample" / "sample.bin.part"
    part.parent.mkdir(parents=True)
    half = len(DATA) // 2
    part.write_bytes(DATA[:half])
    record = site.fetch()
    assert [request[1] for request in site.requests] == [f"bytes={half}-"]
    assert record.sha256 == SHA
    assert record.path.read_bytes() == DATA
    assert not part.exists()


def test_md5_mismatch_raises(site: Site) -> None:
    (site.files / "sample.bin").write_bytes(bytes(len(DATA)))
    with pytest.raises(ValueError, match="md5"):
        site.fetch()
    path = downloader.raw_path("sample")
    assert not path.exists()
    assert path.with_suffix(".bin.part").read_bytes() == bytes(len(DATA))
    assert not site.log.exists()


def test_goodbooks_needs_commit(site: Site) -> None:
    with pytest.raises(ValueError, match="commit"):
        site.fetch("goodbooks-10k")
    assert not site.requests
    assert not site.raw.exists()


def test_user_agent_contact_env(site: Site, monkeypatch: pytest.MonkeyPatch) -> None:
    assert user_agent() == "fixture (+default-contact)"
    contact = site.root / ".env" / "contact.txt"
    contact.parent.mkdir()
    contact.write_text(" file-contact\n", encoding="utf-8")
    assert user_agent() == "fixture (+file-contact)"
    monkeypatch.setenv("PUSTAK_CONTACT", "env-contact")
    assert user_agent() == "fixture (+env-contact)"
    site.fetch()
    assert site.requests[-1][2] == user_agent(site.config)
    alternate = site.root / "alternate.toml"
    alternate.write_text(
        '[client]\nuser_agent = "alternate"\ncontact = "alternate-contact"\n',
        encoding="utf-8",
    )
    assert user_agent(alternate) == "alternate (+env-contact)"
    assert len(site.requests) == 1


def test_contact_file_at_call_time(site: Site, capsys: pytest.CaptureFixture[str]) -> None:
    site.fetch().path.unlink()
    assert site.requests[-1][2] == "fixture (+default-contact)"
    contact = site.root / ".env" / "contact.txt"
    contact.parent.mkdir()
    contact.write_text(" file-contact\n", encoding="utf-8")
    site.fetch()
    assert site.requests[-1][2] == "fixture (+file-contact)"
    output = capsys.readouterr()
    assert "file-contact" not in output.out + output.err + site.log.read_text(encoding="utf-8")


def test_retry_server_error(site: Site, monkeypatch: pytest.MonkeyPatch) -> None:
    delays = []
    monkeypatch.setattr(downloader.time, "sleep", delays.append)
    site.failures = 2
    assert site.fetch().sha256 == SHA
    assert delays == [1, 2]
    assert len(site.requests) == 3


def test_cli_all_open(site: Site, capsys: pytest.CaptureFixture[str]) -> None:
    config = site.config.read_text(encoding="utf-8").replace('commit = ""', 'commit = "abc"')
    site.config.write_text(config, encoding="utf-8")
    repo = site.files / "owner" / "books" / "abc"
    repo.mkdir(parents=True)
    for filename in ("a.csv", "b.csv"):
        (repo / filename).write_bytes(DATA)
    assert downloader.cli_fetch(["--all-open"]) == 0
    paths = [
        downloader.raw_path("sample"),
        downloader.raw_path("goodbooks-10k", "a.csv"),
        downloader.raw_path("goodbooks-10k", "b.csv"),
    ]
    assert capsys.readouterr().out.splitlines() == [
        f"{path.parent.name}\t{len(DATA)}\t{SHA[:16]}\t{path.relative_to(site.root)}"
        for path in paths
    ]
    assert len(site.requests) == 3
    assert not (site.raw / "ucsd-books").exists()
    assert site.fetch("goodbooks-10k").path == paths[1]
    assert len(site.requests) == 3


def test_cli_unknown_source(site: Site, capsys: pytest.CaptureFixture[str]) -> None:
    assert downloader.cli_fetch(["sample", "missing"]) == 2
    error = capsys.readouterr().err
    for name in ("missing", "sample", "ucsd-books", "goodbooks-10k"):
        assert name in error
    assert not site.requests
