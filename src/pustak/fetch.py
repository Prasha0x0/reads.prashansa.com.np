from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import subprocess
import sys
import time
import tomllib
from collections.abc import Iterator
from contextlib import contextmanager
from dataclasses import asdict, dataclass
from datetime import UTC, datetime
from pathlib import Path
from typing import Any
from urllib.parse import quote, unquote, urlsplit

import httpx

from pustak.paths import CONFIG, RAW, ROOT

_RAW_GITHUB = "https://raw.githubusercontent.com"
_CHUNK = 1024 * 1024
_RETRIES = 5


class ConsentRequired(ValueError):
    """The caller must accept the UCSD terms before fetching this source."""


@dataclass(frozen=True)
class FetchRecord:
    name: str
    url: str
    path: Path
    bytes: int
    sha256: str
    last_modified: str | None
    fetched_at: str

    def to_json(self) -> str:
        fields = asdict(self)
        fields["path"] = os.path.relpath(self.path, ROOT)
        return json.dumps(fields, ensure_ascii=True)


def _config(path: Path) -> dict[str, Any]:
    with path.open("rb") as stream:
        return tomllib.load(stream)


def _source(config: dict[str, Any], name: str) -> dict[str, Any]:
    sources = config["sources"]
    if name not in sources:
        raise ValueError(f"Unknown source {name!r}. Choose from {', '.join(sources)}.")
    if name in {"", ".", ".."} or Path(name).name != name:
        raise ValueError(f"Invalid source directory {name!r}")
    return sources[name]


def _filename(url: str) -> str:
    name = unquote(urlsplit(url).path.rsplit("/", 1)[-1])
    if name in {"", ".", ".."} or "/" in name or "\\" in name:
        raise ValueError("The source URL must end in a file name")
    return name


def raw_path(name: str, file: str | None = None) -> Path:
    source = _source(_config(CONFIG / "sources.toml"), name)
    if "url" in source:
        filename = _filename(source["url"])
        if file is not None and file != filename:
            raise ValueError(f"{name} contains only {filename}")
    else:
        if file is None or file not in source["files"]:
            raise ValueError(f"Choose a file for {name} from {', '.join(source['files'])}")
        filename = Path(file).name
    return RAW / name / filename


def _urls(source: dict[str, Any]) -> list[str]:
    if "url" in source:
        return [source["url"]]
    commit = source.get("commit", "").strip()
    if not commit:
        raise ValueError("Set a nonempty commit for the repository in sources.toml")
    repo = source["repo"].removeprefix("https://github.com/").strip("/").removesuffix(".git")
    if len(repo.split("/")) != 2:
        raise ValueError("Expected a GitHub repository with an owner and repository name")
    base = f"{_RAW_GITHUB}/{repo}/{quote(commit, safe='')}"
    files = source["files"]
    if not files:
        raise ValueError(f"No files configured for {repo}")
    urls = [f"{base}/{quote(file)}" for file in files]
    if len({_filename(url) for url in urls}) != len(urls):
        raise ValueError(f"Duplicate destination file names for {repo}")
    return urls


def _user_agent(client: dict[str, str]) -> str:
    contact = os.getenv("PUSTAK_CONTACT", "").strip()
    if not contact:
        try:
            contact = (ROOT / ".env" / "contact.txt").read_text(encoding="utf-8").strip()
        except FileNotFoundError:
            pass
    agent = f"{client['user_agent']} (+{contact or client['contact']})"
    if not agent.isascii() or not agent.isprintable():
        raise ValueError("The configured User-Agent and contact must use printable ASCII")
    return agent


def user_agent(sources_path: Path | None = None) -> str:
    """Read the current User-Agent for downloads and Wikidata queries."""
    path = CONFIG / "sources.toml" if sources_path is None else sources_path
    return _user_agent(_config(path)["client"])


@contextmanager
def _source_lock(directory: Path) -> Iterator[None]:
    """Serialize writers to the same source directory on the Linux build host."""
    import fcntl

    directory.mkdir(parents=True, exist_ok=True)
    fd = os.open(directory, os.O_RDONLY | os.O_DIRECTORY)
    try:
        fcntl.flock(fd, fcntl.LOCK_EX)
        yield
    finally:
        os.close(fd)


