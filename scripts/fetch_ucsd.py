from __future__ import annotations

import argparse
import sys

from pustak.fetch import fetch

SOURCES = ("ucsd-interactions-dated", "ucsd-books", "ucsd-book-works", "ucsd-book-id-map")


def main(argv: list[str] | None = None) -> int:
    print(
        "The UCSD Goodreads Book Graph is for academic use only. Do not redistribute it.\n"
        "Cite Wan and McAuley (RecSys 2018) and Wan et al. (ACL 2019).",
        flush=True,
    )
    parser = argparse.ArgumentParser(description="Download the UCSD Goodreads Book Graph.")
    parser.add_argument("--i-accept-the-ucsd-terms", action="store_true")
    args = parser.parse_args(argv)
    if not args.i_accept_the_ucsd_terms:
        print("Pass --i-accept-the-ucsd-terms to download these files.", file=sys.stderr)
        return 2
    for name in SOURCES:
        fetch(name, accept_ucsd_terms=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
