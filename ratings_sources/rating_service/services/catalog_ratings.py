"""Edition-specific domestic scores and separately identified original works."""
import asyncio
import re

from models.book import PlatformRating
from crawlers.aladin import AladinCrawler, public_edition
from crawlers.isbn_lookup import ISBNLookup
from crawlers.transport import SearchTransport, run_parser
from crawlers.utils import author_matches, isbn_matches, is_isbn, title_score
from crawlers.work_identity import resolve_work_identity
from .crawler_service import CRAWLERS, FOREIGN_PLATFORMS, PLATFORM_TIMEOUT, crawl_platform, rating_dict


def original_identity(edition):
    if not edition or not (edition.get("publisher") and edition.get("original_author") and edition.get("original_title")):
        return None
    title = re.sub(r"\s+revised edition$", "", edition["original_title"], flags=re.I)
    return re.split(r"\s*[:：]\s*", title, maxsplit=1)[0].strip(), edition["original_author"]


def select_original(rows, title, authors):
    verified = [row for row in rows if row and row.author and title_score(title, row.book_title)
                and not re.search(r"한국어판|Korean edition", row.book_title, re.I)
                and author_matches(authors, row.author, strict_script=True)]
    # A written-review or copies count does not establish a voter count.
    return max(verified, key=lambda row: (row.rating is not None,
               row.rating_count if row.rating_count is not None else -1), default=None)


def original_label(result, platform, title):
    result.comparison_scope = "original_product" if platform == "amazon" else "work"
    scope = "상품 페이지 집계" if platform == "amazon" else "작품 전체 평점"
    population = "검증한 검색 후보 기준" if result.rating_count is not None else "평가 수 미제공 · 순위 미확인"
    result.edition_note = f"원제 {title} · {scope} · {population}"