def _cached(
    name: str, url: str, path: Path, log: Path, source: dict[str, Any]
) -> FetchRecord | None:
    import fcntl

    if not path.is_file() or not log.is_file():
        return None
    size = path.stat().st_size
    if source.get("bytes", size) != size:
        return None
    candidates = []
    with log.open(encoding="utf-8") as stream:
        fcntl.flock(stream, fcntl.LOCK_SH)
        for line in stream:
            row = json.loads(line)
            if (row["name"], row["url"], row["bytes"]) == (name, url, size):
                if Path(row["path"]).name == path.name:
                    candidates.append(row)
    if not candidates:
        return None
    sha = hashlib.sha256()
    md5 = hashlib.md5(usedforsecurity=False)
    with path.open("rb") as stream:
        while chunk := stream.read(_CHUNK):
            sha.update(chunk)
            if "md5" in source:
                md5.update(chunk)
    if "md5" in source and md5.hexdigest() != source["md5"].lower():
        return None
    for row in reversed(candidates):
        if sha.hexdigest() == row["sha256"]:
            return FetchRecord(**(row | {"path": path}))
    return None


def _append(log: Path, record: FetchRecord) -> None:
    import fcntl

    with log.open("a", encoding="utf-8") as stream:
        fcntl.flock(stream, fcntl.LOCK_EX)
        stream.write(record.to_json() + "\n")
        stream.flush()


def _transfer(
    client: httpx.Client, name: str, url: str, path: Path, source: dict[str, Any]
) -> FetchRecord:
    part = path.with_name(path.name + ".part")
    offset = part.stat().st_size if part.exists() else 0
    expected = source.get("bytes")
    if expected is not None and offset >= expected:
        offset = 0

    while True:
        headers = {"Range": f"bytes={offset}-"} if offset else {}
        with client.stream("GET", url, headers=headers) as response:
            if offset and response.status_code == 416:
                offset = 0
                continue
            response.raise_for_status()
            total = expected
            end = None
            if response.status_code == 206:
                value = response.headers.get("Content-Range", "")
                match = re.fullmatch(r"bytes (\d+)-(\d+)/(\d+)", value)
                if not match:
                    raise ValueError(f"{name}: invalid Content-Range")
                start, end, total = map(int, match.groups())
                if start != offset or not start <= end < total:
                    raise ValueError(f"{name}: unexpected Content-Range {value}")
                if expected is not None and total != expected:
                    raise ValueError(f"{name}: expected {expected} bytes, server reports {total}")
            elif response.status_code == 200:
                offset = 0
                if total is None and "Content-Length" in response.headers:
                    total = int(response.headers["Content-Length"])
            else:
                raise ValueError(f"{name}: unexpected HTTP status {response.status_code}")

            sha = hashlib.sha256()
            md5 = hashlib.md5(usedforsecurity=False)
            if offset:
                with part.open("rb") as prefix:
                    while chunk := prefix.read(_CHUNK):
                        sha.update(chunk)
                        md5.update(chunk)

            size = offset
            last_step = size * 20 // total if total else 0
            last_time = time.monotonic()
            with part.open("ab" if offset else "wb") as output:
                for chunk in response.iter_raw():
                    output.write(chunk)
                    sha.update(chunk)
                    md5.update(chunk)
                    size += len(chunk)
                    now = time.monotonic()
                    step = size * 20 // total if total else 0
                    if step > last_step or now - last_time >= 30:
                        percent = f" ({size * 100 // total}%)" if total else ""
                        print(f"{name}/{path.name} {size} bytes{percent}", file=sys.stderr)
                        last_step, last_time = step, last_time if now < last_time else now
            if end is not None:
                if size != end + 1:
                    raise ValueError(f"{name}: response length disagrees with Content-Range")
                if size < total:
                    offset = size
                    continue
            if total is not None and size != total:
                raise ValueError(f"{name}: expected {total} bytes, received {size}")
            if "md5" in source and md5.hexdigest() != source["md5"].lower():
                raise ValueError(f"{name}/{path.name}: md5 mismatch")
            record = FetchRecord(
                name, url, path, size, sha.hexdigest(), response.headers.get("Last-Modified"),
                datetime.now(UTC).isoformat(),
            )
            part.replace(path)
            return record