async def ratings(query, author="", on_result=None, timings=None):
    async with SearchTransport(timings=timings):
        explicit = is_isbn(query)
        local = None if explicit else await resolve_work_identity(query)
        isbn = query if explicit else local.isbn
        if author and (not local or not local.author or not author_matches(author, local.author, strict_script=True)):
            isbn = None
        if not isbn:
            return {"ratings": [], "statuses": {name: "unavailable" if name in FOREIGN_PLATFORMS else "edition_required" for name in CRAWLERS}}

        async def edition_lookup():
            try:
                edition, failure = await run_parser(lambda: public_edition(isbn))
                return edition, failure
            except Exception as error:
                return None, getattr(error, "status", "network_error")

        metadata = asyncio.create_task(edition_lookup())

        async def linked_original():
            edition, _ = await metadata
            identity = original_identity(edition)
            if not identity:
                return None
            title, authors = identity
            match, _ = await run_parser(lambda: ISBNLookup().search(title, authors[0]))
            if (match and title_score(title, match.title) and match.authors and
                    any(author_matches(authors, name, strict_script=True) for name in match.authors)):
                return match.isbn
            return None

        linked = asyncio.create_task(linked_original())
        async def read(platform):
            failures = []
            foreign = platform in FOREIGN_PLATFORMS
            async def lookup(term, **options):
                return await crawl_platform(CRAWLERS[platform], term, on_failure=failures.append, **options)

            if foreign:
                edition, metadata_error = await metadata
                identity = original_identity(edition)
                if not identity:
                    return None, metadata_error or "unavailable"
                title, authors = identity
                options = dict(original_query=title, identity_title=title, expected_author=authors)
                async def isbn_candidate():
                    verified_isbn = await asyncio.shield(linked)
                    if not verified_isbn:
                        return None
                    return await lookup(verified_isbn, identity_isbn=verified_isbn, **options)
                # Keep the verified title result if related-edition discovery
                # is slow. Neither review count nor an unlabeled number ranks.
                calls = [asyncio.create_task(lookup(title, **options)), asyncio.create_task(isbn_candidate())]
                try:
                    done, _ = await asyncio.wait(calls, timeout=PLATFORM_TIMEOUT)
                    candidates = [task.result() for task in calls if task in done and not task.exception()]
                    if len(done) != len(calls):
                        failures.append("timeout")
                finally:
                    for task in calls:
                        if not task.done():
                            task.cancel()
                    await asyncio.gather(*calls, return_exceptions=True)
                result = select_original(candidates, title, authors)
                if any(candidates) and not result:
                    failures.append("identity_mismatch")
                if result:
                    original_label(result, platform, title)
            else:
                if not explicit:
                    return None, "edition_required"
                term = isbn
                if platform == "watcha":
                    edition, _ = await metadata
                    if not edition:
                        return None, "unavailable"
                    term = edition["title"]
                if platform == "aladin" and not AladinCrawler().ttb_key:
                    item, error = await metadata
                    if not item:
                        return None, error or "identity_mismatch"
                    result = PlatformRating("aladin", item["rating"], 10, item["rating_count"],
                        item["url"], item["title"], isbn=item["isbn"], author=item["author"],
                        rating_count=item["rating_count"], text_review_count=item["text_review_count"],
                        short_review_count=item["short_review_count"])
                else:
                    result = await lookup(term, original_query=isbn, identity_isbn=isbn, strict_edition=True)
                if result and not isbn_matches(isbn, [result.isbn or ""]):
                    return None, "identity_mismatch"
                if result:
                    result.edition_note = f"한국어판 ISBN {isbn}"
                    result.comparison_scope = "edition"
            if result and result.rating is not None:
                return rating_dict(result), "done"
            if failures:
                return (rating_dict(result) if result else None), next((reason for reason in ("blocked", "timeout", "network_error", "identity_mismatch", "parse_error") if reason in failures), failures[-1])
            if result:
                return rating_dict(result), "unrated" if result.rating_count == 0 else "not_provided"
            return None, "not_found"

        async def bounded(platform):
            try:
                return await asyncio.wait_for(read(platform), PLATFORM_TIMEOUT + 8)
            except asyncio.TimeoutError:
                return None, "timeout"
            except Exception as error:
                return None, getattr(error, "status", "network_error")

        tasks = {platform: asyncio.create_task(bounded(platform)) for platform in CRAWLERS}

        async def completed(platform):
            row, status = await tasks[platform]
            # An original ISBN discovered by Amazon can identify an unrated
            # LibraryThing search candidate. Only these two lookups must finish.
            if platform == "librarything" and status != "blocked" and (not row or row.get("rating") is None):
                amazon, _ = await tasks["amazon"]
                edition = metadata.result()[0] if metadata.done() and not metadata.cancelled() else None
                identity = original_identity(edition)
                discovered = (amazon or {}).get("isbn")
                if identity and discovered and is_isbn(discovered):
                    title, authors = identity
                    try:
                        candidate, _ = await asyncio.wait_for(run_parser(
                            lambda: CRAWLERS["librarything"]().verified_work_record(discovered, title, authors)
                        ), 6)
                    except (asyncio.TimeoutError, OSError, ValueError):
                        candidate = None
                    result = select_original([candidate], title, authors)
                    if result:
                        original_label(result, "librarything", title)
                        row, status = rating_dict(result), "done"
            if on_result:
                on_result(platform, row, status)
            return row, status

        readers = [asyncio.create_task(completed(platform)) for platform in CRAWLERS]
        try:
            findings = dict(zip(CRAWLERS, await asyncio.gather(*readers)))
        finally:
            for task in [*readers, *tasks.values()]:
                if not task.done():
                    task.cancel()
            await asyncio.gather(*readers, *tasks.values(), return_exceptions=True)
            for task in (linked, metadata):
                if not task.done():
                    task.cancel()
            await asyncio.gather(linked, metadata, return_exceptions=True)
        return {"ratings": [row for row, _ in findings.values() if row],
                "statuses": {platform: status for platform, (_, status) in findings.items()}}