def _download(
    client: httpx.Client, name: str, url: str, path: Path, source: dict[str, Any]
) -> FetchRecord:
    for attempt in range(_RETRIES + 1):
        try:
            return _transfer(client, name, url, path, source)
        except httpx.HTTPStatusError as exc:
            if not exc.response.is_server_error or attempt == _RETRIES:
                raise
        except (httpx.NetworkError, httpx.TimeoutException, httpx.RemoteProtocolError):
            if attempt == _RETRIES:
                raise
        time.sleep(2**attempt)
    raise AssertionError("Retry loop ended without a result")


def _check_consent(name: str, source: dict[str, Any], accepted: bool) -> None:
    if source.get("consent") == "ucsd" and not accepted:
        raise ConsentRequired(f"{name} requires --i-accept-the-ucsd-terms")


def _check_ucsd_destination(path: Path) -> None:
    for dest in (path, path.with_name(path.name + ".part")):
        dest = dest.resolve()
        parent = next(folder for folder in dest.parents if folder.is_dir())
        options = dict(cwd=parent, capture_output=True, encoding="utf-8", errors="replace")
        env = os.environ | {"LC_ALL": "C"}
        probe = subprocess.run(
            ["git", "rev-parse", "--is-inside-work-tree"], env=env, check=False, **options
        )
        if probe.returncode:
            if "not a git repository" in probe.stderr:
                continue
            raise ValueError(f"Cannot verify UCSD destination {dest}: {probe.stderr.strip()}")
        if probe.stdout.strip() == "true":
            ignored = subprocess.run(
                ["git", "check-ignore", "-q", "--", str(dest)], check=False, **options
            )
            if ignored.returncode:
                raise ValueError(f"Git must ignore the UCSD destination {dest}")


def _fetch_records(
    name: str, dest: Path, accept_ucsd_terms: bool, config: dict[str, Any]
) -> Iterator[FetchRecord]:
    source = _source(config, name)
    _check_consent(name, source, accept_ucsd_terms)
    urls = _urls(source)
    headers = {"User-Agent": _user_agent(config["client"]), "Accept-Encoding": "identity"}
    log = dest / "fetch-log.jsonl"
    with httpx.Client(
        headers=headers, follow_redirects=True, timeout=httpx.Timeout(300, connect=60)
    ) as client:
        for url in urls:
            path = dest / name / _filename(url)
            if source.get("consent") == "ucsd":
                _check_ucsd_destination(path)
            with _source_lock(path.parent):
                record = _cached(name, url, path, log, source)
                if record is None:
                    record = _download(client, name, url, path, source)
                    _append(log, record)
            yield record


def fetch(
    name: str,
    *,
    dest: Path = RAW,
    accept_ucsd_terms: bool = False,
    sources_path: Path = CONFIG / "sources.toml",
) -> FetchRecord:
    """Fetch every configured file. Return the record for the first file."""
    records = list(_fetch_records(name, dest, accept_ucsd_terms, _config(sources_path)))
    return records[0]


def cli_fetch(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(prog="pustak fetch")
    parser.add_argument("names", nargs="*")
    parser.add_argument("--all-open", action="store_true")
    parser.add_argument("--i-accept-the-ucsd-terms", action="store_true")
    try:
        args = parser.parse_intermixed_args(argv)
    except SystemExit as exc:
        return int(exc.code or 0)
    try:
        config = _config(CONFIG / "sources.toml")
        names = list(args.names)
        if args.all_open:
            names.extend(n for n, source in config["sources"].items() if not source.get("consent"))
        if not names:
            parser.print_usage(sys.stderr)
            return 2
        names = list(dict.fromkeys(names))
        for name in names:
            source = _source(config, name)
            _check_consent(name, source, args.i_accept_the_ucsd_terms)
        for name in names:
            for row in _fetch_records(name, RAW, args.i_accept_the_ucsd_terms, config):
                path = os.path.relpath(row.path, ROOT)
                print(f"{row.name}\t{row.bytes}\t{row.sha256[:16]}\t{path}")
    except (ConsentRequired, ValueError) as exc:
        print(exc, file=sys.stderr)
        return 2
    except (httpx.HTTPError, OSError) as exc:
        print(exc, file=sys.stderr)
        return 1
    return 0
